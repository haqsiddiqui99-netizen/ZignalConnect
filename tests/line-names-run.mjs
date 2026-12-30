// PPPoE usernames: importing them, sharing them, and cutting a line that has none. Run by line-names.test.mjs.
import { fakeRouter } from "./fake-boxes.mjs";
const { getDb, one, run } = await import("../lib/db.ts");
const { customerWorkbook, readCustomerWorkbook } = await import("../lib/customer-book.ts");
const { addDays, todayISO } = await import("../lib/format.ts");
const { normalizeDate } = await import("../lib/csv.ts");
const { accountUpdate, saveAccountUpdate } = await import("../lib/import-account.ts");
const { failedCut } = await import("../lib/line-sync.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { countNoLineName, getSubscriber, lineNameOwner, listSubscribers } = await import("../lib/queries.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const [a, b, c] = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
const person = (id) => getSubscriber(id, desk);
const out = {};

// The template carries the username through Excel and back.
const book = await readCustomerWorkbook(await customerWorkbook({ plans: ["Home 100"], charges: [], discounts: [] }));
out.template = book.accounts[0].cells.lineName;

// Uploading again.
run("UPDATE customers SET line_name = '', mobile = '9820091104', disconnect_unpaid = 1, reminders = 1, notes = 'Ring twice', renew_date = '2027-01-31'");
run("UPDATE customers SET line_name = 'Taken.One' WHERE id = ?", b);
const read = (id, cells, areas = false) => accountUpdate(person(id), desk, cells, areas, (value) => normalizeDate(value) ?? "invalid");
const same = person(a);
out.blank = read(a, { userId: "x", name: "", mobile: " ", lineName: "" });
out.sameRow = read(a, { name: same.name, mobile: "98200 91104", address: same.address, city: same.city, reminders: "Yes", disconnectUnpaid: "Yes", renewal: "31/01/2027" }).update;
const change = read(a, { mobile: "9820091105", lineName: "arjun.m", area: "West", reminders: "No", disconnectUnpaid: "No", renewal: "2027-02-28", notes: "Old note" });
out.change = { errors: change.errors, changed: change.update.changed, kept: change.update.kept };
saveAccountUpdate(person(a), change.update);
out.saved = (({ name, mobile, line_name, reminders, disconnect_unpaid, notes, renew_date }) => ({ name: name === same.name, mobile, line_name, reminders, disconnect_unpaid, notes, renew_date }))(person(a));
out.bad = read(a, { mobile: "123", pincode: "12", lineName: "bad name!" }).errors;
out.taken = read(a, { lineName: "taken.one" }).errors;
out.owner = [lineNameOwner(desk, "TAKEN.ONE")?.name === person(b).name, lineNameOwner(desk, "taken.one", b), lineNameOwner(desk + 1, "taken.one")];
run("UPDATE customers SET status = 'write_off' WHERE id = ?", c);
out.missing = [countNoLineName(desk), listSubscribers(desk, { line: "none" }).total, listSubscribers(desk, {}).total];

// An unpaid line without a username.
const router = await fakeRouter(null);
const box = (kind) => run("UPDATE providers SET line_kind = ?, line_host = '127.0.0.1', line_port = ?, line_user = 'x', line_secret = 'right', line_tls = 0 WHERE id = ?", kind, router.port, desk);
db.exec("DELETE FROM payments; DELETE FROM upi_claims");
run("UPDATE customers SET status = 'suspended'");
run("UPDATE customers SET status = 'active', line_name = '', disconnect_unpaid = 1, promise_on = '', cut_for = '', plan_amount = 1000, renew_date = ? WHERE id = ?", addDays(today, -1), a);
const ten = Date.parse(`${today}T10:00:00+05:30`);
box("mikrotik");
out.noName = [await cutUnpaidLines(ten), person(a).status, failedCut(person(a)), router.heard.length];
run("UPDATE customers SET line_name = 'arjun.m' WHERE id = ?", a);
out.named = [await cutUnpaidLines(ten), person(a).status, router.heard.includes("=disabled=yes")];
// Without a box the status is all there is.
box("");
run("UPDATE customers SET status = 'active', line_name = '', cut_for = '' WHERE id = ?", a);
out.noBox = [(await cutUnpaidLines(ten)).cut, person(a).status];
router.close();
console.log(JSON.stringify(out));
db.close();
