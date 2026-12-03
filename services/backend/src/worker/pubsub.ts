import type { EventPublisher, OutboxEvent } from "./outbox.ts";

const HTTP_CONFLICT = 409;
const HTTP_NOT_FOUND = 404;

/** Google Cloud's Pub/Sub address. */
export const PUBSUB_CLOUD_URL = "https://pubsub.googleapis.com";

export interface PubSubOptions {
  /** The emulator's address (http://pubsub:8085) or PUBSUB_CLOUD_URL. */
  readonly baseUrl: string;
  readonly projectId: string;
  readonly topic: string;
  readonly timeoutMs: number;
  /**
   * Google Cloud only: where an access token comes from. Its presence also
   * means the topic exists already (Terraform creates it, and the worker may
   * only publish to it), so the topic is never created.
   */
  readonly accessToken?: () => Promise<string>;
  /** Replaces the network in tests. */
  readonly fetch?: typeof fetch;
}

/**
 * Publishes events to a Pub/Sub topic over its REST API: the emulator on the
 * laptop, which asks for no credentials and starts empty, or Google Cloud,
 * with the service account's own access token.
 */
export function createPubSubPublisher(options: PubSubOptions): EventPublisher {
  const send = options.fetch ?? fetch;
  const topicUrl = `${options.baseUrl.replace(/\/+$/, "")}/v1/projects/${encodeURIComponent(
    options.projectId,
  )}/topics/${encodeURIComponent(options.topic)}`;
  const isCloud = options.accessToken !== undefined;
  let topicReady: Promise<void> | undefined;

  async function request(url: string, method: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.accessToken !== undefined) {
      headers.authorization = `Bearer ${await options.accessToken()}`;
    }
    return send(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  }

  /** The emulator starts empty, so the topic is created on first use. */
  async function ensureTopic(): Promise<void> {
    if (isCloud) {
      return;
    }
    const response = await request(topicUrl, "PUT", {});
    if (!response.ok && response.status !== HTTP_CONFLICT) {
      throw new Error(`creating the topic answered ${response.status}`);
    }
  }

  return {
    async publish(event: OutboxEvent): Promise<void> {
      topicReady ??= ensureTopic();
      try {
        await topicReady;
      } catch (error) {
        // Try to create it again on the next publish.
        topicReady = undefined;
        throw error;
      }

      const message = {
        id: event.id,
        type: event.type,
        merchant_id: event.merchantId,
        aggregate_type: event.aggregateType,
        aggregate_id: event.aggregateId,
        created_at: event.createdAt.toISOString(),
        data: event.payload,
      };
      const response = await request(`${topicUrl}:publish`, "POST", {
        messages: [
          {
            data: Buffer.from(JSON.stringify(message)).toString("base64"),
            // Lets a consumer drop a repeated message and filter by type
            // without decoding the body.
            attributes: { event_id: event.id, event_type: event.type },
          },
        ],
      });
      if (!response.ok) {
        // A 404 means the topic is gone (the emulator was restarted and lost
        // it): forget the cached "it exists" so the next publish recreates it,
        // instead of answering 404 until the worker itself restarts.
        if (response.status === HTTP_NOT_FOUND) {
          topicReady = undefined;
        }
        throw new Error(`publishing answered ${response.status}`);
      }
    },
  };
}
