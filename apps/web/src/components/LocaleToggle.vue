<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { nextLocale, setLocale, type SupportedLocale } from "../i18n";

const { t, locale } = useI18n();

const currentLocale = computed<SupportedLocale>(() =>
  locale.value === "en-US" ? "en-US" : "zh-CN",
);
const targetLocale = computed<SupportedLocale>(() => nextLocale(currentLocale.value));
const buttonLabel = computed(() => (targetLocale.value === "en-US" ? "EN" : "中文"));

function switchLanguage() {
  const next = targetLocale.value;
  locale.value = next;
  setLocale(next);
}
</script>

<template>
  <ElButton
    size="small"
    text
    class="locale-toggle"
    :title="t('layout.switchLocale')"
    :aria-label="t('layout.switchLocale')"
    data-test="locale-toggle"
    @click="switchLanguage"
  >
    <span>{{ buttonLabel }}</span>
  </ElButton>
</template>

<style scoped>
.locale-toggle {
  min-width: 44px;
  font-family: var(--font-mono);
  font-size: 11px;
}
</style>
