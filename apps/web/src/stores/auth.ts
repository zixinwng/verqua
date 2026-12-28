import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  ApiError,
  getStoredToken,
  platformApi,
  setStoredToken,
  type ChangePasswordResponse,
  type ProjectRoleAssignment,
  type SessionUser,
  type Tenant,
} from "../api/client";
import { useExperimentDetailCacheStore } from "./experimentDetail";

export const useAuthStore = defineStore("auth", () => {
  const token = ref<string | null>(getStoredToken());
  const user = ref<SessionUser | null>(null);
  const role = ref<string>("");
  const projectRoles = ref<ProjectRoleAssignment[]>([]);
  const loaded = ref(false);

  const hasToken = computed(() => Boolean(token.value));

  function applySession(nextToken: string, nextUser: SessionUser, nextRole: string) {
    useExperimentDetailCacheStore().invalidateAll();
    token.value = nextToken;
    user.value = nextUser;
    role.value = nextRole;
    projectRoles.value = [];
    loaded.value = true;
    setStoredToken(nextToken);
  }

  async function login(email: string, password: string, tenantSlug?: string): Promise<Tenant> {
    const res = await platformApi.login({
      email,
      password,
      ...(tenantSlug ? { tenant_slug: tenantSlug } : {}),
    });
    applySession(res.token, res.user, res.role);
    return res.tenant;
  }

  async function fetchMe(): Promise<boolean> {
    if (!token.value) return false;
    try {
      const res = await platformApi.me();
      if (!user.value && res.user) user.value = res.user;
      if (!role.value) role.value = res.auth.role ?? role.value;
      projectRoles.value = res.project_roles ?? [];
      loaded.value = true;
      return true;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        logout();
      }
      return false;
    }
  }

  async function changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<ChangePasswordResponse> {
    const res = await platformApi.changePassword({
      current_password: currentPassword,
      new_password: newPassword,
    });
    if (res.token) {
      token.value = res.token;
      setStoredToken(res.token);
    }
    return res;
  }

  function logout() {
    useExperimentDetailCacheStore().invalidateAll();
    token.value = null;
    user.value = null;
    role.value = "";
    projectRoles.value = [];
    loaded.value = false;
    setStoredToken(null);
  }

  return {
    token,
    user,
    role,
    projectRoles,
    loaded,
    hasToken,
    applySession,
    login,
    fetchMe,
    changePassword,
    logout,
  };
});
