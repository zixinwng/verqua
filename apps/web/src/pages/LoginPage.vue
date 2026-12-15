<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../api/client";
import AppButton from "../ui-kit/AppButton.vue";
import AppInput from "../ui-kit/AppInput.vue";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const tenant = useTenantStore();

const email = ref("");
const password = ref("");
const tenantSlug = ref("");
const submitting = ref(false);
const errorText = ref("");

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
    const nextTenant = await auth.login(email.value.trim(), password.value, tenantSlug.value.trim() || undefined);
    tenant.applyTenant(nextTenant);
    const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "/overview";
    await router.push(redirect);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === "invalid_credentials") errorText.value = t("login.invalidCredentials");
      else if (error.code === "tenant_required") errorText.value = t("login.tenantRequired");
      else errorText.value = t("login.failed");
    } else {
      errorText.value = t("login.failed");
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="sl-login" data-test="login-page">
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
  </div>
</template>
