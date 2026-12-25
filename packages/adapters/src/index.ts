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
