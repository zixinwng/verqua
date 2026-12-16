<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { experimentsApi } from "../../api/client";
import AppButton from "../../ui-kit/AppButton.vue";
import AppInput from "../../ui-kit/AppInput.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { prettyJson } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

function parseImportedQuerySet(): unknown | null {
  const raw = typeof route.query.query_set === "string" ? route.query.query_set : "";
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    const queries = raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((query) => ({ query }));
    return queries.length > 0 ? { queries } : null;
  }
}

const importedQuerySet = ref<unknown | null>(parseImportedQuerySet());
const importedQueryCount = computed(() => {
  const value = importedQuerySet.value;
  if (!value || typeof value !== "object") return 0;
  const queries = (value as { queries?: unknown }).queries;
  return Array.isArray(queries) ? queries.length : 0;
});

const goal = ref("");
const plan = ref<Record<string, unknown> | null>(null);
const name = ref("");
const layerId = ref("");
const planning = ref(false);
const creating = ref(false);
const planError = ref("");
const createError = ref("");

async function generatePlan() {
  if (!goal.value.trim()) return;
  planning.value = true;
  planError.value = "";
  try {
    plan.value = await experimentsApi.planExperiment({ goal: goal.value.trim() });
  } catch {
    planError.value = t("experiments.new.planFailed");
  } finally {
    planning.value = false;
  }
}

async function createExperiment() {
  createError.value = "";
  if (!name.value.trim() || !layerId.value.trim()) {
    createError.value = t("experiments.new.createFailed");
    return;
  }
  creating.value = true;
  try {
    await experimentsApi.createExperiment({
      name: name.value.trim(),
      layer_id: layerId.value.trim(),
      ...(plan.value ? { plan: plan.value } : {}),
      ...(importedQuerySet.value ? { query_set: importedQuerySet.value } : {}),
    });
    await router.push("/experiments/list");
  } catch {
    createError.value = t("experiments.new.createFailed");
  } finally {
    creating.value = false;
  }
}
</script>

<template>
  <div class="sl-stack" data-test="experiments-new-page">
    <PageHeader
      :eyebrow="t('experiments.new.eyebrow')"
      :title="t('experiments.new.title')"
      :subtitle="t('experiments.new.subtitle')"
    />
    <section v-if="importedQuerySet" class="sl-card sl-stack" data-test="experiment-query-set">
      <h2 class="sl-card__title">{{ t("experiments.new.querySetTitle") }}</h2>
      <p class="sl-card__description">
        {{ t("experiments.new.querySetLoaded", { count: importedQueryCount }) }}
      </p>
      <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(importedQuerySet) }}</pre>
    </section>

    <section class="sl-card sl-stack">
      <p class="sl-card__description">{{ t("experiments.new.hint") }}</p>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("experiments.new.goalLabel") }}</span>
        <textarea
          v-model="goal"
          class="sl-textarea"
          :placeholder="t('experiments.new.goalPlaceholder')"
          data-test="experiment-goal"
        />
      </label>
      <div class="sl-inline">
        <AppButton variant="secondary" :loading="planning" test-id="experiment-plan-button" @click="generatePlan">
          {{ planning ? t("experiments.new.planning") : t("experiments.new.planAction") }}
        </AppButton>
      </div>
      <p v-if="planError" class="sl-form-error" role="alert">{{ planError }}</p>
      <div v-if="plan" class="sl-stack" data-test="experiment-plan-result">
        <h2 class="sl-card__title">{{ t("experiments.new.planTitle") }}</h2>
        <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(plan) }}</pre>
      </div>
    </section>

    <section class="sl-card sl-stack">
      <h2 class="sl-card__title">{{ t("experiments.new.createAction") }}</h2>
      <div class="sl-form-grid">
        <AppInput
          v-model="name"
          :label="t('experiments.new.nameLabel')"
          :placeholder="t('experiments.new.namePlaceholder')"
          test-id="experiment-name"
        />
        <AppInput
          v-model="layerId"
          :label="t('experiments.new.layerLabel')"
          :placeholder="t('experiments.new.layerPlaceholder')"
          test-id="experiment-layer"
        />
        <AppButton variant="primary" :loading="creating" test-id="experiment-create-button" @click="createExperiment">
          {{ creating ? t("experiments.new.creating") : t("experiments.new.createAction") }}
        </AppButton>
      </div>
      <p v-if="createError" class="sl-form-error" role="alert" data-test="experiment-create-error">
        {{ createError }}
      </p>
    </section>
  </div>
</template>
