import { parseMoneyToCents } from "./money";

/** RFC 4180 CSV parser. Handles quotes, escaped quotes, CRLF and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip BOM
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function escapeCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  // Prevent formula injection when opened in a spreadsheet
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(escapeCell).join(",")).join("\r\n") + "\r\n";
}

const HEADER_ALIASES: Record<string, string> = {
  name: "name",
  company: "name",
  company_name: "name",
  account: "name",
  domain: "domain",
  website: "domain",
  external_id: "externalId",
  account_id: "externalId",
  id: "externalId",
  plan: "plan",
  tier: "plan",
  seats: "seats",
  licenses: "seats",
  mrr: "mrr",
  arr: "arr",
  renewal_date: "renewalDate",
  renewal: "renewalDate",
  start_date: "startDate",
  status: "status",
  owner: "ownerEmail",
  owner_email: "ownerEmail",
  csm: "ownerEmail",
  nps: "nps",
  open_tickets: "openTickets",
  tickets: "openTickets",
  currency: "currency",
};

export function normalizeHeader(h: string): string {
  const k = h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "_")
    .replace(/^_|_$/g, "");
  if (k.startsWith("custom.")) return k;
  return HEADER_ALIASES[k] ?? `custom.${k}`;
}

export interface CompanyImportRow {
  name: string;
  domain?: string | null;
  externalId?: string | null;
  plan?: string | null;
  seats?: number | null;
  mrrCents?: number | null;
  renewalDate?: string | null;
  startDate?: string | null;
  status?: "trial" | "active" | "churned";
  ownerEmail?: string | null;
  nps?: number | null;
  openTickets?: number | null;
  currency?: string;
  custom: Record<string, string>;
}

export interface ImportParseResult {
  rows: CompanyImportRow[];
  errors: { line: number; message: string }[];
  columns: { header: string; field: string }[];
}

function toDate(v: string): string | null | "invalid" {
  if (!v.trim()) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "invalid";
  return d.toISOString().slice(0, 10);
}

function toInt(v: string): number | null | "invalid" {
  if (!v.trim()) return null;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(n) : "invalid";
}

/** Turn a companies CSV into typed rows. `line` numbers are 1-based and include the header. */
export function parseCompaniesCsv(text: string, knownCustomKeys: string[] = []): ImportParseResult {
  const table = parseCsv(text);
  const result: ImportParseResult = { rows: [], errors: [], columns: [] };
  if (table.length === 0) {
    result.errors.push({ line: 1, message: "The file is empty" });
    return result;
  }
  const headers = table[0].map(normalizeHeader);
  result.columns = table[0].map((h, i) => ({ header: h, field: headers[i] }));
  if (!headers.includes("name")) {
    result.errors.push({ line: 1, message: 'A "name" column is required' });
    return result;
  }
  const custom = new Set(knownCustomKeys);
  for (let r = 1; r < table.length; r++) {
    const cells = table[r];
    const line = r + 1;
    const row: CompanyImportRow = { name: "", custom: {} };
    let bad = false;
    headers.forEach((field, i) => {
      const raw = (cells[i] ?? "").trim();
      switch (field) {
        case "name":
          row.name = raw;
          break;
        case "domain":
          row.domain = raw ? raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase() : null;
          break;
        case "externalId":
        case "plan":
        case "ownerEmail":
          row[field] = raw || null;
          break;
        case "currency":
          if (raw) row.currency = raw.toUpperCase();
          break;
        case "seats":
        case "nps":
        case "openTickets": {
          const n = toInt(raw);
          if (n === "invalid") {
            result.errors.push({ line, message: `"${raw}" is not a number (${field})` });
            bad = true;
          } else row[field] = n;
          break;
        }
        case "mrr":
        case "arr": {
          if (!raw) break;
          const cents = parseMoneyToCents(raw);
          if (cents === null) {
            result.errors.push({ line, message: `"${raw}" is not an amount (${field})` });
            bad = true;
          } else row.mrrCents = field === "arr" ? Math.round(cents / 12) : cents;
          break;
        }
        case "renewalDate":
        case "startDate": {
          const d = toDate(raw);
          if (d === "invalid") {
            result.errors.push({ line, message: `"${raw}" is not a date (${field})` });
            bad = true;
          } else row[field] = d;
          break;
        }
        case "status": {
          const s = raw.toLowerCase();
          if (!s) break;
          if (s === "trial" || s === "active" || s === "churned") row.status = s;
          else {
            result.errors.push({ line, message: `Status must be trial, active or churned (got "${raw}")` });
            bad = true;
          }
          break;
        }
        default:
          if (field.startsWith("custom.")) {
            const key = field.slice(7);
            if (custom.has(key) && raw) row.custom[key] = raw;
          }
      }
    });
    if (!row.name) {
      result.errors.push({ line, message: "Name is empty" });
      bad = true;
    }
    if (!bad) result.rows.push(row);
  }
  return result;
}
