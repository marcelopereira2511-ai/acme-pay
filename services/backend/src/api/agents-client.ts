import { z } from "zod";

/**
 * The API's way to the agents service (ADR 0024). The person's own token and
 * merchant travel with the question, so the agent reads with that person's rights
 * and has none of its own. The service itself is reached with a shared token on
 * the laptop, and with the API's own Google identity in the cloud, where Cloud Run
 * lets only the API invoke it.
 */
export interface SupportAgent {
  ask(input: SupportQuestion): Promise<SupportReply>;
  /**
   * Text2SQL (ADR 0025): a query the model proposes, or none and why. Nothing of the
   * asker's travels: the agent has no data, and the API checks and runs the query.
   */
  proposeSql(question: string): Promise<SqlProposal>;
}

export interface SupportQuestion {
  readonly question: string;
  readonly userToken: string;
  readonly merchantId: string;
}

const replySchema = z.object({
  answer: z.string().min(1).max(4000),
  handed_off: z.boolean(),
  handoff_reason: z.string().max(200).nullable(),
  model: z.string().min(1).max(100),
  prompt_version: z.string().min(1).max(100),
});

export type SupportReply = z.infer<typeof replySchema>;

const proposalSchema = z.object({
  sql: z.string().min(1).max(4000).nullable(),
  reason: z.string().max(200).nullable(),
  model: z.string().min(1).max(100),
  prompt_version: z.string().min(1).max(100),
});

export type SqlProposal = z.infer<typeof proposalSchema>;

/** The service cannot answer now: none is configured, no model is, or it is down. */
export class AgentsUnavailableError extends Error {
  override readonly name = "AgentsUnavailableError";
}

/** It answered, but not with an answer (the model failed, or the reply was malformed). */
export class AgentsFailedError extends Error {
  override readonly name = "AgentsFailedError";
}

const HTTP_SERVICE_UNAVAILABLE = 503;
const METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";
// An identity token lasts an hour; a new one is asked for well before that.
const IDENTITY_TOKEN_REUSE_MS = 45 * 60 * 1000;

export type AgentsCredentials =
  | { readonly kind: "token"; readonly token: string }
  | { readonly kind: "google" };

export interface AgentsClientOptions {
  readonly url: string;
  readonly credentials: AgentsCredentials;
  readonly timeoutMs: number;
  /** Replaces the network and the clock in tests. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export function createAgentsClient(options: AgentsClientOptions): SupportAgent {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const base = options.url.replace(/\/+$/, "");
  let cached: { token: string; until: number } | undefined;

  async function serviceToken(): Promise<string> {
    if (options.credentials.kind === "token") {
      return options.credentials.token;
    }
    if (cached !== undefined && now() < cached.until) {
      return cached.token;
    }
    const url = `${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(base)}`;
    const response = await send(url, {
      headers: { "metadata-flavor": "Google" },
      signal: AbortSignal.timeout(options.timeoutMs),
    }).catch(() => undefined);
    if (response === undefined || !response.ok) {
      throw new AgentsUnavailableError("no identity token for the agents service");
    }
    cached = { token: (await response.text()).trim(), until: now() + IDENTITY_TOKEN_REUSE_MS };
    return cached.token;
  }

  async function post(path: string, headers: Record<string, string>, body: unknown) {
    const response = await send(`${base}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await serviceToken()}`,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs),
    }).catch(() => undefined);
    if (response === undefined || response.status === HTTP_SERVICE_UNAVAILABLE) {
      throw new AgentsUnavailableError("the agents service is not answering");
    }
    if (!response.ok) {
      // The body is the agents service's, not ours to pass on.
      throw new AgentsFailedError(`the agents service answered ${response.status}`);
    }
    return response.json().catch(() => undefined);
  }

  return {
    async proposeSql(question) {
      const parsed = proposalSchema.safeParse(await post("/text2sql/propose", {}, { question }));
      if (!parsed.success) {
        throw new AgentsFailedError("the agents service sent a proposal of the wrong shape");
      }
      return parsed.data;
    },
    async ask(input) {
      const reply = await post(
        "/support/answer",
        { "x-user-token": input.userToken, "x-merchant-id": input.merchantId },
        { question: input.question },
      );
      const parsed = replySchema.safeParse(reply);
      if (!parsed.success) {
        throw new AgentsFailedError("the agents service sent an answer of the wrong shape");
      }
      return parsed.data;
    },
  };
}
