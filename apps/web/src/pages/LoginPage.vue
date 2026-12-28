<script setup lang="ts">
import { ArrowLeft } from "@element-plus/icons-vue";
import { ElIcon, ElInput, ElButton } from "element-plus";;;
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../api/client";
import LocaleToggle from "../components/LocaleToggle.vue";
import BrandMark from "../ui-kit/BrandMark.vue";
import { resolveLandingPath } from "../router";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";

const DEMO_EMAIL = "admin@verqua.dev";
const DEMO_PASSWORD = "verqua123";
const DEMO_TENANT = "demo";

const PANEL_STEPS = [
  "login.panelStep1",
  "login.panelStep2",
  "login.panelStep3",
  "login.panelStep4",
] as const;

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const tenant = useTenantStore();

const email = ref("");
const password = ref("");
const tenantSlug = ref("");
const submitting = ref(false);
const demoSubmitting = ref(false);
const errorText = ref("");

function translateError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "invalid_credentials") return t("login.invalidCredentials");
    if (error.code === "tenant_required") return t("login.tenantRequired");
  }
  return t("login.failed");
}

async function loginWith(emailValue: string, passwordValue: string, tenantValue?: string) {
  const nextTenant = await auth.login(emailValue, passwordValue, tenantValue);
  tenant.applyTenant(nextTenant);
  await auth.fetchMe().catch(() => false);
  const redirect = typeof route.query.redirect === "string" ? route.query.redirect : null;
  const target = resolveLandingPath({
    role: auth.role,
    evalEnabled: nextTenant.enabled_modules.includes("eval"),
    redirect,
    projectRoles: auth.projectRoles,
  });
  await router.push(target);
}

async function submit() {
  errorText.value = "";
  if (!email.value.trim()) {
    errorText.value = t("login.emailRequired");
    return;
  }
  if (!password.value) {
    errorText.value = t("login.passwordRequired");
    return;
  }
  submitting.value = true;
  try {
    await loginWith(email.value.trim(), password.value, tenantSlug.value.trim() || undefined);
  } catch (error) {
    errorText.value = translateError(error);
  } finally {
    submitting.value = false;
  }
}

async function loginDemo() {
  errorText.value = "";
  demoSubmitting.value = true;
  try {
    await loginWith(DEMO_EMAIL, DEMO_PASSWORD, DEMO_TENANT);
  } catch (error) {
    errorText.value = translateError(error);
  } finally {
    demoSubmitting.value = false;
  }
}

function goHome() {
  void router.push("/");
}
</script>

