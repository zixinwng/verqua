/**
 * Verqua AI Answer Protocol v1 external service adapter (SSE & JSON modes).
 */

import { fetchWithTimeout } from "../http.js";
import type {
  AiAnswerCitation,
  AiAnswerExternalProtocol,
  AiAnswerStreamEvent,
} from "./types.js";

export interface ExternalAiAnswerInput {
  endpointUrl: string;
  protocol?: AiAnswerExternalProtocol;
  authHeader?: string | null;
  query: string;
  traceId: string;
  citations: AiAnswerCitation[];
  locale?: string;
  timeoutMs?: number;
  ttftTimeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export async function* streamExternalAiAnswer(
  input: ExternalAiAnswerInput,
): AsyncGenerator<
  | { kind: "delta"; text: string }
  | { kind: "citations"; citations: AiAnswerCitation[] }
  | { kind: "abstain"; reason: string }
  | { kind: "error"; code: string; message: string },
  void,
  void
> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = input.timeoutMs ?? 8000;
  const ttftTimeoutMs = input.ttftTimeoutMs ?? timeoutMs;
  const controller = new AbortController();
  const totalTimer = setTimeout(() => controller.abort(new Error("total_timeout")), timeoutMs);
  (totalTimer as unknown as { unref?: () => void }).unref?.();
  let ttftTimer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => controller.abort(new Error("ttft_timeout")),
    ttftTimeoutMs,
  );
  (ttftTimer as unknown as { unref?: () => void }).unref?.();
  const onParentAbort = () => controller.abort(input.signal?.reason);
  if (input.signal) {
    if (input.signal.aborted) controller.abort(input.signal.reason);
    else input.signal.addEventListener("abort", onParentAbort, { once: true });
  }
  const clearTtft = () => {
    if (ttftTimer) {
      clearTimeout(ttftTimer);
      ttftTimer = null;
    }
  };
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept:
      input.protocol === "verqua_ai_answer_v1_json"
        ? "application/json"
        : "text/event-stream, application/json",
  };
  if (input.authHeader) headers.authorization = input.authHeader;

  let res: Response;
  try {
    res = await fetchImpl(input.endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        protocol: "verqua_ai_answer_v1",
        query: input.query,
        trace_id: input.traceId,
        locale: input.locale ?? "zh-CN",
        context: input.citations,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTtft();
    clearTimeout(totalTimer);
    input.signal?.removeEventListener("abort", onParentAbort);
    const reason =
      controller.signal.aborted &&
      String(controller.signal.reason ?? "").includes("ttft_timeout")
        ? "ttft_timeout"
        : "external_unreachable";
    yield {
      kind: "error",
      code: reason,
      message: err instanceof Error ? err.message : String(err),
    };
    return;
  }

  if (!res.ok) {
    clearTtft();
    clearTimeout(totalTimer);
    input.signal?.removeEventListener("abort", onParentAbort);
    yield {
      kind: "error",
      code: `external_http_${res.status}`,
      message: `external AI answer service returned ${res.status}`,
    };
    return;
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream") && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/u);
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          let eventName = "delta";
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/u)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length === 0) continue;
          const raw = dataLines.join("\n");
          if (raw === "[DONE]") return;
          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            if (eventName === "abstain" || parsed.abstained === true) {
              clearTtft();
              yield {
                kind: "abstain",
                reason: String(parsed.reason ?? "external_abstained"),
              };
              return;
            }
            if (eventName === "citations" && Array.isArray(parsed.citations)) {
              yield { kind: "citations", citations: parsed.citations as AiAnswerCitation[] };
              continue;
            }
            const deltaText =
              typeof parsed.text === "string"
                ? parsed.text
                : typeof parsed.delta === "string"
                  ? parsed.delta
                  : "";
            if (deltaText) {
              clearTtft();
              yield { kind: "delta", text: deltaText };
            }
          } catch {
            if (eventName === "delta" && raw) {
              clearTtft();
              yield { kind: "delta", text: raw };
            }
          }
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        const isTtft = String(controller.signal.reason ?? "").includes("ttft_timeout");
        yield {
          kind: "error",
          code: isTtft ? "ttft_timeout" : "total_timeout",
          message: err instanceof Error ? err.message : String(err),
        };
      }
    } finally {
      clearTtft();
      clearTimeout(totalTimer);
      input.signal?.removeEventListener("abort", onParentAbort);
      reader.releaseLock();
    }
    return;
  }

  // JSON mode
  try {
    const payload = (await res.json()) as Record<string, unknown>;
    clearTtft();
    if (payload.abstained === true) {
      yield {
        kind: "abstain",
        reason: String(payload.abstain_reason ?? payload.reason ?? "external_abstained"),
      };
      return;
    }
    if (Array.isArray(payload.citations)) {
      yield { kind: "citations", citations: payload.citations as AiAnswerCitation[] };
    }
    const text = String(payload.answer_text ?? payload.answer ?? payload.text ?? "");
    if (text) yield { kind: "delta", text };
  } catch (err) {
    yield {
      kind: "error",
      code: controller.signal.aborted && String(controller.signal.reason ?? "").includes("ttft_timeout")
        ? "ttft_timeout"
        : "external_invalid_json",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTtft();
    clearTimeout(totalTimer);
    input.signal?.removeEventListener("abort", onParentAbort);
  }
}

export function formatSseEvent(event: AiAnswerStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
