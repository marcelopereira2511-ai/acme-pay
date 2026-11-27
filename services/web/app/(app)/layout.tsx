import type { ReactNode } from "react";
import { AppShell } from "../../components/shell/AppShell";
import { requireActive } from "../../lib/api/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { merchant, merchants } = await requireActive();
  return (
    <AppShell active={merchant} merchants={merchants}>
      {children}
    </AppShell>
  );
}