<template>
  <div class="login-page" data-test="login-page">
    <div class="login-shell">
      <section class="login-main">
        <div class="login-main__top">
          <a class="sl-brand login-brand" href="/" @click.prevent="goHome">
            <BrandMark :size="28" />
            <span>{{ t("layout.brand") }}</span>
          </a>
          <div class="login-main__actions">
            <LocaleToggle />
            <ElButton size="small" text @click="goHome">
              <ElIcon :size="14" aria-hidden="true"><ArrowLeft /></ElIcon>
              {{ t("login.panelBackHome") }}
            </ElButton>
          </div>
        </div>

        <form class="login-form" @submit.prevent="submit">
          <div class="login-form__head">
            <h1 class="login-form__title">{{ t("login.title") }}</h1>
            <p class="login-form__subtitle">{{ t("login.subtitle") }}</p>
          </div>

          <div class="login-form__fields">
            <label class="sl-field" for="login-email">
              <span class="sl-field__label">{{ t('login.email') }}</span>
              <ElInput
                id="login-email"
                v-model="email"
                type="email"
                name="email"
                required
                spellcheck="false"
                enterkeyhint="next"
                autocomplete="username"
                :placeholder="t('login.emailPlaceholder')"
                data-test="login-email"
              />
            </label>
            <label class="sl-field" for="login-password">
              <span class="sl-field__label">{{ t('login.password') }}</span>
              <ElInput
                id="login-password"
                v-model="password"
                type="password"
                name="password"
                required
                show-password
                enterkeyhint="done"
                autocomplete="current-password"
                :placeholder="t('login.passwordPlaceholder')"
                data-test="login-password"
              />
            </label>
            <label class="sl-field" for="login-tenant">
              <span class="sl-field__label">{{ t('login.tenantField') }}</span>
              <ElInput
                id="login-tenant"
                v-model="tenantSlug"
                name="tenant_slug"
                spellcheck="false"
                enterkeyhint="done"
                :placeholder="t('login.tenantPlaceholder')"
                data-test="login-tenant"
              />
            </label>
          </div>

          <p
            v-if="errorText"
            class="sl-form-error login-form__error"
            role="alert"
            data-test="login-error"
          >
            {{ errorText }}
          </p>

          <ElButton
            type="primary"
            native-type="submit"
            :loading="submitting"
            data-test="login-submit"
          >
            {{ submitting ? t("login.submitting") : t("login.submit") }}
          </ElButton>
        </form>

        <div class="login-demo" data-test="login-demo-hint">
          <div class="login-demo__copy">
            <p class="login-demo__title">{{ t("login.demoTitle") }}</p>
            <p class="login-demo__hint">{{ t("login.demoHint") }}</p>
          </div>
          <ElButton
            size="small"
            :loading="demoSubmitting"
            data-test="login-demo"
            @click="loginDemo"
          >
            {{ demoSubmitting ? t("login.demoSubmitting") : t("login.demoAction") }}
          </ElButton>
        </div>
      </section>

      <aside class="login-panel" aria-hidden="true">
        <div class="login-panel__glow" />
        <div class="login-panel__top">
          <span class="login-panel__eyebrow">{{ t("login.panelEyebrow") }}</span>
          <h2 class="login-panel__title">{{ t("login.panelTitle") }}</h2>
          <p class="login-panel__body">{{ t("login.panelBody") }}</p>
        </div>
        <ol class="login-panel__steps">
          <li v-for="(step, index) in PANEL_STEPS" :key="step">
            <span class="login-panel__index">{{ String(index + 1).padStart(2, "0") }}</span>
            <span>{{ t(step) }}</span>
          </li>
        </ol>
        <p class="login-panel__footnote">{{ t("login.panelFootnote") }}</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px 20px;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

.login-shell {
  width: 100%;
  max-width: 1040px;
  display: grid;
  grid-template-columns: minmax(0, 1.02fr) minmax(0, 0.98fr);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}

.login-main {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding: 28px 36px 32px;
}

.login-main__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.login-brand {
  font-size: 18px;
}

.login-main__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 18px;
  margin-top: 8px;
}

.login-form__head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.login-form__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 30px;
  font-weight: 650;
  letter-spacing: -0.035em;
  line-height: 1.15;
  color: var(--text);
}

.login-form__subtitle {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-muted);
}

.login-form__fields {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.login-form__fields :deep(.el-input__wrapper) {
  min-height: 40px;
  height: 40px;
}

.login-form__error {
  margin: 0;
}

.login-demo {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.login-demo__copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.login-demo__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 650;
  color: var(--text);
}

.login-demo__hint {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-muted);
}

.login-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 28px;
  padding: 40px 38px;
  background: var(--surface-raised);
  border-left: 1px solid var(--line);
  color: var(--text);
  overflow: hidden;
}

.login-panel__glow {
  display: none;
}

.login-panel__top,
.login-panel__steps,
.login-panel__footnote {
  position: relative;
}

.login-panel__top {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.login-panel__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 400;
  letter-spacing: 0.02em;
  color: var(--accent-on-tint);
}

.login-panel__eyebrow::before {
  content: "";
  width: 14px;
  height: 1.5px;
  border-radius: 1px;
  background: var(--accent);
}

.login-panel__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(26px, 2.8vw, 34px);
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.035em;
  color: var(--text);
}

.login-panel__body {
  margin: 0;
  max-width: 34ch;
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--text-muted);
}

.login-panel__steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-top: 1px solid var(--line);
}

.login-panel__steps li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13.5px;
  color: var(--text-secondary, var(--text-muted));
}

.login-panel__index {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 400;
  color: var(--accent-on-tint);
}

.login-panel__footnote {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
}

@media (max-width: 880px) {
  .login-shell {
    grid-template-columns: 1fr;
  }

  .login-panel {
    display: none;
  }

  .login-main {
    padding: 24px 22px 26px;
  }
}
</style>
