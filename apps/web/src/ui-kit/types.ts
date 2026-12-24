export interface NavItem {
  id: string;
  label: string;
  to: string;
  icon?: string;
  badge?: number | string | null;
  exact?: boolean;
  aliases?: string[];
}

export interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
  collapsible?: boolean;
  defaultCollapsed?: boolean;
}

export interface BreadcrumbItem {
  label: string;
  to?: string;
}

export type StatusTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info";

export type DataTableColumnSemantic =
  | "name"
  | "query"
  | "status"
  | "metric"
  | "time"
  | "actions"
  | "tag"
  | "number";

export type DataTableSemanticWidth = string | { width: string; minWidth?: string };

export const DATA_TABLE_COLUMN_WIDTHS: Record<
  DataTableColumnSemantic,
  DataTableSemanticWidth
> = {
  name: { width: "260px", minWidth: "240px" },
  query: { width: "240px", minWidth: "240px" },
  status: "112px",
  metric: "136px",
  time: "172px",
  actions: "148px",
  tag: "180px",
  number: "96px",
};

export interface DataTableColumn {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  mono?: boolean;
  semantic?: DataTableColumnSemantic;
  width?: string | number;
  minWidth?: string | number;
  maxWidth?: string | number;
  ellipsis?: boolean;
  nowrap?: boolean;
  sticky?: "left" | "right";
}

export interface DataTableRow {
  id?: string;
  [key: string]: unknown;
}

export interface DemoNoticeCopy {
  title: string;
  shortLabel: string;
  body: string;
  exitLabel: string;
}

export interface WorkflowStageItem {
  key: string;
  label: string;
  status: "done" | "current" | "upcoming";
}

export interface CascadeStage {
  key?: string;
  label: string;
  count: number;
  description?: string;
  tone?: StatusTone;
}
