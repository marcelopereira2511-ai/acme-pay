"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

type Announce = (message: string) => void;

// A message said twice in a row (an invitation sent, another sent) is the same text: a live region
// that did not change says nothing, so every other message ends in a no-break space.
const NO_BREAK_SPACE = "\u00a0";

const AnnounceContext = createContext<Announce>(() => undefined);

/**
 * A polite live region for what a change did. It lives outside the rows because the row that made
 * the change may not outlive it (a removed member's row is gone as soon as the page is refreshed, a
 * retried event's button too), and a message inside it would go with it.
 */
export function Announcer({ children }: { children: ReactNode }) {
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

/** Says something to people who use a screen reader, from anywhere under an Announcer. */
export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}
