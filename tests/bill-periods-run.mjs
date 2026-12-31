// Bills and pays sample subscribers whose lines have different cycles. Run by bill-periods.test.mjs, which reads the JSON it prints.
const { getDb, run } = await import("../lib/db.ts");
const { applyPayment, closeBill, openBill } = await import("../lib/balance.ts");
const { firstRenewal, renewalAfterEdit } = await import("../lib/bill-cycle.ts");
const { lineSettlement } = await import("../lib/charges.ts");
const { listDues } = await import("../lib/dues.ts");
const { addDays, todayISO } = await import("../lib/format.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { getSubscriber, listCustomerCharges, listCustomerExtraPlans } = await import("../lib/queries.ts");

const db = getDb();
const desk = db.prepare("SELECT id FROM providers WHERE name = 'Lumen Fibre'").get().id;
// Each case starts over on the same subscriber.
const people = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk);
const plans = db.prepare("SELECT id FROM plans ORDER BY id LIMIT 2").all().map((row) => row.id);

/** `account` is the older account cycle, which can disagree with the plan's own. */
function person({ cycle, amount, installed, renews, account = cycle }) {
  const { id } = people[0];
  for (const table of ["payments", "customer_charges", "customer_extra_plans", "customer_discounts"]) run(`DELETE FROM ${table} WHERE customer_id = ?`, id);
  run(
    "UPDATE customers SET plan_id = ?, plan_amount = ?, plan_cycle = ?, bill_cycle = ?, installation_date = ?, renew_date = ?, status = 'active', promise_on = '', invoice_tax_included = 1 WHERE id = ?",
    plans[0], amount, cycle, account, installed, renews, id,
  );
  const clock = { renews, cycle };
  const now = () => getSubscriber(id, desk);
  /** Pays the open bill in full on a day, the way every payment screen does. */
  const pay = (on) => {
    const current = now();
    const { due } = openBill(current);
    const { kind, lineItems, advance } = applyPayment(current, due);
    const end = renewalAfterPayment(current, on);
    const saved = run(
      "INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', ?, ?, ?, ?, '', ?, ?)",
      id, due, `T${id}-${on}`, `${on} 10:00`, on, end, kind, lineItems,
    );
    closeBill(current, on, end, Number(saved.lastInsertRowid), advance);
    return due;
  };
  return {
    id,
    now,
    pay,
    due: () => openBill(now()).due,
    payAll: (times) => Array.from({ length: times }, () => pay(now().renew_date)),
    extra: (extraCycle, price, renewal = firstRenewal(installed, extraCycle, clock)) =>
      run(
        "INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, label, activated_on, renews_on) VALUES (?, ?, ?, ?, 'Extra', ?, ?)",
        id, plans[1], extraCycle, price, installed, renewal,
      ),
    charge: (chargeCycle, price) =>
      run(
        "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, activated_on, renews_on) VALUES (?, 'service', 'Rent', 'recurring', ?, ?, ?, ?)",
        id, chargeCycle, price, installed, chargeCycle ? firstRenewal(installed, chargeCycle, clock) : "",
      ),
  };
}
const out = {};

// The plan is quarterly, but the account still says monthly.
const quarterly = person({ cycle: "quarterly", amount: 3000, installed: "2026-01-10", renews: "2026-04-10", account: "monthly" });
out.quarterly = { paid: quarterly.payAll(2), renews: quarterly.now().renew_date };

const yearly = person({ cycle: "annual", amount: 9000, installed: "2025-06-01", renews: "2026-06-01" });
out.yearly = { paid: yearly.payAll(1), renews: yearly.now().renew_date };

// A yearly extra and a yearly charge on a monthly account: 13 bills, each charged once.
const mixed = person({ cycle: "monthly", amount: 700, installed: "2026-01-05", renews: "2026-02-05" });
mixed.extra("annual", 12000);
mixed.charge("annual", 500);
mixed.charge("", 50);
out.mixed = mixed.payAll(13);
out.mixedRenews = [mixed.now().renew_date, listCustomerExtraPlans(mixed.id)[0].renews_on, listCustomerCharges(mixed.id)[0].renews_on];

