"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import { ADD_ENDPOINT_INPUT_ID } from "./endpoints-status";
import { type RevealedSecret, SecretNotice } from "./secret-notice";

type Reveal = (secret: RevealedSecret) => void;

const RevealContext = createContext<Reveal>(() => undefined);

/**
 * The one place that holds a secret that was just made: in state, in this component's memory,
 * until the person says they have it or leaves the page. It is a provider so that the list stays a
 * server component, and a row, or the form, can still hand it a secret.
 */
export function SecretHolder({ children }: { children: ReactNode }) {
  const [revealed, setRevealed] = useState<RevealedSecret | undefined>(undefined);
  return (
    <RevealContext.Provider value={setRevealed}>
      {revealed !== undefined && (
        <SecretNotice
          revealed={revealed}
          onDismiss={() => {
            setRevealed(undefined);
            // The notice had the focus and is going: the field for a new address takes it.
            document.getElementById(ADD_ENDPOINT_INPUT_ID)?.focus();
          }}
        />
      )}
      {children}
    </RevealContext.Provider>
  );
}

/** Hands a secret that was just made to the page, to be shown once. */
export function useRevealSecret(): Reveal {
  return useContext(RevealContext);
}
