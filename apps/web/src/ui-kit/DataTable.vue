<script setup lang="ts">
import EmptyState from "./EmptyState.vue";
import type { DataTableColumn, DataTableRow } from "./types";

const props = withDefaults(
  defineProps<{
    columns: DataTableColumn[];
    rows: DataTableRow[];
    loading?: boolean;
    emptyTitle?: string;
    emptyDescription?: string;
    loadingLabel?: string;
    yesLabel?: string;
    noLabel?: string;
    rowKey?: string;
    testId?: string;
  }>(),
  {
    loading: false,
    emptyTitle: "—",
    loadingLabel: "…",
    yesLabel: "true",
    noLabel: "false",
    rowKey: "id",
    testId: "data-table",
  },
);

const emit = defineEmits<{
  "row-click": [row: DataTableRow];
}>();

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? props.yesLabel : props.noLabel;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function rowId(row: DataTableRow, index: number): string {
  const key = row[props.rowKey];
  return typeof key === "string" || typeof key === "number" ? String(key) : String(index);
}
</script>

<template>
  <div class="sl-table-wrap" :data-test="props.testId">
    <div v-if="props.loading" class="sl-table-loading" role="status">{{ props.loadingLabel }}</div>
    <table v-else-if="props.rows.length > 0" class="sl-table">
      <thead>
        <tr>
          <th
            v-for="column in props.columns"
            :key="column.key"
            scope="col"
            :style="column.width ? { width: column.width } : undefined"
            :class="`sl-table__cell--${column.align ?? 'left'}`"
          >
            {{ column.label }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, index) in props.rows"
          :key="rowId(row, index)"
          :data-test="`data-row-${rowId(row, index)}`"
          @click="emit('row-click', row)"
        >
          <td
            v-for="column in props.columns"
            :key="column.key"
            :class="[
              `sl-table__cell--${column.align ?? 'left'}`,
              column.mono ? 'sl-table__cell--mono' : '',
            ]"
          >
            <slot :name="`cell-${column.key}`" :row="row" :value="row[column.key]">
              {{ displayValue(row[column.key]) }}
            </slot>
          </td>
        </tr>
      </tbody>
    </table>
    <EmptyState
      v-else
      :title="props.emptyTitle"
      :description="props.emptyDescription"
      test-id="table-empty"
    />
  </div>
</template>
