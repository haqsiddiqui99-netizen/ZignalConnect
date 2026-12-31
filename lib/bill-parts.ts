import { MONEY, OPEN_MONEY } from "@/lib/balance";
import { many } from "@/lib/db";
import type { CustomerCharge, CustomerDiscount, CustomerExtraPlan } from "@/lib/queries";

function byCustomer<T extends { customer_id: number }>(rows: T[]) {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.customer_id);
    if (list) list.push(row);
    else map.set(row.customer_id, [row]);
  }
  return map;
}

/**
 * What is on the bills of many subscribers at once. One query per table, because a query per subscriber is slow on a big desk.
 * `scope` is an "IN (…)" that picks the customer ids, and `params` are its values.
 */
export function billParts(scope: string, params: (string | number)[]) {
  return {
    charges: byCustomer(many<CustomerCharge>(`SELECT * FROM customer_charges WHERE customer_id ${scope} ORDER BY id`, ...params)),
    discounts: byCustomer(many<CustomerDiscount>(`SELECT * FROM customer_discounts WHERE customer_id ${scope} ORDER BY id`, ...params)),
    extraPlans: byCustomer(
      many<CustomerExtraPlan>(
        `SELECT e.id, e.customer_id, e.plan_id, e.label, CASE WHEN e.label <> '' THEN e.label ELSE p.name END AS plan_name, p.price, e.bill_cycle, e.amount, e.tax_included, e.tax_percent, e.activated_on, e.renews_on, e.bill_day, e.bill_from, e.plan_parts
         FROM customer_extra_plans e JOIN plans p ON p.id = e.plan_id
         WHERE e.customer_id ${scope} ORDER BY e.id`,
        ...params,
      ),
    ),
    partPaid: new Map(
      many<{ id: number; n: number }>(
        `SELECT pay.customer_id AS id, SUM(${MONEY}) AS n
         FROM payments pay
         WHERE ${OPEN_MONEY} AND pay.customer_id ${scope}
         GROUP BY pay.customer_id`,
        ...params,
      ).map((row) => [row.id, row.n]),
    ),
  };
}
