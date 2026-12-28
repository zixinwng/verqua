<script setup lang="ts">
import { ElButton, ElDialog, ElMessage, ElMessageBox, ElTable, ElTableColumn, ElSelect, ElOption, ElInput } from "element-plus";;;
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  platformApi,
  type ProjectMember,
  type ProjectRole,
  type SearchProject,
  type TenantMember,
  type UserRole,
} from "../../api/client";
import { useAuthStore } from "../../stores/auth";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const auth = useAuthStore();

const TENANT_ROLES: UserRole[] = ["owner", "admin", "editor", "annotator", "viewer"];
const PROJECT_ROLES: ProjectRole[] = ["project_admin", "editor", "annotator", "viewer"];

const members = ref<TenantMember[]>([]);
const projects = ref<SearchProject[]>([]);
const loading = ref(false);
const loadError = ref("");

const dialogVisible = ref(false);
const saving = ref(false);
const formError = ref("");
const form = reactive({
  email: "",
  name: "",
  role: "editor" as UserRole,
  password: "",
});

const projectDialogVisible = ref(false);
const activeMember = ref<TenantMember | null>(null);
const projectId = ref("");
const projectRole = ref<ProjectRole>("editor");
const assigning = ref(false);
const projectMembers = ref<ProjectMember[]>([]);

const canManageOwners = computed(() => auth.role === "owner");
const activeMemberLabel = computed(() => activeMember.value?.name || activeMember.value?.email || "");
const projectDialogTitle = computed(() =>
  activeMemberLabel.value
    ? `${t("uxStandards.admin.memberProjectTitle")} · ${activeMemberLabel.value}`
    : t("uxStandards.admin.memberProjectTitle"),
);
const activeProject = computed(
  () => projects.value.find((project) => project.id === projectId.value) ?? null,
);
const visibleProjectMembers = computed(() => {
  const userId = activeMember.value?.user_id;
  if (!userId) return [];
  return projectMembers.value.filter((member) => member.user_id === userId);
});

function roleLabel(role: string): string {
  const key = `adminMembers.roles.${role}`;
  const translated = t(key);
  return translated === key ? role : translated;
}

