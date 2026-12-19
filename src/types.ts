export type Status = "todo" | "doing" | "postponed" | "done";
export type Priority = "P0" | "P1" | "P2" | "P3";

export interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  assignee: string;
  tags: string[];
  startDate: string | null;
  dueDate: string | null;
  estimate: number | null;
  order: number;
  createdAt: string;
  updatedAt: string;
  /** GitLab issue IID when the task is backed by GitLab. */
  iid?: number;
  issueState?: "opened" | "closed";
}

export interface ColumnMeta {
  id: Status;
  title: string;
  hint: string;
  accent: string;
}

export const COLUMNS: ColumnMeta[] = [
  { id: "todo", title: "待办", hint: "已收集，等待排期", accent: "#64748b" },
  { id: "doing", title: "进行中", hint: "本周重点推进", accent: "#6366f1" },
  { id: "postponed", title: "推迟", hint: "暂缓，待重新安排", accent: "#b7791f" },
  { id: "done", title: "已完成", hint: "已交付并验收", accent: "#10b981" },
];

export const PRIORITY_META: Record<
  Priority,
  { label: string; color: string; bg: string; border: string }
> = {
  P0: { label: "重要且紧急", color: "#e11d48", bg: "#fff1f2", border: "#fecdd3" },
  P1: { label: "重要不紧急", color: "#d97706", bg: "#fffbeb", border: "#fde68a" },
  P2: { label: "一般且紧急", color: "#0284c7", bg: "#f0f9ff", border: "#bae6fd" },
  P3: { label: "一般且不紧急", color: "#64748b", bg: "#f8fafc", border: "#e2e8f0" },
};

export const PRIORITY_ORDER: Priority[] = ["P0", "P1", "P2", "P3"];

export const STATUS_LABEL: Record<Status, string> = {
  todo: "待办",
  doing: "进行中",
  postponed: "推迟",
  done: "已完成",
};

export const VIEW_LABEL = {
  today: "今日",
  board: "看板",
  calendar: "日历",
  timeline: "时间线",
} as const;

export type ViewKey = keyof typeof VIEW_LABEL;

export interface Filters {
  query: string;
  priority: Priority | "all";
  assignee: string | "all";
  tag: string | "all";
  quick: "all" | "overdue" | "week" | "high";
}
