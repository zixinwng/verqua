<script setup lang="ts">
import { ElButton, ElDialog } from "element-plus";
import { useI18n } from "vue-i18n";
import type { AutopilotSettingsDto } from "../../api/client";

const MODES = ["suggest", "semi_auto", "guarded_auto"] as const;

const props = defineProps<{
  visible: boolean;
  settings: AutopilotSettingsDto;
  saving?: boolean;
}>();

const emit = defineEmits<{
  (event: "update:visible", value: boolean): void;
  (event: "change-mode", mode: AutopilotSettingsDto["mode"]): void;
}>();

const { t } = useI18n();

function selectMode(mode: AutopilotSettingsDto["mode"]) {
  if (props.saving || props.settings.mode === mode) return;
  emit("change-mode", mode);
}
</script>

<template>
  <ElDialog
    :model-value="visible"
    :title="t('ux.autopilot.settings.title')"
    width="560px"
    :close-on-click-modal="false"
    data-test="autopilot-settings-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="sl-stack">
      <p class="sl-card__description">{{ t("ux.autopilot.settings.subtitle") }}</p>
      <p class="sl-field__hint" data-test="autopilot-settings-current">
        {{
          t("ux.autopilot.settings.current", {
            mode: t(`ux.autopilot.settings.modes.${settings.mode}.label`),
          })
        }}
      </p>
      <div
        class="autopilot-mode-list"
        role="group"
        :aria-label="t('ux.autopilot.settings.title')"
      >
        <button
          v-for="mode in MODES"
          :key="mode"
          type="button"
          class="autopilot-mode-option"
          :class="{ 'is-active': settings.mode === mode }"
          :disabled="saving"
          :data-test="`autopilot-mode-${mode}`"
          :aria-pressed="settings.mode === mode"
          @click="selectMode(mode)"
        >
          <span class="autopilot-mode-option__head">
            <strong>{{ t(`ux.autopilot.settings.modes.${mode}.label`) }}</strong>
            <span v-if="settings.mode === mode" class="autopilot-mode-option__check" aria-hidden="true">
              ✓
            </span>
          </span>
          <span class="autopilot-mode-option__hint">
            {{ t(`ux.autopilot.settings.modes.${mode}.hint`) }}
          </span>
        </button>
      </div>
      <p v-if="saving" class="sl-field__hint" role="status" data-test="autopilot-settings-saving">
        {{ t("ux.autopilot.settings.saving") }}
      </p>
    </div>
    <template #footer>
      <ElButton data-test="autopilot-settings-close" @click="emit('update:visible', false)">
        {{ t("ux.autopilot.settings.close") }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.autopilot-mode-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.autopilot-mode-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  width: 100%;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--motion), background var(--motion);
}

.autopilot-mode-option:hover:not(:disabled) {
  border-color: var(--line-strong);
  background: var(--surface-hover);
}

.autopilot-mode-option.is-active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.autopilot-mode-option:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.autopilot-mode-option:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.autopilot-mode-option__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  font-size: 13.5px;
}

.autopilot-mode-option__check {
  color: var(--accent-on-tint);
  font-weight: 600;
}

.autopilot-mode-option__hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
</style>
