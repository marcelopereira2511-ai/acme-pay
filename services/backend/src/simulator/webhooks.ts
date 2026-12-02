import { randomBytes } from "node:crypto";
import { signWebhook } from "../payments/stripe-webhooks.ts";

const ID_BYTES = 12;
const DELIVERY_TIMEOUT_MS = 5000;
const MS_PER_SECOND = 1000;
// Oldest held events are dropped beyond this; the simulator is not a datastore.
const MAX_HELD = 1000;

/** Where the simulator sends notifications, and the secret it signs them with. */
export interface WebhookTarget {
  readonly url: string;
  readonly secret: string;
}

/**
 * How notifications leave the simulator. The real provider promises none of
 * the things a receiver would like to assume: it may deliver an event more
 * than once, late, and out of order. These settings produce each on demand.
 */
export interface DeliverySettings {
  /** `held` keeps events back until they are flushed; `dropped` loses them. */
  readonly mode: "immediate" | "held" | "dropped";
  /** Extra deliveries of every event, on top of the first. */
  readonly duplicates: number;
  /** In `immediate` mode, how long to wait before sending. */
  readonly delayMs: number;
}

export interface Delivery {
  readonly event_id: string;
  readonly event_type: string;
  /** The receiver's answer, or 0 when it could not be reached. */
  readonly status: number;
}

interface SimulatedEvent {
  readonly id: string;
  readonly type: string;
  readonly body: string;
}

export interface WebhookEmitter {
  /** Makes an event about `object` as it is right now, and sends or holds it. */
  emit(type: string, object: unknown): Promise<void>;
  configure(settings: DeliverySettings): void;
  /** Sends the held events, in the order they were made or the reverse. */
  flush(order: "sent" | "reversed"): Promise<Delivery[]>;
  heldCount(): number;
}

const DEFAULT_SETTINGS: DeliverySettings = { mode: "immediate", duplicates: 0, delayMs: 0 };

/**
 * Sends events in Stripe's envelope, signed the way Stripe signs them. With
 * no target configured it does nothing, which is how the provider behaves
 * when no webhook endpoint is registered.
 */
export function createWebhookEmitter(
  target: WebhookTarget | undefined,
  send: typeof fetch = fetch,
): WebhookEmitter {
  let settings = DEFAULT_SETTINGS;
  let held: SimulatedEvent[] = [];

  async function deliverOnce(event: SimulatedEvent, webhook: WebhookTarget): Promise<Delivery> {
    try {
      const response = await send(webhook.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Signed at the moment of sending, as a real redelivery is.
          "stripe-signature": signWebhook(event.body, webhook.secret),
        },
        body: event.body,
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      return { event_id: event.id, event_type: event.type, status: response.status };
    } catch {
      return { event_id: event.id, event_type: event.type, status: 0 };
    }
  }

  async function deliver(event: SimulatedEvent): Promise<Delivery[]> {
    if (target === undefined) {
      return [];
    }
    const deliveries: Delivery[] = [];
    for (let copy = 0; copy <= settings.duplicates; copy += 1) {
      deliveries.push(await deliverOnce(event, target));
    }
    return deliveries;
  }

  return {
    async emit(type: string, object: unknown): Promise<void> {
      const id = `evt_${randomBytes(ID_BYTES).toString("hex")}`;
      const event: SimulatedEvent = {
        id,
        type,
        // Serialised now: the event is a snapshot of this moment, and stays
        // one however late it is delivered.
        body: JSON.stringify({
          id,
          object: "event",
          api_version: "simulator",
          created: Math.floor(Date.now() / MS_PER_SECOND),
          livemode: false,
          pending_webhooks: 1,
          request: null,
          type,
          data: { object },
        }),
      };
      if (settings.mode === "dropped") {
        // A notification the provider never manages to send: reconciliation's case.
        return;
      }
      if (settings.mode === "held") {
        held = [...held, event].slice(-MAX_HELD);
        return;
      }
      if (settings.delayMs > 0) {
        setTimeout(() => void deliver(event), settings.delayMs).unref();
        return;
      }
      await deliver(event);
    },

    configure(next: DeliverySettings): void {
      settings = next;
    },

    async flush(order: "sent" | "reversed"): Promise<Delivery[]> {
      const queue = order === "reversed" ? [...held].reverse() : held;
      held = [];
      const deliveries: Delivery[] = [];
      for (const event of queue) {
        deliveries.push(...(await deliver(event)));
      }
      return deliveries;
    },

    heldCount: () => held.length,
  };
}
