"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import type { Role } from "../../lib/api/types";
import { canSeeAudit } from "../../lib/audit";
import { canSeeBalance, canSeeDisputes } from "../../lib/balance-rules";
import { unreadBadge } from "../../lib/notification-rules";
import { canSeeReviews } from "../../lib/review-rules";
import { canReadTeam } from "../../lib/team-rules";
import { canManageEndpoints } from "../../lib/webhook-endpoint-rules";
import {
  BellIcon,
  CardIcon,
  ChartIcon,
  ChatIcon,
  FlagIcon,
  InboxIcon,
  PlugIcon,
  ScaleIcon,
  ShieldIcon,
  TableIcon,
  UsersIcon,
  WalletIcon,
} from "../ui/icons";
import styles from "./Nav.module.css";

interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: ReactNode;
  /** Offered only to the roles the API lets read it; every role when absent. */
  readonly visibleTo?: (role: Role) => boolean;
  /** Carries the count of what is unread. */
  readonly badge?: boolean;
}

const ITEMS: readonly NavItem[] = [
  { href: "/payments", label: "Payments", icon: <CardIcon /> },
  { href: "/balance", label: "Balance", icon: <WalletIcon />, visibleTo: canSeeBalance },
  { href: "/disputes", label: "Disputes", icon: <ScaleIcon />, visibleTo: canSeeDisputes },
  { href: "/notifications", label: "Notifications", icon: <BellIcon />, badge: true },
  { href: "/inbox", label: "Webhooks", icon: <InboxIcon /> },
  { href: "/endpoints", label: "Endpoints", icon: <PlugIcon />, visibleTo: canManageEndpoints },
  { href: "/reviews", label: "Review queue", icon: <FlagIcon />, visibleTo: canSeeReviews },
  { href: "/support", label: "Support assistant", icon: <ChatIcon /> },
  { href: "/reports", label: "Ask the data", icon: <TableIcon /> },
  { href: "/evals", label: "Agent evals", icon: <ChartIcon /> },
  { href: "/team", label: "Team", icon: <UsersIcon />, visibleTo: canReadTeam },
  { href: "/audit", label: "Audit log", icon: <ShieldIcon />, visibleTo: canSeeAudit },
];

export function Nav({ role, unread = 0 }: { role: Role; unread?: number }) {
  const badge = unreadBadge(unread);
  const pathname = usePathname();
  const items = ITEMS.filter((item) => item.visibleTo?.(role) ?? true);
  return (
    <nav className={styles.nav} aria-label="Main">
      {items.map((item) => {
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
            {item.badge === true && badge !== undefined && (
              <span className={styles.badge}>
                {badge}
                <span className="sr-only"> unread</span>
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
