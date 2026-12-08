"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

/** The element that takes the focus when the row that made a change is gone. */
export const TEAM_MEMBERS_ID = "team-members";

type Announce = (message: string) => void;

const AnnounceContext = createContext<Announce>(() => undefined);

/**
 * A polite live region for what a change of the team did. It lives outside the rows
 * because the row that made the change may not outlive it (a removed member's row is
 * gone as soon as the page is refreshed), and a message inside it would go with it.
 */
export function TeamStatus({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  return (
    <AnnounceContext.Provider value={setMessage}>
      {children}
      <p role="status" className="sr-only">
        {message}
      </p>
    </AnnounceContext.Provider>
  );
}

/** Says something to people who use a screen reader, from anywhere under TeamStatus. */
export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}
