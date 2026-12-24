// One-off, READ-ONLY (2026-12-24, per request): everyone in Darwin's FULL roster whose department is "Instructors – <subject>" (English &
// Communication Studies, Frontend Technologies, Gen AI, Backend Systems, ...) and whose Darwin "Date Of Joining" is between 1 January and
// 30 June 2026. Payroll-converted instructors (university UNI IDs, or filed as payroll converted in FCC) are left out, as asked before.
// Prints the count per department, then every person (name, employee ID, department, designation, date of joining, Darwin status).
//   pnpm exec tsx src/lib/connectors/_tmp_hired_h1.ts            (other dates: add FROM TO, e.g. 2026-01-01 2026-06-30)
import { db, darwinboxFullRosterTable, darwinboxExitsTable, instructorsTable, instructorArchiveTable, employeeIdAliasesTable } from "@workspace/db";
import { cell, toISODate } from "../reconcile";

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
  console.log(`\nThe full roster lists ${rows.length} people in total; departments seen that start with "Instructors": ${[...new Set(rows.filter((r) => isInstructorsDept(r.dept)).map((r) => deptName(r.dept)))].length}.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
