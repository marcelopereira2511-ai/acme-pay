"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

/** The element that takes the focus when the row that made a change is gone. */
export const TEAM_MEMBERS_ID = "team-members";

type Announce = (message: string) => void;

// A message said twice in a row (an invitation sent, another sent) is the same text: a live region
// that did not change says nothing, so every other message ends in a no-break space.
const NO_BREAK_SPACE = "\u00a0";

const AnnounceContext = createContext<Announce>(() => undefined);

/**
 * A polite live region for what a change of the team did. It lives outside the rows
 * because the row that made the change may not outlive it (a removed member's row is
 * gone as soon as the page is refreshed), and a message inside it would go with it.
 */
export function TeamStatus({ children }: { children: ReactNode }) {
  const [said, setSaid] = useState({ text: "", count: 0 });
  const announce: Announce = (text) => setSaid((last) => ({ text, count: last.count + 1 }));
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <p role="status" className="sr-only">
        {said.text}
        {said.count % 2 === 0 ? "" : NO_BREAK_SPACE}
      </p>
    </AnnounceContext.Provider>
  );
}

/** Says something to people who use a screen reader, from anywhere under TeamStatus. */
export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}
