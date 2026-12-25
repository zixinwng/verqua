<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { ElButton, ElPopover } from "element-plus";
import { Delete, Clock } from "@element-plus/icons-vue";
import type { AssistantConversation } from "../../api/assistant";
import { formatTime } from "../../utils/format";

defineProps<{
  conversations: AssistantConversation[];
  activeId: string | null;
  loading?: boolean;
}>();

const emit = defineEmits<{
  select: [id: string];
  remove: [id: string];
  newChat: [];
  open: [];
}>();

const { t } = useI18n();
</script>

<template>
  <ElPopover
    trigger="click"
    placement="bottom-end"
    :width="320"
    @show="emit('open')"
  >
    <template #reference>
      <ElButton size="small" :icon="Clock" data-test="assistant-history-trigger">
        {{ t("assistant.history") }}
      </ElButton>
    </template>
    <div class="assistant-history" data-test="assistant-history-list">
      <div class="assistant-history__head">
        <span>{{ t("assistant.history") }}</span>
        <ElButton size="small" type="primary" link @click="emit('newChat')">
          {{ t("assistant.newChat") }}
        </ElButton>
      </div>
      <div v-if="loading" class="assistant-history__empty">
        {{ t("common.loading") }}
      </div>
      <div v-else-if="conversations.length === 0" class="assistant-history__empty">
        {{ t("assistant.historyEmpty") }}
      </div>
      <div v-else class="assistant-history__items">
        <div
          v-for="item in conversations"
          :key="item.id"
          class="assistant-history__item"
          :class="{ 'is-active': item.id === activeId }"
          :data-test="`assistant-history-item-${item.id}`"
        >
          <button
            type="button"
            class="assistant-history__select"
            @click="emit('select', item.id)"
          >
            <span class="assistant-history__title">{{ item.title }}</span>
            <span class="assistant-history__time">{{ formatTime(item.updated_at) }}</span>
          </button>
          <ElButton
            size="small"
            text
            type="danger"
            :icon="Delete"
            :aria-label="t('common.delete')"
            @click.stop="emit('remove', item.id)"
          />
        </div>
      </div>
    </div>
  </ElPopover>
</template>

<style scoped>
.assistant-history {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.assistant-history__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.assistant-history__empty {
  font-size: 12px;
  color: var(--text-secondary);
  padding: 12px 0;
  text-align: center;
}

.assistant-history__items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 320px;
  overflow-y: auto;
}

.assistant-history__item {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: var(--radius-sm);
  padding: 4px 6px;
}

.assistant-history__item:hover,
.assistant-history__item.is-active {
  background: var(--surface-muted);
}

.assistant-history__select {
  flex: 1;
  min-width: 0;
  text-align: left;
  background: transparent;
  border: 0;
  padding: 2px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.assistant-history__title {
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.assistant-history__time {
  font-size: 11px;
  color: var(--text-secondary);
}
</style>
