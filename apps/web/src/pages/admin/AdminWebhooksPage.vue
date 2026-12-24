<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { platformApi, type OutboundWebhook } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const WEBHOOK_EVENT_OPTIONS = [
  "eval.round.completed",
  "eval.gate.completed",
  "cases.cluster.handoff",
  "cases.routing.ticket_created",
  "rules.ruleset.published",
  "rules.gate.completed",
  "experiments.concluded",
];

const state = useAsyncData(
  () => platformApi.listOutboundWebhooks(),
  [] as OutboundWebhook[],
);
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref("");
const togglingId = ref("");
const form = reactive({
  name: "",
  url: "",
  secret: "",
  events: [] as string[],
  enabled: true,
});

const dialogTitle = computed(() =>
  editingId.value ? t("admin.webhooks.editTitle") : t("admin.webhooks.createTitle"),
);

function openCreate() {
  editingId.value = null;
  form.name = "";
  form.url = "";
  form.secret = "";
  form.events = [];
  form.enabled = true;
  formError.value = "";
  dialogVisible.value = true;
}

function openEdit(value: unknown) {
  const item = value as OutboundWebhook;
  editingId.value = item.id;
  form.name = item.name;
  form.url = item.url;
  form.secret = "";
  form.events = [...item.events];
  form.enabled = item.enabled;
  formError.value = "";
  dialogVisible.value = true;
}

async function save() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("admin.webhooks.nameRequired");
    return;
  }
  const url = form.url.trim();
  if (!/^https?:\/\//iu.test(url)) {
    formError.value = t("admin.webhooks.urlRequired");
    return;
  }
  const secret = form.secret.trim();
  if (!editingId.value && !secret) {
    formError.value = t("admin.webhooks.secretRequired");
    return;
  }
  saving.value = true;
  try {
    if (editingId.value) {
      await platformApi.updateOutboundWebhook(editingId.value, {
        name: form.name.trim(),
        url,
        events: [...form.events],
        enabled: form.enabled,
        ...(secret ? { secret } : {}),
      });
      ElMessage.success(t("admin.webhooks.updateSucceeded"));
    } else {
      await platformApi.createOutboundWebhook({
        name: form.name.trim(),
        url,
        secret,
        events: [...form.events],
        enabled: form.enabled,
      });
      ElMessage.success(t("admin.webhooks.createSucceeded"));
    }
    dialogVisible.value = false;
    await state.run();
  } catch {
    formError.value = t("admin.webhooks.saveFailed");
  } finally {
    saving.value = false;
  }
}

async function toggleEnabled(value: unknown, enabled: boolean) {
  const item = value as OutboundWebhook;
  togglingId.value = item.id;
  try {
    await platformApi.updateOutboundWebhook(item.id, { enabled });
    await state.run();
  } catch {
    ElMessage.error(t("admin.webhooks.toggleFailed"));
  } finally {
    togglingId.value = "";
  }
}

async function removeWebhook(value: unknown) {
  const item = value as OutboundWebhook;
  try {
    await ElMessageBox.confirm(
      t("admin.webhooks.deleteConfirmMessage", { name: item.name }),
      t("admin.webhooks.deleteConfirmTitle"),
      {
        confirmButtonText: t("common.confirm"),
        cancelButtonText: t("common.cancel"),
        type: "warning",
      },
    );
  } catch {
    return;
  }
  try {
    await platformApi.deleteOutboundWebhook(item.id);
    ElMessage.success(t("admin.webhooks.deleted"));
    await state.run();
  } catch {
    ElMessage.error(t("admin.webhooks.deleteFailed"));
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-webhooks-page">
    <PageHeader
      :eyebrow="t('admin.webhooks.eyebrow')"
      :title="t('admin.webhooks.title')"
      :subtitle="t('admin.webhooks.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="webhook-create" @click="openCreate">
          {{ t("admin.webhooks.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.webhooks.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      :empty-text="t('common.empty')"
      data-test="admin-webhooks-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('admin.webhooks.colName')" prop="name" min-width="150" />
      <ElTableColumn :label="t('admin.webhooks.colUrl')" min-width="240">
        <template #default="{ row }">
          <span class="length-chip" style="font-family: var(--font-mono); font-size: 12px">
            {{ row.url }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.webhooks.colEvents')" min-width="240">
        <template #default="{ row }">
          <div v-if="row.events.length > 0" class="sl-inline">
            <ElTag v-for="eventName in row.events" :key="eventName" type="info" effect="plain">
              {{ eventName }}
            </ElTag>
          </div>
          <span v-else>—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.webhooks.colEnabled')" width="130">
        <template #default="{ row }">
          <ElSwitch
            :model-value="Boolean(row.enabled)"
            :loading="togglingId === row.id"
            :aria-label="t('admin.webhooks.colEnabled')"
            :data-test="`webhook-enabled-${row.id}`"
            @change="(value) => toggleEnabled(row, Boolean(value))"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('common.actions')" width="180">
        <template #default="{ row }">
          <div class="sl-inline">
            <ElButton size="small" :data-test="`webhook-edit-${row.id}`" @click="openEdit(row)">
              {{ t("admin.webhooks.editAction") }}
            </ElButton>
            <ElButton
              size="small"
              type="danger"
              plain
              :data-test="`webhook-delete-${row.id}`"
              @click="removeWebhook(row)"
            >
              {{ t("admin.webhooks.deleteAction") }}
            </ElButton>
          </div>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState
          :title="t('admin.webhooks.empty')"
          :description="t('admin.webhooks.emptyHint')"
        />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="600px"
      :close-on-click-modal="false"
      data-test="webhook-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('admin.webhooks.formName')">
          <ElInput
            v-model="form.name"
            :placeholder="t('admin.webhooks.formNamePlaceholder')"
            data-test="webhook-form-name"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.webhooks.formUrl')">
          <ElInput
            v-model="form.url"
            :placeholder="t('admin.webhooks.formUrlPlaceholder')"
            data-test="webhook-form-url"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.webhooks.formSecret')">
          <ElInput
            v-model="form.secret"
            type="password"
            show-password
            :placeholder="
              editingId
                ? t('admin.webhooks.formSecretEditPlaceholder')
                : t('admin.webhooks.formSecretPlaceholder')
            "
            data-test="webhook-form-secret"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.webhooks.formEvents')">
          <ElSelect
            v-model="form.events"
            multiple
            filterable
            allow-create
            default-first-option
            style="width: 100%"
            :placeholder="t('admin.webhooks.formEventsPlaceholder')"
            data-test="webhook-form-events"
          >
            <ElOption
              v-for="eventName in WEBHOOK_EVENT_OPTIONS"
              :key="eventName"
              :label="eventName"
              :value="eventName"
            />
          </ElSelect>
        </ElFormItem>
        <ElFormItem :label="t('admin.webhooks.formEnabled')">
          <ElSwitch v-model="form.enabled" data-test="webhook-form-enabled" />
        </ElFormItem>
      </ElForm>
      <p v-if="formError" class="sl-form-error" role="alert" data-test="webhook-form-error">
        {{ formError }}
      </p>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="saving" data-test="webhook-form-submit" @click="save">
          {{ saving ? t("common.saving") : t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
