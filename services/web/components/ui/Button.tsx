import { clsx } from "clsx";
import { Slot } from "radix-ui";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./Button.module.css";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  /** Render as the single child element (e.g. a Next <Link>) instead of a button. */
  asChild?: boolean;
  children: ReactNode;
};

export function Button({
  variant = "secondary",
  size = "md",
  asChild = false,
  className,
  children,
  ...props
}: Props) {
  const Component = asChild ? Slot.Root : "button";
  return (
    <Component
      className={clsx(styles.button, styles[variant], styles[size], className)}
      {...(asChild ? {} : { type: props.type ?? "button" })}
      {...props}
    >
      {children}
    </Component>
  );
}
