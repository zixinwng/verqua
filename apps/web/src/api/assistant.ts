import { apiRequest } from "./client";

export interface AssistantConversation {
  id: string;
  project_id: string | null;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface AssistantStoredMessage {
  id: string;
  role: "user" | "assistant" | "system";
  parts: unknown[];
  usage: Record<string, unknown> | null;
  created_at: string;
}

export interface AssistantConversationDetail {
  conversation: AssistantConversation;
  messages: AssistantStoredMessage[];
}

export const assistantApi = {
  listConversations(query: { project_id?: string; limit?: number; offset?: number } = {}) {
    return apiRequest<{ items: AssistantConversation[] }>(
      "/api/platform/assistant/conversations",
      { query },
    );
  },
  getConversation(id: string) {
    return apiRequest<AssistantConversationDetail>(
      `/api/platform/assistant/conversations/${encodeURIComponent(id)}`,
    );
  },
  deleteConversation(id: string) {
    return apiRequest<{ deleted: boolean; id: string }>(
      `/api/platform/assistant/conversations/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },
};
