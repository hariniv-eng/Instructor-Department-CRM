// One-off, READ-ONLY (2026-12-29, per request: "add the Robotics team data into FCC -- count them as instructors"). Finds the Robotics team:
// Darwin full-roster employees whose department / sub-department / designation mentions Robotics or Physical AI, and TeachOS accounts whose
// category / role / campus mentions it; shows for each whether FCC has them, in Darwin / TeachOS, and how FCC classifies them now.
//   pnpm exec tsx src/lib/connectors/_tmp_robotics_team.ts
import { db, darwinboxFullRosterTable, darwinboxActiveTable, instructorsTable } from "@workspace/db";
import { cell } from "../reconcile";

const RX = /robot|physical\s*ai/i;
async function main() {
  const fcc = await db.select().from(instructorsTable);
  const byEmp = new Map(fcc.filter((p) => p.employeeId).map((p) => [p.employeeId!.toUpperCase(), p]));
  const inInstructorPull = new Set((await db.select({ e: darwinboxActiveTable.employeeId }).from(darwinboxActiveTable)).map((r) => (r.e ?? "").toUpperCase()));
  const roster = (await db.select().from(darwinboxFullRosterTable)).map((d) => {
    const raw = d.rawData as Record<string, unknown>;
    return { id: (d.employeeId ?? "").toUpperCase(), name: d.fullName ?? "", dept: cell(raw, "Department") ?? "", sub: cell(raw, "Sub Department", "Sub-Department") ?? "",
      top: cell(raw, "Top Department") ?? "", desig: cell(raw, "Designation") ?? "", status: cell(raw, "Employee Status") ?? "" };
  });
  const darwinRobotics = roster.filter((r) => RX.test(`${r.dept} ${r.sub} ${r.top} ${r.desig}`));
  console.log(`Darwin full roster -- Robotics / Physical AI (department, sub-department, top department or designation): ${darwinRobotics.length}`);
  const depts = new Map<string, number>(); for (const r of darwinRobotics) depts.set(`${r.top} > ${r.dept}`, (depts.get(`${r.top} > ${r.dept}`) ?? 0) + 1);
  for (const [k, n] of depts) console.log(`   ${k}: ${n}`);
  console.log("\nEmployee ID | Name | Darwin department | Designation | Darwin status | In Instructors pull | FCC: in TeachOS | FCC classification");
  for (const r of darwinRobotics.sort((a, b) => a.dept.localeCompare(b.dept) || a.name.localeCompare(b.name))) {
    const p = byEmp.get(r.id);
    console.log(`${r.id} | ${r.name} | ${r.dept}${r.sub ? ` / ${r.sub}` : ""} | ${r.desig} | ${r.status || "-"} | ${inInstructorPull.has(r.id) ? "yes" : "no"} | ${p ? (p.inTeachos ? "yes" : "no") : "not in FCC"} | ${p ? (p.classification ?? "(counted)") : "-"}`);
  }
  const teachosRobotics = fcc.filter((p) => p.inTeachos && RX.test(`${p.teachosCategory ?? ""} ${p.teachosRole ?? ""} ${(p.institutes ?? []).join(" ")} ${p.department ?? ""} ${p.designation ?? ""} ${p.classificationReason ?? ""}`));
  console.log(`\nFCC people in TeachOS whose TeachOS category / role / campus / department / designation mentions Robotics: ${teachosRobotics.length}`);
  for (const p of teachosRobotics) console.log(`   ${p.employeeId ?? "-"} | ${p.fullName} | category ${p.teachosCategory ?? "-"} | ${p.department ?? "-"} | ${p.classification ?? "(counted)"}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
