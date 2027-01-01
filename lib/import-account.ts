import { billCycleFromImport, billCycleLabel, remindersFromImport } from "@/lib/bill-cycle";
import { run } from "@/lib/db";
import { LINE_NAME, LINE_NAME_RULE } from "@/lib/line-link";
import { accountCategoryFromImport, lineNameOwner, type Subscriber } from "@/lib/queries";
import { stateFrom } from "@/lib/tax";

/** What an Account row changes for someone already on the desk. */
export type AccountUpdate = {
  values: { name: string; mobile: string; address: string; city: string; state: string; pincode: string; area: string; line_name: string };
  /** In words, for the import report. */
  changed: string[];
  /** Columns that differ from the desk but are only changed on the subscriber's page. */
  kept: string[];
};

export const UNKNOWN_STATE = "Choose a state from the list, or leave it blank and the app finds it from the PIN code.";

const yesNo = (value: number) => (value ? "Yes" : "No");

/**
 * Compares an Account row with the desk. A blank cell changes nothing.
 * Billing and reminder settings are kept: an old file uploaded again must not undo them.
 */
export function accountUpdate(person: Subscriber, providerId: number, cells: Record<string, string>, showArea: boolean, date: (value: string) => string) {
  const errors: string[] = [];
  const changed: string[] = [];
  const kept: string[] = [];
  const text = (key: string) => (cells[key] ?? "").trim();
  const values = { name: person.name, mobile: person.mobile, address: person.address, city: person.city, state: person.state, pincode: person.pincode, area: person.area, line_name: person.line_name };
  const take = (key: keyof typeof values, label: string, value: string, valid: boolean, error: string) => {
    if (!value || value === values[key]) return;
    if (!valid) {
      errors.push(error);
      return;
    }
    changed.push(values[key] ? `${label} ${values[key]} to ${value}` : `${label} ${value} added`);
    values[key] = value;
  };
  const mobile = text("mobile").replace(/\s+/g, "");
  const pincode = text("pincode").replace(/\s+/g, "");
  const lineName = text("lineName");
  take("name", "Name", text("name"), text("name").length >= 2, "Name is too short.");
  take("mobile", "Mobile", mobile, /^[6-9]\d{9}$/.test(mobile), "Mobile must be a 10-digit number.");
  take("address", "Address", text("address"), text("address").length >= 4, "Address is too short.");
  take("city", "City", text("city"), text("city").length >= 2, "City is too short.");
  const state = stateFrom(text("state"));
  take("state", "State", state || text("state"), state !== "", UNKNOWN_STATE);
  take("pincode", "PIN code", pincode, /^\d{6}$/.test(pincode), "PIN code must be 6 digits.");
  if (showArea) take("area", "Area", text("area").slice(0, 80), true, "");
  const owner = lineName && lineName !== person.line_name ? lineNameOwner(providerId, lineName, person.id) : undefined;
  if (owner) errors.push(`PPPoE username ${lineName} is already on ${owner.name}.`);
  else take("line_name", "PPPoE username", lineName, LINE_NAME.test(lineName), LINE_NAME_RULE);

  const differs = (key: string, label: string, now: string, read: (value: string) => string) => {
    const value = text(key) && read(text(key));
    if (value && value !== "invalid" && value !== now) kept.push(label);
  };
  const flag = (value: string) => {
    const read = remindersFromImport(value);
    return read === "invalid" ? read : yesNo(read ? 1 : 0);
  };
  differs("accountCategory", "account category", person.account_category, accountCategoryFromImport);
  differs("reminders", "payment reminder", yesNo(person.reminders), flag);
  differs("disconnectUnpaid", "disconnect on non pay", yesNo(person.disconnect_unpaid), flag);
  differs("billCycle", "bill cycle", billCycleLabel(person.bill_cycle), (value) => {
    const cycle = billCycleFromImport(value);
    return cycle === "invalid" ? cycle : billCycleLabel(cycle);
  });
  differs("installation", "installation date", person.installation_date, date);
  differs("renewal", "renewal date", person.renew_date, date);
  differs("notes", "notes", person.notes.trim(), (value) => value);
  return { errors, update: { values, changed, kept } satisfies AccountUpdate };
}

export function saveAccountUpdate(person: Subscriber, { values }: AccountUpdate) {
  run("UPDATE users SET name = ? WHERE id = ?", values.name, person.user_id);
  run(
    "UPDATE customers SET mobile = ?, address = ?, city = ?, state = ?, pincode = ?, area = ?, line_name = ? WHERE id = ?",
    values.mobile,
    values.address,
    values.city,
    values.state,
    values.pincode,
    values.area,
    values.line_name,
    person.id,
  );
}
