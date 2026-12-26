import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import ConnectorSchemaEditor from "./components/admin/ConnectorSchemaEditor.vue";
import QueryUnderstandingTraceBar from "./components/rules/QueryUnderstandingTraceBar.vue";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: "zh-CN",
    messages: { "zh-CN": zhCN, "en-US": enUS },
  });
}

describe("search core web enhancements", () => {
  it("ConnectorSchemaEditor introspects index mapping and opens centered dry-run dialog", async () => {
    installFetchMock((url, init) => {
      if (url === "/api/platform/connectors/introspect" && init.method === "POST") {
        return {
          body: {
            index: "products",
            raw_fields: [],
            sample_docs: [],
            warnings: [],
            recommended_schema: [
              {
                logical_name: "price",
                source_path: "price_cent",
                query_field: "price_cent",
                es_type: "number",
                filterable: true,
                feature_eligible: true,
                transform: { scale: 0.01 },
              },
            ],
          },
        };
      }
      if (url === "/api/platform/connectors/dry-run" && init.method === "POST") {
        return {
          body: {
            dsl: { query: { bool: { must: [{ multi_match: { query: "iphone" } }] } } },
            raw_hits: [{ _id: "1", _source: { price_cent: 799900 } }],
            mapped_items: [{ item_id: "1", title: "iPhone 16 Pro", price: 7999 }],
            total: 1,
            took_ms: 5,
            warnings: [],
            pushed_down_rule_ids: [],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const wrapper = mount(ConnectorSchemaEditor, {
      props: {
        modelValue: [],
        connectorType: "elasticsearch",
        baseUrl: "https://es.test",
        index: "products",
      },
      global: { plugins: [makeI18n()] },
    });

    await wrapper.find('[data-test="connector-introspect-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual([
      [
        expect.objectContaining({
          logical_name: "price",
          transform: { scale: 0.01 },
        }),
      ],
    ]);

    await wrapper.find('[data-test="connector-dryrun-btn"]').trigger("click");
    await flushPromises();
    const rawQueryEl = document.body.querySelector('[data-test="connector-dryrun-query"]') as HTMLElement | null;
    expect(rawQueryEl).toBeTruthy();
    const queryInput = (rawQueryEl!.tagName === "INPUT"
      ? rawQueryEl
      : rawQueryEl!.querySelector("input")) as HTMLInputElement;
    expect(queryInput).toBeTruthy();
    queryInput.value = "iphone";
    queryInput.dispatchEvent(new Event("input"));
    const runBtn = document.body.querySelector('[data-test="connector-dryrun-run-btn"]') as HTMLButtonElement;
    runBtn.click();
    await flushPromises();
    expect(document.body.textContent).toContain("iPhone 16 Pro");
    expect(document.body.textContent).toContain("¥7999");
  });

  it("QueryUnderstandingTraceBar renders rewrite, term chips, synonyms, sort and ES DSL dialog", async () => {
    const wrapper = mount(QueryUnderstandingTraceBar, {
      props: {
        rawQuery: "平果 黑色 16pro 便宜",
        effectiveQuery: "苹果 黑色 16 pro 便宜",
        parsedQuery: {
          raw_query: "平果 黑色 16pro 便宜",
          normalized_query: "苹果 黑色 16 pro 便宜",
          terms: [
            { text: "苹果", entity_type: "brand", required: true, weight: 3, synonyms: ["Apple"] },
            { text: "黑色", entity_type: "attribute", required: false, weight: 1.2 },
          ],
          extracted_sort: { field: "price", order: "asc" },
        },
        esDslPreview: { query: { bool: { must: [] } } },
      },
      global: { plugins: [makeI18n()] },
    });

    expect(wrapper.find('[data-test="qu-trace-rewrite"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Apple");
    expect(wrapper.find('[data-test="qu-trace-sort"]').text()).toContain("price asc");

    await wrapper.find('[data-test="qu-view-dsl-btn"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelector('[data-test="es-dsl-preview-dialog"]')).toBeTruthy();
    expect(document.body.textContent).toContain('"bool"');
  });

  it("renders RulesQueryUnderstandingPage and loads dictionary & config", async () => {
    installFetchMock((url) => {
      if (url.includes("/api/qu/projects/") && url.endsWith("/config")) {
        return {
          body: {
            item: {
              id: "qu1",
              tenant_id: "ten_demo",
              project_id: "proj_demo_main",
              enabled: true,
              mode: "builtin",
              external_endpoint_url: null,
              has_auth_secret: false,
              timeout_ms: 150,
              min_recall_fallback: 1,
              last_health_status: null,
              last_latency_ms: null,
              last_checked_at: null,
              updated_at: "2026-12-25T00:00:00.000Z",
            },
          },
        };
      }
      if (url.includes("/api/qu/projects/") && url.includes("/dictionary")) {
        return {
          body: {
            items: [
              {
                id: "qud1",
                tenant_id: "ten_demo",
                project_id: "proj_demo_main",
                term: "苹果",
                entity_type: "brand",
                required: true,
                weight: 3,
                target_fields: ["brand", "title"],
                sort_field: null,
                sort_order: null,
                enabled: true,
                created_by: "usr",
                created_at: "2026-12-25T00:00:00.000Z",
                updated_at: "2026-12-25T00:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/query-understanding");
    await flushPromises();
    expect(wrapper.find('[data-test="rules-qu-page"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("苹果");
  });
});
