// One-off, READ-ONLY (2026-12-04, per request: "Overview -> Admin team actions -> Give TeachOS access shows ~47 names today, but most of
// them already have access -- why is the data varying?"). The Give list = people in Darwin with in_teachos = false, i.e. NOT matched to an
// ACTIVE row of niat_instructor_details at the last TeachOS sync. This shows:
//   1. the last TeachOS syncs (when, rows) -- a sync that read fewer / no rows sets in_teachos = false for everyone it missed;
//   2. how many people are in_teachos now;
//   3. for each person on the Give list: do they have a TeachOS user id on file (= they had access before), and what does BigQuery's
//      niat_instructor_details say for them NOW (by TeachOS user id or by employee id): found? instructor_status? -- e.g. INACTIVE.
// Names printed here only.   pnpm exec tsx src/lib/connectors/_tmp_give_access_check.ts
import { BigQuery } from "@google-cloud/bigquery";
import { desc, gte } from "drizzle-orm";
import { db, instructorsTable, uploadsTable } from "@workspace/db";
import { config } from "./config";

const plain = (v: unknown): string => (v && typeof v === "object" && "value" in (v as object) ? String((v as { value: unknown }).value) : v == null ? "" : String(v));
const norm = (s: string | null | undefined) => (s ?? "").replace(/-/g, "").toLowerCase();

async function main() {
  const since = new Date(Date.now() - 8 * 86400000);
  const ups = await db.select().from(uploadsTable).where(gte(uploadsTable.uploadedAt, since)).orderBy(desc(uploadsTable.uploadedAt));
  console.log("1. TeachOS syncs, last 8 days (IST):");
  for (const u of ups.filter((x) => /teachos/i.test(String(x.source)))) console.log(`   ${new Date(u.uploadedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} | ${u.source} | rows ${u.rowCount} | ${String(u.filename ?? "").slice(0, 160)}`);
  const all = await db.select().from(instructorsTable);
  console.log(`\n2. In FCC now: in_teachos = true for ${all.filter((p) => p.inTeachos).length}; in Darwin but not TeachOS: ${all.filter((p) => p.inDarwin && !p.inTeachos).length}`);
  const give = all.filter((p) => p.inDarwin && !p.inTeachos);
  const P = config.BIGQUERY_PROJECT_ID!, DS = config.BIGQUERY_DATASET!;
  const bq = new BigQuery({ projectId: P, ...(config.BIGQUERY_CREDENTIALS_JSON ? { credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) } : {}) });
  const [rows] = await bq.query({ query: `SELECT REPLACE(LOWER(instructor_user_id), '-', '') AS u, UPPER(TRIM(nw_instructor_id)) AS e, instructor_status AS st
    FROM \`${P}.${DS}.niat_instructor_details\`` });
  const R = rows as Record<string, unknown>[];
  const statusCounts = new Map<string, number>(); for (const r of R) statusCounts.set(plain(r.st) || "(blank)", (statusCounts.get(plain(r.st) || "(blank)") ?? 0) + 1);
  console.log(`   BigQuery niat_instructor_details now: ${R.length} rows; instructor_status: ${[...statusCounts].map(([k, n]) => `${k} ${n}`).join(", ")}`);
  const byU = new Map(R.map((r) => [plain(r.u), r])), byE = new Map<string, Record<string, unknown>[]>();
  for (const r of R) { const e = plain(r.e); if (e) byE.set(e, [...(byE.get(e) ?? []), r]); }
  console.log(`\n3. In Darwin, not in TeachOS (${give.length}) -- the Give list is these minus Support / IIT X DSA / leaving people:`);
  const tally = new Map<string, number>();
  for (const p of give.sort((a, b) => a.fullName.localeCompare(b.fullName))) {
    const viaU = p.teachosUserId ? byU.get(norm(p.teachosUserId)) : undefined;
    const viaE = byE.get((p.employeeId ?? "").toUpperCase()) ?? [];
    const why = viaU ? `TeachOS row found by user id, status ${plain(viaU.st) || "(blank)"}`
      : viaE.length ? `TeachOS row found by employee id (${viaE.length}), status ${viaE.map((r) => plain(r.st) || "(blank)").join("/")}${p.teachosUserId ? ", but a DIFFERENT user id than FCC has" : ""}`
      : p.teachosUserId ? "had a TeachOS user id, but NO row in niat_instructor_details now" : "never had TeachOS (no user id, no row)";
    const key = why.replace(/\(\d+\)/, "").replace(/status .*/, (m) => m);
    tally.set(key, (tally.get(key) ?? 0) + 1);
    console.log(`   ${p.employeeId ?? "-"} | ${p.fullName} | ${p.classification ?? "-"} | ${why}`);
  }
  console.log("\nSummary:"); for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`   ${n} -- ${k}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
