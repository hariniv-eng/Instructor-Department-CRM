// One-off, READ-ONLY (2026-12-24, per request: "instructor data from January 2026 till date -- number of people who joined and exited
// this year, from Darwin"). Straight from FCC's copy of Darwin (as of the last Darwin sync):
//   JOINED = Darwin "Date Of Joining" in 2026, Instructors Department only -- people still employed (Instructors-department pull) plus
//            people who have since left (their Darwin exit record carries the same joining date).
//   EXITED = Darwin exit records, Instructors Department only, latest record per employee, status Approved, "Date Of Exit" (last working
//            day) in 2026 and already passed. Revoked / Rejected never count; Pending is listed separately. The move from NxtWave payroll
//            to university payroll is NOT an exit: records whose reason mentions payroll / university, and people FCC files as payroll
//            converted, are left out (shown separately).
// Monthly table on screen; join_exit_2026.csv with every person (HAS NAMES -- gzip, download, then delete both).
//   pnpm exec tsx src/lib/connectors/_tmp_join_exit_2026.ts && gzip -kf join_exit_2026.csv
import fs from "node:fs";
import { db, darwinboxActiveTable, darwinboxFullRosterTable, darwinboxExitsTable, instructorsTable, instructorArchiveTable } from "@workspace/db";
import { cell, toISODate } from "../reconcile";
import { classifyDepartment, subjectFromDesignation, normalizeSubjectArea } from "../departmentTaxonomy";

const csv = (v: unknown) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const up = (s: unknown) => String(s ?? "").trim().toUpperCase();
const YEAR = "2026";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const isInstructorDept = (raw: Record<string, unknown>) => /instructor/i.test(`${cell(raw, "Top Department", "top_department") ?? ""} ${cell(raw, "Current Department", "Department", "department") ?? ""}`);

// --full (2026-12-24, per request: "from the full Darwin roster"): joiners from Darwin's FULL company roster (every department) and exits from
// every Darwin exit record, not only the Instructors Department. Combine with --sdi for SDI designations company-wide.
const FULL = process.argv.includes("--full");

