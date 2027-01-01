import ExcelJS from "exceljs";
import { BILL_CYCLES } from "@/lib/bill-cycle";
import { findSheet, readSheet, type SheetRow } from "@/lib/catalogue-book";
import { TAX_PRESETS } from "@/lib/charges";
import { ACCOUNT_CATEGORIES } from "@/lib/queries";
import { INDIAN_STATES } from "@/lib/tax";

export const USER_ID_HEADERS: Record<string, string> = {
  user_id: "userId",
  "user id": "userId",
  userid: "userId",
};

const ACCOUNT_HEADERS: Record<string, string> = {
  ...USER_ID_HEADERS,
  name: "name",
  email: "email",
  "portal email": "email",
  mobile: "mobile",
  phone: "mobile",
  address: "address",
  "pin code": "pincode",
  pincode: "pincode",
  pin: "pincode",
  "postal code": "pincode",
  city: "city",
  state: "state",
  "account category": "accountCategory",
  category: "accountCategory",
  "installation date": "installation",
  "installed on": "installation",
  "renewal date": "renewal",
  "renew date": "renewal",
  notes: "notes",
  note: "notes",
  area: "area",
  "bill cycle": "billCycle",
  reminders: "reminders",
  "payment reminders": "reminders",
  "payment reminder": "reminders",
  "send payment reminder": "reminders",
  "disconnect on non pay": "disconnectUnpaid",
  "disconnect on non-pay": "disconnectUnpaid",
  "tax on invoice": "invoiceTax",
  "invoice tax": "invoiceTax",
  "pppoe username": "lineName",
  "pppoe user name": "lineName",
  "pppoe user": "lineName",
  pppoe: "lineName",
};

const PLAN_HEADERS: Record<string, string> = {
  ...USER_ID_HEADERS,
  email: "email",
  "portal email": "email",
  name: "name",
  "plan name": "name",
  "internet plan": "name",
  "internet plan name": "name",
  frequency: "frequency",
  "plan frequency": "frequency",
  "internet plan frequency": "frequency",
  amount: "amount",
  "plan amount": "amount",
  "internet plan amount": "amount",
  tax: "tax",
  "plan tax": "tax",
  "internet plan tax": "tax",
  "activation date": "activation",
  "renewal date": "renewal",
};

const CHARGE_HEADERS: Record<string, string> = {
  ...USER_ID_HEADERS,
  email: "email",
  "portal email": "email",
  name: "name",
  "charge name": "name",
  "one-time charge": "name",
  "one time charge": "name",
  amount: "amount",
  tax: "tax",
  "activation date": "activation",
};

const DISCOUNT_HEADERS: Record<string, string> = {
  ...USER_ID_HEADERS,
  email: "email",
  "portal email": "email",
  name: "name",
  "discount name": "name",
  promo: "name",
  "promo name": "name",
};

export const OLD_TEMPLATE = "Download the new template. Tabs now use user_id.";

/** Reads a tab that must carry a user_id column; an email-only tab is the old template. */
export function keyedSheet(sheet: ExcelJS.Worksheet, headers: Record<string, string>, required: string[]): { rows: SheetRow[] } | { error: string } {
  const read = readSheet(sheet, headers, required);
  if ("error" in read) return read;
  if (read.rows.length > 0 && !("userId" in read.rows[0].cells)) return { error: `${sheet.name}: ${OLD_TEMPLATE}` };
  return read;
}

export async function readCustomerWorkbook(bytes: Buffer): Promise<
  | { ok: true; accounts: SheetRow[]; plans: SheetRow[]; charges: SheetRow[]; discounts: SheetRow[] }
  | { ok: false; error: string }
> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  const accountSheet = findSheet(workbook, "Account");
  const planSheet = findSheet(workbook, "Internet plan");
  const chargeSheet = findSheet(workbook, "One-time charge");
  const discountSheet = findSheet(workbook, "Discount");
  if (!accountSheet && !planSheet && !chargeSheet && !discountSheet) {
    return { ok: false, error: "Download the template. The file needs Account, Internet plan, One-time charge, or Discount tabs." };
  }
  const accounts = accountSheet ? keyedSheet(accountSheet, ACCOUNT_HEADERS, ["name", "email", "mobile", "address", "city"]) : { rows: [] as SheetRow[] };
  const plans = planSheet ? keyedSheet(planSheet, PLAN_HEADERS, ["name"]) : { rows: [] as SheetRow[] };
  const charges = chargeSheet ? keyedSheet(chargeSheet, CHARGE_HEADERS, ["name"]) : { rows: [] as SheetRow[] };
  const discounts = discountSheet ? keyedSheet(discountSheet, DISCOUNT_HEADERS, ["name"]) : { rows: [] as SheetRow[] };
  if ("error" in accounts) return { ok: false, error: accounts.error };
  if ("error" in plans) return { ok: false, error: plans.error };
  if ("error" in charges) return { ok: false, error: charges.error };
  if ("error" in discounts) return { ok: false, error: discounts.error };
  return { ok: true, accounts: accounts.rows, plans: plans.rows, charges: charges.rows, discounts: discounts.rows };
}

