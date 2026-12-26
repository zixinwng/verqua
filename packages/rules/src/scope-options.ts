import type { ConnectorFieldMapping } from "@verqua/shared";

export interface RuleScopeShopOption {
  id: string;
  name: string;
  type?: string;
}

export interface RuleScopeCategoryOption {
  name: string;
  sub_categories: string[];
}

export interface RuleScopeOptionsResponse {
  shops: RuleScopeShopOption[];
  categories: RuleScopeCategoryOption[];
  schema_fields?: ConnectorFieldMapping[];
}

export interface RuleScopeCatalogProduct {
  category: string;
  shop_id: string;
  attributes?: Readonly<Record<string, unknown>> | null;
}

const SUB_CATEGORY_KEYS = [
  "子类",
  "sub_category",
  "subcategory",
  "category_l2",
  "category_l3",
  "二级类目",
  "三级类目",
] as const;

function attributeText(
  attributes: Readonly<Record<string, unknown>> | null | undefined,
  key: string,
): string {
  const value = attributes?.[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Derives shop and category-tree options for rule scope pickers from catalog
 * products (demo catalog or connector metadata). Deterministic ordering keeps
 * picker output stable across calls.
 */
export function buildRuleScopeOptions(
  products: readonly RuleScopeCatalogProduct[],
): RuleScopeOptionsResponse {
  const shops = new Map<string, RuleScopeShopOption>();
  const categories = new Map<string, Set<string>>();
  for (const product of products) {
    const shopId = typeof product.shop_id === "string" ? product.shop_id.trim() : "";
    if (shopId && !shops.has(shopId)) {
      const name = attributeText(product.attributes, "shop_name") || shopId;
      const type = attributeText(product.attributes, "shop_type");
      shops.set(shopId, { id: shopId, name, ...(type ? { type } : {}) });
    }
    const category = typeof product.category === "string" ? product.category.trim() : "";
    if (!category) continue;
    const subs = categories.get(category) ?? new Set<string>();
    for (const key of SUB_CATEGORY_KEYS) {
      const sub = attributeText(product.attributes, key);
      if (sub) subs.add(sub);
    }
    categories.set(category, subs);
  }
  return {
    shops: [...shops.values()].sort(
      (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
    ),
    categories: [...categories.entries()]
      .map(([name, subs]) => ({
        name,
        sub_categories: [...subs].sort((left, right) => left.localeCompare(right)),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
}
