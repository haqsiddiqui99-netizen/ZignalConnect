import { saveBrand } from "@/lib/actions";
import { KeepForm } from "@/components/keep-form";
import { DeskPlanCards } from "@/components/desk-plan-cards";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { OVERAGE_RATE, allows, isBillTerm, limitLabel, planFamily, planForBook } from "@/lib/entitlements";
import { formatDate, formatInr } from "@/lib/format";
import { IspPincodeFields } from "@/components/service-address";
import { getUsage } from "@/lib/queries";
import { RENEW_DAYS, carriedOverflow, carriedStaffOverflow, deskTerm, lateDeskFee, syncDeskOverflow } from "@/lib/desk-billing";

export const metadata = { title: "Upgrade" };

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const session = await requireRole("admin");
  const query = await searchParams;
  syncDeskOverflow(session.providerId);
  const usage = getUsage(session.providerId);
  const unbilled = carriedOverflow(session.providerId);
  const unbilledStaff = carriedStaffOverflow(session.providerId);
  const provider = usage.provider;
  const paid = provider ? deskTerm(provider) : null;
  const late = lateDeskFee(session.providerId);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Upgrade</h1>
          <p>
            {session.brandName} is on {planFamily(usage.plan) === "premium" ? "Premium" : usage.catalog.label}.{" "}
            {usage.customers} customers, {usage.staff} staff.
            {usage.subscriberBase > 0 ? ` Registered book: ${usage.subscriberBase}.` : ""}
            {usage.trial.active ? ` Trial runs until ${formatDate(usage.trial.ends)} (${usage.trial.daysLeft} days left).` : ""}
            {usage.trial.ended ? ` Trial ended on ${formatDate(usage.trial.ends)}.` : ""}
            {paid?.paidUntil ? ` Paid until ${formatDate(paid.paidUntil)}.` : ""}
            {late ? ` The desk fee was due ${formatDate(late)}.` : ""}
            {usage.overage > 0
              ? ` ${usage.overage} subscribers ${usage.feeCustomers > usage.customers ? "were" : "are"} over the ${limitLabel(usage.customerCap)} cap${usage.feeCustomers > usage.customers ? `, counting the most this month (${usage.feeCustomers})` : ""} (${formatInr(usage.overageDue)} at ₹${OVERAGE_RATE} each).`
              : ""}
            {usage.staffOverage > 0
              ? ` ${usage.staffOverage} staff ${usage.staffOverage === 1 ? "login is" : "logins are"} over the ${limitLabel(usage.staffCap)} included (${formatInr(usage.staffOverageDue)} at ₹10 each per month).`
              : ""}
            {unbilled > 0
              ? ` ${formatInr(unbilled)} of subscriber overflow was added after this month's invoice was paid. Next month's bill adds that amount, and another ₹${OVERAGE_RATE} for each overflow subscriber still on the book.`
              : ""}
            {unbilledStaff > 0
              ? ` ${formatInr(unbilledStaff)} of staff overflow was added after this month's invoice was paid.`
              : ""}
          </p>
        </div>
      </header>
      <Banner error={query.error} notice={query.notice} />
      {usage.customers > usage.overflowCap ? (
        <p className="fine">
          {usage.catalog.label} holds {limitLabel(usage.customerCap)} subscribers and will not cover this book of {usage.customers}. Upgrade to {planForBook(usage.customers)}.
          {usage.trial.active
            ? ` The trial keeps every subscriber until ${formatDate(usage.trial.ends)}.`
            : " Adding subscribers stays paused until this desk is on a plan that covers the book."}
        </p>
      ) : null}
      <p className="fine">
        Upgrade opens a payment page for that plan. During a trial, Pay on the current plan opens the same page, so the desk can be paid before the trial ends. The desk fee follows the term you pick, and GST is added on top of that fee. The ₹{OVERAGE_RATE} subscriber overflow, extra staff at ₹10
        each, and extra messages at ₹0.50 stay monthly. The overflow is for the most subscribers the desk had in the month. You can renew in the last {RENEW_DAYS} days of a paid term, and the next one starts when it ends. Moving to a different plan starts it today, and the unused days of the old plan become extra days on the new one.
      </p>
      <DeskPlanCards
        currentPlan={usage.plan}
        currentTerm={usage.provider?.billing_term && isBillTerm(usage.provider.billing_term) ? usage.provider.billing_term : "monthly"}
        customers={usage.customers}
        subscriberBase={usage.subscriberBase}
        isOwner={session.isOwner}
        onTrial={usage.trial.active}
        daysLeft={usage.trial.daysLeft}
        payable={Boolean(paid?.renewable)}
        paid={Boolean(paid?.paidUntil)}
      />
      <article className="card">
        <h2>ISP details</h2>
        <p className="fine">
          Subscribers see this name on their portal. The GSTIN, address, and logo go on the receipts they download.
        </p>
        {session.isOwner ? (
          <KeepForm action={saveBrand} className="stack">
            <div className="isp-line four">
              <label className="field">
                <span>ISP name</span>
                <input name="isp_name" required defaultValue={provider?.name ?? ""} />
              </label>
              <label className="field">
                <span>Logo letter</span>
                <input
                  name="logo_letter"
                  maxLength={2}
                  defaultValue={provider?.logo_letter ?? ""}
                  placeholder="HF"
                  disabled={!allows(session.productPlan, "logo")}
                />
              </label>
              <label className="field">
                <span>Support mobile</span>
                <input name="support_phone" defaultValue={provider?.support_phone ?? ""} />
              </label>
              <label className="field">
                <span>GSTIN</span>
                <input name="gstin" defaultValue={provider?.gstin ?? ""} placeholder="22AAAAA0000A1Z5" />
                <small className="fine">Leave it blank if you are not registered for GST. Subscriber bills and receipts then show no GST.</small>
              </label>
            </div>
            <IspPincodeFields
              address={provider?.address ?? ""}
              pincode={provider?.pincode ?? ""}
              city={provider?.city ?? ""}
              state={provider?.state ?? ""}
              country={provider?.country || "India"}
            />
            {allows(session.productPlan, "logo") ? null : (
              <p className="fine">This desk plan does not include a logo mark.</p>
            )}
            <SubmitButton className="btn small">Save ISP details</SubmitButton>
          </KeepForm>
        ) : (
          <div className="stack">
            <div className="isp-line four">
              <label className="field">
                <span>ISP name</span>
                <input defaultValue={provider?.name ?? ""} disabled readOnly />
              </label>
              <label className="field">
                <span>Logo letter</span>
                <input defaultValue={provider?.logo_letter ?? ""} disabled readOnly />
              </label>
              <label className="field">
                <span>Support mobile</span>
                <input defaultValue={provider?.support_phone ?? ""} disabled readOnly />
              </label>
              <label className="field">
                <span>GSTIN</span>
                <input defaultValue={provider?.gstin ?? ""} disabled readOnly />
              </label>
            </div>
            <div className="row-2">
              <label className="field">
                <span>Address</span>
                <input defaultValue={provider?.address ?? ""} disabled readOnly />
              </label>
              <label className="field">
                <span>PIN code</span>
                <input defaultValue={provider?.pincode ?? ""} disabled readOnly />
              </label>
            </div>
            <div className="isp-line three">
              <label className="field">
                <span>City</span>
                <input defaultValue={provider?.city ?? ""} disabled readOnly />
              </label>
              <label className="field">
                <span>State</span>
                <input defaultValue={provider?.state ?? ""} disabled readOnly />
              </label>
              <label className="field">
                <span>Country</span>
                <input defaultValue={provider?.country || "India"} disabled readOnly />
              </label>
            </div>
            <p className="fine">Only the owner can update the ISP name and support mobile.</p>
          </div>
        )}
      </article>
    </>
  );
}
