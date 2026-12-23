import { redirect } from "next/dist/client/components/redirect.js";
import { problemOnPage } from "../lib/form-problem.ts";

// Uses the real Next.js redirect, so an upgrade that changes its format fails the test.
function result(path, here) {
  try {
    redirect(path);
  } catch (error) {
    return problemOnPage(error, here);
  }
}

const text = "Enter 50%; tax & amount, like ₹1,000.";
console.log(
  JSON.stringify({
    text,
    samePage: result(`/provider/plans?${new URLSearchParams({ tab: "charge", error: text })}`, "/provider/plans"),
    saved: result("/provider/plans?notice=Saved.", "/provider/plans"),
    otherPage: result("/provider/subscriber?error=Not+found.", "/provider/subscriber/9"),
    signIn: result("/subscriber", "/"),
    crash: problemOnPage(new Error("disk full"), "/provider/plans"),
  }),
);
