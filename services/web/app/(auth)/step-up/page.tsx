import Link from "next/link";
import { requireSession } from "../../../lib/api/session";
import { usePreviewFixtures } from "../../../lib/env";
import { safeNextPath } from "../../../lib/redirect";
import { TWO_FACTOR_UNAVAILABLE } from "../../../lib/step-up-messages";
import { createClient } from "../../../lib/supabase/server";
import styles from "../login/login.module.css";
import { CodeForm, Enrolment } from "./step-up-forms";

export const metadata = { title: "Confirm it's you — Acme Pay" };

type SearchParams = Promise<{ next?: string | string[] }>;

/** What this person has to do on the screen. */
type Step =
  | { readonly kind: "preview" }
  | { readonly kind: "unavailable" }
  /** No authenticator app yet: add one. */
  | { readonly kind: "enrol" }
  /** An app is set up: enter its code. */
  | { readonly kind: "verify"; readonly factorId: string };

async function stepFor(): Promise<Step> {
  if (usePreviewFixtures) {
    return { kind: "preview" };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error !== null) {
    return { kind: "unavailable" };
  }
  const confirmed = data.all.find(
    (factor) => factor.factor_type === "totp" && factor.status === "verified",
  );
  return confirmed === undefined ? { kind: "enrol" } : { kind: "verify", factorId: confirmed.id };
}

function StepBody({ step, next }: { step: Step; next: string }) {
  switch (step.kind) {
    case "preview":
      return (
        <p className={styles.sub}>
          Two-factor authentication is not available in the preview build.
        </p>
      );
    case "unavailable":
      return <p className={styles.sub}>{TWO_FACTOR_UNAVAILABLE}</p>;
    case "enrol":
      return (
        <>
          <p className={styles.sub}>
            Refunds move money back to a customer, so they need a second step. Set up an
            authenticator app first; you will only do this once.
          </p>
          <Enrolment next={next} />
        </>
      );
    case "verify":
      return (
        <>
          <p className={styles.sub}>
            This action needs a code from your authenticator app, entered in the last few minutes.
          </p>
          <CodeForm factorId={step.factorId} next={next} autoFocus />
          <p className={styles.sub}>
            <Link href="/recover-authenticator">Lost your authenticator app?</Link>
          </p>
        </>
      );
  }
}

export default async function StepUpPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession();
  const next = safeNextPath((await searchParams).next);
  const step = await stepFor();

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Confirm it&apos;s you</h1>
        <StepBody step={step} next={next} />
        <p className={styles.sub}>
          <Link href={next}>Cancel</Link>
        </p>
      </div>
    </main>
  );
}