function styleSheet(sheet: ExcelJS.Worksheet) {
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.columns.forEach((column) => {
    column.width = 24;
  });
}

const DROPDOWN_ROWS = 1000;

function columnLetter(index: number) {
  let n = index;
  let letter = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

function writeList(sheet: ExcelJS.Worksheet, column: number, values: string[]) {
  values.forEach((value, index) => {
    sheet.getCell(index + 1, column).value = value;
  });
  if (values.length === 0) return "";
  const letter = columnLetter(column);
  return `'Lists'!$${letter}$1:$${letter}$${values.length}`;
}

function dropdown(sheet: ExcelJS.Worksheet, column: number, formula: string) {
  if (!formula) return;
  const letter = columnLetter(column);
  const withLists = sheet as ExcelJS.Worksheet & {
    dataValidations: { add: (address: string, rule: ExcelJS.DataValidation) => void };
  };
  withLists.dataValidations.add(`${letter}2:${letter}${DROPDOWN_ROWS}`, {
    type: "list",
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: true,
    errorStyle: "error",
    errorTitle: "Choose from the list",
    error: "Pick one of the values in the dropdown.",
  });
}

export async function customerWorkbook(catalogue: { plans: string[]; charges: string[]; discounts: string[] } = { plans: [], charges: [], discounts: [] }) {
  const workbook = new ExcelJS.Workbook();
  const cycles = BILL_CYCLES.map((cycle) => cycle.label);
  const reminders = ["Yes", "No"];
  const planName = catalogue.plans[0] ?? "";
  const chargeName = catalogue.charges[0] ?? "";
  const discountName = catalogue.discounts[0] ?? "";

  const account = workbook.addWorksheet("Account");
  const accountColumns = [
    "name",
    "user_id",
    "email",
    "mobile",
    "PIN code",
    "address",
    "city",
    "state",
    "account category",
    "Send payment reminder",
    "Disconnect on non pay",
    "installation date",
    "notes",
    "area",
    "bill cycle",
    "Tax on invoice(%)",
    "PPPoE username",
  ];
  account.addRow(accountColumns);
  account.addRow(["Arjun Mehta", "amehta1", "arjun.mehta@mail.com", "9820091104", "400001", "14, Pali Hill Road", "Mumbai", "Maharashtra", "Residential", "Yes", "No", "2026-02-01", "ONT in the living room", "West", "Monthly", "Included", "arjun.mehta"]);
  styleSheet(account);

  const plans = workbook.addWorksheet("Internet plan");
  const planColumns = ["user_id", "Internet Plan name", "Internet Plan Frequency", "Internet Plan amount", "Internet Plan Tax", "Activation date"];
  plans.addRow(planColumns);
  plans.addRow(["amehta1", planName, "Monthly", "", "", "2026-02-01"]);
  styleSheet(plans);

  const charges = workbook.addWorksheet("One-time charge");
  const chargeColumns = ["user_id", "Charge name", "Amount", "Tax", "Activation date"];
  charges.addRow(chargeColumns);
  if (chargeName) charges.addRow(["amehta1", chargeName, "", "", "2026-02-01"]);
  styleSheet(charges);

  const discounts = workbook.addWorksheet("Discount");
  const discountColumns = ["user_id", "Discount name"];
  discounts.addRow(discountColumns);
  if (discountName) discounts.addRow(["amehta1", discountName]);
  styleSheet(discounts);

  const lists = workbook.addWorksheet("Lists", { state: "veryHidden" });
  const cycleList = writeList(lists, 1, cycles);
  const reminderList = writeList(lists, 2, reminders);
  const planList = writeList(lists, 3, catalogue.plans);
  const chargeList = writeList(lists, 4, catalogue.charges);
  const discountList = writeList(lists, 5, catalogue.discounts);
  const categoryList = writeList(lists, 6, [...ACCOUNT_CATEGORIES]);
  const taxList = writeList(lists, 7, ["Included", ...TAX_PRESETS.map((rate) => `${rate}%`)]);
  const stateList = writeList(lists, 8, INDIAN_STATES);

  dropdown(account, accountColumns.indexOf("state") + 1, stateList);
  dropdown(account, accountColumns.indexOf("account category") + 1, categoryList);
  dropdown(account, accountColumns.indexOf("Send payment reminder") + 1, reminderList);
  dropdown(account, accountColumns.indexOf("Disconnect on non pay") + 1, reminderList);
  dropdown(account, accountColumns.indexOf("bill cycle") + 1, cycleList);
  dropdown(account, accountColumns.indexOf("Tax on invoice(%)") + 1, taxList);
  dropdown(plans, planColumns.indexOf("Internet Plan name") + 1, planList);
  dropdown(plans, planColumns.indexOf("Internet Plan Frequency") + 1, cycleList);
  dropdown(charges, chargeColumns.indexOf("Charge name") + 1, chargeList);
  dropdown(discounts, discountColumns.indexOf("Discount name") + 1, discountList);

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
