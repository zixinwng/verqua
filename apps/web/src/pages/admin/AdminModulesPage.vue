<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ElButton, ElForm, ElFormItem, ElInput, ElMessage } from "element-plus";
import { ALL_MODULES, platformApi, type EnabledModule } from "../../api/client";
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
const tenantName = ref(tenant.tenantName);
const tenantSlug = ref(tenant.tenantSlug);
const savingTenant = ref(false);
const tenantFormError = ref("");

watch(
  () => tenant.enabledModules,
  (modules) => {
    draft.value = [...modules];
  },
  { deep: true },
);

watch(
  () => [tenant.tenantName, tenant.tenantSlug] as const,
  ([name, slug]) => {
    tenantName.value = name;
    tenantSlug.value = slug;
  },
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

async function saveTenant() {
  tenantFormError.value = "";
  if (!tenantName.value.trim()) {
    tenantFormError.value = t("admin.modules.tenantNameRequired");
    return;
  }
  if (!tenantSlug.value.trim()) {
    tenantFormError.value = t("admin.modules.tenantSlugRequired");
    return;
  }
  savingTenant.value = true;
  try {
    const updated = await platformApi.updateTenant({
      name: tenantName.value.trim(),
      slug: tenantSlug.value.trim(),
    });
    tenant.applyTenant(updated);
    ElMessage.success(t("admin.modules.tenantSaveSucceeded"));
  } catch {
    tenantFormError.value = t("admin.modules.tenantSaveFailed");
    ElMessage.error(t("admin.modules.tenantSaveFailed"));
  } finally {
    savingTenant.value = false;
  }
}

onMounted(() => {
  if (!tenant.loaded) {
    void tenant.load().then(() => {
      draft.value = [...tenant.enabledModules];
      tenantName.value = tenant.tenantName;
      tenantSlug.value = tenant.tenantSlug;
    });
  } else {
    tenantName.value = tenant.tenantName;
    tenantSlug.value = tenant.tenantSlug;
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
      <h2 class="sl-card__title">{{ t("admin.modules.moduleSectionTitle") }}</h2>
      <p class="sl-card__description">{{ t("admin.modules.saveHint") }}</p>
      <div
        v-for="module in ALL_MODULES"
        :key="module"
        class="sl-card"
        :data-test="`module-row-${module}`"
      >
        <div class="sl-inline" style="justify-content: space-between; align-items: flex-start">
          <div>
            <h3 class="sl-card__title">{{ t(`modules.${module}.name`) }}</h3>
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
      <p v-if="errorText" class="sl-form-error" role="alert" data-test="modules-error">{{
        errorText
      }}</p>
    </section>

    <section class="sl-card sl-stack" data-test="tenant-settings">
      <div>
        <h2 class="sl-card__title">{{ t("admin.modules.tenantSectionTitle") }}</h2>
        <p class="sl-card__description">{{ t("admin.modules.tenantSectionDescription") }}</p>
      </div>
      <ElForm label-position="top">
        <ElFormItem :label="t('admin.modules.tenantNameLabel')">
          <ElInput
            v-model="tenantName"
            :placeholder="t('admin.modules.tenantNamePlaceholder')"
            data-test="tenant-name-input"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.modules.tenantSlugLabel')">
          <ElInput
            v-model="tenantSlug"
            :placeholder="t('admin.modules.tenantSlugPlaceholder')"
            data-test="tenant-slug-input"
          />
        </ElFormItem>
      </ElForm>
      <p
        v-if="tenantFormError"
        class="sl-form-error"
        role="alert"
        data-test="tenant-form-error"
      >
        {{ tenantFormError }}
      </p>
      <div class="sl-inline">
        <ElButton
          type="primary"
          :loading="savingTenant"
          data-test="tenant-save"
          @click="saveTenant"
        >
          {{
            savingTenant
              ? t("admin.modules.tenantSaving")
              : t("admin.modules.tenantSaveAction")
          }}
        </ElButton>
      </div>
    </section>
  </div>
</template>
