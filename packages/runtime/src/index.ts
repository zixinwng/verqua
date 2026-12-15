export * from "./types.js";
export { hexToBytes, sha256Hex, normalizeQuery, queryHash } from "@verqua/shared";
export { bucketFor, resolveUnitId, type UnitResolutionInput } from "./bucketing.js";
export { SearchError } from "./errors.js";
export {
  BLOCKLIST_VERSION_PATTERN,
  RULESET_VERSION_PATTERN,
  isValidBlocklistVersion,
  isValidRulesetVersion,
  itemMatchesFields,
  matchQuery,
  ruleMatchesQuery,
  validateBlocklist,
  validateRuleset,
} from "./rules.js";
export {
  createSearchLabRuntime,
  generateTraceId,
  type RuntimeOptions,
  type SearchLabRuntime,
} from "./runtime.js";
export {
  createTrafficLabClient,
  type AssignInput,
  type TrafficLabClient,
  type TrafficLabClientOptions,
} from "./clients/trafficlab.js";
export {
  createRulePilotClient,
  type GetRulesetOptions,
  type RulePilotClient,
  type RulePilotClientOptions,
} from "./clients/rulepilot.js";
export {
  createCaseLoopClient,
  type CaseLoopClient,
  type CaseLoopClientOptions,
} from "./clients/caseloop.js";
export {
  executeRuleset,
  type ExecuteRulesetInput,
  type RuntimeResult,
  type RuntimeWarning,
} from "./sandbox-engine.js";
export type {
  SandboxCompiledRule,
  SandboxCompiledRulesetEnvelope,
  SandboxSearchAdapter,
  SandboxSearchItem,
  SandboxSearchRequest,
  SandboxSearchResponse,
} from "./sandbox-types.js";
export { assertRegexSafe, inspectRegex, type RegexInspection } from "./regex-safety.js";
