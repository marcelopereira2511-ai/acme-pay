import { downloadMyData } from "../../../../lib/account-export";
import { stepUpUrl } from "../../../../lib/redirect";

const HTTP_FORBIDDEN = 403;
const HTTP_TEMPORARY_REDIRECT = 307;
const HTTP_BAD_GATEWAY = 502;

// Per person and per moment: never prerendered, never shared between people.
export const dynamic = "force-dynamic";

const NO_STORE = "no-store";

/**
 * A redirect with a relative address, on purpose. An absolute one built from
 * the request is built from the address the server was started on, which in a
 * container is 0.0.0.0 and behind a balancer is an internal name: not where the
 * person is. The browser resolves a relative one against the address it used.
 */
function redirectTo(path: string): Response {
  return new Response(null, {
    status: HTTP_TEMPORARY_REDIRECT,
    headers: { location: path, "cache-control": NO_STORE },
  });
}

/**
 * Serves the signed-in person's data as a download. It lives in a route handler,
 * not a page, so the file is the response itself and the token never reaches the
 * browser. A missing second factor sends the person to enter a code and back to
 * the account page, where they ask again.
 *
 * A request another site made (a link or a form there that points here) is
 * refused: the session cookie would go along, and the file would land on the
 * person's disk for a page that cannot read it, but is able to burn their
 * budget of exports and send them to the code screen.
 */
export async function GET(request: Request): Promise<Response> {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return new Response("Not allowed", {
      status: HTTP_FORBIDDEN,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": NO_STORE },
    });
  }
  const outcome = await downloadMyData();
  switch (outcome.kind) {
    case "file":
      return new Response(outcome.body, {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${outcome.filename}"`,
          "cache-control": NO_STORE,
          "x-content-type-options": "nosniff",
        },
      });
    case "step_up":
      return redirectTo(stepUpUrl("/account"));
    case "login":
      return redirectTo("/login");
    case "error":
      return new Response(outcome.message, {
        status: HTTP_BAD_GATEWAY,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": NO_STORE },
      });
  }
}
