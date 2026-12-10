import type { ReactNode } from "react";
import { AppShell } from "../../components/shell/AppShell";
import { getUnreadCount } from "../../lib/api/client";
import { requireActive } from "../../lib/api/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { merchant, merchants } = await requireActive();
  // The count is a courtesy on the navigation: if it cannot be read, no page should fail for it.
  const unread = await getUnreadCount(merchant.merchant_id).catch(() => 0);
  return (
    <AppShell active={merchant} merchants={merchants} unread={unread}>
      {children}
    </AppShell>
  );
}
