import { computed, ref } from "vue";
import { defineStore } from "pinia";
import {
  DEFAULT_PROJECT_AI_CAPABILITIES,
  platformApi,
  type CreateSearchProjectBody,
  type ProjectAiCapabilities,
  type ProjectAiCapabilityKey,
  type SearchProject,
  type UpdateSearchProjectBody,
} from "../api/client";

const STORAGE_KEY = "verqua-active-project";
const ALL_PROJECTS_STORAGE_KEY = "verqua-all-projects";

/** Value used by the global top-bar project switcher for the organization-wide view. */
export const ALL_PROJECTS_VALUE = "all";

function readStoredProjectId(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredProjectId(id: string): void {
  try {
    if (id) window.localStorage.setItem(STORAGE_KEY, id);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage unavailable
  }
}

function readStoredAllProjects(): boolean {
  try {
    return window.localStorage.getItem(ALL_PROJECTS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredAllProjects(enabled: boolean): void {
  try {
    if (enabled) window.localStorage.setItem(ALL_PROJECTS_STORAGE_KEY, "1");
    else window.localStorage.removeItem(ALL_PROJECTS_STORAGE_KEY);
  } catch {
    // storage unavailable
  }
}

function readQueryProjectSlug(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get("project")?.trim() ?? "";
  } catch {
    return "";
  }
}

export const useProjectStore = defineStore("project", () => {
  const projects = ref<SearchProject[]>([]);
  const activeProjectId = ref<string>(readStoredProjectId());
  const allProjects = ref<boolean>(readStoredAllProjects());
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const isAllProjects = computed(() => allProjects.value);

  const activeProject = computed<SearchProject | null>(() => {
    const list = projects.value;
    if (list.length === 0) return null;
    return (
      list.find((p) => p.id === activeProjectId.value || p.slug === activeProjectId.value) ??
      list.find((p) => p.is_default) ??
      list[0] ??
      null
    );
  });

  const activeProjectAiCapabilities = computed<ProjectAiCapabilities>(() => ({
    ...DEFAULT_PROJECT_AI_CAPABILITIES,
    ...(activeProject.value?.ai_capabilities ?? {}),
  }));

  function isAiCapabilityEnabled(key: ProjectAiCapabilityKey): boolean {
    if (isAllProjects.value) {
      if (key === "search_ai_answer") {
        return projects.value.some((p) =>
          Boolean((p.ai_capabilities?.enabled ?? true) && p.ai_capabilities?.search_ai_answer),
        );
      }
      return true;
    }
    const caps = activeProjectAiCapabilities.value;
    return caps.enabled && caps[key];
  }

  const isSearchAiAnswerEnabled = computed(() => isAiCapabilityEnabled("search_ai_answer"));

  function setActiveProject(idOrSlug: string) {
    const matched = projects.value.find((p) => p.id === idOrSlug || p.slug === idOrSlug);
    const nextId = matched ? matched.id : idOrSlug;
    activeProjectId.value = nextId;
    allProjects.value = false;
    writeStoredProjectId(nextId);
    writeStoredAllProjects(false);
  }

  function setAllProjects() {
    if (!activeProjectId.value) {
      const fallback = projects.value.find((p) => p.is_default) ?? projects.value[0] ?? null;
      if (fallback) {
        activeProjectId.value = fallback.id;
        writeStoredProjectId(fallback.id);
      }
    }
    allProjects.value = true;
    writeStoredAllProjects(true);
  }

  async function load() {
    if (loading.value) return;
    loading.value = true;
    error.value = null;
    try {
      const list = await platformApi.listProjects({ status: "active" });
      projects.value = list;
      const querySlug = readQueryProjectSlug();
      if (querySlug) {
        const fromQuery = list.find((p) => p.slug === querySlug || p.id === querySlug);
        if (fromQuery) {
          setActiveProject(fromQuery.id);
          loaded.value = true;
          return;
        }
      }
      const existing = list.find(
        (p) => p.id === activeProjectId.value || p.slug === activeProjectId.value,
      );
      if (existing) {
        activeProjectId.value = existing.id;
      } else {
        const fallback = list.find((p) => p.is_default) ?? list[0] ?? null;
        activeProjectId.value = fallback?.id ?? "";
        writeStoredProjectId(activeProjectId.value);
      }
      if (list.length === 0 && allProjects.value) {
        allProjects.value = false;
        writeStoredAllProjects(false);
      }
      loaded.value = true;
    } catch (err) {
      error.value = err instanceof Error ? err.message : "failed to load projects";
    } finally {
      loading.value = false;
    }
  }

  async function createProject(body: CreateSearchProjectBody) {
    const created = await platformApi.createProject(body);
    projects.value = [...projects.value, created];
    if (created.is_default || !activeProjectId.value) {
      setActiveProject(created.id);
    }
    return created;
  }

  async function updateProject(id: string, body: UpdateSearchProjectBody) {
    const updated = await platformApi.updateProject(id, body);
    projects.value = projects.value.map((p) => (p.id === id ? updated : p));
    return updated;
  }

  function reset() {
    projects.value = [];
    activeProjectId.value = "";
    allProjects.value = false;
    loaded.value = false;
    error.value = null;
    writeStoredProjectId("");
    writeStoredAllProjects(false);
  }

  return {
    projects,
    activeProjectId,
    allProjects,
    isAllProjects,
    activeProject,
    activeProjectAiCapabilities,
    isAiCapabilityEnabled,
    isSearchAiAnswerEnabled,
    loaded,
    loading,
    error,
    load,
    setActiveProject,
    setAllProjects,
    createProject,
    updateProject,
    reset,
  };
});
