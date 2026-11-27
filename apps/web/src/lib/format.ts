import { daysBetween, formatMoney, parseISODate } from "@tendril/core";

export { formatMoney };

export const arr = (mrrCents: number, currency = "USD") => formatMoney(mrrCents * 12, currency, { compact: true });

export function formatDate(d: string | Date | null | undefined) {
  if (!d) return "—";
  const date = typeof d === "string" ? (d.length === 10 ? parseISODate(d) : new Date(d)) : d;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function relativeDays(d: string | Date | null | undefined, now = new Date()) {
  if (!d) return "never";
  const date = typeof d === "string" ? (d.length === 10 ? parseISODate(d) : new Date(d)) : d;
  const n = daysBetween(now, date);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

export function daysUntil(d: string | null) {
  return d ? daysBetween(new Date(), parseISODate(d)) : null;
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}
