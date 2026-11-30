"use client";

import Link from "next/link";
import { DropdownMenu } from "radix-ui";
import { useTransition } from "react";
import { selectMerchant, signOut } from "../../lib/actions";
import type { Membership } from "../../lib/api/client";
import { label } from "../../lib/format";
import { CheckIcon, LogOutIcon, UserIcon } from "../ui/icons";
import styles from "./AccountMenu.module.css";

type Props = {
  active: Membership;
  merchants: readonly Membership[];
};

export function AccountMenu({ active, merchants }: Props) {
  const [pending, startTransition] = useTransition();

  const handleSelect = (merchantId: string) => {
    if (merchantId !== active.merchant_id) {
      // Awaited inside the transition so `pending` holds and a rejection is not
      // lost; the action redirects on success.
      startTransition(async () => {
        await selectMerchant(merchantId);
      });
    }
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={styles.trigger} disabled={pending}>
        <span className={styles.avatar} aria-hidden="true">
          {active.merchant_name.slice(0, 1).toUpperCase()}
        </span>
        <span className={styles.meta}>
          <span className={styles.name}>{active.merchant_name}</span>
          <span className={styles.role}>{label(active.role)}</span>
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.menu} sideOffset={6} align="start">
          {merchants.length > 1 && (
            <>
              <DropdownMenu.Group>
                <DropdownMenu.Label className={styles.sectionLabel}>Merchant</DropdownMenu.Label>
                {merchants.map((merchant) => (
                  <DropdownMenu.Item
                    key={merchant.merchant_id}
                    className={styles.item}
                    onSelect={() => handleSelect(merchant.merchant_id)}
                  >
                    <span className={styles.itemCheck}>
                      {merchant.merchant_id === active.merchant_id && (
                        <CheckIcon width={14} height={14} />
                      )}
                    </span>
                    {merchant.merchant_name}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Group>
              <DropdownMenu.Separator className={styles.separator} />
            </>
          )}
          <DropdownMenu.Item asChild className={styles.item}>
            <Link href="/account">
              <span className={styles.itemCheck}>
                <UserIcon width={14} height={14} />
              </span>
              Account
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={styles.item}
            onSelect={() =>
              startTransition(async () => {
                await signOut();
              })
            }
          >
            <span className={styles.itemCheck}>
              <LogOutIcon width={14} height={14} />
            </span>
            Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
