// One-off, READ-ONLY (2026-12-30, per request: Capability Manager logins -- "we have all the Capability Managers' mail IDs"). For every name on
// FCC's Capability Manager list (data/validCapabilityManagers.ts), suggests the Darwin work email to create their login with:
//   1. by employee ID, where the list notes one (e.g. NW0007823);
//   2. otherwise a Darwin full-roster employee with the same name (letters only, case ignored) -- a HINT to confirm, never used as is.
// Also lists Darwin employees whose designation says "Capability Manager" but who are not on FCC's list. Prints only; changes nothing.
//   pnpm exec tsx src/lib/connectors/_tmp_cm_emails.ts
import fs from "node:fs";
import path from "node:path";
import { db, darwinboxFullRosterTable } from "@workspace/db";
import { cell } from "../reconcile";
import { VALID_CAPABILITY_MANAGERS, CAPABILITY_MANAGER_ALIASES } from "../../data/validCapabilityManagers";
import { BigQuery } from "@google-cloud/bigquery";
import { config } from "./config";
import { CAPABILITY_MANAGER_TABLE_NAME } from "./capabilityManager";

const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1).sort().join(" ");

async function main() {
  // Employee IDs noted next to names in the list file (e.g. `"Nishut Suman Mahunta", // NW0007823, ...`).
  const src = fs.readFileSync(path.resolve("src/data/validCapabilityManagers.ts"), "utf8");
  const idByName = new Map<string, string>();
  for (const m of src.matchAll(/"([^"]+)",\s*\/\/\s*(NW\d{7})/g)) idByName.set(m[1], m[2]);
  const roster = (await db.select().from(darwinboxFullRosterTable)).map((d) => {
    const raw = d.rawData as Record<string, unknown>;
    return { id: (d.employeeId ?? "").toUpperCase(), name: d.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "",
      email: cell(raw, "Org Email Id", "Official Email Id", "Email") ?? "", desig: cell(raw, "Designation") ?? "", dept: cell(raw, "Department") ?? "", status: cell(raw, "Employee Status") ?? "" };
  });
  const byId = new Map(roster.map((r) => [r.id, r]));
  // 2027-01-02, per request: "TeachOS has the Capability Manager's employee ID -- use it to get the email from Darwin". From the TeachOS
  // manager table: every manager name with the manager EMPLOYEE ID TeachOS records for it (columns found by name), joined to Darwin by ID.
  const teachosIdByName = new Map<string, Set<string>>();
  try {
    const P = config.BIGQUERY_PROJECT_ID!, DS = config.BIGQUERY_DATASET!;
    const bq = new BigQuery({ projectId: P, ...(config.BIGQUERY_CREDENTIALS_JSON ? { credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) } : {}) });
    const [colRows] = await bq.query({ query: `SELECT column_name FROM \`${P}.${DS}.INFORMATION_SCHEMA.COLUMNS\` WHERE table_name = @t`, params: { t: CAPABILITY_MANAGER_TABLE_NAME } });
    const cols = (colRows as { column_name: string }[]).map((c) => c.column_name);
    const empCol = cols.find((c) => /manager/i.test(c) && /(emp|employee|nw)/i.test(c) && /id/i.test(c));
    console.log(`TeachOS manager table ${CAPABILITY_MANAGER_TABLE_NAME}: manager-related columns: ${cols.filter((c) => /manager/i.test(c)).join(", ") || "(none)"}; manager employee-ID column used: ${empCol ?? "NONE FOUND"}\n`);
    if (empCol) {
      const [rows] = await bq.query({ query: `SELECT DISTINCT TRIM(instructor_manager) AS name, UPPER(TRIM(CAST(${empCol} AS STRING))) AS emp FROM \`${P}.${DS}.${CAPABILITY_MANAGER_TABLE_NAME}\` WHERE instructor_manager IS NOT NULL AND ${empCol} IS NOT NULL` });
      for (const x of rows as { name: string; emp: string }[]) {
        const canon = CAPABILITY_MANAGER_ALIASES[x.name] ?? VALID_CAPABILITY_MANAGERS.find((v) => key(v) === key(x.name)) ?? x.name;
        if (!teachosIdByName.has(canon)) teachosIdByName.set(canon, new Set());
        teachosIdByName.get(canon)!.add(x.emp);
      }
    }
  } catch (e) { console.log(`TeachOS manager IDs not readable: ${(e as Error).message.slice(0, 160)}\n`); }
  const seen = new Set<string>();
  console.log("Capability Manager (FCC list) | Suggested employee ID | Suggested email | Darwin designation | Darwin status | How found");
  for (const name of [...new Set(VALID_CAPABILITY_MANAGERS)].sort((a, b) => a.localeCompare(b))) {
    const teachosIds = [...(teachosIdByName.get(name) ?? [])].filter((x) => byId.has(x));
    const noted = idByName.get(name) ?? (teachosIds.length === 1 ? teachosIds[0] : undefined);
    let hit = noted ? byId.get(noted) : undefined, how = noted ? (idByName.has(name) ? `employee ID ${noted} (noted in the list)` : `employee ID ${noted} (from TeachOS)`) : (teachosIds.length > 1 ? `TeachOS has several IDs: ${teachosIds.join(", ")}` : "");
    if (!hit) {
      const same = roster.filter((r) => key(r.name) === key(name) || words(r.name) === words(name));
      if (same.length === 1) { hit = same[0]; how = "SAME NAME in Darwin -- HINT, please confirm"; }
      else if (same.length > 1) how = `${same.length} Darwin employees with this name -- please give the right one`;
      else how = "not found in Darwin by ID or name -- please give the email";
    }
    if (hit) seen.add(hit.id);
    console.log(`${name} | ${hit?.id ?? "-"} | ${hit?.email || "-"} | ${hit?.desig || "-"} | ${hit?.status || "-"} | ${how}`);
  }
  const others = roster.filter((r) => /capability\s*manager/i.test(r.desig) && !seen.has(r.id) && !/inactive|exit|resign/i.test(r.status));
  console.log(`\nDarwin employees with a "Capability Manager" designation who are NOT on FCC's list (${others.length}):`);
  for (const r of others) console.log(`   ${r.id} | ${r.name} | ${r.email || "-"} | ${r.desig} | ${r.dept}`);
  console.log("\nNothing was changed. Confirm or correct the emails, and say which of the extra people (if any) should get a CM login.");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
