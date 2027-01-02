// One-off, READ-ONLY (2027-01-02, per request: "check in FCC whether we have all these values": Employee ID, Instructor Name, Work Location,
// Department, Capability Manager, Contribution, Contribution Region, Reporting Manager, Payroll, CTC / Basic / HRA / AGP / DA / PF / Misc, Role,
// Mobile, Email, DOJ, Qualification, Domain, Gender, CM id, Exit Date, State, District, City, CM email). Prints, for the people FCC holds in
// Darwin or TeachOS, how many have each FCC field filled; and every column Darwin sends (Instructors pull + full roster) whose name matches
// one of the wanted values, with how many rows have it filled. Column NAMES and counts only -- no values are printed.
//   pnpm exec tsx src/lib/connectors/_tmp_report_fields.ts
import { db, instructorsTable, darwinboxActiveTable, darwinboxFullRosterTable, darwinboxExitsTable, instructorContributionTable } from "@workspace/db";

async function main() {
  const people = (await db.select().from(instructorsTable)).filter((p) => p.inDarwin || p.inTeachos);
  const n = people.length, filled = (f: (p: typeof people[number]) => unknown) => people.filter((p) => { const v = f(p); return v != null && String(v).trim() !== "" && !(Array.isArray(v) && !v.length); }).length;
  const contrib = new Set((await db.select({ u: instructorContributionTable.instructorUserId }).from(instructorContributionTable)).map((c) => c.u));
  console.log(`FCC fields, ${n} people in Darwin or TeachOS (filled / ${n}):`);
  const rows: [string, number][] = [
    ["Employee ID", filled((p) => p.employeeId)], ["Instructor Name", filled((p) => p.fullName)], ["Work Location (Darwin)", filled((p) => p.workLocation)],
    ["Workspace / campus (Darwin)", filled((p) => p.workspace)], ["Campus (TeachOS)", filled((p) => p.institutes)], ["Department (Darwin)", filled((p) => p.department)],
    ["Capability Manager", filled((p) => p.teachosManager || p.manualCapabilityManager)], ["Reporting Manager (Darwin)", filled((p) => p.directManager)],
    ["Payroll (classification)", n], ["Role / designation", filled((p) => p.designation)], ["Mobile (Darwin)", filled((p) => p.mobile)], ["Email (work)", filled((p) => p.orgEmail)],
    ["Date of joining", filled((p) => p.dateOfJoining)], ["Gender", filled((p) => p.gender || p.manualGender)], ["Exit date", filled((p) => p.manualExitDate || p.exitLastWorkingDate || p.exitDate)],
    ["State (Darwin)", filled((p) => p.currentState)], ["City (Darwin)", filled((p) => p.currentCity)], ["Contribution (teaching data)", people.filter((p) => p.teachosUserId && contrib.has(p.teachosUserId)).length],
  ];
  for (const [k, v] of rows) console.log(`   ${k}: ${v}`);
  const WANT = /qualif|degree|education|domain|skill|district|ctc|salary|basic|hra|agp|\bda\b|dearness|pf|provident|misc|allowance|mobile|phone|state|city|region|contribution|email|location|grade|band/i;
  for (const [label, t] of [["Darwin Instructors pull", darwinboxActiveTable], ["Darwin full roster", darwinboxFullRosterTable], ["Darwin exit records", darwinboxExitsTable]] as const) {
    const all = await db.select({ raw: t.rawData }).from(t);
    const counts = new Map<string, number>();
    for (const { raw } of all) for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (WANT.test(k)) counts.set(k, (counts.get(k) ?? 0) + (v != null && String(v).trim() !== "" ? 1 : 0));
    console.log(`\n${label} (${all.length} rows) -- matching columns, filled rows:`);
    for (const [k, v] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) console.log(`   ${k}: ${v}`);
    if (!counts.size) console.log("   (none)");
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
