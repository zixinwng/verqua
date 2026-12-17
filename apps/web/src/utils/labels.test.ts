import { describe, expect, it } from "vitest";
import {
  formatAlertTypeLabel,
  formatDecisionLabel,
  formatEnumLabel,
  formatSeverityLabel,
  formatStatusLabel,
} from "./labels";

describe("labels utility", () => {
  it("translates known statuses, severities, decisions, modes, and alert types", () => {
    expect(formatStatusLabel("waiting_gate")).toBe("等待门禁");
    expect(formatStatusLabel("pending_attribution")).toBe("待归因");
    expect(formatStatusLabel("completed")).toBe("已完成");
    expect(formatStatusLabel("running")).toBe("运行中");
    expect(formatSeverityLabel("critical")).toBe("严重");
    expect(formatDecisionLabel("rollout")).toBe("全量上线");
    expect(formatEnumLabel("hybrid_async")).toBe("AI 预标 + 人工复核");
    expect(formatAlertTypeLabel("zero_result_guardrail")).toBe("零结果护栏告警");
  });

  it("falls back to original string for unknown values and never translates IDs", () => {
    expect(formatEnumLabel("custom_status_xyz")).toBe("custom_status_xyz");
    expect(formatEnumLabel("clu_12345")).toBe("clu_12345");
    expect(formatEnumLabel("rp-main-search-main-v1")).toBe("rp-main-search-main-v1");
    expect(formatEnumLabel(null)).toBe("—");
    expect(formatEnumLabel("")).toBe("—");
  });
});
