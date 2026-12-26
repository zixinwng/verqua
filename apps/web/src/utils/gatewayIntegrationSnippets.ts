export type GatewayScenarioKey = "search" | "events" | "ai_answer" | "suggest";
export type GatewaySnippetLang = "curl" | "ts" | "python";

export interface GatewaySnippetOptions {
  baseUrl: string;
  projectSlug: string;
  hasAuthKey?: boolean;
  sampleQuery?: string;
}

function cleanBase(url: string): string {
  return (url.trim() || "http://127.0.0.1:8787").replace(/\/+$/u, "");
}

function authCurlLine(hasAuthKey: boolean): string {
  return hasAuthKey
    ? `  -H "Authorization: Bearer <SEARCH_API_KEY>" \\\n`
    : `  # Optional when gateway authMode is enabled:\n  # -H "Authorization: Bearer <SEARCH_API_KEY>" \\\n`;
}

export function buildGatewaySnippet(
  scenario: GatewayScenarioKey,
  lang: GatewaySnippetLang,
  options: GatewaySnippetOptions,
): string {
  const baseUrl = cleanBase(options.baseUrl);
  const slug = options.projectSlug.trim() || "default";
  const prefix = `${baseUrl}/v1/projects/${slug}`;
  const hasAuthKey = Boolean(options.hasAuthKey);
  const query = options.sampleQuery?.trim() || "降噪耳机";

  if (scenario === "search") {
    if (lang === "curl") {
      return `curl -X POST "${prefix}/search" \\
  -H "Content-Type: application/json" \\
  -H "X-SearchLab-Trace-Id: req-demo-001" \\
${authCurlLine(hasAuthKey)}  -d '{
    "query": "${query}",
    "top_k": 10,
    "offset": 0,
    "filters": { "category": "耳机" },
    "user_context": {
      "user_id": "u_1001",
      "session_id": "sess_abc"
    }
  }'

# Key response fields:
# items[]                      -> ranked SERP documents
# total                        -> total matched count
# meta.took_ms                 -> gateway latency (ms)
# meta.ruleset_version         -> applied ruleset version
# meta.experiment_id / variant -> assigned traffic experiment
# meta.ai_answer.answer_token  -> short-lived ticket for AI Answer SSE
# meta.warnings                -> fail-open warnings (non-blocking)`;
    }
    if (lang === "ts") {
      return `import { createVerquaClient } from "@verqua/sdk";

const client = createVerquaClient({
  baseUrl: "${baseUrl}",
  projectSlug: "${slug}",${hasAuthKey ? `\n  apiKey: process.env.VERQUA_SEARCH_API_KEY,` : `\n  // apiKey: process.env.VERQUA_SEARCH_API_KEY, // enable when authMode != "none"`}
});

const res = await client.search({
  query: "${query}",
  top_k: 10,
  offset: 0,
  filters: { category: "耳机" },
  user_context: { user_id: "u_1001", session_id: "sess_abc" },
});

console.log({
  items: res.items,
  total: res.total,
  traceId: res.meta.trace_id,
  rulesetVersion: res.meta.ruleset_version,
  experiment: res.meta.experiment_id,
  variant: res.meta.variant_key,
  aiAnswerTicket: res.meta.ai_answer?.answer_token,
  warnings: res.meta.warnings,
});`;
    }
    return `import httpx

headers = {
    "Content-Type": "application/json",
    "X-SearchLab-Trace-Id": "req-demo-001",${hasAuthKey ? `\n    "Authorization": "Bearer <SEARCH_API_KEY>",` : `\n    # "Authorization": "Bearer <SEARCH_API_KEY>",  # enable when authMode != "none"`}
}

resp = httpx.post(
    "${prefix}/search",
    headers=headers,
    json={
        "query": "${query}",
        "top_k": 10,
        "offset": 0,
        "filters": {"category": "耳机"},
        "user_context": {"user_id": "u_1001", "session_id": "sess_abc"},
    },
    timeout=5.0,
)
resp.raise_for_status()
data = resp.json()
trace_id = resp.headers.get("x-searchlab-trace-id") or data["meta"]["trace_id"]
print(data["items"], data["meta"]["ruleset_version"], trace_id)`;
  }

  if (scenario === "events") {
    if (lang === "curl") {
      return `# Click feedback (auto-attributed to the experiment bucket via trace_id)
curl -X POST "${prefix}/events/click" \\
  -H "Content-Type: application/json" \\
${authCurlLine(hasAuthKey)}  -d '{
    "trace_id": "<TRACE_ID_FROM_SEARCH_RESPONSE>",
    "item_id": "sku_1001",
    "rank": 1
  }'

# Conversion feedback (optional value & props)
curl -X POST "${prefix}/events/conversion" \\
  -H "Content-Type: application/json" \\
${authCurlLine(hasAuthKey)}  -d '{
    "trace_id": "<TRACE_ID_FROM_SEARCH_RESPONSE>",
    "item_id": "sku_1001",
    "rank": 1,
    "value": 2499,
    "props": { "order_id": "ord_9001" }
  }'`;
    }
    if (lang === "ts") {
      return `import { createVerquaClient } from "@verqua/sdk";

const client = createVerquaClient({
  baseUrl: "${baseUrl}",
  projectSlug: "${slug}",${hasAuthKey ? `\n  apiKey: process.env.VERQUA_SEARCH_API_KEY,` : `\n  // apiKey: process.env.VERQUA_SEARCH_API_KEY,`}
});

// No client-side bucketing needed: pass trace_id from search() response header/meta.
await client.trackGatewayClick({
  trace_id: "<TRACE_ID_FROM_SEARCH_RESPONSE>",
  item_id: "sku_1001",
  rank: 1,
});