async function loadAll() {
  loading.value = true;
  loadError.value = "";
  try {
    const [memberList, projectList] = await Promise.all([
      platformApi.listMembers(),
      platformApi.listProjects(),
    ]);
    members.value = memberList;
    projects.value = projectList;
  } catch {
    loadError.value = t("adminMembers.loadFailed");
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  form.email = "";
  form.name = "";
  form.role = "editor";
  form.password = "";
  formError.value = "";
  dialogVisible.value = true;
}

async function createMember() {
  formError.value = "";
  if (!form.email.trim()) {
    formError.value = t("adminMembers.emailRequired");
    return;
  }
  saving.value = true;
  try {
    await platformApi.createMember({
      email: form.email.trim(),
      name: form.name.trim() || undefined,
      role: form.role,
      ...(form.password ? { password: form.password } : {}),
    });
    ElMessage.success(t("adminMembers.createSucceeded"));
    dialogVisible.value = false;
    await loadAll();
  } catch {
    formError.value = t("adminMembers.createFailed");
  } finally {
    saving.value = false;
  }
}

async function updateRole(member: TenantMember, value: string) {
  try {
    const result = await platformApi.updateMemberRole(member.user_id, value as UserRole);
    members.value = members.value.map((item) =>
      item.user_id === member.user_id ? result.item : item,
    );
    ElMessage.success(t("adminMembers.updateSucceeded"));
  } catch {
    ElMessage.error(t("adminMembers.updateFailed"));
    await loadAll();
  }
}

async function removeMember(member: TenantMember) {
  try {
    await ElMessageBox.confirm(
      t("adminMembers.deleteConfirmMessage", {
        name: member.name || member.email,
        email: member.email,
      }),
      t("adminMembers.deleteConfirmTitle"),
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
    await platformApi.deleteMember(member.user_id);
    ElMessage.success(t("adminMembers.deleteSucceeded"));
    await loadAll();
  } catch {
    ElMessage.error(t("adminMembers.deleteFailed"));
  }
}

async function loadProjectMembers() {
  if (!projectId.value) {
    projectMembers.value = [];
    return;
  }
  try {
    projectMembers.value = await platformApi.listProjectMembers(projectId.value);
  } catch {
    projectMembers.value = [];
  }
}

async function openProjects(member: TenantMember) {
  activeMember.value = member;
  projectDialogVisible.value = true;
  projectRole.value = "editor";
  projectId.value = projects.value[0]?.id ?? "";
  projectMembers.value = [];
  await loadProjectMembers();
}

async function assignRole() {
  const member = activeMember.value;
  if (!member || !projectId.value) return;
  assigning.value = true;
  try {
    await platformApi.upsertProjectMember(projectId.value, {
      user_id: member.user_id,
      role: projectRole.value,
    });
    ElMessage.success(t("adminMembers.assignSucceeded"));
    await loadProjectMembers();
  } catch {
    ElMessage.error(t("adminMembers.assignFailed"));
  } finally {
    assigning.value = false;
  }
}

async function removeProjectMember(member: ProjectMember) {
  if (!projectId.value) return;
  const projectLabel = activeProject.value
    ? `${activeProject.value.name} (${activeProject.value.slug})`
    : projectId.value;
  try {
    await ElMessageBox.confirm(
      t("adminMembers.removeProjectMemberConfirmMessage", {
        name: member.name || member.email,
        email: member.email,
        project: projectLabel,
      }),
      t("adminMembers.removeProjectMemberConfirmTitle"),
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
    await platformApi.removeProjectMember(projectId.value, member.user_id);
    ElMessage.success(t("adminMembers.removeProjectMemberSucceeded"));
    await loadProjectMembers();
  } catch {
    ElMessage.error(t("adminMembers.assignFailed"));
  }
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="admin-members-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('adminMembers.title')"
      :subtitle="t('adminMembers.subtitle')"
    />

    <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
      <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>
      <span />
      <ElButton type="primary" data-test="member-create" @click="openCreate">
        {{ t("adminMembers.createAction") }}
      </ElButton>
    </div>

    <section class="sl-card">
      <ElTable v-loading="loading" :data="members" data-test="admin-members-table">
        <ElTableColumn prop="name" :label="t('adminMembers.colName')" min-width="130" />
        <ElTableColumn prop="email" :label="t('adminMembers.colEmail')" min-width="200" />
        <ElTableColumn :label="t('adminMembers.colRole')" width="170">
          <template #default="{ row }">
            <ElSelect
              class="sl-w-xs"
              :model-value="row.role"
              :disabled="!canManageOwners && ['owner', 'admin'].includes(row.role)"
              :data-test="`member-role-${row.user_id}`"
              @update:model-value="updateRole(row as TenantMember, $event)"
              size="small"
              :placeholder="t('adminMembers.formRole')"
            >
              <ElOption v-for="role in TENANT_ROLES" :key="role" :value="role" :label="roleLabel(role)" />
            </ElSelect>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('adminMembers.colCreated')" min-width="170">
          <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('adminMembers.colActions')" min-width="200">
          <template #default="{ row }">
            <div class="sl-table-actions">
              <ElButton
                size="small"
                :data-test="`member-projects-${row.user_id}`"
                @click="openProjects(row as TenantMember)"
              >
                {{ t("adminMembers.projectsAction") }}
              </ElButton>
              <ElButton
                size="small"
                type="danger"
                plain
                :data-test="`member-delete-${row.user_id}`"
                @click="removeMember(row as TenantMember)"
              >
                {{ t("adminMembers.deleteAction") }}
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
        <template #empty>
          <span>{{ t("adminMembers.empty") }}</span>
        </template>
      </ElTable>
    </section>

    <ElDialog v-model="dialogVisible" :title="t('adminMembers.formTitle')" width="520px">
      <div class="sl-stack" data-test="member-form-dialog">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("adminMembers.formEmail") }}</span>
          <ElInput v-model="form.email" data-test="member-form-email" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("adminMembers.formName") }}</span>
          <ElInput v-model="form.name" data-test="member-form-name" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("adminMembers.formRole") }}</span>
          <ElSelect
            v-model="form.role"
            data-test="member-form-role"
            :placeholder="t('adminMembers.formRole')"
          >
            <ElOption v-for="role in TENANT_ROLES" :key="role" :value="role" :label="roleLabel(role)" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("adminMembers.formPassword") }}</span>
          <ElInput v-model="form.password" type="password" data-test="member-form-password" />
        </label>
        <p v-if="formError" class="sl-form-error" role="alert">{{ formError }}</p>
      </div>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="saving"
          data-test="member-form-submit"
          @click="createMember"
        >
          {{ saving ? t("adminMembers.saving") : t("adminMembers.formSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog v-model="projectDialogVisible" :title="projectDialogTitle" width="560px">
      <div class="sl-stack" data-test="member-project-dialog">
        <p class="sl-field__hint">
          {{ t("uxStandards.admin.memberProjectHint", { name: activeMemberLabel }) }}
        </p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("adminMembers.projectLabel") }}</span>
          <ElSelect
            v-model="projectId"
            data-test="project-member-project"
            @change="loadProjectMembers"
            :placeholder="t('adminMembers.projectLabel')"
          >
            <ElOption v-for="project in projects" :key="project.id" :value="project.id" :label="project.name + ' (' + project.slug + ')'" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("adminMembers.projectRoleLabel") }}</span>
          <ElSelect
            v-model="projectRole"
            data-test="project-member-role"
            :placeholder="t('adminMembers.projectRoleLabel')"
          >
            <ElOption v-for="role in PROJECT_ROLES" :key="role" :value="role" :label="roleLabel(role)" />
          </ElSelect>
        </label>
        <div class="sl-inline">
          <ElButton
            type="primary"
            :loading="assigning"
            data-test="project-member-assign"
            @click="assignRole"
          >
            {{ assigning ? t("adminMembers.assigning") : t("adminMembers.assignAction") }}
          </ElButton>
        </div>

        <div class="sl-stack" data-test="project-member-list">
          <h3 class="sl-form-section__title">{{ t("adminMembers.projectMembersTitle") }}</h3>
          <span v-if="visibleProjectMembers.length === 0" class="sl-field__hint">
            {{ t("uxStandards.admin.memberProjectEmpty") }}
          </span>
          <div
            v-for="member in visibleProjectMembers"
            :key="member.id"
            class="sl-inline"
            style="justify-content: space-between"
          >
            <span>{{ member.name }} · {{ member.email }}</span>
            <div class="sl-inline">
              <StatusBadge :label="roleLabel(member.role)" tone="info" />
              <ElButton
                size="small"
                :data-test="`project-member-remove-${member.user_id}`"
                @click="removeProjectMember(member)"
              >
                {{ t("adminMembers.removeProjectMember") }}
              </ElButton>
            </div>
          </div>
        </div>
      </div>
      <template #footer>
        <ElButton @click="projectDialogVisible = false">{{ t("common.close") }}</ElButton>
      </template>
    </ElDialog>
  </div>
</template>
