"use client";

import { setNonce } from "get-nonce";
import { useEffect } from "react";

/**
 * Gives the page's nonce to the libraries that add a <style> element while the
 * page runs. Radix's dialog is one: it locks the page's scroll with a style
 * element it creates when the dialog opens, which the policy would block
 * without the nonce. Renders nothing.
 *
 * The nonce is read once from the document itself, from a script the server
 * rendered with it, so it is always the one in the policy this document was
 * loaded under. Taking it from a prop would go wrong: a refresh of the page's
 * data (after a refund, say) is a new request with a new nonce, while the
 * document keeps the policy it was loaded with.
 */
export function StyleNonce() {
  useEffect(() => {
    // The nonce attribute is hidden from getAttribute once the page is parsed;
    // the nonce property is not.
    const nonce = document.querySelector<HTMLElement>("script[nonce]")?.nonce;
    if (nonce) {
      setNonce(nonce);
    }
  }, []);
  return null;
}
