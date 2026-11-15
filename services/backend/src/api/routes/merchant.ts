import type { FastifyInstance } from "fastify";
import { notFound } from "../../shared/errors.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

export function registerMerchantRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/merchant", async (request) =>
    withMerchantContext(deps.pool, request, "merchant:read", async (context) => {
      // No WHERE on the merchant id is needed for isolation: row-level security
      // already hides every other merchant. It is here to return a single row.
      const result = await context.client.query(
        "SELECT id, name, status, is_demo FROM merchants WHERE id = $1",
        [context.merchantId],
      );
      const merchant = result.rows[0];
      if (merchant === undefined) {
        throw notFound();
      }
      return { data: { ...merchant, role: context.role } };
    }),
  );
}
