// One-off, READ-ONLY (2026-12-07, per request: "Admin actions -> Give TeachOS access: check in the TeachOS data whether these instructors
// actually have TeachOS or not -- e.g. payroll-converted instructors whose employee ID changed to a university ID"). For everyone in Darwin
// but not in TeachOS in FCC (the Give list before its Support / IIT X DSA / leaving filters), looks in BigQuery niat_instructor_details:
//   1. by the TeachOS user id FCC has on file;  2. by their employee ID;  3. for UNI IDs, by their OLD NW ID (employee_id_aliases, then
//   _tmp_uni_nw_pairs.csv) and whether the old NW FCC record holds a TeachOS account;  4. only when nothing matched by ID: a same-name
//   TeachOS row, printed as a HINT to confirm (FCC never links by name).
// Names printed here only.   pnpm exec tsx src/lib/connectors/_tmp_give_teachos_check.ts
import fs from "node:fs";
import path from "node:path";
import { BigQuery } from "@google-cloud/bigquery";
import { desc, gte } from "drizzle-orm";
import { db, instructorsTable, employeeIdAliasesTable, uploadsTable } from "@workspace/db";
import { config } from "./config";

const plain = (v: unknown): string => (v && typeof v === "object" && "value" in (v as object) ? String((v as { value: unknown }).value) : v == null ? "" : String(v));
const norm = (s: string | null | undefined) => (s ?? "").replace(/-/g, "").toLowerCase();
const nameKey = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z]/g, "");

