// Creating a payment: the idempotency record, two transactions, and a call to the
// provider (the simulator) for a checkout session, as a merchant's server would.
import { check } from "k6";
import http from "k6/http";
import { API_URL, anyUser, arrivals, headersFor, summaryTo, TREND_STATS, uuid } from "./common.js";

export const options = {
  scenarios: arrivals("create"),
  summaryTrendStats: TREND_STATS,
  thresholds: {
    http_req_failed: ["rate<0.01"],
  },
};

export default function () {
  const user = anyUser();
  const response = http.post(
    `${API_URL}/v1/payments`,
    JSON.stringify({ amount_minor: 1050, currency: "EUR", description: "Load order" }),
    { headers: { ...headersFor(user), "idempotency-key": uuid() }, tags: { name: "create" } },
  );
  check(response, { "created (201)": (r) => r.status === 201 });
}

export const handleSummary = summaryTo("create");
