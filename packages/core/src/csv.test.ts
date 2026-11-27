import { describe, expect, it } from "vitest";
import { parseCompaniesCsv, parseCsv, toCsv } from "./csv";
import { parseMoneyToCents } from "./money";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, CRLF and embedded newlines", () => {
    const rows = parseCsv('﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\n');
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["x, y", 'he said "hi"', "line1\nline2"],
    ]);
  });

  it("round-trips with toCsv and neutralises formulas", () => {
    const out = toCsv(["name", "note"], [["Acme, Inc", "=HYPERLINK()"]]);
    expect(out).toBe('name,note\r\n"Acme, Inc",\'=HYPERLINK()\r\n');
    expect(parseCsv(out)[1]).toEqual(["Acme, Inc", "'=HYPERLINK()"]);
  });
});

describe("parseMoneyToCents", () => {
  it("parses common formats", () => {
    expect(parseMoneyToCents("$12,000")).toBe(1_200_000);
    expect(parseMoneyToCents("99.5")).toBe(9950);
    expect(parseMoneyToCents("1.2k")).toBe(120_000);
    expect(parseMoneyToCents("")).toBeNull();
    expect(parseMoneyToCents("abc")).toBeNull();
  });
});

describe("parseCompaniesCsv", () => {
  it("maps aliased headers, converts ARR to MRR and keeps known custom fields", () => {
    const csv = [
      "Company,Website,ARR,Renewal Date,Owner,Seats,Industry,Unknown",
      "Acme,https://acme.com/about,\"$120,000\",2026-09-30,ana@x.com,25,SaaS,zzz",
    ].join("\n");
    const r = parseCompaniesCsv(csv, ["industry"]);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toMatchObject({
      name: "Acme",
      domain: "acme.com",
      mrrCents: 1_000_000,
      renewalDate: "2026-09-30",
      ownerEmail: "ana@x.com",
      seats: 25,
      custom: { industry: "SaaS" },
    });
    expect(r.rows[0].custom).not.toHaveProperty("unknown");
  });

  it("reports row errors with line numbers and skips bad rows", () => {
    const r = parseCompaniesCsv("name,seats,status\nGood,3,active\n,4,active\nBad,lots,active\nWorse,1,paused");
    expect(r.rows.map((x) => x.name)).toEqual(["Good"]);
    expect(r.errors.map((e) => e.line)).toEqual([3, 4, 5]);
  });

  it("requires a name column", () => {
    expect(parseCompaniesCsv("domain\nacme.com").errors[0].message).toMatch(/name/);
  });
});