async function main() {
  const all = await db.select().from(instructorsTable);
  const byEmp = new Map(all.filter((p) => p.employeeId).map((p) => [p.employeeId!.toUpperCase(), p]));
  const oldOf = new Map<string, string>();
  try { for (const a of await db.select().from(employeeIdAliasesTable)) oldOf.set(a.employeeId.toUpperCase(), a.previousEmployeeId.toUpperCase()); } catch { /* not pushed */ }
  try {
    for (const l of fs.readFileSync(path.resolve("src/lib/connectors/_tmp_uni_nw_pairs.csv"), "utf8").split(/\r?\n/).slice(1)) {
      const [u, n] = l.split(",").map((x) => (x ?? "").trim().toUpperCase());
      if (u && n && !oldOf.has(u)) oldOf.set(u, n);
    }
  } catch { /* no pair file */ }
  const P = config.BIGQUERY_PROJECT_ID!, DS = config.BIGQUERY_DATASET!;
  const bq = new BigQuery({ projectId: P, ...(config.BIGQUERY_CREDENTIALS_JSON ? { credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) } : {}) });
  const [rows] = await bq.query({ query: `SELECT REPLACE(LOWER(instructor_user_id), '-', '') AS u, UPPER(TRIM(nw_instructor_id)) AS e, instructor_status AS st, instructor_name AS n
    FROM \`${P}.${DS}.niat_instructor_details\`` });
  const R = rows as Record<string, unknown>[];
  const byU = new Map(R.map((r) => [plain(r.u), r]));
  const group = (k: (r: Record<string, unknown>) => string) => { const m = new Map<string, Record<string, unknown>[]>(); for (const r of R) { const x = k(r); if (x) m.set(x, [...(m.get(x) ?? []), r]); } return m; };
  const byE = group((r) => plain(r.e)), byN = group((r) => nameKey(plain(r.n)));
  const st = (rs: Record<string, unknown>[]) => rs.map((r) => plain(r.st) || "(blank)").join("/");

  // A. Has TeachOS switched payroll-converted instructors to their university IDs (2026-12-07, per request)? Every TeachOS row whose
  // employee id starts with UNI, and for each UNI <-> NW pair: which ID TeachOS carries now, and whether it is the SAME TeachOS account
  // as the old NW record in FCC.
  const uniRows = R.filter((r) => /^UNI/.test(plain(r.e)));
  console.log(`A. TeachOS rows with a UNI employee ID: ${uniRows.length} (of ${R.length} rows)`);
  const pairTally = new Map<string, number>();
  for (const [uni, nw] of [...oldOf].sort()) {
    const tU = byE.get(uni) ?? [], tN = byE.get(nw) ?? [];
    const nwRec = byEmp.get(nw), uniRec = byEmp.get(uni);
    const acct = nwRec?.teachosUserId ? norm(nwRec.teachosUserId) : "";
    const same = tU.some((r) => plain(r.u) === acct);
    const v = tU.length && !tN.length ? (same ? "switched to UNI (same TeachOS account)" : "switched to UNI (DIFFERENT TeachOS account)")
      : tU.length && tN.length ? "both UNI and NW rows in TeachOS"
      : tN.length ? "still the OLD NW ID in TeachOS" : "neither ID in TeachOS";
    pairTally.set(v, (pairTally.get(v) ?? 0) + 1);
    console.log(`   ${uni} <- ${nw} | ${(nwRec ?? uniRec)?.fullName ?? "-"} | ${v}${tU.length ? ` | status ${st(tU)}` : tN.length ? ` | status ${st(tN)}` : ""}`);
  }
  const unpaired = uniRows.filter((r) => !oldOf.has(plain(r.e)));
  if (unpaired.length) console.log(`   UNI IDs in TeachOS that are not in our 43-pair list: ${unpaired.map((r) => `${plain(r.e)} (${plain(r.n)})`).join(", ")}`);
  console.log("   Summary:"); for (const [k, n] of [...pairTally].sort((a, b) => b[1] - a[1])) console.log(`      ${n} -- ${k}`);
  console.log("\nB. Give TeachOS access check");

  const give = all.filter((p) => p.inDarwin && !p.inTeachos).sort((a, b) => (a.employeeId ?? "").localeCompare(b.employeeId ?? ""));
  console.log(`In Darwin, not in TeachOS in FCC: ${give.length} (UNI IDs: ${give.filter((p) => /^UNI/i.test(p.employeeId ?? "")).length})\n`);
  const tally = new Map<string, number>();
  for (const p of give) {
    const emp = (p.employeeId ?? "").toUpperCase();
    const old = oldOf.get(emp);
    const oldRec = old ? byEmp.get(old) : undefined;
    const viaU = p.teachosUserId ? byU.get(norm(p.teachosUserId)) : undefined;
    const viaE = byE.get(emp) ?? [];
    const viaOld = old ? byE.get(old) ?? [] : [];
    const viaOldU = oldRec?.teachosUserId ? byU.get(norm(oldRec.teachosUserId)) : undefined;
    let verdict: string, detail: string;
    if (viaU) { verdict = "HAS TeachOS (own user id)"; detail = `status ${st([viaU])}`; }
    else if (viaE.length) { verdict = "HAS TeachOS (by employee ID)"; detail = `status ${st(viaE)}`; }
    else if (viaOld.length || viaOldU) { verdict = "HAS TeachOS (under OLD NW ID)"; detail = `${old}: ${viaOld.length ? `status ${st(viaOld)}` : `TeachOS account on the old FCC record, status ${st([viaOldU!])}`}`; }
    else {
      verdict = "NO TeachOS found by ID";
      const hint = byN.get(nameKey(p.fullName)) ?? [];
      detail = [old ? `old ID ${old} not in TeachOS either` : "", hint.length ? `same-name TeachOS row (HINT, confirm): employee id ${hint.map((r) => plain(r.e) || "blank").join("/")}, status ${st(hint)}` : ""].filter(Boolean).join("; ") || "-";
    }
    tally.set(verdict, (tally.get(verdict) ?? 0) + 1);
    console.log(`${emp || "-"} | ${p.fullName} | joined ${p.dateOfJoining ?? "-"} | ${p.classification ?? "-"} | ${verdict} | ${detail}`);
  }
  console.log("\nSummary:"); for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`   ${n} -- ${k}`);
  // When FCC last read TeachOS (2026-12-29): someone TeachOS already has, still on the Give list, means FCC has not read TeachOS since
  // their account was made -- or the TeachOS row carries a different / no employee ID.
  const ups = await db.select().from(uploadsTable).where(gte(uploadsTable.uploadedAt, new Date(Date.now() - 7 * 86400000))).orderBy(desc(uploadsTable.uploadedAt));
  console.log("\nTeachOS reads by FCC, last 7 days (IST):");
  for (const u of ups.filter((x) => /teachos/i.test(`${x.source} ${x.filename ?? ""}`)).slice(0, 12)) console.log(`   ${new Date(u.uploadedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} | ${u.source} | rows ${u.rowCount}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
