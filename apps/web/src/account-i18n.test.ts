import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_MODULES, getStoredToken } from "./api/client";
import { LOCALE_STORAGE_KEY, setLocale } from "./i18n";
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
  setLocale("zh-CN");
  window.localStorage.clear();
  document.documentElement.lang = "zh-CN";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

function accountText(wrapper: VueWrapper, testId: string): string {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper.text();
  const element = document.body.querySelector(`[data-test="${testId}"]`);
  expect(element, `missing ${testId}`).not.toBeNull();
  return element!.textContent ?? "";
}

function accountElement(wrapper: VueWrapper, testId: string): Element | null {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper.element;
  return document.body.querySelector(`[data-test="${testId}"]`);
}

const projectRoles = [
  {
    project_id: "proj_main",
    project_slug: "main",
    project_name: "主搜",
    role: "project_admin",
  },
  {
    project_id: "proj_alpha",
    project_slug: "alpha",
    project_name: "Alpha",
    role: "annotator",
  },
];

function meHandler(roles = projectRoles) {
  return (url: string) => {
    if (url === "/api/platform/auth/me") {
      return {
        body: {
          auth: { type: "user", id: "u1", userId: "u1", tenantId: "tenant-1", role: "admin" },
          user: {
            id: "u1",
            email: "admin@example.com",
            name: "管理员",
            created_at: "2026-12-15T00:00:00.000Z",
          },
          tenant: {
            id: "tenant-1",
            slug: "demo",
            name: "演示租户",
            enabled_modules: [...ALL_MODULES],
          },
          project_roles: roles,
        },
      };
    }
    return undefined;
  };
}

async function openAccountDialog(ctx: ReturnType<typeof createTestApp>, wrapper: VueWrapper) {
  await wrapper.find('[data-test="user-name"]').trigger("click");
  await flushPromises();
  expect(accountElement(wrapper, "account-dialog")).not.toBeNull();
  expect(ctx.auth.role).toBe("admin");
}

describe("account self-service dialog", () => {
  it("opens from the header username and shows profile, project roles and password form", async () => {
    const fetchMock = installFetchMock((url) => meHandler()(url) ?? defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    const trigger = wrapper.find('[data-test="user-name"]');
    expect(trigger.element.tagName).toBe("BUTTON");

    await openAccountDialog(ctx, wrapper);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/me",
      expect.objectContaining({ method: "GET" }),
    );
    expect(accountText(wrapper, "account-dialog")).toContain("账号设置");
    expect(accountText(wrapper, "account-email")).toContain("admin@example.com");
    expect(accountText(wrapper, "account-tenant-role")).toContain("租户管理员");
    expect(accountText(wrapper, "account-project-proj_main")).toContain("主搜");
    expect(accountText(wrapper, "account-project-proj_main")).toContain("main");
    expect(accountText(wrapper, "account-project-proj_main")).toContain("项目管理员");
    expect(accountText(wrapper, "account-project-proj_alpha")).toContain("Alpha");
    expect(accountText(wrapper, "account-project-proj_alpha")).toContain("标注员");
    expect(accountElement(wrapper, "account-current-password")).not.toBeNull();
    expect(accountElement(wrapper, "account-password-submit")).not.toBeNull();
  });

  it("shows an empty state when the user has no project roles", async () => {
    installFetchMock((url) => meHandler([])(url) ?? defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await openAccountDialog(ctx, wrapper);

    expect(accountText(wrapper, "account-project-roles-empty")).toContain("暂无可查看的项目权限");
  });

  it("submits the password change, stores the rotated token and clears the form", async () => {
    let changedBody: unknown = null;
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/platform/auth/change-password" && init.method === "POST") {
        changedBody = JSON.parse(String(init.body));
        return {
          body: {
            ok: true,
            token: "vqsess.rotated",
            token_type: "bearer",
            expires_in: 604800,
          },
        };
      }
      return meHandler()(url) ?? defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await openAccountDialog(ctx, wrapper);

    await field(wrapper, "account-current-password").setValue("old-pass1");
    await field(wrapper, "account-new-password").setValue("new-pass123");
    await field(wrapper, "account-confirm-password").setValue("new-pass123");
    await wrapper.find('[data-test="account-password-submit"]').trigger("click");
    await flushPromises();

    expect(changedBody).toEqual({
      current_password: "old-pass1",
      new_password: "new-pass123",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/change-password",
      expect.objectContaining({ method: "POST" }),
    );
    expect(ctx.auth.token).toBe("vqsess.rotated");
    expect(getStoredToken()).toBe("vqsess.rotated");
    expect(accountText(wrapper, "account-password-success")).toContain("密码已修改");
    expect((field(wrapper, "account-current-password").element as HTMLInputElement).value).toBe("");
    expect((field(wrapper, "account-new-password").element as HTMLInputElement).value).toBe("");
    expect((field(wrapper, "account-confirm-password").element as HTMLInputElement).value).toBe("");
  });

  it("validates password confirmation locally and maps API rejection errors", async () => {
    let apiError = "invalid_current_password";
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/platform/auth/change-password" && init.method === "POST") {
        return { status: 400, body: { error: apiError } };
      }
      return meHandler()(url) ?? defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await openAccountDialog(ctx, wrapper);

    await field(wrapper, "account-current-password").setValue("old-pass1");
    await field(wrapper, "account-new-password").setValue("new-pass123");
    await field(wrapper, "account-confirm-password").setValue("different123");
    await wrapper.find('[data-test="account-password-submit"]').trigger("click");
    await flushPromises();
    expect(accountText(wrapper, "account-password-error")).toContain("两次输入的新密码不一致");
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/platform/auth/change-password"),
      ),
    ).toBe(false);

    await field(wrapper, "account-confirm-password").setValue("new-pass123");
    await wrapper.find('[data-test="account-password-submit"]').trigger("click");
    await flushPromises();
    expect(accountText(wrapper, "account-password-error")).toContain("当前密码不正确");
    expect(ctx.auth.token).toBe("test-token");

    apiError = "weak_password";
    await wrapper.find('[data-test="account-password-submit"]').trigger("click");
    await flushPromises();
    expect(accountText(wrapper, "account-password-error")).toContain("新密码不符合强度要求");
    expect(ctx.auth.token).toBe("test-token");
  });
});

