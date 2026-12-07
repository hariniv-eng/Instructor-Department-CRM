// One-off (2026-12-04, per request): payroll-converted instructors now have Darwin records under university employee IDs (UNI...), and
// TeachOS is moving them to those IDs too. Each person currently shows twice in FCC -- the old NW record (TeachOS account, batches,
// sessions, NxtWave history) and a new UNI record (new Darwin data). This combines each confirmed pair into ONE record:
//   * the OLD NW record is kept (it holds the TeachOS link) and now carries the UNI ID as its employee ID;
//   * Darwin fields (department, designation, Darwin manager, work location, workspace, email, status, ...) come from the NEW UNI record;
//   * the NxtWave joining date is saved in employee_id_aliases (shown as "Date of joining"); the Darwin date of the UNI record is shown
//     as "University joining date";
//   * the payroll-move exit stays in the Darwin exit data under the old NW ID -- separate, and never counted;
//   * the separate UNI record (and its archive row) is removed; the NW archive row, movements and manual joining move to the UNI ID.
// Pairs come from _tmp_uni_nw_pairs.csv (IDs only: uni_employee_id,nw_employee_id,confirmed[,nxtwave_joining_date] -- the date, when
// given, wins over what FCC has; without any date the merged person's Date of joining stays blank until one is added). People are linked ONLY by these IDs.
//   Dry run (changes nothing):  pnpm exec tsx src/lib/connectors/_tmp_merge_uni_nw.ts
//   Real run (only rows with confirmed = yes):  pnpm exec tsx src/lib/connectors/_tmp_merge_uni_nw.ts --apply
// Needs the database push first (pnpm --filter @workspace/db run push) for the employee_id_aliases table.
import fs from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { toISODate } from "../reconcile";
import { db, instructorsTable, instructorArchiveTable, instructorMovementsTable, instructorManualJoiningTable, employeeIdAliasesTable, darwinboxExitsTable, darwinboxFullRosterTable, darwinboxActiveTable } from "@workspace/db";

const APPLY = process.argv.includes("--apply");
const PAIRS_FILE = path.resolve("src/lib/connectors/_tmp_uni_nw_pairs.csv"); // run from artifacts/api-server
// Darwin fields taken from the new UNI record.
const DARWIN_FIELDS = ["orgEmail", "mobile", "dateOfJoining", "department", "subDepartment", "designation", "directManager", "workLocation", "workspace",
  "gender", "currentState", "currentCity", "darwinEmployeeStatus", "inDarwin", "inDarwinFullRoster", "deptBucket", "deptArea"] as const;

