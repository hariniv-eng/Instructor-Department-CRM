// One-off, READ-ONLY (2026-12-24, per request): from Darwin's EXIT details only -- instructors of our department (top department Instructors)
// whose "Date Of Joining" is between 1 January and 30 June 2026. When the joining date is empty, it is worked out from "Tenure (Years And
// Months And Days)" counted back from the day FCC fetched the record (marked "from tenure"). Latest exit record per person. Payroll moves
// (university payroll) are left out. Prints the count by joining month and by subject, then every person.
//   pnpm exec tsx src/lib/connectors/_tmp_exit_joined_h1.ts            (other dates: add FROM TO)
import { db, darwinboxExitsTable, instructorsTable } from "@workspace/db";
import { cell, toISODate } from "../reconcile";
import { classifyDepartment, subjectFromDesignation, normalizeSubjectArea } from "../departmentTaxonomy";

const up = (s: unknown) => String(s ?? "").trim().toUpperCase();
function fromTenure(tenure: string | null, asOf: Date): string | null {
  const m = /(\d+)\s*years?\D+(\d+)\s*months?\D+(\d+)\s*days?/i.exec(tenure ?? "");
  if (!m) return null;
  const d = new Date(Date.UTC(asOf.getUTCFullYear() - +m[1], asOf.getUTCMonth() - +m[2], asOf.getUTCDate() - +m[3]));
  return d.toISOString().slice(0, 10);
}

