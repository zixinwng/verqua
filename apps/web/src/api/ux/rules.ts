import { apiRequest } from "../client";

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
}

/** UX rules helpers that build on the shared API client without widening it. */
export const rulesUxApi = {
  getScopeOptions(query: { project_id?: string } = {}) {
    return apiRequest<RuleScopeOptionsResponse>("/api/rules/scope-options", { query });
  },
};
