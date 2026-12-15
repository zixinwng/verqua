import { describe, expect, it } from "vitest";
import { ENABLED_MODULES, type EnabledModule } from "../src/index.js";

describe("shared contract enums", () => {
  it("exposes the locked tenant module keys and excludes the gateway data plane", () => {
    const modules: EnabledModule[] = ["eval", "cases", "rules", "experiments"];
    expect(ENABLED_MODULES).toEqual(modules);
    expect(ENABLED_MODULES).not.toContain("gateway");
  });
});
