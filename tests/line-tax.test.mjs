import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const node = (args, cwd) =>
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", ...args], { cwd, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" });
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-tax-"));
  out = JSON.parse(node(["--import", hook, at("./line-tax-run.mjs")], dir).trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const sum = (lines) => lines.reduce((total, line) => total + line.amount, 0);
const taxes = (...rows) => rows.map(([rate, half]) => ({ rate, cgst: half, sgst: half }));

test("tax added on a plan is on the bill, and shown as its own line", () => {
  assert.equal(out.plan.due, 1180);
  assert.deepEqual(out.plan.lines.at(-1), { description: "GST 18% on Fibre", amount: 180, gst: { rate: 18, taxable: 1000 } });
  assert.deepEqual(out.plan.tax, { subtotal: 1000, taxes: taxes([18, 90]), grand: 1180 });
});

test("a bill with its tax inside stays the same", () => {
  assert.equal(out.included.due, 1180);
  assert.equal(out.included.lines.length, 1);
  assert.deepEqual(out.included.tax, { subtotal: 1000, taxes: taxes([18, 90]), grand: 1180 });
});

test("each extra plan and charge uses its own rate", () => {
  assert.equal(out.mixed.due, 1180 + 560 + 118);
  assert.deepEqual(out.mixed.tax, { subtotal: 1600, taxes: taxes([18, 99], [12, 30]), grand: 1858 });
});

test("tax on the invoice skips a line that has its own", () => {
  assert.equal(out.both.due, 1050 + 118);
  assert.deepEqual(out.both.tax.taxes, taxes([18, 9], [5, 25]));
});

test("tax is worked out after discounts", () => {
  assert.equal(out.planDiscount.due, 1062);
  assert.equal(out.invoiceDiscount.due, 1062);
  assert.equal(out.sharedDiscount.due, 1350 + 146);
});

test("a bill is always in whole rupees", () => {
  assert.equal(out.rupees.plan, 1179);
  assert.equal(out.rupees.invoice, 1179);
});

test("the receipt lines add up to the payment, and the closed invoice shows the same tax", () => {
  for (const name of ["plan", "mixed", "both", "twelve"]) {
    const { paid, lines, closed, tax } = out.closing[name];
    assert.equal(sum(lines), paid, name);
    assert.deepEqual(closed.tax, tax, name);
  }
  assert.deepEqual(out.closing.twelve.closed.tax.taxes, taxes([12, 60]));
});

test("part payments and a promo keep the total right", () => {
  assert.equal(out.part.kind, "full");
  assert.equal(sum(out.part.lines), 780);
  assert.equal(out.part.closed.received, 400);
  assert.equal(out.part.closed.tax.grand, 1180);
  assert.equal(out.promo.tax.grand, 1080);
});

test("payments from before are shown as they were", () => {
  assert.deepEqual(out.old.added.tax, { subtotal: 1000, taxes: taxes([18, 90]), grand: 1180 });
  assert.deepEqual(out.old.inside.tax, { subtotal: 1000, taxes: taxes([18, 90]), grand: 1180 });
});

test("a receipt has the bill's own tax once, and adds up to what was paid", () => {
  const { mixed, balance, old } = out.receipts;
  assert.equal(sum(mixed.lines), 1858);
  assert.deepEqual([mixed.taxable, mixed.taxes], [1600, taxes([18, 99], [12, 30])]);
  assert.equal(sum(balance.lines), 780);
  assert.doesNotMatch(balance.lines[0].description, /GST/);
  assert.deepEqual(balance.taxes, taxes([18, 59.49]));
  assert.equal(balance.taxable, 661.02);
  assert.equal(old.taxes, undefined);
});

test("payments due asks for the amount with tax", () => {
  assert.equal(out.listed, 1180);
});

test("the check lists only the bills that change, and does not change the file", () => {
  const file = path.join(dir, "data", "lumen.db");
  const db = new DatabaseSync(file);
  db.exec("UPDATE customers SET plan_tax_included = 1, plan_tax_percent = 0; DELETE FROM customer_charges; DELETE FROM customer_extra_plans");
  assert.match(node([at("../scripts/tax-check.mjs"), file], dir), /No bill changes/);
  const [a, b] = db.prepare("SELECT id FROM customers ORDER BY id LIMIT 2").all().map((row) => row.id);
  db.prepare("UPDATE customers SET plan_amount = 1000, plan_tax_included = 0, plan_tax_percent = 18, invoice_tax_included = 1 WHERE id = ?").run(a);
  db.prepare("UPDATE customers SET plan_amount = 777, plan_tax_included = 0, plan_tax_percent = 18, invoice_tax_included = 0, invoice_tax_percent = 18 WHERE id = ?").run(b);
  db.close();
  const text = node([at("../scripts/tax-check.mjs"), file], dir);
  assert.match(text, /1000\D+1000\D+1180/);
  assert.doesNotMatch(text, /777/);
  assert.match(text, /1 item for 1 subscribers/);
});
