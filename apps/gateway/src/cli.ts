import { formatStartupConfig, startNodeGateway } from "./node.js";

let gateway: Awaited<ReturnType<typeof startNodeGateway>> | null = null;
let closing = false;

async function shutdown(code = 0): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await gateway?.close();
  } finally {
    process.exit(code);
  }
}

try {
  gateway = await startNodeGateway();
  process.stdout.write(
    [
      `@verqua/gateway listening on ${gateway.url}`,
      `  health  : curl -s ${gateway.url}/healthz`,
      `  ready   : curl -s ${gateway.url}/readyz`,
      `  search  : curl -s ${gateway.url}/v1/search -H 'content-type: application/json' -d '{"query":"iphone16pro","top_k":3}'`,
      `  config  : ${formatStartupConfig({ config: gateway.config, sources: gateway.sources })}`,
      "",
    ].join("\n"),
  );
} catch (error) {
  process.stderr.write(
    `gateway failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
