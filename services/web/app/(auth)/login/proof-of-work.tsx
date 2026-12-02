"use client";

import { createElement, useCallback, useEffect, useState } from "react";
import "altcha/altcha.css";
import styles from "./login.module.css";

const CHALLENGE_URL = "/altcha/challenge";
const ALGORITHM = "PBKDF2/SHA-256";
// Without the footer and logo, which would be a link off this site on the sign-in page.
const WIDGET_OPTIONS = JSON.stringify({ hideFooter: true, hideLogo: true });

// The widget registers this global when its script runs; it ships no declaration for it.
type AltchaGlobal = { algorithms: Map<string, () => Worker> };

type Props = {
  /** Tells the form whether a solved challenge is waiting to be sent. */
  onVerifiedChange: (verified: boolean) => void;
};

/**
 * Solves the sign-in challenge in the background while the person types, and puts
 * the answer in a hidden field of the form. A challenge is good for one attempt, so
 * the form mounts this again, under a new key, after every attempt. Nothing here is
 * a secret: the server decides whether the answer counts.
 */
export function ProofOfWork({ onVerifiedChange }: Props) {
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  // Load the widget, and give it its worker before the element exists, so it never
  // starts looking for an algorithm that is not registered yet.
  useEffect(() => {
    let cancelled = false;
    import("altcha/external")
      .then(() => {
        const altcha = (globalThis as unknown as { $altcha: AltchaGlobal }).$altcha;
        altcha.algorithms.set(
          ALGORITHM,
          () => new Worker(new URL("./pbkdf2-worker.ts", import.meta.url)),
        );
        if (!cancelled) {
          setStatus("ready");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus("failed");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Tell the form when the widget says it is verified, and when it says anything else.
  const listen = useCallback(
    (element: HTMLElement | null) => {
      if (element === null) {
        return undefined;
      }
      const onState = (event: Event) => {
        const state = (event as CustomEvent<{ state?: string }>).detail?.state;
        onVerifiedChange(state === "verified");
      };
      element.addEventListener("statechange", onState);
      return () => element.removeEventListener("statechange", onState);
    },
    [onVerifiedChange],
  );

  if (status === "failed") {
    return (
      <p className={styles.error} role="alert">
        The security check could not load, so you cannot sign in from this browser right now.
      </p>
    );
  }
  if (status === "loading") {
    return (
      <>
        <p className={styles.hint}>Loading the security check…</p>
        <noscript>
          <p className={styles.error}>Signing in needs JavaScript, for a short security check.</p>
        </noscript>
      </>
    );
  }
  // Made with createElement because the custom element has no JSX declaration, and
  // declaring one would mean extending React's own types for a single tag.
  return createElement("altcha-widget", {
    ref: listen,
    challenge: CHALLENGE_URL,
    name: "altcha",
    auto: "onload",
    type: "checkbox",
    configuration: WIDGET_OPTIONS,
  });
}