async function main() {
  const payrollIds = new Set((await db.select({ e: instructorsTable.employeeId, c: instructorsTable.classification, v: instructorsTable.exitVerification }).from(instructorsTable))
    .filter((p) => p.c === "payroll_converted") /* classification only (2026-12-24): the manual "Payroll Converted" mark sits wrongly on ~500 active NxtWave instructors */.map((p) => up(p.e)).filter(Boolean));

  type P = { id: string; name: string; dept: string; designation: string; joined: string | null; exitStatus?: string; lwd?: string | null; reason?: string; kind?: string };
  const people = new Map<string, P>();
  for (const d of await db.select().from(FULL ? darwinboxFullRosterTable : darwinboxActiveTable)) {
    const raw = d.rawData as Record<string, unknown>, id = up(d.employeeId);
    if (!id) continue;
    people.set(id, { id, name: d.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "", dept: cell(raw, "Department", "Current Department") ?? "", designation: cell(raw, "Designation", "Current Designation") ?? "",
      joined: toISODate(cell(raw, "Date Of Joining", "Date of Joining") ?? null) });
  }
  // Hires who have since MOVED out of the Instructors Department (2026-12-24, per request: "add them in the hired data"): anyone in the full
  // Darwin roster who FCC's Instructor Archive has as a department member at some point (by employee ID), with their Darwin joining date.
  // Their subject comes from FCC (the archive's subject), since their current Darwin department is no longer an Instructors one.
  const archiveAll = await db.select({ e: instructorArchiveTable.employeeId, area: instructorArchiveTable.deptArea, manualArea: instructorArchiveTable.manualDeptArea }).from(instructorArchiveTable);
  const fccSubject = new Map(archiveAll.filter((a) => a.e).map((a) => [up(a.e), a.manualArea || a.area || ""]));
  if (!FULL) {
    const archive = await db.select({ e: instructorArchiveTable.employeeId, inScope: instructorArchiveTable.inArchiveScope, area: instructorArchiveTable.deptArea, manualArea: instructorArchiveTable.manualDeptArea }).from(instructorArchiveTable);
    const areaOf = new Map(archive.filter((a) => a.e && a.inScope).map((a) => [up(a.e), a.manualArea || a.area || ""]));
    for (const d of await db.select().from(darwinboxFullRosterTable)) {
      const raw = d.rawData as Record<string, unknown>, id = up(d.employeeId);
      if (!id || people.has(id) || !areaOf.has(id)) continue;
      people.set(id, { id, name: d.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "", dept: `Instructors – ${areaOf.get(id) || "subject not set"}`, kind: "moved",
        designation: cell(raw, "Designation", "Current Designation") ?? "", joined: toISODate(cell(raw, "Date Of Joining", "Date of Joining") ?? null) });
    }
  }
  // Latest exit record per employee (by "Exit Date", then row number -- the same order FCC uses).
  const latest = new Map<string, { rank: string; id: number; raw: Record<string, unknown>; name: string | null }>();
  for (const x of await db.select().from(darwinboxExitsTable)) {
    const raw = x.rawData as Record<string, unknown>, id = up(x.employeeId);
    if (!id || (!FULL && !isInstructorDept(raw))) continue;
    const rank = toISODate(cell(raw, "Exit Date", "exit_date") ?? null) ?? "";
    const cur = latest.get(id);
    if (!cur || rank > cur.rank || (rank === cur.rank && x.id > cur.id)) latest.set(id, { rank, id: x.id, raw, name: x.fullName });
  }
  for (const [id, { raw, name }] of latest) {
    const p = people.get(id) ?? { id, name: name ?? cell(raw, "Full Name", "Employee Name") ?? "", dept: cell(raw, "Current Department", "Department") ?? "", designation: cell(raw, "Current Designation", "Designation") ?? "",
      joined: toISODate(cell(raw, "Date Of Joining", "Date of Joining") ?? null) };
    p.exitStatus = (cell(raw, "Status", "status") ?? "").trim();
    p.lwd = toISODate(cell(raw, "Date Of Exit", "date_of_exit") ?? null);
    p.reason = [cell(raw, "Reason", "reason"), cell(raw, "Reason For Exit", "Exit Reason", "Separation Reason")].filter(Boolean).join(" / ");
    people.set(id, p);
  }
  // No payroll instructors anywhere (2026-12-24, per request): university IDs (UNI...) and anyone FCC files as payroll converted are left out.
  const isPayroll = (p: P) => /^UNI/.test(p.id) || payrollIds.has(p.id);
  // Optional designation filter (2026-12-24, per request: "all the SDI"): --sdi keeps only Software Developer & Instructor designations
  // (any level, e.g. "Software Developer & Instructor SDI CP - L1", "Software Developer and Instructor").
  const SDI = /software\s+developer\s*(&|and)\s*instructor|\bSDI\b/i;
  const onlySdi = process.argv.includes("--sdi");
  const keep = (p: P) => !onlySdi || SDI.test(p.designation);
  if (onlySdi) console.log("Only Software Developer & Instructor (SDI) designations.\n");
  const joined = [...people.values()].filter((p) => p.joined?.startsWith(YEAR) && !isPayroll(p) && keep(p));
  const exits: P[] = [], pending: P[] = [], payrollMoves: P[] = [];
  for (const p of people.values()) {
    const st = (p.exitStatus ?? "").toLowerCase();
    if (!st || st === "revoked" || st === "rejected") continue;
    const payroll = isPayroll(p) || /payroll|universit/i.test(p.reason ?? "");
    if (st.startsWith("pending")) { if (!payroll && keep(p)) pending.push(p); continue; }
    if (st !== "approved" || !p.lwd?.startsWith(YEAR) || p.lwd >= today) continue;
    if (!keep(p)) continue;
    (payroll ? payrollMoves : exits).push(p);
  }
  console.log(`Darwin, ${FULL ? "FULL roster (all departments)" : "Instructors Department"}, ${YEAR} (till ${today}) -- payroll instructors left out:\n`);
  console.log("Month | Joined | Exited (approved, last day passed)");
  let tj = 0, te = 0;
  MONTHS.forEach((m, i) => {
    const mm = `${YEAR}-${String(i + 1).padStart(2, "0")}`;
    const j = joined.filter((p) => p.joined!.startsWith(mm)).length, e = exits.filter((p) => p.lwd!.startsWith(mm)).length;
    tj += j; te += e;
    if (`${mm}-01` <= today) console.log(`${m} ${YEAR} | ${j} | ${e}`);
  });
  console.log(`TOTAL | ${tj} | ${te}`);
  // Two views (2026-12-24, per request): (1) January-June 2026, (2) department-wise -- for January-June and for the whole year to date.
  const inRange = (d: string | null | undefined, from: string, to: string) => !!d && d >= from && d <= to;
  const H1 = [`${YEAR}-01-01`, `${YEAR}-06-30`] as const, YTD = [`${YEAR}-01-01`, today] as const;
  const j1 = joined.filter((p) => inRange(p.joined, ...H1)), e1 = exits.filter((p) => inRange(p.lwd, ...H1));
  console.log(`\n(1) JANUARY - JUNE ${YEAR}: joined ${j1.length} (of them ${j1.filter((p) => p.kind === "moved").length} since moved out of the Instructors Department), exited ${e1.length}`);
  const deptName = (d: string) => d.replace(/\s*\([^)]*\)\s*$/, "").replace(/^Instructors\s*[–-]\s*/i, "").trim() || "(no department)";
  const deptTable = (label: string, js: P[], es: P[]) => {
    const t = new Map<string, { j: number; e: number }>();
    for (const p of js) { const k = deptName(p.dept); t.set(k, { j: (t.get(k)?.j ?? 0) + 1, e: t.get(k)?.e ?? 0 }); }
    for (const p of es) { const k = deptName(p.dept); t.set(k, { j: t.get(k)?.j ?? 0, e: (t.get(k)?.e ?? 0) + 1 }); }
    console.log(`\n(2) DEPARTMENT-WISE, ${label}:\nDepartment | Joined | Exited`);
    for (const [k, v] of [...t].sort((a, b) => b[1].j + b[1].e - (a[1].j + a[1].e))) console.log(`${k} | ${v.j} | ${v.e}`);
    console.log(`TOTAL | ${js.length} | ${es.length}`);
  };
  if (onlySdi) {
    const levels = (label: string, js: P[], es: P[]) => {
      const t = new Map<string, { j: number; e: number }>();
      for (const p of js) t.set(p.designation, { j: (t.get(p.designation)?.j ?? 0) + 1, e: t.get(p.designation)?.e ?? 0 });
      for (const p of es) t.set(p.designation, { j: t.get(p.designation)?.j ?? 0, e: (t.get(p.designation)?.e ?? 0) + 1 });
      console.log(`\nSDI BY DESIGNATION, ${label}:\nDesignation | Joined | Exited`);
      for (const [k, v] of [...t].sort((a, b) => b[1].j + b[1].e - (a[1].j + a[1].e))) console.log(`${k} | ${v.j} | ${v.e}`);
    };
    levels(`January - June ${YEAR}`, j1, e1);
    levels(`January ${YEAR} - ${today}`, joined, exits);
  }
  // (3) SUBJECT-WISE (2026-12-24, per request: joiners and exits of January-June by subject, old NIAT department names included): the subject
  // is the Darwin "Instructors – <subject>" department; for an old NIAT_ name (or any other department) it is the subject FCC has for them.
  // Same subject rules FCC uses everywhere: the Darwin department first (old NIAT_ names included, e.g. NIAT_Instructors_DSA -> DSA), then the
  // words of the Darwin designation ("English Instructor", "Mathematics Instructor", "Tech Instructor - DSA"), then the subject FCC has.
  const subjectOf = (p: P) => String(normalizeSubjectArea(classifyDepartment(p.dept, null, p.designation).area || subjectFromDesignation(p.designation) || fccSubject.get(p.id) || "")
    || `Not known (${deptName(p.dept)}${p.designation ? `, ${p.designation.replace(/\s*\([^)]*\)\s*$/, "")}` : ""})`);
  const subjectTable = (label: string, js: P[], es: P[]) => {
    const t = new Map<string, { j: number; e: number }>();
    for (const p of js) { const k = subjectOf(p); t.set(k, { j: (t.get(k)?.j ?? 0) + 1, e: t.get(k)?.e ?? 0 }); }
    for (const p of es) { const k = subjectOf(p); t.set(k, { j: t.get(k)?.j ?? 0, e: (t.get(k)?.e ?? 0) + 1 }); }
    console.log(`\n(3) SUBJECT-WISE, ${label}:\nSubject | Joined | Exited`);
    for (const [k, v] of [...t].sort((a, b) => b[1].j + b[1].e - (a[1].j + a[1].e))) console.log(`${k} | ${v.j} | ${v.e}`);
    console.log(`TOTAL | ${js.length} | ${es.length}`);
  };
  subjectTable(`January - June ${YEAR}`, j1, e1);
  deptTable(`January - June ${YEAR}`, j1, e1);
  deptTable(`January ${YEAR} - ${today}`, joined, exits);
  console.log(`\nNot counted as exits: pending approval ${pending.length}; payroll moves (NxtWave -> university payroll) ${payrollMoves.length}.`);
  console.log(`Of the ${tj} who joined in ${YEAR}, ${joined.filter((p) => exits.includes(p)).length} have also exited in ${YEAR}.`);

  // One row per person who joined or exited in 2026 (2026-12-24, per request: "just name, employee id, joined date, and exit date if exited").
  const rows = new Map<string, P>();
  for (const p of [...joined, ...exits]) rows.set(p.id, p);
  const exitIds = new Set(exits.map((p) => p.id));
  const out = [["Name", "Employee ID", "Date of joining", "Date of exit"].join(",")];
  for (const p of [...rows.values()].sort((a, b) => (a.joined ?? "").localeCompare(b.joined ?? "") || a.name.localeCompare(b.name)))
    out.push([p.name, p.id, p.joined ?? "", exitIds.has(p.id) ? p.lwd ?? "" : ""].map(csv).join(","));
  fs.writeFileSync("join_exit_2026.csv", out.join("\n") + "\n");
  console.log("\nWrote join_exit_2026.csv (HAS NAMES -- gzip, download, delete).");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
