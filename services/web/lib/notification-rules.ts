import { z } from "zod";

/** What a notification says, in words written here, and where it leads, if anywhere. */
export interface NotificationText {
  readonly text: string;
  readonly href?: string;
}

const uuid = z.uuid();

/**
 * Words a notification. The API stores a kind and the id of what it is about, never a sentence, so
 * every word on the page is written here and nothing a person or a provider wrote can reach it. A
 * kind this page does not know is said plainly and leads nowhere, and a link is only made from an
 * id that is an id, so what was stored cannot make a link to anywhere else.
 */
export function describeNotification(kind: string, ref: string): NotificationText {
  if (kind === "review.opened") {
    return {
      text: "A payment that failed here was paid at the provider. Check it in the review queue.",
      href: "/reviews",
    };
  }
  if (kind === "webhook.failed") {
    return {
      text: "Events from the payment provider failed and were set aside. A person has to look at them.",
      href: "/inbox",
    };
  }
  if (kind === "delivery.failed") {
    const endpoint = uuid.safeParse(ref);
    return endpoint.success
      ? {
          text: "Deliveries to one of your webhook endpoints failed and were set aside.",
          href: `/endpoints/${endpoint.data}`,
        }
      : { text: "Deliveries to one of your webhook endpoints failed and were set aside." };
  }
  return { text: "Something happened that this page does not describe yet." };
}

const BADGE_MAX = 99;

/** The count on the navigation: nothing for none, and "99+" past ninety-nine (the API counts to a hundred). */
export function unreadBadge(count: number): string | undefined {
  if (!Number.isInteger(count) || count <= 0) {
    return undefined;
  }
  return count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);
}
