import { downloadCsv } from "../../../../lib/csv-export";
import { EXPORT_KINDS, type ExportKind } from "../../../../lib/export-rules";
import { filtersToSearch, parsePaymentFilters } from "../../../../lib/payment-filters";

const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SEE_OTHER = 303;
const NO_STORE = "no-store";
const PLAIN = "text/plain; charset=utf-8";

// Per person and per moment: never prerendered, never shared between people.
export const dynamic = "force-dynamic";

function isKind(value: string): value is ExportKind {
  // includes on a list, not a lookup on an object: "constructor" is not a kind.
  return (EXPORT_KINDS as readonly string[]).includes(value);
}

/**
 * The address's query as the list's own reader takes it: one value, or a list for a key that is
 * repeated. Every key goes through and the reader keeps the ones it knows, so a filter added to the
 * list reaches the file without this having to be told.
 */
function queryOf(url: URL): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key);
    query[key] = values.length === 1 && values[0] !== undefined ? values[0] : values;
  }
  return query;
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

function backToList(notice: string, query: Record<string, string | string[]>): string {
  const params = new URLSearchParams(filtersToSearch(parsePaymentFilters(query), undefined));
  params.set("export", notice);
  return `/payments?${params.toString()}`;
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
  const query = queryOf(new URL(request.url));
  const outcome = await downloadCsv(kind, query);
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
      // Back to the list the person was on, with the filters they had: the notice says to narrow them.
      return redirectTo(backToList(outcome.kind, query));
  }
}
