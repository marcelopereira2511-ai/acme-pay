import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";

const simulatorEnvSchema = baseEnvSchema
  .extend({
    /** Where notifications are sent. Unset: the simulator sends none. */
    WEBHOOK_URL: z.url().optional(),
    /** The secret notifications are signed with; the receiver holds the same one. */
    WEBHOOK_SECRET: z
      .string()
      .regex(/^whsec_[A-Za-z0-9+/=_-]{8,}$/)
      .optional(),
  })
  .refine((env) => (env.WEBHOOK_URL === undefined) === (env.WEBHOOK_SECRET === undefined), {
    path: ["WEBHOOK_SECRET"],
  });

export type SimulatorConfig = Readonly<z.infer<typeof simulatorEnvSchema>>;

export function loadSimulatorConfig(env: NodeJS.ProcessEnv = process.env): SimulatorConfig {
  return loadEnv(simulatorEnvSchema, env);
}
