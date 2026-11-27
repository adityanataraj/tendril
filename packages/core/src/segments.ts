import { z } from "zod";

export const FILTER_OPS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "in",
  "is_empty",
  "not_empty",
  "within_next_days",
  "within_last_days",
  "older_than_days",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const segmentFilterSchema = z.object({
  /** A built-in field key (see COMPANY_FIELDS) or `custom.<key>`. */
  field: z.string().min(1).max(100),
  op: z.enum(FILTER_OPS),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
});
export type SegmentFilter = z.infer<typeof segmentFilterSchema>;

export type FieldType = "text" | "number" | "money" | "date" | "enum" | "user";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
}

export const COMPANY_FIELDS: FieldDef[] = [
  { key: "name", label: "Name", type: "text" },
  { key: "domain", label: "Domain", type: "text" },
  { key: "status", label: "Status", type: "enum", options: ["trial", "active", "churned"] },
  { key: "plan", label: "Plan", type: "text" },
  { key: "ownerId", label: "Owner", type: "user" },
  { key: "mrrCents", label: "MRR", type: "money" },
  { key: "seats", label: "Seats", type: "number" },
  { key: "healthScore", label: "Health score", type: "number" },
  { key: "healthBand", label: "Health", type: "enum", options: ["green", "amber", "red"] },
  { key: "renewalDate", label: "Renewal date", type: "date" },
  { key: "startDate", label: "Start date", type: "date" },
  { key: "lastActivityAt", label: "Last CSM activity", type: "date" },
  { key: "nps", label: "NPS", type: "number" },
  { key: "openTickets", label: "Open tickets", type: "number" },
  {
    key: "paymentStatus",
    label: "Payment status",
    type: "enum",
    options: ["ok", "overdue", "failed", "unknown"],
  },
];

export function opsForType(type: FieldType): FilterOp[] {
  switch (type) {
    case "text":
      return ["eq", "neq", "contains", "is_empty", "not_empty"];
    case "number":
    case "money":
      return ["eq", "neq", "gt", "gte", "lt", "lte", "is_empty", "not_empty"];
    case "date":
      return ["within_next_days", "within_last_days", "older_than_days", "is_empty", "not_empty"];
    case "enum":
    case "user":
      return ["eq", "neq", "in", "is_empty", "not_empty"];
  }
}

export const OP_LABELS: Record<FilterOp, string> = {
  eq: "is",
  neq: "is not",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  contains: "contains",
  in: "is any of",
  is_empty: "is empty",
  not_empty: "is not empty",
  within_next_days: "in the next N days",
  within_last_days: "in the last N days",
  older_than_days: "more than N days ago",
};
