import { logout } from "@/lib/actions";
import { clearSession, requireRole } from "@/lib/auth";
import { settleDesk } from "@/lib/desk-close";
import { BILL_TERMS, CATALOG, isBillTerm, termQuote, type BillTerm } from "@/lib/entitlements";
import { formatDate, formatInr } from "@/lib/format";
import { redirect } from "next/navigation";
import { getPlatformProfile, getProvider, listChargeCatalogue, listDiscountCatalogue, listPlans } from "@/lib/queries";
import { gstAdded } from "@/lib/tax";
import { AdminNav } from "@/components/admin-nav";
import { BrandMark } from "@/components/brand-mark";
import { DeskChat } from "@/components/desk-chat";
import { DeskWelcome } from "@/components/desk-welcome";
import { SubmitButton } from "@/components/submit-button";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireRole("admin");
  const quit = settleDesk(session.providerId);
  if (quit.phase === "closed") {
    await clearSession();
    redirect(`/?error=${encodeURIComponent(`This desk closed on ${formatDate(quit.closedAt)}. Sign-in has stopped.`)}`);
  }
  const provider = getProvider(session.providerId);
  const plans = listPlans(session.providerId);
  const charges = listChargeCatalogue(session.providerId);
  const discounts = listDiscountCatalogue(session.providerId);
  const chosen = CATALOG[session.productPlan];
  const term: BillTerm = provider && isBillTerm(provider.billing_term) ? provider.billing_term : "monthly";
  const termLabel = BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
  const planFee = termQuote(chosen.price, term).due;
  const added = getPlatformProfile().gstin ? gstAdded(planFee) : null;
  const fee = added ? `${formatInr(planFee)} + GST ${formatInr(added.tax)}` : formatInr(planFee);
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <BrandMark />
          <div>
            <strong>Zignal Connect</strong>
            <span>{session.brandName}</span>
          </div>
        </div>
        <AdminNav />
        <form action={logout} className="side-foot">
          <div>
            <strong>{session.name}</strong>
            <div className="fine">{chosen.label} desk</div>
          </div>
          <SubmitButton className="btn small" pendingLabel="Signing out…">
            Sign out
          </SubmitButton>
        </form>
      </aside>
      <div className="app-main">
        {quit.phase === "waiting" || quit.phase === "scheduled" ? (
          <p className="quit-banner">
            {quit.phase === "waiting"
              ? `This desk was set to close on ${formatDate(quit.quitOn)}. That day has arrived, so it can no longer be re-opened. It stays open until ${quit.open.length} payment${quit.open.length === 1 ? "" : "s"} ${quit.open.length === 1 ? "is" : "are"} closed.`
              : `This desk is set to close on ${formatDate(quit.quitOn)}. You can re-open it before that day.`}{" "}
            {session.isOwner ? <a href="/provider/settings">Review it in Settings.</a> : "Only the owner can re-open it."}
          </p>
        ) : null}
        {children}
      </div>
      {session.isOwner ? (
        <DeskWelcome
          providerId={session.providerId}
          ownerName={session.name}
          ispName={session.brandName}
          email={session.email}
          plan={`${chosen.label} · ${termLabel}`}
          trialEnds={provider?.trial_ends ? formatDate(provider.trial_ends) : "—"}
          fee={fee}
          planCount={plans.length}
          trialDays={chosen.trialDays}
        />
      ) : null}
      <DeskChat
        plans={plans.length}
        planNames={plans.map((plan) => plan.name).join(", ")}
        charges={charges.length}
        chargeNames={charges.map((charge) => charge.name).join(", ")}
        discounts={discounts.length}
        discountNames={discounts.map((discount) => discount.name).join(", ")}
        planLabel={chosen.label}
        planPrice={chosen.price}
        planCustomers={chosen.customers}
        planStaff={chosen.staff}
        planReminders={chosen.reminders}
      />
    </div>
  );
}