async function main() {
  const [from, to] = [process.argv[2] ?? "2026-01-01", process.argv[3] ?? "2026-06-30"];
  const all = await db.select({ e: instructorsTable.employeeId, c: instructorsTable.classification, area: instructorsTable.deptArea, manual: instructorsTable.manualDeptArea }).from(instructorsTable);
  const payroll = new Set(all.filter((p) => p.c === "payroll_converted").map((p) => up(p.e)));
  const fccArea = new Map(all.filter((p) => p.e).map((p) => [up(p.e), p.manual || p.area || ""]));
  const latest = new Map<string, { rank: string; rowId: number; raw: Record<string, unknown>; name: string; synced: Date }>();
  for (const x of await db.select().from(darwinboxExitsTable)) {
    const raw = x.rawData as Record<string, unknown>, id = up(x.employeeId);
    if (!id || !/instructor/i.test(`${cell(raw, "Top Department") ?? ""} ${cell(raw, "Current Department", "Department") ?? ""}`)) continue;
    const rank = toISODate(cell(raw, "Exit Date", "exit_date") ?? null) ?? "", cur = latest.get(id);
    if (!cur || rank > cur.rank || (rank === cur.rank && x.id > cur.rowId)) latest.set(id, { rank, rowId: x.id, raw, name: x.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "", synced: new Date(x.syncedAt) });
  }
  type R = { id: string; name: string; subject: string; dept: string; designation: string; joined: string; how: string; status: string; lwd: string | null };
  const out: R[] = [];
  let noDate = 0;
  for (const [id, x] of latest) {
    if (/^UNI/.test(id) || payroll.has(id) || /payroll|universit/i.test(cell(x.raw, "Reason", "reason") ?? "")) continue;
    let joined = toISODate(cell(x.raw, "Date Of Joining", "Date of Joining") ?? null), how = "Date Of Joining";
    if (!joined) { joined = fromTenure(cell(x.raw, "Tenure (Years And Months And Days)", "Tenure") ?? null, x.synced); how = "from tenure"; }
    if (!joined) { noDate++; continue; }
    if (joined < from || joined > to) continue;
    const dept = (cell(x.raw, "Current Department", "Department") ?? "").trim(), desig = (cell(x.raw, "Current Designation", "Designation") ?? "").trim();
    const subject = String(normalizeSubjectArea(classifyDepartment(dept, null, desig).area || subjectFromDesignation(desig) || fccArea.get(id) || "") || "Not known");
    out.push({ id, name: x.name, subject, dept: dept.replace(/\s*\([^)]*\)\s*$/, ""), designation: desig.replace(/\s*\([^)]*\)\s*$/, ""), joined, how, status: cell(x.raw, "Status", "status") ?? "", lwd: toISODate(cell(x.raw, "Date Of Exit", "date_of_exit") ?? null) });
  }
  console.log(`Darwin EXIT details -- our department (Instructors) -- joined ${from} to ${to}: ${out.length}  (payroll moves left out; ${noDate} records with no joining date and no tenure)`);
  console.log("\nJoined in | People");
  for (let m = 1; m <= 12; m++) {
    const mm = `${from.slice(0, 4)}-${String(m).padStart(2, "0")}`, n = out.filter((r) => r.joined.startsWith(mm)).length;
    if (`${mm}-01` >= from.slice(0, 8) + "01" && `${mm}-01` <= to) console.log(`${new Date(`${mm}-01T00:00:00Z`).toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })} | ${n}`);
  }
  const by = new Map<string, number>(); for (const r of out) by.set(r.subject, (by.get(r.subject) ?? 0) + 1);
  console.log("\nSubject | People"); for (const [k, n] of [...by].sort((a, b) => b[1] - a[1])) console.log(`${k} | ${n}`); console.log(`TOTAL | ${out.length}`);
  console.log("\n# | Name | Employee ID | Subject | Department | Designation | Date of joining | Darwin exit status | Date of exit");
  out.sort((a, b) => a.joined.localeCompare(b.joined) || a.name.localeCompare(b.name))
    .forEach((r, i) => console.log(`${i + 1} | ${r.name} | ${r.id} | ${r.subject} | ${r.dept} | ${r.designation} | ${r.joined}${r.how === "from tenure" ? " (from tenure)" : ""} | ${r.status} | ${r.lwd ?? "-"}`));
  // EXITED in the period from an "Instructors – <subject>" department (2026-12-24, per request): latest exit record Approved, "Date Of Exit"
  // (last working day) in the period and already passed. Revoked / Rejected never count; Pending is counted separately; payroll moves left out.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  type E = { id: string; name: string; dept: string; designation: string; joined: string | null; lwd: string };
  const exited: E[] = []; let pending = 0;
  for (const [id, x] of latest) {
    const dept = (cell(x.raw, "Current Department", "Department") ?? "").trim();
    if (!/^Instructors\s*[–-]\s*\S/i.test(dept)) continue;
    if (/^UNI/.test(id) || payroll.has(id) || /payroll|universit/i.test(cell(x.raw, "Reason", "reason") ?? "")) continue;
    const st = (cell(x.raw, "Status", "status") ?? "").trim().toLowerCase(), lwd = toISODate(cell(x.raw, "Date Of Exit", "date_of_exit") ?? null);
    if (!lwd || lwd < from || lwd > to) continue;
    if (st.startsWith("pending")) { pending++; continue; }
    if (st !== "approved" || lwd >= today) continue;
    exited.push({ id, name: x.name, dept: dept.replace(/\s*\([^)]*\)\s*$/, ""), designation: (cell(x.raw, "Current Designation", "Designation") ?? "").replace(/\s*\([^)]*\)\s*$/, ""),
      joined: toISODate(cell(x.raw, "Date Of Joining", "Date of Joining") ?? null), lwd });
  }
  console.log(`\n================ EXITED ${from} to ${to}, "Instructors – <subject>" departments (exit details): ${exited.length}  (pending approval, not counted: ${pending}) ================`);
  console.log("\nMonth | Exited");
  for (let m = 1; m <= 6; m++) { const mm = `${from.slice(0, 4)}-${String(m).padStart(2, "0")}`; console.log(`${["Jan", "Feb", "Mar", "Apr", "May", "Jun"][m - 1]} | ${exited.filter((e) => e.lwd.startsWith(mm)).length}`); }
  const byD = new Map<string, number>(); for (const e of exited) byD.set(e.dept, (byD.get(e.dept) ?? 0) + 1);
  console.log("\nDepartment | Exited"); for (const [k, n] of [...byD].sort((a, b) => b[1] - a[1])) console.log(`${k} | ${n}`); console.log(`TOTAL | ${exited.length}`);
  console.log("\n# | Name | Employee ID | Department | Designation | Date of joining | Date of exit");
  exited.sort((a, b) => a.lwd.localeCompare(b.lwd) || a.name.localeCompare(b.name))
    .forEach((e, i) => console.log(`${i + 1} | ${e.name} | ${e.id} | ${e.dept} | ${e.designation} | ${e.joined ?? "-"} | ${e.lwd}`));
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