function loginHandler(options: {
  role: string;
  enabledModules: string[];
  token?: string;
  email?: string;
  name?: string;
  projectRoles?: Array<{
    project_id: string;
    project_slug: string;
    project_name: string;
    role: string;
  }>;
}) {
  return (url: string, init: RequestInit) => {
    if (url === "/api/platform/auth/login" && init.method === "POST") {
      return {
        body: {
          token: options.token ?? "fresh-token",
          token_type: "bearer",
          expires_in: 3600,
          user: {
            id: "u-login",
            email: options.email ?? "annotator@example.com",
            name: options.name ?? "标注员",
            created_at: "2026-12-15T00:00:00.000Z",
          },
          tenant: {
            id: "tenant-login",
            slug: "demo",
            name: "演示租户",
            enabled_modules: options.enabledModules,
            settings: {},
            created_at: "2026-12-15T00:00:00.000Z",
            updated_at: "2026-12-15T00:00:00.000Z",
          },
          role: options.role,
        },
      };
    }
    if (url.includes("/api/eval/projects/") && url.includes("/tasks/next")) {
      return {
        body: {
          task: null,
          qualification: "exempt",
          pending_count: 0,
          suspend_reason: null,
        },
      };
    }
    if (url === "/api/platform/auth/me") {
      return {
        body: {
          auth: {
            type: "user",
            id: "u-login",
            userId: "u-login",
            tenantId: "tenant-login",
            role: options.role,
          },
          user: {
            id: "u-login",
            email: options.email ?? "annotator@example.com",
            name: options.name ?? "标注员",
            created_at: "2026-12-15T00:00:00.000Z",
          },
          tenant: {
            id: "tenant-login",
            slug: "demo",
            name: "演示租户",
            enabled_modules: options.enabledModules,
          },
          project_roles: options.projectRoles ?? [],
        },
      };
    }
    return defaultMockHandler(url);
  };
}

async function submitLoginForm(wrapper: VueWrapper) {
  await field(wrapper, "login-email").setValue("annotator@example.com");
  await field(wrapper, "login-password").setValue("annotator-pass1");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
}

describe("role-aware post-login landing", () => {
  it("lands an annotator on /eval/tasks when eval is enabled", async () => {
    const fetchMock = installFetchMock(
      loginHandler({ role: "annotator", enabledModules: ["eval", "cases"] }),
    );
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/login");
    await submitLoginForm(wrapper);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/login",
      expect.objectContaining({ method: "POST" }),
    );
    expect(ctx.router.currentRoute.value.path).toBe("/eval/tasks");
  });

  it("lands a tenant viewer with project-level annotator role on /eval/tasks when eval is enabled", async () => {
    installFetchMock(
      loginHandler({
        role: "viewer",
        email: "annotator@verqua.dev",
        enabledModules: ["eval", "cases"],
        projectRoles: [
          {
            project_id: "proj_demo_main",
            project_slug: "main-search",
            project_name: "主搜",
            role: "annotator",
          },
        ],
      }),
    );
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/login");
    await submitLoginForm(wrapper);

    expect(ctx.auth.role).toBe("viewer");
    expect(ctx.auth.projectRoles).toHaveLength(1);
    expect(ctx.router.currentRoute.value.path).toBe("/eval/tasks");
  });

  it("lands on /assistant when annotator eval is disabled or for other roles", async () => {
    installFetchMock(loginHandler({ role: "annotator", enabledModules: ["cases"] }));
    const disabledCtx = createTestApp({ authenticated: false });
    const disabledWrapper = await mountAt(disabledCtx, "/login");
    await submitLoginForm(disabledWrapper);
    expect(disabledCtx.router.currentRoute.value.path).toBe("/assistant");

    installFetchMock(
      loginHandler({
        role: "editor",
        enabledModules: ["eval", "cases"],
        email: "editor@example.com",
        name: "编辑者",
      }),
    );
    const editorCtx = createTestApp({ authenticated: false });
    const editorWrapper = await mountAt(editorCtx, "/login");
    await submitLoginForm(editorWrapper);
    expect(editorCtx.router.currentRoute.value.path).toBe("/assistant");
  });

  it("honors an explicit internal redirect for annotators", async () => {
    installFetchMock(loginHandler({ role: "annotator", enabledModules: ["eval", "cases"] }));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/login?redirect=%2Fcases%2Fitems");
    await submitLoginForm(wrapper);

    expect(ctx.router.currentRoute.value.path).toBe("/cases/items");
  });
});

