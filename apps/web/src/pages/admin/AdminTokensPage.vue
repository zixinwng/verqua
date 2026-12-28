<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
import {
  ElAlert,
  ElButton,
  ElCheckbox,
  ElCheckboxGroup,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElMessageBox,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { platformApi, type ApiToken } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const TOKEN_SCOPES = [
  "delivery:read",
  "experiments:read",
  "experiments:write",
  "cases:ingest",
  "eval:write",
  "admin",
] as const;

const state = useAsyncData(() => platformApi.listApiTokens(), [] as ApiToken[]);
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref("");
const oneTimeVisible = ref(false);
const oneTimeToken = ref("");
const form = reactive({
  name: "",
  scopes: [] as string[],
  expires_at: "",
});

const dialogTitle = computed(() =>
  editingId.value ? t("admin.tokens.editTitle") : t("admin.tokens.createTitle"),
);

function openCreate() {
  editingId.value = null;
  form.name = "";
  form.scopes = [];
  form.expires_at = "";
  formError.value = "";
  dialogVisible.value = true;
}

function openEdit(value: unknown) {
  const item = value as ApiToken;
  editingId.value = item.id;
  form.name = item.name;
  form.scopes = [...item.scopes];
  form.expires_at = "";
  formError.value = "";
  dialogVisible.value = true;
}

async function save() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("admin.tokens.nameRequired");
    return;
  }
  const expiresAt = form.expires_at.trim();
  if (!editingId.value && expiresAt && Number.isNaN(Date.parse(expiresAt))) {
    formError.value = t("admin.tokens.expiresInvalid");
    return;
  }
  saving.value = true;
  try {
    if (editingId.value) {
      await platformApi.updateApiToken(editingId.value, {
        name: form.name.trim(),
        scopes: [...form.scopes],
      });
      ElMessage.success(t("admin.tokens.updateSucceeded"));
      dialogVisible.value = false;
      await state.run();
    } else {
      const created = await platformApi.createApiToken({
        name: form.name.trim(),
        scopes: [...form.scopes],
        expires_at: expiresAt ? expiresAt : null,
      });
      ElMessage.success(t("admin.tokens.createSucceeded"));
      dialogVisible.value = false;
      oneTimeToken.value = created.token;
      oneTimeVisible.value = true;
      await state.run();
    }
  } catch {
    formError.value = t("admin.tokens.saveFailed");
  } finally {
    saving.value = false;
  }
}

async function copyToken() {
  const ok = await copyTextToClipboard(oneTimeToken.value);
  if (ok) {
    ElMessage.success(t("common.copied"));
  } else {
    ElMessage.error(t("admin.tokens.copyFailed"));
  }
}

async function revokeToken(value: unknown) {
  const item = value as ApiToken;
  try {
    await ElMessageBox.confirm(
      t("admin.tokens.revokeConfirmMessage", { name: item.name }),
      t("admin.tokens.revokeConfirmTitle"),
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
    await platformApi.deleteApiToken(item.id);
    ElMessage.success(t("admin.tokens.revoked"));
    await state.run();
  } catch {
    ElMessage.error(t("admin.tokens.revokeFailed"));
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-tokens-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('admin.tokens.title')"
      :subtitle="t('admin.tokens.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="token-create" @click="openCreate">
          {{ t("admin.tokens.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.tokens.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      :empty-text="t('common.empty')"
      data-test="admin-tokens-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('admin.tokens.colName')" prop="name" min-width="150" />
      <ElTableColumn :label="t('admin.tokens.colPrefix')" min-width="140">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono); font-size: 12px">
            {{ row.token_prefix }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.tokens.colScopes')" min-width="220">
        <template #default="{ row }">
          <div v-if="row.scopes.length > 0" class="sl-inline">
            <ElTag v-for="scope in row.scopes" :key="scope" type="info" effect="plain">
              {{ scope }}
            </ElTag>
          </div>
          <span v-else>—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.tokens.colExpiresAt')" width="180">
        <template #default="{ row }">
          {{ row.expires_at ? formatTime(row.expires_at) : t("admin.tokens.neverExpires") }}
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.tokens.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.tokens.colStatus')" width="110">
        <template #default="{ row }">
          <StatusBadge
            :label="
              row.revoked_at ? t('admin.tokens.statusRevoked') : t('admin.tokens.statusActive')
            "
            :tone="row.revoked_at ? 'danger' : 'success'"
          />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('common.actions')" width="180">
        <template #default="{ row }">
          <div class="sl-table-actions">
            <ElButton size="small" :data-test="`token-edit-${row.id}`" @click="openEdit(row)">
              {{ t("admin.tokens.editAction") }}
            </ElButton>
            <ElButton
              size="small"
              type="danger"
              plain
              :disabled="Boolean(row.revoked_at)"
              :data-test="`token-revoke-${row.id}`"
              @click="revokeToken(row)"
            >
              {{ t("admin.tokens.revokeAction") }}
            </ElButton>
          </div>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('admin.tokens.empty')" :description="t('admin.tokens.emptyHint')" />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="560px"
      :close-on-click-modal="false"
      data-test="token-dialog"
    >
      <ElForm label-position="top">
        <ElFormItem :label="t('admin.tokens.formName')">
          <ElInput
            v-model="form.name"
            :placeholder="t('admin.tokens.formNamePlaceholder')"
            data-test="token-form-name"
          />
        </ElFormItem>
        <ElFormItem :label="t('admin.tokens.formScopes')">
          <ElCheckboxGroup v-model="form.scopes" data-test="token-form-scopes">
            <ElCheckbox
              v-for="scope in TOKEN_SCOPES"
              :key="scope"
              :value="scope"
              :data-test="`token-scope-${scope}`"
            >
              {{ scope }}
            </ElCheckbox>
          </ElCheckboxGroup>
        </ElFormItem>
        <ElFormItem v-if="!editingId" :label="t('admin.tokens.formExpires')">
          <ElInput
            v-model="form.expires_at"
            :placeholder="t('admin.tokens.formExpiresPlaceholder')"
            data-test="token-form-expires"
          />
        </ElFormItem>
      </ElForm>
      <p v-if="formError" class="sl-form-error" role="alert" data-test="token-form-error">
        {{ formError }}
      </p>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="saving" data-test="token-form-submit" @click="save">
          {{ saving ? t("common.saving") : t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="oneTimeVisible"
      :title="t('admin.tokens.oneTimeTitle')"
      width="620px"
      :close-on-click-modal="false"
      @closed="oneTimeToken = ''"
    >
      <div class="sl-stack" data-test="token-one-time-dialog">
        <ElAlert
          type="warning"
          :closable="false"
          show-icon
          :title="t('admin.tokens.oneTimeAlertTitle')"
          :description="t('admin.tokens.oneTimeDescription')"
        />
        <div
          class="sl-inline"
          style="justify-content: space-between; align-items: center; gap: 12px"
        >
          <code
            style="
              flex: 1;
              padding: 10px 12px;
              border: 1px solid var(--line);
              border-radius: var(--radius-sm);
              background: var(--surface-raised);
              font-family: var(--font-mono);
              font-size: 12.5px;
              word-break: break-all;
              user-select: all;
            "
            >{{ oneTimeToken }}</code
          >
          <ElButton type="primary" data-test="token-one-time-copy" @click="copyToken">
            {{ t("admin.tokens.oneTimeCopyAction") }}
          </ElButton>
        </div>
      </div>
      <template #footer>
        <ElButton data-test="token-one-time-close" @click="oneTimeVisible = false">
          {{ t("admin.tokens.oneTimeCloseAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
