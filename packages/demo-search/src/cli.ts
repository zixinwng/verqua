import { startDemoSearchServer } from "./server.js";

const port = Number.parseInt(process.env.DEMO_SEARCH_PORT ?? process.env.PORT ?? "7801", 10);

const server = await startDemoSearchServer({ port: Number.isFinite(port) ? port : 7801 });

process.stdout.write(
  [
    `demo-search listening on ${server.url} (catalog demo-v1)`,
    `  curl -s ${server.url}/v1/search -H 'content-type: application/json' -d '{"query":"iphone16pro","top_k":3}'`,
    `  curl -s ${server.url}/v1/search -H 'content-type: application/json' -d '{"query":"防晒冰袖男"}'`,
    `  curl -s ${server.url}/healthz`,
    "",
  ].join("\n"),
);

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await server.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
