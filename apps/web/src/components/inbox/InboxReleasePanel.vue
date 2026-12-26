<script setup lang="ts">
import { ElButton, ElInput, ElMessage } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  ApiError,
  rulesApi,
  type PipelineVersion,
  type RuleRelease,
} from "../../api/client";
import { aiAnswerApi } from "../../api/ai-answer";
import type { InboxItem } from "../../api/ux/inbox";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const props = defineProps<{
  item: InboxItem;
}>();

const emit = defineEmits<{
  acted: [id: string];
}>();

const { t, te } = useI18n();

const loading = ref(false);
const submitting = ref(false);
const comment = ref("");
const actionError = ref("");
const releaseDetail = ref<RuleRelease | null>(null);
const pipelineDetail = ref<PipelineVersion | null>(null);
const aiAnswerDiff = ref<{
  base_version: string | null;
  target_version: string;
  changed_count: number;
  system_prompt_lines: Array<{ kind: "same" | "add" | "remove"; line: string }>;
} | null>(null);

const isPipeline = computed(() => props.item.sub_type === "pipeline_release");
const isAiAnswer = computed(() => props.item.sub_type === "ai_answer_version");
const targetVersion = computed(() => {
  const meta = props.item.meta;
  if (isPipeline.value) {
    return String(meta.pipeline_version ?? props.item.title);
  }
  if (isAiAnswer.value) {
    return String(meta.version ?? props.item.title);
  }
  return String(meta.ruleset_version ?? props.item.title);
});

const policyMode = computed(() =>
  String(props.item.meta.approval_policy_mode ?? "dual_review"),
);
const policyLabel = computed(() => {
  if (policyMode.value === "self_review") return t("rules.releases.policySelfReview");
  if (policyMode.value === "gate_auto_admit") return t("rules.releases.policyGateAutoAdmit");
  return t("rules.releases.policyDualReview");
});

const cannotActText = computed(() => {
  const reason = props.item.cannot_act_reason;
  if (!reason) return "";
  const key = `ux.inbox.cannotAct.${reason}`;
  return te(key) ? t(key) : reason;
});

const statusTone = computed<StatusTone>(() => {
  const st = props.item.status;
  if (st === "pending_approval") return "warning";
  if (st === "active" || st === "published_experiment") return "success";
  if (st === "rolled_back") return "danger";
  return "neutral";
});

const conflictCount = computed(() => {
  if (releaseDetail.value?.conflict_summary) {
    const cs = releaseDetail.value.conflict_summary as {
      blocking?: unknown[];
      conflicts?: unknown[];
    };
    const blocking = Array.isArray(cs.blocking) ? cs.blocking.length : 0;
    const conflicts = Array.isArray(cs.conflicts) ? cs.conflicts.length : 0;
    return blocking + conflicts;
  }
  return Number(props.item.meta.conflict_count ?? 0);
});

const gateVerdict = computed(
  () => releaseDetail.value?.gate_verdict ?? (props.item.meta.gate_verdict as string | null) ?? null,
);

const hasMergeBatch = computed(
  () =>
    Boolean(releaseDetail.value?.merge_batch_id) ||
    Boolean(props.item.meta.merge_batch_id) ||
    Boolean(props.item.meta.has_merge_plan),
);

const stageSummary = computed(() => {
  const stages = pipelineDetail.value?.definition?.stages;
  if (!Array.isArray(stages)) return [];
  return stages.map((stage) => ({
    id: stage.stage_id,
    kind: stage.kind,
    target: stage.hook ?? stage.provider ?? "",
  }));
});

async function loadDetail() {
  loading.value = true;
  actionError.value = "";
  releaseDetail.value = null;
  pipelineDetail.value = null;
  aiAnswerDiff.value = null;
  comment.value = "";
  try {
    if (isPipeline.value) {
      const list = await rulesApi.listPipelineReleases(
        props.item.project_id ? { project_id: props.item.project_id } : {},
      );
      pipelineDetail.value =
        list.find((v) => v.pipeline_version === targetVersion.value) ?? null;
    } else if (isAiAnswer.value) {
      const projectId = props.item.project_id ?? "";
      const profileId = String(props.item.meta.profile_id ?? "");
      const versionId = String(props.item.meta.version_id ?? "");
      if (projectId && profileId && versionId) {
        aiAnswerDiff.value = await aiAnswerApi.diffVersion(
          projectId,
          profileId,
          versionId,
          "active",
        );
      }
    } else {
      releaseDetail.value = await rulesApi.getRelease(targetVersion.value);
    }
  } catch {
    // Keep lightweight summary metadata usable if detail fetch fails
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.item.id,
  () => {
    void loadDetail();
  },
  { immediate: true },
);

function mapError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "human_approval_required") {
      return t("ux.inbox.cannotAct.human_approval_required");
    }
    if (error.code === "self_approval_forbidden" || error.code === "dual_review_required") {
      return t("ux.inbox.cannotAct.dual_review_self_submitted");
    }
    return error.message || t("ux.inbox.release.actionFailed");
  }
  return t("ux.inbox.release.actionFailed");
}

