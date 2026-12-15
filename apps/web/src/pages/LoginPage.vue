<script setup lang="ts">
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
</script>

<template>
  <div class="sl-login" data-test="login-page">
    <div class="login-stack">
      <form class="sl-login__card" @submit.prevent="submit">
        <div class="sl-brand">
          <span class="sl-brand__mark" aria-hidden="true">{{ t("layout.brandMark") }}</span>
          <span>{{ t("layout.brand") }}</span>
        </div>
        <div>
          <h1 class="sl-page-header__title">{{ t("login.title") }}</h1>
          <p class="sl-page-header__subtitle">{{ t("login.subtitle") }}</p>
        </div>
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
        <p v-if="errorText" class="sl-form-error" role="alert" data-test="login-error">{{ errorText }}</p>
        <AppButton variant="primary" type="submit" :loading="submitting" data-test="login-submit">
          {{ submitting ? t("login.submitting") : t("login.submit") }}
        </AppButton>
      </form>

      <div class="sl-login__card login-demo" data-test="login-demo-hint">
        <p class="login-demo__title">{{ t("login.demoTitle") }}</p>
        <p class="login-demo__hint">{{ t("login.demoHint") }}</p>
        <AppButton
          variant="secondary"
          :loading="demoSubmitting"
          test-id="login-demo"
          @click="loginDemo"
        >
          {{ demoSubmitting ? t("login.demoSubmitting") : t("login.demoAction") }}
        </AppButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-stack {
  width: 100%;
  max-width: var(--content-form);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.login-stack .sl-login__card {
  max-width: none;
}

.login-demo {
  gap: 8px;
  padding: 18px 28px;
  background: var(--surface-raised);
}

.login-demo__title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.login-demo__hint {
  margin: 0 0 4px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-muted);
}
</style>
