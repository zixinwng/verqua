<script setup lang="ts">
import { ArrowLeft } from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../api/client";
import AppButton from "../ui-kit/AppButton.vue";
import AppInput from "../ui-kit/AppInput.vue";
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
  const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "/overview";
  await router.push(redirect);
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
            <span class="sl-brand__mark" aria-hidden="true">{{ t("layout.brandMark") }}</span>
            <span>{{ t("layout.brand") }}</span>
          </a>
          <button type="button" class="sl-button sl-button--ghost sl-button--sm" @click="goHome">
            <ElIcon :size="14" aria-hidden="true"><ArrowLeft /></ElIcon>
            {{ t("login.panelBackHome") }}
          </button>
        </div>

        <form class="login-form" @submit.prevent="submit">
          <div class="login-form__head">
            <h1 class="login-form__title">{{ t("login.title") }}</h1>
            <p class="login-form__subtitle">{{ t("login.subtitle") }}</p>
          </div>

          <div class="login-form__fields">
            <AppInput
              v-model="email"
              :label="t('login.email')"
              type="email"
              name="email"
              autocomplete="username"
              :placeholder="t('login.emailPlaceholder')"
              test-id="login-email"
            />
            <AppInput
              v-model="password"
              :label="t('login.password')"
              type="password"
              name="password"
              autocomplete="current-password"
              :placeholder="t('login.passwordPlaceholder')"
              test-id="login-password"
            />
            <AppInput
              v-model="tenantSlug"
              :label="t('login.tenantField')"
              name="tenant_slug"
              :placeholder="t('login.tenantPlaceholder')"
              test-id="login-tenant"
            />
          </div>

          <p
            v-if="errorText"
            class="sl-form-error login-form__error"
            role="alert"
            data-test="login-error"
          >
            {{ errorText }}
          </p>

          <AppButton variant="primary" size="md" type="submit" :loading="submitting" data-test="login-submit">
            {{ submitting ? t("login.submitting") : t("login.submit") }}
          </AppButton>
        </form>

        <div class="login-demo" data-test="login-demo-hint">
          <div class="login-demo__copy">
            <p class="login-demo__title">{{ t("login.demoTitle") }}</p>
            <p class="login-demo__hint">{{ t("login.demoHint") }}</p>
          </div>
          <AppButton
            variant="secondary"
            size="sm"
            :loading="demoSubmitting"
            test-id="login-demo"
            @click="loginDemo"
          >
            {{ demoSubmitting ? t("login.demoSubmitting") : t("login.demoAction") }}
          </AppButton>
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
  background:
    radial-gradient(820px 480px at 100% 0%, var(--accent-soft), transparent 62%),
    radial-gradient(620px 380px at 0% 100%, var(--highlight-soft), transparent 58%),
    var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

.login-shell {
  width: 100%;
  max-width: 1080px;
  display: grid;
  grid-template-columns: minmax(0, 1.02fr) minmax(0, 0.98fr);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-popover);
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
  border: 1px dashed var(--line-strong);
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
  background: var(--ink);
  color: var(--on-ink);
  overflow: hidden;
}

.login-panel__glow {
  position: absolute;
  right: -120px;
  top: -120px;
  width: 360px;
  height: 360px;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--accent) 48%, transparent), transparent 68%);
  pointer-events: none;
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
  font-family: var(--font-display);
  font-size: 12px;
  font-weight: 600;
  color: var(--highlight);
}

.login-panel__eyebrow::before {
  content: "";
  width: 18px;
  height: 2px;
  border-radius: 2px;
  background: var(--signal);
}

.login-panel__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(28px, 3vw, 38px);
  font-weight: 650;
  line-height: 1.14;
  letter-spacing: -0.035em;
  color: var(--on-ink);
}

.login-panel__body {
  margin: 0;
  max-width: 34ch;
  font-size: 13.5px;
  line-height: 1.75;
  color: color-mix(in srgb, var(--on-ink) 68%, transparent);
}

.login-panel__steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-top: 1px solid color-mix(in srgb, var(--on-ink) 16%, transparent);
}

.login-panel__steps li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--on-ink) 16%, transparent);
  font-size: 13.5px;
  color: color-mix(in srgb, var(--on-ink) 82%, transparent);
}

.login-panel__index {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--highlight);
}

.login-panel__footnote {
  margin: 0;
  font-size: 12px;
  color: color-mix(in srgb, var(--on-ink) 52%, transparent);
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
