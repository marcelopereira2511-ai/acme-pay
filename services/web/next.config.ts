import path from "node:path";
import type { NextConfig } from "next";

// What every response carries whatever the page. The Content-Security-Policy is
// not here: it needs a fresh nonce per request, so proxy.ts sets it.
// Strict-Transport-Security is sent from here and reaches the client through the
// TLS edge; a browser that sees plain http ignores it, so it is harmless on a
// laptop. upgrade-insecure-requests is the one that is not, so it is left out.
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

const nextConfig: NextConfig = {
  // Standalone output keeps the container image small; the tracing root is the
  // repository root because dependencies are hoisted there by npm workspaces.
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
