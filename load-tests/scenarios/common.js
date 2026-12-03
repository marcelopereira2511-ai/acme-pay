import { SharedArray } from "k6/data";

// Written by setup.mjs: one token per synthetic user, and the merchant it belongs to.
export const users = new SharedArray("users", () => JSON.parse(open("/work/users.json")));

export const API_URL = __ENV.API_URL;
export const RATE = Number(__ENV.RATE ?? 50);
export const DURATION = __ENV.DURATION ?? "60s";

/** A random user, so the per-user budgets see an even spread, as real traffic would give. */
export function anyUser() {
  return users[Math.floor(Math.random() * users.length)];
}

export function headersFor(user) {
  return {
    authorization: `Bearer ${user.token}`,
    "x-merchant-id": user.merchant_id,
    "content-type": "application/json",
  };
}

export function uuid() {
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 36; i += 1) {
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      out += "-";
    } else if (i === 14) {
      out += "4";
    } else if (i === 19) {
      out += hex[8 + Math.floor(Math.random() * 4)];
    } else {
      out += hex[Math.floor(Math.random() * 16)];
    }
  }
  return out;
}

/** An open-model scenario: requests arrive at RATE a second whether or not the server keeps up. */
export function arrivals(name) {
  return {
    [name]: {
      executor: "constant-arrival-rate",
      rate: RATE,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(20, RATE),
      maxVUs: RATE * 4,
    },
  };
}

/** Keeps the numbers that matter, as JSON, beside the text summary. */
export function summaryTo(name) {
  return (data) => {
    const metric = (key, field) => data.metrics[key]?.values?.[field];
    const kept = {
      scenario: name,
      rate_per_second: RATE,
      duration: DURATION,
      requests: metric("http_reqs", "count"),
      achieved_per_second: metric("http_reqs", "rate"),
      failed_ratio: metric("http_req_failed", "rate"),
      latency_ms: {
        median: metric("http_req_duration", "med"),
        p95: metric("http_req_duration", "p(95)"),
        p99: metric("http_req_duration", "p(99)"),
        max: metric("http_req_duration", "max"),
      },
      dropped_iterations: metric("dropped_iterations", "count") ?? 0,
      checks_passed_ratio: metric("checks", "rate"),
    };
    return {
      [`/work/result-${name}-${RATE}.json`]: JSON.stringify(kept, null, 2),
      stdout: `${JSON.stringify(kept, null, 2)}\n`,
    };
  };
}

/** The latency figures kept: median, the tail, and the worst. */
export const TREND_STATS = ["med", "p(95)", "p(99)", "max"];