async function main() {
  const lines = fs.readFileSync(PAIRS_FILE, "utf8").split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
  const pairs = lines.map((l) => { const [uni, nw, ok] = l.split(",").map((x) => (x ?? "").trim()); return { uni: uni.toUpperCase(), nw: (nw ?? "").toUpperCase(), ok: /^y(es)?$/i.test(ok ?? ""), given: toISODate(l.split(",")[3]?.trim() || null) }; });
  const all = await db.select().from(instructorsTable);
  const byEmp = new Map(all.filter((p) => p.employeeId).map((p) => [p.employeeId!.toUpperCase(), p]));
  const aliases = await db.select().from(employeeIdAliasesTable);
  const aliasedUni = new Set(aliases.map((a) => a.employeeId.toUpperCase()));
  const archives = await db.select().from(instructorArchiveTable);
  const archByEmp = new Map(archives.filter((a) => a.employeeId).map((a) => [a.employeeId!.toUpperCase(), a]));
  const manual = await db.select().from(instructorManualJoiningTable);
  const manualByEmp = new Map(manual.map((m) => [m.employeeId.toUpperCase(), m]));

  // NxtWave joining date from Darwin's own raw rows under the OLD NW ID (exit record first, then the full roster / active lists) --
  // the same "Date Of Joining" reading the Instructors tab uses. Newest row wins.
  const JOINING = new Set(["dateofjoining", "doj", "joiningdate", "dateofjoin", "dateofjoiningdoj"]);
  const today = new Date().toISOString().slice(0, 10);
  const dojOf = (raw: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(raw)) {
      if (v === null || v === undefined || !JOINING.has(k.toLowerCase().replace(/[^a-z]/g, ""))) continue;
      const iso = toISODate(String(v).trim());
      if (iso && iso >= "1990-01-01" && iso <= today) return iso;
    }
    return null;
  };
  const nwIds = pairs.map((x) => x.nw).filter(Boolean);
  const rawDoj = new Map<string, { date: string; from: string }>();
  for (const [label, t] of [["exit record", darwinboxExitsTable], ["Darwin full roster", darwinboxFullRosterTable], ["Darwin active list", darwinboxActiveTable]] as const) {
    if (!nwIds.length) break;
    const rows = await db.select({ id: t.id, employeeId: t.employeeId, rawData: t.rawData }).from(t).where(inArray(t.employeeId, nwIds));
    for (const x of rows.sort((a, b) => b.id - a.id)) {
      const k = (x.employeeId ?? "").toUpperCase(), d = dojOf(x.rawData);
      if (d && !rawDoj.has(k)) rawDoj.set(k, { date: d, from: label });
    }
  }
  console.log(APPLY ? "REAL RUN -- merging confirmed pairs" : "DRY RUN -- nothing is changed (add --apply for the real run)");
  const tally = { merged: 0, wouldMerge: 0, notConfirmed: 0, noNw: 0, skipped: 0, already: 0 };
  for (const { uni, nw, ok, given } of pairs) {
    if (aliasedUni.has(uni)) { tally.already++; console.log(`${uni}: already merged`); continue; }
    if (!nw) { tally.noNw++; console.log(`${uni}: no old NW ID given -- left as is`); continue; }
    const u = byEmp.get(uni), n = byEmp.get(nw);
    const problem = !u ? "no FCC record with this UNI ID" : !n ? `no FCC record with ${nw}` : u.id === n.id ? "same record" : u.teachosUserId ? "the UNI record already has a TeachOS account -- check by hand" : null;
    if (problem) { tally.skipped++; console.log(`${uni} <- ${nw}: SKIPPED (${problem})`); continue; }
    const nwArchive = archByEmp.get(nw);
    const found = given ? { date: given, from: "given in the pair list" } : n!.dateOfJoining ? { date: n!.dateOfJoining, from: "old FCC record" } : nwArchive?.dateOfJoining ? { date: nwArchive.dateOfJoining, from: "archive" }
      : rawDoj.get(nw) ?? (manualByEmp.get(nw) ? { date: manualByEmp.get(nw)!.dateOfJoining, from: "manual entry" } : null);
    const nxtwaveJoining = found?.date ?? null;
    const patch: Record<string, unknown> = { employeeId: uni };
    for (const f of DARWIN_FIELDS) patch[f] = u![f];
    const changed = DARWIN_FIELDS.filter((f) => String(n![f] ?? "") !== String(u![f] ?? ""));
    console.log(`${uni} <- ${nw}  [record #${n!.id} kept, #${u!.id} removed]  NxtWave joining ${found ? `${found.date} (${found.from})` : "(none found)"}, university joining ${u!.dateOfJoining ?? "-"}; ` +
      `TeachOS ${n!.teachosUserId ? "linked" : "none"}; Darwin fields updated: ${changed.join(", ") || "none"}${ok ? "" : "  (NOT CONFIRMED -- not merged)"}`);
    if (!ok) { tally.notConfirmed++; continue; }
    if (!APPLY) { tally.wouldMerge++; continue; }
    // Old NxtWave values, kept so the Archive can show old and new side by side where they differ (2026-12-07, per request).
    const src = nwArchive ?? n!;
    const previousValues: Record<string, string | null> = {};
    for (const f of ["fullName", "gender", "designation", "department", "deptArea", "directManager", "workLocation", "workspace", "orgEmail"] as const) previousValues[f] = (src as unknown as Record<string, unknown>)[f] == null ? null : String((src as unknown as Record<string, unknown>)[f]);
    await db.transaction(async (tx) => {
      await tx.delete(instructorArchiveTable).where(eq(instructorArchiveTable.employeeId, u!.employeeId!));
      if (nwArchive) await tx.update(instructorArchiveTable).set({ employeeId: uni }).where(eq(instructorArchiveTable.id, nwArchive.id));
      await tx.delete(instructorsTable).where(eq(instructorsTable.id, u!.id));
      await tx.update(instructorsTable).set(patch).where(eq(instructorsTable.id, n!.id));
      await tx.update(instructorMovementsTable).set({ employeeId: uni }).where(eq(instructorMovementsTable.employeeId, n!.employeeId!));
      const m = manualByEmp.get(nw);
      if (m && !manualByEmp.has(uni)) await tx.update(instructorManualJoiningTable).set({ employeeId: uni }).where(eq(instructorManualJoiningTable.id, m.id));
      await tx.insert(employeeIdAliasesTable).values({ employeeId: uni, previousEmployeeId: n!.employeeId!, nxtwaveJoiningDate: nxtwaveJoining, previousValues, note: "payroll-converted: NW record merged with university Darwin record" });
    });
    tally.merged++;
  }
  // UNI records in FCC that are not in the pair list yet (e.g. a new university ID created by a later Darwin sync).
  const listed = new Set(pairs.map((x) => x.uni));
  const missing = all.filter((p) => /^UNI/i.test(p.employeeId ?? "") && !listed.has(p.employeeId!.toUpperCase()) && !aliasedUni.has(p.employeeId!.toUpperCase()));
  console.log(`UNI records in FCC: ${all.filter((p) => /^UNI/i.test(p.employeeId ?? "")).length}; in the pair list: ${pairs.length}; not in the list: ${missing.map((p) => p.employeeId).sort().join(", ") || "none"}`);
  console.log(JSON.stringify(tally));
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
