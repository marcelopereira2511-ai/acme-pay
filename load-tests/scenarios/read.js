// The dashboard's busiest path: list a merchant's payments, then open one.
import { check } from "k6";
import http from "k6/http";
import { API_URL, anyUser, arrivals, headersFor, summaryTo, TREND_STATS } from "./common.js";

export const options = {
  scenarios: arrivals("read"),
  summaryTrendStats: TREND_STATS,
  thresholds: {
    http_req_failed: ["rate<0.01"],
  },
};

export default function () {
  const user = anyUser();
  const headers = headersFor(user);
  const list = http.get(`${API_URL}/v1/payments?limit=20`, { headers, tags: { name: "list" } });
  check(list, { "list answered 200": (r) => r.status === 200 });
  const first = list.status === 200 ? list.json("data.0.id") : undefined;
  if (first !== undefined) {
    const one = http.get(`${API_URL}/v1/payments/${first}`, { headers, tags: { name: "detail" } });
    check(one, { "detail answered 200": (r) => r.status === 200 });
  }
}

export const handleSummary = summaryTo("read");
