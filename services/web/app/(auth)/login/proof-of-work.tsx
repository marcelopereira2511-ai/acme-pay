"use client";

import { useEffect, useRef, useState } from "react";
import "altcha/altcha.css";
import type { AltchaWidgetElement } from "./altcha-widget";
import styles from "./login.module.css";

const CHALLENGE_URL = "/altcha/challenge";
const ALGORITHM = "PBKDF2/SHA-256";
// Without the footer and logo, which would be a link off this site on the sign-in page.
const WIDGET_OPTIONS = JSON.stringify({ hideFooter: true, hideLogo: true });

type Props = {
  /** Tells the form whether a solved challenge is waiting to be sent. */
  onVerifiedChange: (verified: boolean) => void;
  /** When this changes the solved challenge has been spent, so solve a new one. */
  resetKey: unknown;
};

/**
 * Solves the sign-in challenge in the background while the person types, and puts
 * the answer in a hidden field of the form. The challenge is single-use, so after
 * every attempt the form asks for a new one. Nothing here is a secret: the server
 * decides whether the answer counts.
 */
export function ProofOfWork({ onVerifiedChange, resetKey }: Props) {
  const widget = useRef<AltchaWidgetElement | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  // Load the widget once, and give it its worker before the element exists, so it
  // never starts looking for an algorithm that is not registered yet.
  useEffect(() => {
    let cancelled = false;
    import("altcha/external")
      .then(() => {
        globalThis.$altcha.algorithms.set(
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

  useEffect(() => {
    const element = widget.current;
    if (element === null) {
      return;
    }
    const onState = (event: Event) => {
      const state = (event as CustomEvent<{ state?: string }>).detail?.state;
      onVerifiedChange(state === "verified");
    };
    element.addEventListener("statechange", onState);
    return () => element.removeEventListener("statechange", onState);
  }, [onVerifiedChange, status]);

  // After an attempt the payload in the form has been used. Start on a new one.
  const firstRender = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the trigger, not something read.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    onVerifiedChange(false);
    const element = widget.current;
    if (element !== null) {
      element.reset();
      void element.verify();
    }
  }, [resetKey, onVerifiedChange]);

  if (status === "failed") {
    return (
      <p className={styles.error} role="alert">
        The security check could not load, so you cannot sign in from this browser right now.
      </p>
    );
  }
  if (status === "loading") {
    return <p className={styles.hint}>Loading the security check…</p>;
  }
  return (
    <altcha-widget
      ref={widget}
      challenge={CHALLENGE_URL}
      name="altcha"
      auto="onload"
      type="checkbox"
      configuration={WIDGET_OPTIONS}
    />
  );
}