// A monthly extra on a quarterly account is charged for its three months.
const short = person({ cycle: "quarterly", amount: 3000, installed: "2026-01-10", renews: "2026-04-10" });
short.extra("monthly", 100);
out.short = { lines: openBill(short.now()).lines.map((line) => [line.description.split(",")[0], line.amount]), paid: short.payAll(3) };

// The same cycle started mid-month: one charge a bill, never two.
const offset = person({ cycle: "monthly", amount: 700, installed: "2026-01-05", renews: "2026-02-05" });
offset.extra("monthly", 100, "2026-02-20");
out.offset = offset.payAll(4);

// Month ends do not drift into a missed or doubled charge.
const monthEnd = person({ cycle: "monthly", amount: 700, installed: "2026-01-31", renews: "2026-02-28" });
monthEnd.extra("monthly", 100);
out.monthEnd = monthEnd.payAll(12);

// Years of history are not charged when a line is added with the installation date.
const old = person({ cycle: "monthly", amount: 700, installed: "2021-03-05", renews: "2026-03-05" });
old.extra("monthly", 100);
old.extra("annual", 1200);
out.old = [old.pay("2026-03-05"), old.pay("2026-04-05")];

// Paid three months late with the line on: every line keeps its day, and the next bill is open.
const late = person({ cycle: "monthly", amount: 700, installed: "2026-01-05", renews: "2026-02-05" });
late.extra("monthly", 100);
out.late = [late.pay("2026-05-10"), late.now().renew_date, listCustomerExtraPlans(late.id)[0].renews_on, late.due()];

// A kept promise restarts nothing.
const promise = person({ cycle: "monthly", amount: 700, installed: "2026-01-05", renews: "2026-02-05" });
promise.extra("monthly", 100);
run("UPDATE customers SET promise_on = '2026-02-15' WHERE id = ?", promise.id);
promise.pay("2026-02-12");
out.promise = [promise.now().renew_date, listCustomerExtraPlans(promise.id)[0].renews_on];

// A one-time discount on the yearly extra waits for the bill that has it.
const waiting = person({ cycle: "monthly", amount: 700, installed: "2026-01-05", renews: "2026-11-05" });
waiting.extra("annual", 12000);
run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'Once', ?, 'amount', 'once', 1000)", waiting.id, `plan:${plans[1]}`);
out.waiting = waiting.payAll(4);

// Payments due and the open bill agree on the amount.
const today = todayISO();
const listed = person({ cycle: "monthly", amount: 700, installed: addDays(today, -400), renews: today });
listed.extra("annual", 12000, addDays(today, 90));
out.listed = [listDues(desk, "X", listed.id)[0].bill, listed.due()];

// Disconnecting prorates the running period, not the time since activation.
const leaving = person({ cycle: "monthly", amount: 700, installed: "2025-01-05", renews: "2026-04-05" });
leaving.extra("monthly", 300, "2026-04-05");
const plan = listCustomerExtraPlans(leaving.id)[0];
const settle = (day) => {
  const { ended, running } = lineSettlement(leaving.now(), plan, day);
  const sum = (lines) => lines.reduce((total, line) => total + line.planAmount, 0);
  return { cycleDays: running?.cycleDays, usedDays: running?.usedDays, prorate: running ? sum(running.prorate) : 0, finished: sum(ended) };
};
out.leaving = { running: settle("2026-03-14"), ended: settle("2026-04-08"), prepaid: settle("2026-02-20") };

const bill = { renews: "2026-12-28", cycle: "monthly" };
out.edit = {
  toQuarterly: renewalAfterEdit({ activated: "2025-04-28", ...bill }, "2025-04-28", "quarterly"),
  extraSame: renewalAfterEdit({ activated: "2025-04-28", cycle: "annual", renews: "2027-04-28" }, "2025-04-28", "annual", bill),
  extraNew: renewalAfterEdit({ activated: "", cycle: "", renews: "" }, "2023-04-28", "annual", bill),
};
console.log(JSON.stringify(out));
