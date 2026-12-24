// One-off, READ-ONLY (2026-12-24, per request): everyone in Darwin's FULL roster whose department is "Instructors – <subject>" (English &
// Communication Studies, Frontend Technologies, Gen AI, Backend Systems, ...) and whose Darwin "Date Of Joining" is between 1 January and
// 30 June 2026. Payroll-converted instructors (university UNI IDs, or filed as payroll converted in FCC) are left out, as asked before.
// Prints the count per department, then every person (name, employee ID, department, designation, date of joining, Darwin status).
//   pnpm exec tsx src/lib/connectors/_tmp_hired_h1.ts            (other dates: add FROM TO, e.g. 2026-01-01 2026-06-30)
import { db, darwinboxFullRosterTable, darwinboxExitsTable, instructorsTable, instructorArchiveTable, employeeIdAliasesTable } from "@workspace/db";
import { cell, toISODate } from "../reconcile";
import { classifyDepartment, subjectFromDesignation, normalizeSubjectArea } from "../departmentTaxonomy";

const up = (s: unknown) => String(s ?? "").trim().toUpperCase();

async function main() {
  const [from, to] = [process.argv[2] ?? "2026-01-01", process.argv[3] ?? "2026-06-30"];
  const payroll = new Set((await db.select({ e: instructorsTable.employeeId, c: instructorsTable.classification, v: instructorsTable.exitVerification }).from(instructorsTable))
    .filter((p) => p.c === "payroll_converted") /* classification only (2026-12-24): the manual "Payroll Converted" mark sits wrongly on ~500 active NxtWave instructors */.map((p) => up(p.e)).filter(Boolean));
  const rows = (await db.select().from(darwinboxFullRosterTable)).map((d) => {
    const raw = d.rawData as Record<string, unknown>;
    return { id: up(d.employeeId), name: d.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "", dept: (cell(raw, "Department", "Current Department") ?? "").trim(),
      designation: (cell(raw, "Designation", "Current Designation") ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim(),
      joined: toISODate(cell(raw, "Date Of Joining", "Date of Joining") ?? null), status: cell(raw, "Employee Status", "Employment Status") ?? "" };
  });
  const isInstructorsDept = (d: string) => /^Instructors\s*[–-]\s*\S/i.test(d);
  const hired = rows.filter((r) => isInstructorsDept(r.dept) && r.joined && r.joined >= from && r.joined <= to);
  const kept = hired.filter((r) => !/^UNI/.test(r.id) && !payroll.has(r.id));
  const deptName = (d: string) => d.replace(/\s*\([^)]*\)\s*$/, "").trim();
  console.log(`Darwin FULL roster -- "Instructors – <subject>" departments -- hired ${from} to ${to}: ${kept.length}` +
    (hired.length - kept.length ? `  (payroll instructors left out: ${hired.length - kept.length})` : ""));
  const by = new Map<string, number>();
  for (const r of kept) by.set(deptName(r.dept), (by.get(deptName(r.dept)) ?? 0) + 1);
  console.log("\nDepartment | Hired");
  for (const [k, n] of [...by].sort((a, b) => b[1] - a[1])) console.log(`${k} | ${n}`);
  console.log(`TOTAL | ${kept.length}`);
  console.log("\n#  | Name | Employee ID | Department | Designation | Date of joining | Darwin status");
  kept.sort((a, b) => a.joined!.localeCompare(b.joined!) || a.name.localeCompare(b.name))
    .forEach((r, i) => console.log(`${i + 1} | ${r.name} | ${r.id} | ${deptName(r.dept)} | ${r.designation} | ${r.joined} | ${r.status || "-"}`));
  // PAYROLL INSTRUCTORS hired in the same period (2026-12-24, per request): their NxtWave joining date. They are not in the Darwin roster under
  // their NW ID any more, so the date comes from (in order) the merge record (employee_id_aliases), FCC's own record, the archive, or their
  // Darwin exit record (the payroll move), and the department from that exit record (else the subject FCC has). By employee ID only.
  const all = await db.select().from(instructorsTable);
  const archive = new Map((await db.select({ e: instructorArchiveTable.employeeId, d: instructorArchiveTable.dateOfJoining, area: instructorArchiveTable.deptArea }).from(instructorArchiveTable)).filter((a) => a.e).map((a) => [up(a.e), a]));
  const alias = new Map<string, string | null>();
  try { for (const a of await db.select().from(employeeIdAliasesTable)) alias.set(up(a.employeeId), a.nxtwaveJoiningDate ?? null); } catch { /* not pushed */ }
  const exitRaw = new Map<string, Record<string, unknown>>();
  for (const x of (await db.select().from(darwinboxExitsTable)).sort((a, b) => a.id - b.id)) if (x.employeeId) exitRaw.set(up(x.employeeId), x.rawData as Record<string, unknown>);
  // A UNI record not merged yet is the same person as their NW record (which is counted) -- skip it; a merged UNI record uses only the
  // NxtWave date kept at the merge (never the university joining date).
  const payrollPeople = all.filter((p) => p.classification === "payroll_converted" && (!/^UNI/.test(up(p.employeeId)) || alias.has(up(p.employeeId))));
  const ph = payrollPeople.map((p) => {
    const id = up(p.employeeId), ex = exitRaw.get(id);
    const joined = /^UNI/.test(id) ? alias.get(id) ?? null : p.dateOfJoining ?? archive.get(id)?.d ?? (ex ? toISODate(cell(ex, "Date Of Joining", "Date of Joining") ?? null) : null);
    const dept = (ex ? cell(ex, "Current Department", "Department") : null) ?? (p.deptArea ? `Instructors – ${p.deptArea}` : "");
    return { id: id || "-", name: p.fullName, dept: deptName(dept ?? ""), designation: ((ex ? cell(ex, "Current Designation", "Designation") : null) ?? p.designation ?? "").replace(/\s*\([^)]*\)\s*$/, ""), joined, inTeachos: p.inTeachos };
  });
  const phIn = ph.filter((r) => r.joined && r.joined >= from && r.joined <= to);
  console.log(`\nPAYROLL INSTRUCTORS hired ${from} to ${to} (NxtWave joining date): ${phIn.length}  (no joining date known for ${ph.filter((r) => !r.joined).length} of ${ph.length})`);
  const pby = new Map<string, number>();
  for (const r of phIn) pby.set(r.dept || "(department not known)", (pby.get(r.dept || "(department not known)") ?? 0) + 1);
  console.log("Department | Hired");
  for (const [k, n] of [...pby].sort((a, b) => b[1] - a[1])) console.log(`${k} | ${n}`);
  console.log(`TOTAL | ${phIn.length}`);
  console.log("\n#  | Name | Employee ID | Department (at the payroll move) | Designation | Date of joining (NxtWave) | In TeachOS now");
  phIn.sort((a, b) => a.joined!.localeCompare(b.joined!)).forEach((r, i) => console.log(`${i + 1} | ${r.name} | ${r.id} | ${r.dept || "-"} | ${r.designation || "-"} | ${r.joined} | ${r.inTeachos ? "yes" : "no"}`));
  console.log(`\nGRAND TOTAL hired ${from} to ${to}: ${kept.length} (Darwin roster, "Instructors –" departments) + ${phIn.length} (payroll) = ${kept.length + phIn.length}`);
  // ===== HIRED + EXITED, January-June (2026-12-24, per request) =====
  // Exit records (Darwin), Instructors Department (top department), latest record per person (by "Exit Date", then row number).
  //   HIRED (complete): the roster hires and payroll hires above, PLUS people whose exit record shows a joining date in the period (hired and
  //     already gone -- they are no longer in the roster). Each person once.
  //   EXITED: latest record Approved, "Date Of Exit" (last working day) in the period and already passed. Revoked / Rejected never count,
  //     Pending is shown separately, and the move to university payroll is never an exit (payroll-converted people / reason mentions it).
  // Subject per person: Darwin department (old NIAT_ names included), else the designation's words, else the subject FCC has.
  const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const latestExit = new Map<string, { rank: string; rowId: number; raw: Record<string, unknown>; name: string }>();
  for (const x of await db.select().from(darwinboxExitsTable)) {
    const raw = x.rawData as Record<string, unknown>, id = up(x.employeeId);
    if (!id || !/instructor/i.test(`${cell(raw, "Top Department") ?? ""} ${cell(raw, "Current Department", "Department") ?? ""}`)) continue;
    const rank = toISODate(cell(raw, "Exit Date", "exit_date") ?? null) ?? "", cur = latestExit.get(id);
    if (!cur || rank > cur.rank || (rank === cur.rank && x.id > cur.rowId)) latestExit.set(id, { rank, rowId: x.id, raw, name: x.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "" });
  }
  const fccArea = new Map(all.filter((p) => p.employeeId).map((p) => [up(p.employeeId), p.manualDeptArea || p.deptArea || ""]));
  const subjectOf = (id: string, dept: string, designation: string) => String(normalizeSubjectArea(classifyDepartment(dept, null, designation).area || subjectFromDesignation(designation) || fccArea.get(id) || "") || "Not known");
  type H = { id: string; name: string; subject: string; joined: string | null; lwd: string | null; source: string };
  const hires = new Map<string, H>();
  for (const r of kept) hires.set(r.id, { id: r.id, name: r.name, subject: subjectOf(r.id, r.dept, r.designation), joined: r.joined, lwd: null, source: "Darwin roster" });
  for (const r of phIn) if (!hires.has(r.id)) hires.set(r.id, { id: r.id, name: r.name, subject: subjectOf(r.id, r.dept, r.designation), joined: r.joined, lwd: null, source: "payroll" });
  const exitsH1: H[] = []; let pendingH1 = 0, payrollMovesH1 = 0;
  for (const [id, x] of latestExit) {
    const dept = cell(x.raw, "Current Department", "Department") ?? "", desig = cell(x.raw, "Current Designation", "Designation") ?? "";
    const joinedX = toISODate(cell(x.raw, "Date Of Joining", "Date of Joining") ?? null), lwd = toISODate(cell(x.raw, "Date Of Exit", "date_of_exit") ?? null);
    const status = (cell(x.raw, "Status", "status") ?? "").trim().toLowerCase();
    const isPayrollMove = /^UNI/.test(id) || payroll.has(id) || /payroll|universit/i.test(`${cell(x.raw, "Reason", "reason") ?? ""}`);
    if (!isPayrollMove && joinedX && joinedX >= from && joinedX <= to && !hires.has(id))
      hires.set(id, { id, name: x.name, subject: subjectOf(id, dept, desig), joined: joinedX, lwd: null, source: "exit record (hired and since left)" });
    if (status === "revoked" || status === "rejected") continue;
    if (isPayrollMove) { if (lwd && lwd >= from && lwd <= to) payrollMovesH1++; continue; }
    if (status.startsWith("pending")) { if (lwd && lwd >= from && lwd <= to) pendingH1++; continue; }
    if (status === "approved" && lwd && lwd >= from && lwd <= to && lwd < todayIst) exitsH1.push({ id, name: x.name, subject: subjectOf(id, dept, desig), joined: joinedX, lwd, source: "exit" });
  }
  const hiredH1 = [...hires.values()].filter((h) => h.subject !== "Not known" || true);
  console.log(`\n================ HIRED AND EXITED, ${from} to ${to} (payroll moves are not exits) ================`);
  console.log(`HIRED: ${hiredH1.length}  (Darwin roster ${[...hires.values()].filter((h) => h.source === "Darwin roster").length}, payroll ${[...hires.values()].filter((h) => h.source === "payroll").length}, hired and since left ${[...hires.values()].filter((h) => h.source.startsWith("exit")).length})`);
  console.log(`EXITED: ${exitsH1.length}  (not counted: ${pendingH1} pending approval, ${payrollMovesH1} payroll moves)`);
  console.log("\nMonth | Hired | Exited");
  for (let m = 1; m <= 6; m++) {
    const mm = `${from.slice(0, 4)}-${String(m).padStart(2, "0")}`;
    console.log(`${["Jan", "Feb", "Mar", "Apr", "May", "Jun"][m - 1]} | ${hiredH1.filter((h) => h.joined?.startsWith(mm)).length} | ${exitsH1.filter((e) => e.lwd?.startsWith(mm)).length}`);
  }
  console.log(`TOTAL | ${hiredH1.length} | ${exitsH1.length}`);
  const bySubject = new Map<string, { h: number; e: number }>();
  for (const h of hiredH1) bySubject.set(h.subject, { h: (bySubject.get(h.subject)?.h ?? 0) + 1, e: bySubject.get(h.subject)?.e ?? 0 });
  for (const e of exitsH1) bySubject.set(e.subject, { h: bySubject.get(e.subject)?.h ?? 0, e: (bySubject.get(e.subject)?.e ?? 0) + 1 });
  console.log("\nSubject | Hired | Exited");
  for (const [k, v] of [...bySubject].sort((a, b) => b[1].h + b[1].e - (a[1].h + a[1].e))) console.log(`${k} | ${v.h} | ${v.e}`);
  console.log(`TOTAL | ${hiredH1.length} | ${exitsH1.length}`);
  // Exits of the period by the year they JOINED (2026-12-24, per request: "were they joined in 2026 or 2025?"), from the exit record's joining date.
  const yearOf = (e: H) => e.joined?.slice(0, 4) ?? "not known";
  const years = [...new Set(exitsH1.map(yearOf))].sort().reverse();
  console.log(`\nEXITED ${from} to ${to}, BY YEAR OF JOINING:\nJoined in | Exited`);
  for (const y of years) console.log(`${y} | ${exitsH1.filter((e) => yearOf(e) === y).length}`);
  console.log(`TOTAL | ${exitsH1.length}`);
  console.log(`\nSame, by exit month:\nMonth | ${years.join(" | ")} | Total`);
  for (let m = 1; m <= 6; m++) {
    const mm = `${from.slice(0, 4)}-${String(m).padStart(2, "0")}`, inM = exitsH1.filter((e) => e.lwd?.startsWith(mm));
    console.log(`${["Jan", "Feb", "Mar", "Apr", "May", "Jun"][m - 1]} | ${years.map((y) => inM.filter((e) => yearOf(e) === y).length).join(" | ")} | ${inM.length}`);
  }
  console.log(`\nSame, by subject:\nSubject | ${years.join(" | ")} | Total`);
  for (const sub of [...new Set(exitsH1.map((e) => e.subject))].sort()) {
    const inS = exitsH1.filter((e) => e.subject === sub);
    console.log(`${sub} | ${years.map((y) => inS.filter((e) => yearOf(e) === y).length).join(" | ")} | ${inS.length}`);
  }
  console.log(`\nHired and since left (not in the roster any more):`);
  [...hires.values()].filter((h) => h.source.startsWith("exit")).forEach((h, i) => console.log(`   ${i + 1}. ${h.name} | ${h.id} | ${h.subject} | joined ${h.joined}`));
  console.log(`\nThe full roster lists ${rows.length} people in total; departments seen that start with "Instructors": ${[...new Set(rows.filter((r) => isInstructorsDept(r.dept)).map((r) => deptName(r.dept)))].length}.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
