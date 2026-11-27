"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CardIcon, ChartIcon, InboxIcon, UsersIcon } from "../ui/icons";
import styles from "./Nav.module.css";

interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: ReactNode;
}

const ITEMS: readonly NavItem[] = [
  { href: "/payments", label: "Payments", icon: <CardIcon /> },
  { href: "/inbox", label: "Webhooks", icon: <InboxIcon /> },
  { href: "/evals", label: "Agent evals", icon: <ChartIcon /> },
  { href: "/team", label: "Team", icon: <UsersIcon /> },
];

export function Nav() {
  const pathname = usePathname();
  return (
    <nav className={styles.nav} aria-label="Main">
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={styles.item}
            data-active={active || undefined}
            aria-current={active ? "page" : undefined}
          >
            <span className={styles.icon}>{item.icon}</span>
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
