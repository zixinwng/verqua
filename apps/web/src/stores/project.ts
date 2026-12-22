import { computed, ref } from "vue";
import { defineStore } from "pinia";
import {
  platformApi,
  type CreateSearchProjectBody,
  type SearchProject,
  type UpdateSearchProjectBody,
} from "../api/client";

const STORAGE_KEY = "verqua-active-project";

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
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);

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

  function setActiveProject(idOrSlug: string) {
    const matched = projects.value.find((p) => p.id === idOrSlug || p.slug === idOrSlug);
    const nextId = matched ? matched.id : idOrSlug;
    activeProjectId.value = nextId;
    writeStoredProjectId(nextId);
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
    loaded.value = false;
    error.value = null;
    writeStoredProjectId("");
  }

  return {
    projects,
    activeProjectId,
    activeProject,
    loaded,
    loading,
    error,
    load,
    setActiveProject,
    createProject,
    updateProject,
    reset,
  };
});