await client.trackGatewayConversion({
  trace_id: "<TRACE_ID_FROM_SEARCH_RESPONSE>",
  item_id: "sku_1001",
  rank: 1,
  value: 2499,
  props: { order_id: "ord_9001" },
});`;
    }
    return `import httpx

headers = {
    "Content-Type": "application/json",${hasAuthKey ? `\n    "Authorization": "Bearer <SEARCH_API_KEY>",` : `\n    # "Authorization": "Bearer <SEARCH_API_KEY>",`}
}

# Click (202 Accepted) — gateway automatically resolves experiment + variant by trace_id
httpx.post(
    "${prefix}/events/click",
    headers=headers,
    json={
        "trace_id": "<TRACE_ID_FROM_SEARCH_RESPONSE>",
        "item_id": "sku_1001",
        "rank": 1,
    },
    timeout=3.0,
)

# Conversion (202 Accepted)
httpx.post(
    "${prefix}/events/conversion",
    headers=headers,
    json={
        "trace_id": "<TRACE_ID_FROM_SEARCH_RESPONSE>",
        "item_id": "sku_1001",
        "rank": 1,
        "value": 2499,
        "props": {"order_id": "ord_9001"},
    },
    timeout=3.0,
)`;
  }

  if (scenario === "ai_answer") {
    if (lang === "curl") {
      return `# Step 1: Call ${prefix}/search and read meta.ai_answer.answer_token
# Step 2: Stream SSE answer asynchronously without blocking SERP rendering
curl -N -X POST "${prefix}/ai-answer/stream" \\
  -H "Content-Type: application/json" \\
  -H "Accept: text/event-stream" \\
${authCurlLine(hasAuthKey)}  -d '{
    "answer_token": "<ANSWER_TOKEN_FROM_SEARCH_META>"
  }'

# Event sequence: meta -> delta* -> citations -> done (or abstain -> done)`;
    }
    if (lang === "ts") {
      return `import { createVerquaClient } from "@verqua/sdk";

const client = createVerquaClient({
  baseUrl: "${baseUrl}",
  projectSlug: "${slug}",${hasAuthKey ? `\n  apiKey: process.env.VERQUA_SEARCH_API_KEY,` : `\n  // apiKey: process.env.VERQUA_SEARCH_API_KEY,`}
});

// Phase 1: Render SERP immediately
const serp = await client.search({ query: "${query}", top_k: 10 });
renderSerp(serp.items);

// Phase 2: Stream AI Answer only when eligible
if (serp.meta.ai_answer?.eligible && serp.meta.ai_answer.answer_token) {
  for await (const ev of client.streamAiAnswer({
    answer_token: serp.meta.ai_answer.answer_token,
  })) {
    if (ev.type === "meta") console.log("meta", ev.profile_slug, ev.prompt_version);
    if (ev.type === "delta") appendMarkdown(ev.text);
    if (ev.type === "citations") renderCitations(ev.citations);
    if (ev.type === "abstain") hideAnswerBox(ev.reason);
    if (ev.type === "done") finishStream(ev);
  }
}`;
    }
    return `import json
import httpx

headers = {
    "Content-Type": "application/json",${hasAuthKey ? `\n    "Authorization": "Bearer <SEARCH_API_KEY>",` : `\n    # "Authorization": "Bearer <SEARCH_API_KEY>",`}
}

# Phase 1: Search & render SERP
serp = httpx.post("${prefix}/search", headers=headers, json={"query": "${query}", "top_k": 10}).json()
ticket = (serp.get("meta", {}).get("ai_answer") or {})

# Phase 2: Stream SSE events if eligible
if ticket.get("eligible") and ticket.get("answer_token"):
    with httpx.stream(
        "POST",
        "${prefix}/ai-answer/stream",
        headers={**headers, "Accept": "text/event-stream"},
        json={"answer_token": ticket["answer_token"]},
        timeout=30.0,
    ) as resp:
        for line in resp.iter_lines():
            if line.startswith("data: "):
                event = json.loads(line[6:])
                if event["type"] == "delta":
                    print(event["text"], end="", flush=True)
                elif event["type"] == "done":
                    break`;
  }

  // suggest scenario
  if (lang === "curl") {
    return `curl -X POST "${prefix}/suggest" \\
  -H "Content-Type: application/json" \\
${authCurlLine(hasAuthKey)}  -d '{
    "prefix": "降噪",
    "limit": 8,
    "locale": "zh-CN"
  }'`;
  }
  if (lang === "ts") {
    return `import { createVerquaClient } from "@verqua/sdk";

const client = createVerquaClient({
  baseUrl: "${baseUrl}",
  projectSlug: "${slug}",${hasAuthKey ? `\n  apiKey: process.env.VERQUA_SEARCH_API_KEY,` : `\n  // apiKey: process.env.VERQUA_SEARCH_API_KEY,`}
});

// Debounce input by 150-250ms before invoking suggest()
let timer: ReturnType<typeof setTimeout> | undefined;
function onInput(prefix: string) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const res = await client.suggest({ prefix, limit: 8 });
    renderSuggestions(res.items);
  }, 200);
}`;
  }
  return `import httpx

headers = {
    "Content-Type": "application/json",${hasAuthKey ? `\n    "Authorization": "Bearer <SEARCH_API_KEY>",` : `\n    # "Authorization": "Bearer <SEARCH_API_KEY>",`}
}

resp = httpx.post(
    "${prefix}/suggest",
    headers=headers,
    json={"prefix": "降噪", "limit": 8, "locale": "zh-CN"},
    timeout=1.5,
)
resp.raise_for_status()
print(resp.json()["items"])`;
}
