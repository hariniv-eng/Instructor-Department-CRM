// One-off, READ-ONLY (2026-12-28, per request: "complete Instructor Department data -- the robotics team, the IIT X Kharagpur team, all of
// the Operations team, instructors and mentors -- all of it"). Every person FCC holds who is in Darwin or TeachOS today, with the team FCC
// files them under, so the sheet can be filtered by team. Work fields only -- no personal phone or personal email.
// Writes department_export.csv (HAS NAMES -- gzip, download, then delete both).
//   pnpm exec tsx src/lib/connectors/_tmp_department_export.ts && gzip -kf department_export.csv
import fs from "node:fs";
import { db, instructorsTable, instructorArchiveTable, employeeIdAliasesTable } from "@workspace/db";
import { productOf } from "../product";

const csv = (v: unknown) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

// Team label by FCC classification (department bucket for regular Darwin instructors).
function teamOf(p: typeof instructorsTable.$inferSelect): string {
  switch (p.classification) {
    case null: case undefined: case "":
      return p.inDarwin ? (p.deptBucket === "tech" || p.deptBucket === "non_tech" ? "Instructor" : `Darwin, other (${p.deptBucket ?? "no department bucket"})`) : "TeachOS only -- needs review";
    case "mentor": return "Mentor";
    case "instructor_ops": return "Instructor Team Operations";
    case "excluded_ops_managers": return "Operations team (Ops and Central Managers)";
    case "payroll_converted": return "Instructor -- payroll converted";
    case "iit_kharagpur_team": return "IIT Kharagpur team";
    case "excluded_non_department_team": return "Non-department team (e.g. Robotics)";
    case "excluded_other_department": return "Other Darwin department (e.g. Robotics, Physical AI)";
    case "other_department_manual": return "Other department (set by hand)";
    default: return p.classification;
  }
}

async function main() {
  const all = (await db.select().from(instructorsTable)).filter((p) => p.inDarwin || p.inTeachos);
  const rows = all.map((p) => ({ p, team: teamOf(p) })).sort((a, b) => a.team.localeCompare(b.team) || a.p.fullName.localeCompare(b.p.fullName));
  // Columns (2026-12-28, per request): employee name, employee ID, email (blank when none, e.g. payroll), campus / workspace now (TeachOS
  // campus for instructors and mentors; Darwin workspace for teams without TeachOS), date of joining, role (team + designation).
  const archDoj = new Map((await db.select({ e: instructorArchiveTable.employeeId, d: instructorArchiveTable.dateOfJoining }).from(instructorArchiveTable)).filter((a) => a.e && a.d).map((a) => [a.e!.toUpperCase(), a.d!]));
  const nxtwaveDoj = new Map<string, string>();
  try { for (const a of await db.select().from(employeeIdAliasesTable)) if (a.nxtwaveJoiningDate) nxtwaveDoj.set(a.employeeId.toUpperCase(), a.nxtwaveJoiningDate); } catch { /* not pushed */ }
  const out = [["Employee name", "Employee ID", "Email", "Campus / workspace", "Campus source", "Date of joining", "Role", "Designation"].join(",")];
  for (const { p, team } of rows) {
    const id = (p.employeeId ?? "").toUpperCase();
    const teachosCampus = (p.institutes ?? []).filter(Boolean).join("; ");
    const useTeachos = /Instructor|Mentor|IIT Kharagpur|TeachOS only/.test(team) && !!teachosCampus;
    const campus = useTeachos ? teachosCampus : (p.workspace || teachosCampus || "");
    const doj = (id && nxtwaveDoj.get(id)) || (/^UNI/.test(id) ? null : p.dateOfJoining) || (id ? archDoj.get(id) : null) || "";
    out.push([p.fullName, p.employeeId, p.orgEmail ?? "", campus, campus ? (useTeachos ? "TeachOS" : p.workspace ? "Darwin" : "TeachOS") : "", doj, team, p.designation ?? ""].map(csv).join(","));
  }
  fs.writeFileSync("department_export.csv", out.join("\n") + "\n");
  const counts = new Map<string, number>(); for (const { team } of rows) counts.set(team, (counts.get(team) ?? 0) + 1);
  console.log(`People in Darwin or TeachOS: ${rows.length}\n\nTeam | People`);
  for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${k} | ${n}`);
  console.log("\nWrote department_export.csv (HAS NAMES -- gzip, download, delete).");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
