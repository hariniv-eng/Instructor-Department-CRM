// One-off, READ-ONLY (2026-12-24, per request): everyone in Darwin's FULL roster whose department is "Instructors – <subject>" (English &
// Communication Studies, Frontend Technologies, Gen AI, Backend Systems, ...) and whose Darwin "Date Of Joining" is between 1 January and
// 30 June 2026. Payroll-converted instructors (university UNI IDs, or filed as payroll converted in FCC) are left out, as asked before.
// Prints the count per department, then every person (name, employee ID, department, designation, date of joining, Darwin status).
//   pnpm exec tsx src/lib/connectors/_tmp_hired_h1.ts            (other dates: add FROM TO, e.g. 2026-01-01 2026-06-30)
import { db, darwinboxFullRosterTable, instructorsTable } from "@workspace/db";
import { cell, toISODate } from "../reconcile";

const up = (s: unknown) => String(s ?? "").trim().toUpperCase();

async function main() {
  const [from, to] = [process.argv[2] ?? "2026-01-01", process.argv[3] ?? "2026-06-30"];
  const payroll = new Set((await db.select({ e: instructorsTable.employeeId, c: instructorsTable.classification, v: instructorsTable.exitVerification }).from(instructorsTable))
    .filter((p) => p.c === "payroll_converted" || p.v === "payroll_converted").map((p) => up(p.e)).filter(Boolean));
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
  console.log(`\nThe full roster lists ${rows.length} people in total; departments seen that start with "Instructors": ${[...new Set(rows.filter((r) => isInstructorsDept(r.dept)).map((r) => deptName(r.dept)))].length}.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
