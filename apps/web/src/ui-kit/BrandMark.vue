<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number;
  }>(),
  {
    size: 26,
  },
);
</script>

<template>
  <svg
    class="sl-brand__svg"
    :width="size"
    :height="size"
    viewBox="0 0 32 32"
    fill="none"
    aria-hidden="true"
  >
    <rect width="32" height="32" rx="7" fill="var(--accent-fill, #171717)" />
    <path
      d="M8.5 9.5L15 22.8L20.4 13.4"
      stroke="var(--on-accent, #ffffff)"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <circle cx="23.2" cy="9.2" r="2.6" fill="var(--accent, #0070f3)" />
  </svg>
</template>

<style scoped>
.sl-brand__svg {
  display: block;
  flex: 0 0 auto;
}
</style>
