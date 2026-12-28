<script setup lang="ts">
import EmptyState from "./EmptyState.vue";
import {
  DATA_TABLE_COLUMN_WIDTHS,
  type DataTableColumn,
  type DataTableRow,
} from "./types";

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
    ariaLabel?: string;
    autoStickyWide?: boolean;
  }>(),
  {
    loading: false,
    emptyTitle: "—",
    loadingLabel: "…",
    yesLabel: "true",
    noLabel: "false",
    rowKey: "id",
    testId: "data-table",
    ariaLabel: "Data table",
    autoStickyWide: true,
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

function cssSize(value: string | number | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") return `${value}px`;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return /^\d+(\.\d+)?$/u.test(trimmed) ? `${trimmed}px` : trimmed;
}

function semanticPreset(column: DataTableColumn): { width?: string; minWidth?: string } {
  if (!column.semantic) return {};
  const preset = DATA_TABLE_COLUMN_WIDTHS[column.semantic];
  if (typeof preset === "string") return { width: preset };
  return { width: preset.width, minWidth: preset.minWidth };
}

function columnStyle(column: DataTableColumn): Record<string, string> {
  const preset = semanticPreset(column);
  const width = cssSize(column.width) ?? cssSize(preset.width);
  const minWidth = cssSize(column.minWidth) ?? cssSize(preset.minWidth);
  const maxWidth =
    cssSize(column.maxWidth) ??
    (isEllipsisColumn(column) && width ? width : undefined);
  const style: Record<string, string> = {};
  if (width) style.width = width;
  if (minWidth) style.minWidth = minWidth;
  if (maxWidth) style.maxWidth = maxWidth;
  return style;
}

function isEllipsisColumn(column: DataTableColumn): boolean {
  if (column.ellipsis !== undefined) return column.ellipsis;
  return column.semantic === "name" || column.semantic === "query";
}

function isNowrapColumn(column: DataTableColumn): boolean {
  return column.nowrap ?? true;
}

function isWideTable(): boolean {
  return props.columns.length >= 8;
}

function columnSticky(column: DataTableColumn, index: number): "left" | "right" | undefined {
  if (column.sticky) return column.sticky;
  if (!props.autoStickyWide || !isWideTable()) return undefined;
  if (index === 0) return "left";
  if (index === props.columns.length - 1) return "right";
  return undefined;
}

function columnClasses(column: DataTableColumn, index: number): string[] {
  const classes: string[] = [];
  if (isNowrapColumn(column)) classes.push("sl-table__cell--nowrap");
  const sticky = columnSticky(column, index);
  if (sticky === "left") classes.push("sl-table__cell--sticky-left");
  if (sticky === "right") classes.push("sl-table__cell--sticky-right");
  return classes;
}
</script>

<template>
  <div
    class="sl-table-wrap"
    :class="{ 'sl-table-wrap--wide': isWideTable() }"
    :data-test="props.testId"
    role="region"
    :aria-label="props.ariaLabel"
    tabindex="0"
  >
    <div v-if="props.loading" class="sl-table-loading" role="status">{{ props.loadingLabel }}</div>
    <table v-else-if="props.rows.length > 0" class="sl-table">
      <thead>
        <tr>
          <th
            v-for="(column, index) in props.columns"
            :key="column.key"
            scope="col"
            :style="columnStyle(column)"
            :class="[
              `sl-table__cell--${column.align ?? 'left'}`,
              ...columnClasses(column, index),
            ]"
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
            v-for="(column, colIndex) in props.columns"
            :key="column.key"
            :style="columnStyle(column)"
            :class="[
              `sl-table__cell--${column.align ?? 'left'}`,
              column.mono ? 'sl-table__cell--mono' : '',
              ...columnClasses(column, colIndex),
            ]"
          >
            <span
              v-if="isEllipsisColumn(column)"
              class="sl-table__ellipsis"
              :title="displayValue(row[column.key])"
            >
              <slot :name="`cell-${column.key}`" :row="row" :value="row[column.key]">
                {{ displayValue(row[column.key]) }}
              </slot>
            </span>
            <slot v-else :name="`cell-${column.key}`" :row="row" :value="row[column.key]">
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
