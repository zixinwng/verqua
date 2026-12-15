import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  ApiError,
  getStoredToken,
  platformApi,
  setStoredToken,
  type SessionUser,
  type Tenant,
} from "../api/client";

export const useAuthStore = defineStore("auth", () => {
  const token = ref<string | null>(getStoredToken());
  const user = ref<SessionUser | null>(null);
  const role = ref<string>("");
  const loaded = ref(false);

  const hasToken = computed(() => Boolean(token.value));

  function applySession(nextToken: string, nextUser: SessionUser, nextRole: string) {
    token.value = nextToken;
    user.value = nextUser;
    role.value = nextRole;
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
      if (res.user) user.value = res.user;
      role.value = res.auth.role ?? role.value;
      loaded.value = true;
      return true;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        logout();
      }
      return false;
    }
  }

  function logout() {
    token.value = null;
    user.value = null;
    role.value = "";
    loaded.value = false;
    setStoredToken(null);
  }

  return { token, user, role, loaded, hasToken, applySession, login, fetchMe, logout };
});
