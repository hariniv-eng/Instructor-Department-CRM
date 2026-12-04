// One-off, READ-ONLY (2026-12-04, per request: payroll-converted instructors are getting Darwin access again under NEW employee IDs
// (UNI...) instead of their old NW... IDs; before mapping NW -> UNI, show what data differs -- e.g. date of joining (Darwin UNI = joined
// the university; FCC = joined NxtWave, incl. training) -- "and the other data that is different").
// For each pair NW:UNI given on the command line, side by side:
//   FCC instructor row (by NW, and by UNI if one exists already), Instructor Archive row (both IDs), Darwin active / full roster / exits rows
//   (both IDs -- every raw Darwin field of the UNI row is listed, so we learn its field names), TeachOS (niat_instructor_details by
//   nw_instructor_id for both IDs and by the TeachOS user id FCC has).
//   Then a comparison of the main fields with "SAME" / "DIFFERENT". Mobile numbers masked. Printed here only, nothing written.
//   pnpm exec tsx src/lib/connectors/_tmp_payroll_uni_compare.ts NW0004555:UNI0000013 [NW...:UNI... ...]
import { BigQuery } from "@google-cloud/bigquery";
import { inArray } from "drizzle-orm";
import { db, instructorsTable, instructorArchiveTable, darwinboxActiveTable, darwinboxFullRosterTable, darwinboxExitsTable } from "@workspace/db";
import { config } from "./config";

