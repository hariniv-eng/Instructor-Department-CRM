// One-off, READ-ONLY (2026-12-04, per request: payroll-converted instructors are getting Darwin access again under NEW employee IDs starting
// "UNI" (e.g. Annan Sadr: old NW0004155 -> new UNI0000013). Before mapping NW -> UNI, show what differs between the two records). For one
// pair, side by side (= same, ≠ different, only one side filled shown as such):
//   1. FCC instructors table: the NW row and the UNI row (if the Darwin sync already created one), every column;
//   2. Instructor Archive rows for both IDs;
//   3. Darwin raw data (active list, full roster, exits) for both IDs -- every field Darwinbox sends -- and whether the UNI record mentions
//      the NW ID anywhere (an "old employee ID" field would let FCC link them automatically);
//   4. TeachOS (BigQuery niat_instructor_details) rows for both employee IDs.
// Printed here only (has personal data) -- nothing written to a file, nothing changed.
//   pnpm exec tsx src/lib/connectors/_tmp_nw_uni_compare.ts NW0004155 UNI0000013
import { BigQuery } from "@google-cloud/bigquery";
import { inArray } from "drizzle-orm";
import { db, instructorsTable, instructorArchiveTable, darwinboxActiveTable, darwinboxFullRosterTable, darwinboxExitsTable } from "@workspace/db";
import { config } from "./config";

const plain = (v: unknown): string => (v && typeof v === "object" && "value" in (v as object) ? String((v as { value: unknown }).value) : v == null ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v));
const show = (v: unknown) => { const t = plain(v); return t === "" ? "—" : t.length > 90 ? `${t.slice(0, 90)}…` : t; };

function sideBySide(title: string, a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined, la: string, lb: string) {
  console.log(`\n=== ${title}`);
  if (!a && !b) { console.log("   neither has a record"); return; }
  if (!a) console.log(`   (no ${la} record)`);
  if (!b) console.log(`   (no ${lb} record)`);
  const keys = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])];
  let same = 0;
  for (const k of keys) {
    const x = plain(a?.[k]), y = plain(b?.[k]);
    if (a && b && x === y) { same++; continue; }
    const mark = !a || !b ? " " : x && y ? "≠" : "½";
    console.log(`   ${mark} ${k.padEnd(34)} ${la}: ${show(a?.[k]).padEnd(45)} | ${lb}: ${show(b?.[k])}`);
  }
  if (a && b) console.log(`   (${same} fields the same, not listed; ≠ = both filled but different, ½ = only one side filled)`);
}

async function main() {
  const [nw, uni] = process.argv.slice(2).filter((a) => a !== "--").map((s) => s.trim().toUpperCase());
  if (!nw || !uni) { console.log("Usage: ... _tmp_nw_uni_compare.ts NW0004155 UNI0000013"); process.exit(0); }
  const ids = [nw, uni];
  const inst = await db.select().from(instructorsTable).where(inArray(instructorsTable.employeeId, ids));
  sideBySide("1. FCC instructors table", inst.find((r) => r.employeeId === nw), inst.find((r) => r.employeeId === uni), nw, uni);
  const arch = await db.select().from(instructorArchiveTable).where(inArray(instructorArchiveTable.employeeId, ids));
  sideBySide("2. Instructor Archive", arch.find((r) => r.employeeId === nw), arch.find((r) => r.employeeId === uni), nw, uni);
  const darwin: [string, { employeeId: string | null; rawData: unknown }[]][] = [
    ["3a. Darwin active list (raw)", await db.select().from(darwinboxActiveTable).where(inArray(darwinboxActiveTable.employeeId, ids))],
    ["3b. Darwin full roster (raw)", await db.select().from(darwinboxFullRosterTable).where(inArray(darwinboxFullRosterTable.employeeId, ids))],
    ["3c. Darwin exits (raw)", await db.select().from(darwinboxExitsTable).where(inArray(darwinboxExitsTable.employeeId, ids))],
  ];
  for (const [name, rows] of darwin) {
    const a = rows.find((r) => r.employeeId === nw), b = rows.find((r) => r.employeeId === uni);
    sideBySide(name, a?.rawData as Record<string, unknown> | undefined, b?.rawData as Record<string, unknown> | undefined, nw, uni);
    if (b) console.log(`   UNI record mentions ${nw}: ${JSON.stringify(b.rawData).toUpperCase().includes(nw) ? "YES" : "no"}`);
  }
  const P = config.BIGQUERY_PROJECT_ID!, DS = config.BIGQUERY_DATASET!;
  const bq = new BigQuery({ projectId: P, ...(config.BIGQUERY_CREDENTIALS_JSON ? { credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) } : {}) });
  const uid = inst.find((r) => r.employeeId === nw)?.teachosUserId ?? "";
  const [tr] = await bq.query({ query: `SELECT * FROM \`${P}.${DS}.niat_instructor_details\` WHERE UPPER(TRIM(nw_instructor_id)) IN UNNEST(@ids) OR REPLACE(LOWER(instructor_user_id), '-', '') = @u`,
    params: { ids, u: uid.replace(/-/g, "").toLowerCase() || "-" } });
  const T = tr as Record<string, unknown>[];
  console.log(`\n=== 4. TeachOS (niat_instructor_details): ${T.length} row(s) -- by employee ID ${nw} / ${uni} or FCC's TeachOS user id`);
  const ta = T.find((r) => plain(r.nw_instructor_id).toUpperCase() === nw) ?? T.find((r) => plain(r.nw_instructor_id).toUpperCase() !== uni);
  const tb = T.find((r) => plain(r.nw_instructor_id).toUpperCase() === uni);
  sideBySide("4. TeachOS rows", ta, tb, nw, uni);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
