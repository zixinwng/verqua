<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from "element-plus";
import { platformApi } from "../../api/client";
import { useTenantStore } from "../../stores/tenant";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const router = useRouter();
const tenant = useTenantStore();
const tenantName = ref(tenant.tenantName);
const tenantSlug = ref(tenant.tenantSlug);
const savingTenant = ref(false);
const tenantFormError = ref("");

watch(
  () => [tenant.tenantName, tenant.tenantSlug] as const,
  ([name, slug]) => {
    tenantName.value = name;
    tenantSlug.value = slug;
  },
);

async function saveTenant() {
  tenantFormError.value = "";
  if (!tenantName.value.trim()) {
    tenantFormError.value = t("admin.organization.tenantNameRequired");
    return;
  }
  if (!tenantSlug.value.trim()) {
    tenantFormError.value = t("admin.organization.tenantSlugRequired");
    return;
  }
  savingTenant.value = true;
  try {
    const updated = await platformApi.updateTenant({
      name: tenantName.value.trim(),
      slug: tenantSlug.value.trim(),
    });
    tenant.applyTenant(updated);
    ElMessage.success(t("admin.organization.tenantSaveSucceeded"));
  } catch {
    tenantFormError.value = t("admin.organization.tenantSaveFailed");
    ElMessage.error(t("admin.organization.tenantSaveFailed"));
  } finally {
    savingTenant.value = false;
  }
}

function goProjects() {
  void router.push("/admin/projects");
}

onMounted(() => {
  if (!tenant.loaded) {
    void tenant.load().then(() => {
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
  <div class="sl-stack" data-test="admin-organization-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('admin.organization.title')"
      :subtitle="t('admin.organization.subtitle')"
    />
    <ErrorState
      v-if="tenant.error && !tenant.loaded"
      :title="t('common.loadingFailed')"
      :description="t('admin.organization.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="tenant.load(true)"
    />

    <section class="sl-card sl-stack" data-test="tenant-settings">
      <div>
        <h2 class="sl-card__title">{{ t("admin.organization.tenantSectionTitle") }}</h2>
        <p class="sl-card__description">{{ t("admin.organization.tenantSectionDescription") }}</p>
      </div>
      <ElForm label-position="top">
        <ElFormItem :label="t('admin.organization.tenantNameLabel')">
          <ElInput
            v-model="tenantName"
            :placeholder="t('admin.organization.tenantNamePlaceholder')"
            data-test="tenant-name-input"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.organization.tenantSlugLabel')">
          <ElInput
            v-model="tenantSlug"
            :placeholder="t('admin.organization.tenantSlugPlaceholder')"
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
              ? t("admin.organization.tenantSaving")
              : t("admin.organization.tenantSaveAction")
          }}
        </ElButton>
      </div>
    </section>

    <ElAlert
      type="info"
      :closable="false"
      show-icon
      :title="t('admin.organization.aiMigrationTitle')"
      :description="t('admin.organization.aiMigrationDesc')"
      data-test="org-ai-migration-notice"
    >
      <div style="margin-top: 8px">
        <ElButton
          size="small"
          type="primary"
          plain
          data-test="org-go-projects"
          @click="goProjects"
        >
          {{ t("admin.organization.goProjects") }}
        </ElButton>
      </div>
    </ElAlert>
  </div>
</template>
