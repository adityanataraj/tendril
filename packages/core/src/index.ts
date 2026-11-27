export * from "./dates";
export * from "./money";
export * from "./health";
export * from "./revenue";
export * from "./playbooks";
export * from "./segments";
export * from "./csv";

export const ROLES = ["admin", "csm", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const WEBHOOK_EVENTS = [
  "company.created",
  "company.updated",
  "company.health_changed",
  "task.created",
  "task.completed",
  "playbook.triggered",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