describe("locale switching UI", () => {
  it("switches the login page between Chinese and English and persists the choice", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/login");

    const toggle = wrapper.find('[data-test="locale-toggle"]');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toBe("EN");
    expect(wrapper.find("h1").text()).toBe("登录 Verqua");

    await toggle.trigger("click");
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("Sign in to Verqua");
    expect(wrapper.find('[data-test="locale-toggle"]').text()).toBe("中文");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");

    await wrapper.find('[data-test="locale-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("登录 Verqua");
    expect(wrapper.find('[data-test="locale-toggle"]').text()).toBe("EN");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  it("provides the locale toggle on the landing page", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    const toggle = wrapper.find('[data-test="locale-toggle"]');
    expect(toggle.exists()).toBe(true);
    await toggle.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Try the Demo Console");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("switches the authenticated console header and navigation labels", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const toggle = wrapper.find('[data-test="locale-toggle"]');
    expect(toggle.exists()).toBe(true);
    await toggle.trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="topnav-evaluation"]').text()).toContain("Evaluation");
    expect(wrapper.find('[data-test="topnav-governance"]').text()).toContain("Quality Governance");
    expect(wrapper.find('[data-test="topnav-overview"]').text()).toContain("Overview");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
  });
});

describe("resolveLandingPath", () => {
  it("resolves role, module and redirect precedence safely", async () => {
    const routerModule = await import("./router");
    const resolveLandingPath = (
      routerModule as unknown as {
        resolveLandingPath?: (options: {
          role: string;
          evalEnabled: boolean;
          redirect?: string | null;
          projectRoles?: Array<{
            project_id: string;
            project_slug: string;
            project_name: string;
            role: string;
          }>;
        }) => string;
      }
    ).resolveLandingPath;
    expect(typeof resolveLandingPath).toBe("function");
    const resolve = resolveLandingPath!;
    expect(resolve({ role: "annotator", evalEnabled: true })).toBe("/eval/tasks");
    expect(resolve({ role: "annotator", evalEnabled: false })).toBe("/assistant");
    expect(resolve({ role: "admin", evalEnabled: true })).toBe("/assistant");
    expect(resolve({ role: "viewer", evalEnabled: true })).toBe("/assistant");
    expect(
      resolve({ role: "annotator", evalEnabled: true, redirect: "/cases/items?import=1" }),
    ).toBe("/cases/items?import=1");
    expect(
      resolve({ role: "annotator", evalEnabled: true, redirect: "//evil.example/path" }),
    ).toBe("/eval/tasks");
    expect(
      resolve({ role: "annotator", evalEnabled: true, redirect: "https://evil.example" }),
    ).toBe("/eval/tasks");
    expect(resolve({ role: "annotator", evalEnabled: true, redirect: "" })).toBe("/eval/tasks");
  });

  it("resolves project-level annotator assignments for tenant viewer accounts", async () => {
    const { resolveLandingPath: resolve } = await import("./router");
    const annotatorAssignment = [
      {
        project_id: "proj_demo_main",
        project_slug: "main-search",
        project_name: "主搜",
        role: "annotator",
      },
    ];

    expect(resolve({ role: "viewer", evalEnabled: true, projectRoles: annotatorAssignment })).toBe(
      "/eval/tasks",
    );
    expect(
      resolve({
        role: "viewer",
        evalEnabled: true,
        redirect: "https://evil.example",
        projectRoles: annotatorAssignment,
      }),
    ).toBe("/eval/tasks");
    expect(resolve({ role: "viewer", evalEnabled: false, projectRoles: annotatorAssignment })).toBe(
      "/assistant",
    );
    expect(
      resolve({
        role: "viewer",
        evalEnabled: true,
        redirect: "/cases/items?import=1",
        projectRoles: annotatorAssignment,
      }),
    ).toBe("/cases/items?import=1");
    expect(
      resolve({
        role: "viewer",
        evalEnabled: true,
        projectRoles: [
          ...annotatorAssignment,
          { project_id: "proj_p2", project_slug: "p2", project_name: "P2", role: "project_admin" },
        ],
      }),
    ).toBe("/assistant");
    expect(resolve({ role: "editor", evalEnabled: true, projectRoles: annotatorAssignment })).toBe(
      "/assistant",
    );
    expect(
      resolve({
        role: "viewer",
        evalEnabled: true,
        projectRoles: [
          { project_id: "proj_demo_main", project_slug: "main-search", project_name: "主搜", role: "viewer" },
        ],
      }),
    ).toBe("/assistant");
  });
});
