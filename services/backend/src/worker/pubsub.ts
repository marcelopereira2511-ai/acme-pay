import type { EventPublisher, OutboxEvent } from "./outbox.ts";

const HTTP_CONFLICT = 409;
const HTTP_NOT_FOUND = 404;

export interface PubSubOptions {
  /** Address of the Pub/Sub emulator, for example http://pubsub:8085 */
  readonly baseUrl: string;
  readonly projectId: string;
  readonly topic: string;
  readonly timeoutMs: number;
  /** Replaces the network in tests. */
  readonly fetch?: typeof fetch;
}

/**
 * Publishes events to a Pub/Sub topic over its REST API.
 *
 * This talks to the Pub/Sub emulator, which asks for no credentials. Against
 * Google Cloud the same requests need an access token; that is added with the
 * cloud deployment (phase 6) and is deliberately not written here untested.
 */
export function createPubSubPublisher(options: PubSubOptions): EventPublisher {
  const send = options.fetch ?? fetch;
  const topicUrl = `${options.baseUrl.replace(/\/+$/, "")}/v1/projects/${encodeURIComponent(
    options.projectId,
  )}/topics/${encodeURIComponent(options.topic)}`;
  let topicReady: Promise<void> | undefined;

  async function request(url: string, method: string, body?: unknown): Promise<Response> {
    return send(url, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  }

  /** The emulator starts empty, so the topic is created on first use. */
  async function ensureTopic(): Promise<void> {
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
