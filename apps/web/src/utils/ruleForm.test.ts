import { describe, expect, it } from "vitest";
import {
  deserializeConditions,
  deserializePins,
  parseConditionsJson,
  parseLegacyPins,
  serializeConditionRows,
  serializePinRows,
  toIsoDateTime,
  validateRuleTimeRange,
} from "./ruleForm";

describe("rule form serialization helpers", () => {
  it("round-trips condition rows and merges duplicate keys deterministically", () => {
    const rows = deserializeConditions({ device: ["mobile", "ios"], category_l1: ["数码"] });
    expect(rows).toEqual([
      { key: "device", values: "mobile, ios" },
      { key: "category_l1", values: "数码" },
    ]);
    const serialized = serializeConditionRows([
      { key: "device", values: "mobile, ios" },
      { key: "device", values: "ios, android" },
      { key: "category_l1", values: "数码，家电" },
      { key: "", values: "" },
    ]);
    expect(serialized.error).toBeUndefined();
    expect(serialized.conditions).toEqual({
      device: ["mobile", "ios", "android"],
      category_l1: ["数码", "家电"],
    });
    expect(deserializeConditions(serialized.conditions)).toEqual([
      { key: "device", values: "mobile, ios, android" },
      { key: "category_l1", values: "数码, 家电" },
    ]);
  });

  it("validates condition rows", () => {
    expect(serializeConditionRows([{ key: "", values: "mobile" }]).error).toBe(
      "condition_key_required",
    );
    expect(serializeConditionRows([{ key: "device", values: " , " }]).error).toBe(
      "condition_values_required",
    );
    expect(serializeConditionRows([{ key: "", values: "" }])).toEqual({ conditions: {} });
  });

  it("round-trips pin rows and validates items/positions", () => {
    expect(
      deserializePins({ pins: [{ item_id: "sku_1", position: 1 }, { item_id: "sku_2", position: 3 }] }),
    ).toEqual([
      { item_id: "sku_1", position: "1" },
      { item_id: "sku_2", position: "3" },
    ]);
    expect(
      serializePinRows([
        { item_id: "sku_1", position: "1" },
        { item_id: "sku_2", position: "3" },
        { item_id: "", position: "" },
      ]),
    ).toEqual({
      pins: [
        { item_id: "sku_1", position: 1 },
        { item_id: "sku_2", position: 3 },
      ],
    });
    expect(serializePinRows([{ item_id: "", position: "1" }]).error).toBe("pin_item_required");
    expect(serializePinRows([{ item_id: "sku_1", position: "0" }]).error).toBe(
      "pin_position_invalid",
    );
    expect(serializePinRows([{ item_id: "sku_1", position: "1.5" }]).error).toBe(
      "pin_position_invalid",
    );
    expect(serializePinRows([{ item_id: "", position: "" }]).error).toBe("pins_required");
  });

  it("normalizes ISO date-times and validates ranges", () => {
    expect(toIsoDateTime("2026-12-01T08:00:00+08:00")).toBe("2026-12-01T00:00:00.000Z");
    expect(toIsoDateTime("")).toBeNull();
    expect(toIsoDateTime("not-a-date")).toBeNull();
    const ok = validateRuleTimeRange("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z");
    expect(ok.error).toBeUndefined();
    expect(ok.starts_at).toBe("2026-12-01T00:00:00.000Z");
    expect(ok.expires_at).toBe("2027-01-01T00:00:00.000Z");
    expect(validateRuleTimeRange("", "").starts_at).toBeNull();
    expect(validateRuleTimeRange("bad", "").error).toBe("invalid_start");
    expect(validateRuleTimeRange("", "bad").error).toBe("invalid_expiry");
    expect(
      validateRuleTimeRange("2026-12-02T00:00:00Z", "2026-12-01T00:00:00Z").error,
    ).toBe("expiry_before_start");
    expect(
      validateRuleTimeRange("2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z").error,
    ).toBe("expiry_before_start");
  });

  it("parses legacy fallback formats", () => {
    expect(parseLegacyPins("sku_1:1\nsku_2:3\ninvalid")).toEqual([
      { item_id: "sku_1", position: "1" },
      { item_id: "sku_2", position: "3" },
    ]);
    expect(parseConditionsJson('{"device":["mobile"]}')).toEqual({ device: ["mobile"] });
    expect(parseConditionsJson("")).toEqual({});
    expect(parseConditionsJson("{bad")).toBeNull();
    expect(parseConditionsJson('{"device":"mobile"}')).toBeNull();
  });
});
