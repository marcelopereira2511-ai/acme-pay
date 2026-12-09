import { downloadCsv } from "../../../../lib/csv-export";
import { EXPORT_KINDS, type ExportKind } from "../../../../lib/export-rules";

const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SEE_OTHER = 303;
const NO_STORE = "no-store";
const PLAIN = "text/plain; charset=utf-8";

// Per person and per moment: never prerendered, never shared between people.
export const dynamic = "force-dynamic";

/** What the address of the list may carry on to the file: the list's own filters, nothing else. */
const FILTER_KEYS = ["q", "status", "from", "to"] as const;

function isKind(value: string): value is ExportKind {
  // includes on a list, not a lookup on an object: "constructor" is not a kind.
  return (EXPORT_KINDS as readonly string[]).includes(value);
}

function filtersOf(url: URL): Record<string, string | string[]> {
  const filters: Record<string, string | string[]> = {};
  for (const key of FILTER_KEYS) {
    const values = url.searchParams.getAll(key);
    if (values.length === 1 && values[0] !== undefined) {
      filters[key] = values[0];
    } else if (values.length > 1) {
      filters[key] = values;
    }
  }
  return filters;
}

/**
 * A redirect with a relative address, on purpose (see account/export/route.ts): one built from the
 * request is built from the address the server was started on, which in a container is 0.0.0.0.
 */
function redirectTo(path: string): Response {
  return new Response(null, {
    status: HTTP_SEE_OTHER,
    headers: { location: path, "cache-control": NO_STORE },
  });
}

/**
 * Serves a merchant's CSV file as a download. It is a route handler and not a page, so the file is
 * the response itself and the token never reaches the browser. A file that cannot be made comes
 * back as the payments page with a notice, because a link that was followed has nowhere else to
 * show one. A request another site made is refused: the cookie would go along, and it would only
 * burn the person's budget of exports and write audit entries in their name.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ kind: string }> },
): Promise<Response> {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return new Response("Not allowed", {
      status: HTTP_FORBIDDEN,
      headers: { "content-type": PLAIN, "cache-control": NO_STORE },
    });
  }
  const { kind } = await context.params;
  if (!isKind(kind)) {
    return new Response("Not found", {
      status: HTTP_NOT_FOUND,
      headers: { "content-type": PLAIN, "cache-control": NO_STORE },
    });
  }
  const outcome = await downloadCsv(kind, filtersOf(new URL(request.url)));
  switch (outcome.kind) {
    case "file":
      return new Response(outcome.body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${outcome.filename}"`,
          "cache-control": NO_STORE,
          "x-content-type-options": "nosniff",
        },
      });
    case "login":
      return redirectTo("/login");
    case "too_large":
    case "failed":
    case "forbidden":
      return redirectTo(`/payments?export=${outcome.kind}`);
  }
}
