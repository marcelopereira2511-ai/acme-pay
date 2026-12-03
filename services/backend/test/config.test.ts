import { describe, expect, test } from "vitest";
import { ConfigError, loadConfig } from "../src/shared/config.ts";

describe("loadConfig", () => {
  test("applies defaults when the environment is empty", () => {
    const config = loadConfig({});

    expect(config).toEqual({
      NODE_ENV: "development",
      HOST: "0.0.0.0",
      PORT: 8080,
      LOG_LEVEL: "info",
      TRUST_PROXY_HOPS: 0,
      RUNTIME: "local",
    });
  });

  test("coerces PORT from a string", () => {
    const config = loadConfig({ PORT: "9000" });

    expect(config.PORT).toBe(9000);
  });

  test("names the invalid variable without echoing its value", () => {
    const badValue = "not-a-port";

    const load = () => loadConfig({ PORT: badValue });

    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/PORT/);
    expect(load).not.toThrow(new RegExp(badValue));
  });

  test("returns a frozen object", () => {
    const config = loadConfig({});

    expect(Object.isFrozen(config)).toBe(true);
  });
});
