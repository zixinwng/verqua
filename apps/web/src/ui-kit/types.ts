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

export interface DataTableColumn {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  mono?: boolean;
  width?: string;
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
