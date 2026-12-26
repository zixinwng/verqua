import type { PlatformDatabase } from "@verqua/platform";
import { DEMO_PROJECT_ID, type DemoSeedContext } from "./constants.js";

const DEMO_QU_DICTIONARY = [
  { term: "苹果", entity_type: "brand", required: true, weight: 3.0, target_fields: ["brand", "title"], sort_field: null, sort_order: null },
  { term: "Apple", entity_type: "brand", required: true, weight: 3.0, target_fields: ["brand", "title"], sort_field: null, sort_order: null },
  { term: "耐克", entity_type: "brand", required: true, weight: 3.0, target_fields: ["brand", "title"], sort_field: null, sort_order: null },
  { term: "索尼", entity_type: "brand", required: true, weight: 3.0, target_fields: ["brand", "title"], sort_field: null, sort_order: null },
  { term: "16 pro", entity_type: "model", required: true, weight: 3.5, target_fields: ["title"], sort_field: null, sort_order: null },
  { term: "跑步鞋", entity_type: "product", required: true, weight: 4.0, target_fields: ["title", "category"], sort_field: null, sort_order: null },
  { term: "手机壳", entity_type: "product", required: true, weight: 4.0, target_fields: ["title", "category"], sort_field: null, sort_order: null },
  { term: "手机", entity_type: "product", required: true, weight: 4.0, target_fields: ["title", "category"], sort_field: null, sort_order: null },
  { term: "黑色", entity_type: "attribute", required: false, weight: 1.2, target_fields: ["title", "attributes"], sort_field: null, sort_order: null },
  { term: "256g", entity_type: "attribute", required: false, weight: 1.2, target_fields: ["title", "attributes"], sort_field: null, sort_order: null },
  { term: "透气", entity_type: "attribute", required: false, weight: 1.2, target_fields: ["title", "attributes"], sort_field: null, sort_order: null },
  { term: "便宜", entity_type: "modifier", required: false, weight: 0, target_fields: [], sort_field: "price", sort_order: "asc" },
  { term: "最新", entity_type: "modifier", required: false, weight: 0, target_fields: [], sort_field: "publish_time", sort_order: "desc" },
  { term: "的", entity_type: "stopword", required: false, weight: 0, target_fields: [], sort_field: null, sort_order: null },
  { term: "推荐", entity_type: "stopword", required: false, weight: 0, target_fields: [], sort_field: null, sort_order: null },
] as const;

export async function seedQuData(db: PlatformDatabase, ctx: DemoSeedContext): Promise<void> {
  const existing = await db.get<{ id: string }>(
    "SELECT id FROM qu_configs WHERE project_id = ?",
    [DEMO_PROJECT_ID],
  );
  if (!existing) {
    await db.run(
      `INSERT INTO qu_configs
        (id, tenant_id, project_id, enabled, mode, external_endpoint_url, encrypted_auth_header,
         timeout_ms, min_recall_fallback, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "qucfg_demo_main",
        ctx.ids.tenantId,
        DEMO_PROJECT_ID,
        db.dialect === "sqlite" ? 1 : true,
        "builtin",
        null,
        null,
        150,
        1,
        ctx.ids.adminId,
        ctx.at,
        ctx.at,
      ],
    );
  }

  for (let i = 0; i < DEMO_QU_DICTIONARY.length; i += 1) {
    const entry = DEMO_QU_DICTIONARY[i]!;
    const found = await db.get<{ id: string }>(
      "SELECT id FROM qu_dictionary_entries WHERE project_id = ? AND term = ?",
      [DEMO_PROJECT_ID, entry.term],
    );
    if (found) continue;
    await db.run(
      `INSERT INTO qu_dictionary_entries
        (id, tenant_id, project_id, term, entity_type, required, weight,
         target_fields_json, sort_field, sort_order, enabled, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `qud_demo_${String(i + 1).padStart(2, "0")}`,
        ctx.ids.tenantId,
        DEMO_PROJECT_ID,
        entry.term,
        entry.entity_type,
        db.dialect === "sqlite" ? (entry.required ? 1 : 0) : entry.required,
        entry.weight,
        JSON.stringify(entry.target_fields),
        entry.sort_field,
        entry.sort_order,
        db.dialect === "sqlite" ? 1 : true,
        ctx.ids.adminId,
        ctx.at,
        ctx.at,
      ],
    );
  }
}