const plain = (v: unknown): string => (v && typeof v === "object" && "value" in (v as object) ? String((v as { value: unknown }).value) : v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const mask = (k: string, v: string) => (/mobile|phone|contact/i.test(k) && v.length > 4 ? `******${v.slice(-4)}` : v);
const show = (title: string, obj: Record<string, unknown> | undefined | null) => {
  if (!obj) { console.log(`   ${title}: (none)`); return; }
  console.log(`   ${title}:`);
  for (const [k, v] of Object.entries(obj)) { const s = plain(v); if (s && s !== "[]" && s !== "{}" && s !== "null") console.log(`      ${k}: ${mask(k, s).slice(0, 160)}`); }
};
// First raw Darwin value whose key matches.
const pick = (raw: Record<string, unknown> | undefined, re: RegExp) => { if (!raw) return ""; for (const [k, v] of Object.entries(raw)) if (re.test(k) && plain(v)) return plain(v); return ""; };

async function main() {
  const pairs = process.argv.slice(2).filter((a) => a.includes(":")).map((a) => a.toUpperCase().split(":") as [string, string]);
  if (!pairs.length) pairs.push(["NW0004555", "UNI0000013"]);
  const P = config.BIGQUERY_PROJECT_ID!, DS = config.BIGQUERY_DATASET!;
  const bq = new BigQuery({ projectId: P, ...(config.BIGQUERY_CREDENTIALS_JSON ? { credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) } : {}) });
  for (const [nw, uni] of pairs) {
    console.log(`\n==================== ${nw}  ->  ${uni}`);
    const fcc = await db.select().from(instructorsTable).where(inArray(instructorsTable.employeeId, [nw, uni]));
    const arc = await db.select().from(instructorArchiveTable).where(inArray(instructorArchiveTable.employeeId, [nw, uni]));
    const dAct = await db.select().from(darwinboxActiveTable).where(inArray(darwinboxActiveTable.employeeId, [nw, uni]));
    const dFull = await db.select().from(darwinboxFullRosterTable).where(inArray(darwinboxFullRosterTable.employeeId, [nw, uni]));
    const dExit = await db.select().from(darwinboxExitsTable).where(inArray(darwinboxExitsTable.employeeId, [nw, uni]));
    const fNw = fcc.find((r) => r.employeeId === nw), fUni = fcc.find((r) => r.employeeId === uni);
    const aNw = arc.find((r) => r.employeeId === nw), aUni = arc.find((r) => r.employeeId === uni);
    console.log("\n1. FCC instructor rows");
    show(`FCC ${nw}`, fNw as unknown as Record<string, unknown>); show(`FCC ${uni}`, fUni as unknown as Record<string, unknown>);
    console.log("\n2. Instructor Archive");
    show(`Archive ${nw}`, aNw as unknown as Record<string, unknown>); show(`Archive ${uni}`, aUni as unknown as Record<string, unknown>);
    console.log("\n3. Darwin (raw)");
    for (const [label, rows] of [["active (Instructor dept)", dAct], ["full roster", dFull], ["exits", dExit]] as const) {
      for (const id of [nw, uni]) { const r = rows.find((x) => x.employeeId === id); show(`Darwin ${label} ${id}${r ? ` (synced ${new Date(r.syncedAt).toISOString().slice(0, 10)})` : ""}`, r?.rawData); }
    }
    console.log("\n4. TeachOS (niat_instructor_details)");
    const uids = [fNw?.teachosUserId, fUni?.teachosUserId].filter((x): x is string => !!x).map((x) => x.replace(/-/g, "").toLowerCase());
    const [tRows] = await bq.query({ query: `SELECT * FROM \`${P}.${DS}.niat_instructor_details\` WHERE UPPER(TRIM(nw_instructor_id)) IN UNNEST(@ids) OR REPLACE(LOWER(instructor_user_id), '-', '') IN UNNEST(@uids)`,
      params: { ids: [nw, uni], uids: uids.length ? uids : ["-"] } });
    const T = tRows as Record<string, unknown>[];
    if (!T.length) console.log("   (no TeachOS row for either ID or the user id)");
    T.forEach((r, i) => show(`TeachOS row ${i + 1}`, r));

    // Comparison of the main fields.
    const dUni = (dFull.find((x) => x.employeeId === uni) ?? dAct.find((x) => x.employeeId === uni))?.rawData;
    const dNw = (dFull.find((x) => x.employeeId === nw) ?? dAct.find((x) => x.employeeId === nw) ?? dExit.find((x) => x.employeeId === nw))?.rawData;
    const t0 = T[0];
    const rows: [string, string, string, string, string][] = [
      ["Name", fNw?.fullName ?? aNw?.fullName ?? "", pick(dNw, /^(employee_?)?(full_?)?name$|full name/i), pick(dUni, /^(employee_?)?(full_?)?name$|full name/i), t0 ? plain(t0.instructor_name) : ""],
      ["Date of joining", aNw?.dateOfJoining ? String(aNw.dateOfJoining) : "", pick(dNw, /join/i), pick(dUni, /join/i), ""],
      ["Department", fNw?.department ?? aNw?.department ?? "", pick(dNw, /^department/i), pick(dUni, /^department/i), ""],
      ["Sub-department / subject", fNw?.deptArea || fNw?.manualDeptArea || aNw?.subDepartment || "", pick(dNw, /sub.?department/i), pick(dUni, /sub.?department/i), t0 ? plain(t0.instructor_category) : ""],
      ["Designation", aNw?.designation ?? "", pick(dNw, /designation/i), pick(dUni, /designation/i), t0 ? plain(t0.instructor_role) : ""],
      ["Manager", fNw?.teachosManager || fNw?.manualCapabilityManager || aNw?.directManager || "", pick(dNw, /manager/i), pick(dUni, /manager/i), t0 ? plain(t0.instructor_manager) : ""],
      ["Email", aNw?.orgEmail ?? "", pick(dNw, /mail/i), pick(dUni, /mail/i), t0 ? plain(t0.instructor_email ?? t0.email ?? "") : ""],
      ["Work location", aNw?.workLocation ?? "", pick(dNw, /location/i), pick(dUni, /location/i), t0 ? plain(t0.institute_name ?? "") : ""],
      ["Employment status", fNw?.classification ?? "", pick(dNw, /status/i), pick(dUni, /status/i), t0 ? plain(t0.instructor_status) : ""],
    ];
    console.log("\n5. Main fields (FCC / archive NW | Darwin NW | Darwin UNI | TeachOS)");
    for (const [k, a, b, c, d] of rows) {
      const vals = [a, b, c, d].filter(Boolean).map((v) => v.trim().toLowerCase());
      const verdict = new Set(vals).size <= 1 ? "SAME" : "DIFFERENT";
      console.log(`   ${k.padEnd(26)} ${verdict.padEnd(9)} FCC/archive: ${a || "-"} | Darwin NW: ${b || "-"} | Darwin UNI: ${c || "-"} | TeachOS: ${d || "-"}`);
    }
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
