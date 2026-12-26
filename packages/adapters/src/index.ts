export { AdapterError, type AdapterErrorCode, type AdapterErrorOptions } from "./errors.js";
export { DEFAULT_ADAPTER_TIMEOUT_MS } from "./protocol.js";
export { isValidPath, resolvePath, writePath } from "./paths.js";
export {
  configError,
  probeHealth,
  requestJson,
  type AdapterCapabilities,
  type ConfigIssue,
  type JsonRequestOptions,
} from "./protocol.js";
export {
  createRestJsonAdapter,
  validateRestJsonConfig,
  type RestJsonAdapterConfig,
  type RestJsonFieldMapping,
  type RestJsonRequestConfig,
  type RestJsonResponseConfig,
} from "./rest-json.js";
export {
  createElasticsearchAdapter,
  createOpenSearchAdapter,
  type SearchEngineAdapterConfig,
  type SearchEngineAuth,
  type SearchEngineFieldMapping,
  type SearchEngineFlavor,
} from "./search-engine.js";
export {
  applyReadTransform,
  applyWriteTransform,
  getFieldMapping,
  mapSourceWithSchema,
  normalizeConnectorSchema,
  resolveQueryField,
  resolveSearchFields,
  validateConnectorSchema,
} from "./schema.js";
export {
  buildSearchEngineDsl,
  compileConditionToEsClause,
  DEFAULT_MAX_BOOST,
  DEFAULT_MAX_MUST_NOT_IDS,
  DEFAULT_TIE_BREAKER_FIELD,
  type BuildDslOptions,
  type BuiltEsDsl,
} from "./es-dsl.js";
export {
  dryRunSearchEngine,
  introspectSearchEngine,
  type DryRunSearchEngineConfig,
  type DryRunSearchEngineResult,
  type IntrospectedRawField,
  type IntrospectSearchEngineOptions,
  type IntrospectSearchEngineResult,
  type RecommendedFieldMapping,
} from "./introspect.js";
export { createDemoAdapter, type DemoAdapterConfig } from "./demo.js";
export {
  createHttpAdMixProvider,
  createHttpRankProvider,
  createHttpRerankProvider,
  deriveRankingHealthUrl,
  probeRankingEndpointHealth,
  type HttpProviderConfig,
  type RankingHealthProbeResult,
  type RankingTransformConfig,
} from "./providers.js";
