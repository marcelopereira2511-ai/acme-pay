const TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const MS_PER_SECOND = 1000;
// Ask for a new token this long before the old one expires.
const REFRESH_MARGIN_SECONDS = 60;

export interface MetadataTokenOptions {
  readonly timeoutMs: number;
  /** Replaces the network and the clock in tests. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

interface TokenAnswer {
  access_token: string;
  expires_in: number;
}

function isTokenAnswer(value: unknown): value is TokenAnswer {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const answer = value as Record<string, unknown>;
  return (
    typeof answer.access_token === "string" &&
    answer.access_token !== "" &&
    typeof answer.expires_in === "number" &&
    answer.expires_in > 0
  );
}

/**
 * An access token for the service's own account, from the metadata server
 * every Cloud Run instance has. No key is stored anywhere: the token lasts
 * about an hour and is kept until a minute before it expires.
 */
export function metadataAccessToken(options: MetadataTokenOptions): () => Promise<string> {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let cached: { token: string; refreshAt: number } | undefined;

  return async () => {
    if (cached !== undefined && now() < cached.refreshAt) {
      return cached.token;
    }
    const response = await send(TOKEN_URL, {
      headers: { "metadata-flavor": "Google" },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`the metadata server answered ${response.status}`);
    }
    const answer: unknown = await response.json();
    if (!isTokenAnswer(answer)) {
      throw new Error("the metadata server sent no usable token");
    }
    const lifetimeSeconds = Math.max(answer.expires_in - REFRESH_MARGIN_SECONDS, 0);
    cached = {
      token: answer.access_token,
      refreshAt: now() + lifetimeSeconds * MS_PER_SECOND,
    };
    return cached.token;
  };
}
