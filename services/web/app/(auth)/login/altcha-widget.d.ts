// Types for the ALTCHA web component and its global, which ship no declarations
// for React's JSX or for globalThis.
import type { DetailedHTMLProps, HTMLAttributes } from "react";

export interface AltchaWidgetElement extends HTMLElement {
  reset(state?: string, error?: string): void;
  verify(): Promise<unknown>;
  getState(): string;
}

declare module "react" {
  // biome-ignore lint/style/noNamespace: this is how React's JSX types are extended.
  namespace JSX {
    interface IntrinsicElements {
      "altcha-widget": DetailedHTMLProps<
        HTMLAttributes<AltchaWidgetElement>,
        AltchaWidgetElement
      > & {
        challenge?: string;
        name?: string;
        auto?: "off" | "onfocus" | "onload" | "onsubmit";
        type?: "native" | "checkbox" | "switch";
        configuration?: string;
      };
    }
  }
}

declare global {
  // biome-ignore lint/style/noVar: a global declared by the widget's script, not by us.
  var $altcha: {
    algorithms: Map<string, () => Worker>;
  };
}
