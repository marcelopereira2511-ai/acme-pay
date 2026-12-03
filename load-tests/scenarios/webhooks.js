// The internet-facing receiver: verify Stripe's signature on the raw body and
// store the event once. Each request comes "from" its own address, as Stripe's
// many senders would, so the per-address limit is not what is measured.
import { check } from "k6";
import crypto from "k6/crypto";
import http from "k6/http";
import { arrivals, RATE, summaryTo, TREND_STATS, uuid } from "./common.js";

const URL = `${__ENV.WEBHOOKS_URL}/webhooks/stripe`;
const SECRET = __ENV.WEBHOOK_SECRET;

export const options = {
  scenarios: arrivals("webhooks"),
  summaryTrendStats: TREND_STATS,
  thresholds: {
    http_req_failed: ["rate<0.01"],
  },
};

function address() {
  const octet = () => Math.floor(Math.random() * 254) + 1;
  return `10.${octet()}.${octet()}.${octet()}`;
}

export default function () {
  const created = Math.floor(Date.now() / 1000);
  // A type the worker does not act on: it is stored, signed and counted all the
  // same, and the database does not fill with work the test does not measure.
  const body = JSON.stringify({
    id: `evt_${uuid().replaceAll("-", "")}`,
    object: "event",
    type: "customer.created",
    created,
    livemode: false,
    data: { object: { id: `cus_${uuid().replaceAll("-", "").slice(0, 14)}`, object: "customer" } },
  });
  const signature = crypto.hmac("sha256", SECRET, `${created}.${body}`, "hex");
  const response = http.post(URL, body, {
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${created},v1=${signature}`,
      "x-forwarded-for": address(),
    },
    tags: { name: "receive" },
  });
  check(response, { "accepted (2xx)": (r) => r.status >= 200 && r.status < 300 });
}

export const handleSummary = summaryTo("webhooks");
export { RATE };
