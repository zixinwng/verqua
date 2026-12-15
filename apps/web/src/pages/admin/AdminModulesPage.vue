<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ALL_MODULES, type EnabledModule } from "../../api/client";
import { useTenantStore } from "../../stores/tenant";
import AppButton from "../../ui-kit/AppButton.vue";
import AppSwitch from "../../ui-kit/AppSwitch.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const tenant = useTenantStore();
const draft = ref<EnabledModule[]>([...tenant.enabledModules]);
const saving = ref(false);
const message = ref("");
const errorText = ref("");

watch(
  () => tenant.enabledModules,
  (modules) => {
    draft.value = [...modules];
  },
  { deep: true },
);

function setDraft(module: EnabledModule, enabled: boolean) {
  draft.value = enabled
    ? [...draft.value.filter((item) => item !== module), module]
    : draft.value.filter((item) => item !== module);
}

function isDraftEnabled(module: EnabledModule): boolean {
  return draft.value.includes(module);
}

async function save() {
  saving.value = true;
  message.value = "";
  errorText.value = "";
  try {
    await tenant.setEnabledModules(draft.value);
    message.value = t("admin.modules.saveSucceeded");
  } catch {
    errorText.value = t("admin.modules.saveFailed");
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  if (!tenant.loaded) {
    void tenant.load().then(() => {
      draft.value = [...tenant.enabledModules];
    });
  }
});
</script>

<template>
  <div class="sl-stack" data-test="admin-modules-page">
    <PageHeader
      :eyebrow="t('admin.modules.eyebrow')"
      :title="t('admin.modules.title')"
      :subtitle="t('admin.modules.subtitle')"
    />
    <ErrorState
      v-if="tenant.error && !tenant.loaded"
      :title="t('common.loadingFailed')"
      :description="t('admin.modules.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="tenant.load(true)"
    />
    <section class="sl-card sl-stack" data-test="modules-list">
      <p class="sl-card__description">{{ t("admin.modules.saveHint") }}</p>
      <div
        v-for="module in ALL_MODULES"
        :key="module"
        class="sl-card"
        :data-test="`module-row-${module}`"
      >
        <div class="sl-inline" style="justify-content: space-between; align-items: flex-start">
          <div>
            <h2 class="sl-card__title">{{ t(`modules.${module}.name`) }}</h2>
            <p class="sl-card__description">{{ t(`modules.${module}.description`) }}</p>
          </div>
          <AppSwitch
            :model-value="isDraftEnabled(module)"
            :label="isDraftEnabled(module) ? t('common.enabled') : t('common.disabled')"
            :test-id="`module-toggle-${module}`"
            @update:model-value="(value) => setDraft(module, value)"
          />
        </div>
      </div>
      <div class="sl-inline">
        <AppButton variant="primary" :loading="saving" test-id="modules-save" @click="save">
          {{ saving ? t("admin.modules.saving") : t("admin.modules.saveAction") }}
        </AppButton>
      </div>
      <p v-if="message" class="sl-banner sl-banner--success" role="status" data-test="modules-success">
        {{ message }}
      </p>
      <p v-if="errorText" class="sl-form-error" role="alert" data-test="modules-error">{{ errorText }}</p>
    </section>
  </div>
</template>