async function handleApprove() {
  submitting.value = true;
  actionError.value = "";
  try {
    const note = comment.value.trim() || undefined;
    if (isPipeline.value) {
      await rulesApi.approvePipelineVersion(targetVersion.value, note);
    } else if (isAiAnswer.value) {
      await aiAnswerApi.approveVersion(
        props.item.project_id ?? "",
        String(props.item.meta.profile_id ?? ""),
        String(props.item.meta.version_id ?? ""),
        note,
      );
    } else {
      await rulesApi.approveRelease(targetVersion.value, note);
    }
    ElMessage.success(t("ux.inbox.release.approveSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = mapError(error);
  } finally {
    submitting.value = false;
  }
}

async function handleReject() {
  submitting.value = true;
  actionError.value = "";
  try {
    const note = comment.value.trim() || undefined;
    if (isPipeline.value) {
      await rulesApi.rejectPipelineVersion(targetVersion.value, note);
    } else if (isAiAnswer.value) {
      await aiAnswerApi.rejectVersion(
        props.item.project_id ?? "",
        String(props.item.meta.profile_id ?? ""),
        String(props.item.meta.version_id ?? ""),
        note,
      );
    } else {
      await rulesApi.rejectRelease(targetVersion.value, note);
    }
    ElMessage.success(t("ux.inbox.release.rejectSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = mapError(error);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="inbox-panel" data-test="inbox-release-panel">
    <header class="inbox-panel__header">
      <div class="sl-stack sl-stack--tight">
        <div class="sl-inline sl-wrap">
          <StatusBadge label="P1" tone="warning" />
          <StatusBadge :label="props.item.status" :tone="statusTone" />
          <span v-if="props.item.project_name" class="sl-chip">
            {{ props.item.project_name }}
          </span>
        </div>
        <h2 class="inbox-panel__title">
          {{
            isAiAnswer
              ? t("aiAnswer.versions.diffTitle")
              : isPipeline
                ? t("ux.inbox.release.pipelineTitle")
                : t("ux.inbox.release.rulesetTitle")
          }}
        </h2>
        <p class="sl-field__hint">{{ targetVersion }}</p>
      </div>
      <RouterLink :to="props.item.target_route" data-test="inbox-release-open-original">
        {{ t("ux.inbox.actions.openReleaseDetail") }}
      </RouterLink>
    </header>

    <div class="inbox-meta-grid">
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.release.targetVersion") }}</span>
        <code class="sl-mono">{{ targetVersion }}</code>
      </div>
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.release.policyLabel") }}</span>
        <span>{{ policyLabel }}</span>
      </div>
      <div v-if="!isPipeline" class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.release.gateResult") }}</span>
        <span>{{ gateVerdict ?? "—" }}</span>
      </div>
      <div v-if="!isPipeline" class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.release.conflictCount") }}</span>
        <span>{{ conflictCount }}</span>
      </div>
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("common.createdAt") }}</span>
        <span>{{ formatTime(props.item.created_at) }}</span>
      </div>
      <div v-if="props.item.submitted_by" class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.queue.submittedBy", { actor: "" }).replace(/[:：]\s*$/u, "") }}</span>
        <span>{{ props.item.submitted_by }}</span>
      </div>
    </div>

    <div v-if="hasMergeBatch" class="sl-inline sl-wrap">
      <StatusBadge :label="t('ux.inbox.release.mergeBatch')" tone="info" />
    </div>

    <div class="inbox-section">
      <h3 class="inbox-section__title">{{ t("ux.inbox.release.diffSection") }}</h3>
      <p v-if="loading" class="sl-field__hint">{{ t("common.loading") }}</p>
      <ul v-else-if="isPipeline && stageSummary.length > 0" class="inbox-stage-list">
        <li v-for="stage in stageSummary" :key="stage.id" class="inbox-stage-list__item">
          <code class="sl-mono">{{ stage.id }}</code>
          <span class="sl-chip">{{ stage.kind }}</span>
          <span v-if="stage.target" class="sl-field__hint">{{ stage.target }}</span>
        </li>
      </ul>
      <div v-else-if="isAiAnswer && aiAnswerDiff" class="sl-stack" data-test="inbox-ai-answer-diff">
        <span class="sl-field__hint">
          {{ aiAnswerDiff.base_version || "—" }} → {{ aiAnswerDiff.target_version }} ({{ aiAnswerDiff.changed_count }})
        </span>
        <pre class="sl-mono" style="margin: 0; padding: 10px; background: var(--surface-muted); border-radius: 6px; font-size: 12px; overflow-x: auto"><template v-for="(line, idx) in aiAnswerDiff.system_prompt_lines" :key="idx"><span>{{ line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  " }}{{ line.line }}
</span></template></pre>
      </div>
      <p v-else class="sl-field__hint">
        {{ props.item.summary || t("ux.inbox.release.noDiff") }}
      </p>
    </div>

    <p v-if="cannotActText && props.item.status === 'pending_approval'" class="sl-form-error" role="status" data-test="inbox-release-cannot-act">
      {{ cannotActText }}
    </p>
    <p v-if="actionError" class="sl-form-error" role="alert" data-test="inbox-release-error">
      {{ actionError }}
    </p>

    <div v-if="props.item.status === 'pending_approval'" class="inbox-actions">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("ux.inbox.release.commentLabel") }}</span>
        <ElInput
          v-model="comment"
          type="textarea"
          :rows="2"
          :placeholder="t('ux.inbox.release.commentPlaceholder')"
          data-test="inbox-release-comment"
        />
      </label>
      <div class="sl-inline sl-wrap">
        <ElButton
          type="primary"
          :disabled="!props.item.can_act"
          :loading="submitting"
          data-test="inbox-release-approve"
          @click="handleApprove"
        >
          {{ t("ux.inbox.actions.approve") }}
        </ElButton>
        <ElButton
          type="danger"
          plain
          :loading="submitting"
          data-test="inbox-release-reject"
          @click="handleReject"
        >
          {{ t("ux.inbox.actions.reject") }}
        </ElButton>
      </div>
    </div>
  </section>
</template>
