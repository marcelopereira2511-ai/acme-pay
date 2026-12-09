"use client";

import { useEffect, useRef } from "react";
import { Button } from "../../../components/ui/Button";
import { CopyId } from "../../../components/ui/CopyId";
import { hostOf } from "../../../lib/webhook-endpoint-rules";
import styles from "./endpoints.module.css";

/** A signing secret that was made a moment ago. It is held in this page's memory and nowhere else. */
export type RevealedSecret = {
  readonly kind: "created" | "rotated";
  readonly endpointId: string;
  readonly secret: string;
  readonly version: number;
  /** The address it is for, when this page knows it. */
  readonly address?: string;
};

type Props = {
  revealed: RevealedSecret;
  onDismiss: () => void;
};

/**
 * Where the signing secret is shown, once. It is derived and never stored, so this answer is the
 * only place it can be read from: it takes the focus when it appears, can be copied, and goes when
 * the person says they have it (or when the page is left). Nothing about it is put in the address
 * bar, a cookie or the page's HTML: it only exists in this component's props.
 */
export function SecretNotice({ revealed, onDismiss }: Props) {
  const box = useRef<HTMLElement>(null);
  const where = revealed.address === undefined ? "the endpoint" : hostOf(revealed.address);

  // A new secret (a rotation after a creation) is a new notice: the focus goes to it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the secret is what makes it new.
  useEffect(() => {
    box.current?.focus();
  }, [revealed.secret]);

  return (
    <section
      ref={box}
      className={styles.notice}
      tabIndex={-1}
      aria-labelledby="secret-notice-title"
    >
      <h2 id="secret-notice-title" className={styles.noticeTitle}>
        Signing secret for {where} (version {revealed.version})
      </h2>
      <p className={styles.noticeText}>
        {revealed.kind === "rotated"
          ? "The previous secret has stopped working: deliveries are signed with this one from now on. "
          : ""}
        Copy it now and keep it where your server can read it. It is not stored here and will not be
        shown again; if you lose it, rotate it to make a new one.
      </p>
      <div className={styles.secret}>
        <CopyId value={revealed.secret} />
      </div>
      <Button type="button" variant="secondary" size="sm" onClick={onDismiss}>
        I have copied it
      </Button>
    </section>
  );
}
