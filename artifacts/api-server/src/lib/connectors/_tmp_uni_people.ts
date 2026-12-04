// One-off, READ-ONLY (2026-12-04, per request: "the Admin actions -> Give TeachOS access list -- get me all the instructors who have a
// university employee ID (UNI...)"). Every FCC record whose employee ID starts with UNI (created from the new Darwin records of payroll-
// converted instructors), with their Darwin data, whether they are on the Give TeachOS access list (in Darwin, not in TeachOS), and a
// SUGGESTED old NW record for a person to confirm: payroll-converted NW records with the same name (letters only, case ignored). This is
// only a hint for building the NW -> UNI list -- FCC never links people by name. Also how much of the Give list is UNI people.
// Writes uni_people.csv (HAS NAMES -- gzip, download, then delete both).
//   pnpm exec tsx src/lib/connectors/_tmp_uni_people.ts && gzip -kf uni_people.csv
import fs from "node:fs";
import { db, instructorsTable } from "@workspace/db";
import { productOf } from "../product";

const csv = (v: unknown) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const nameKey = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z]/g, "");

async function main() {
  const all = await db.select().from(instructorsTable);
  const uni = all.filter((p) => /^UNI/i.test(p.employeeId ?? "")).sort((a, b) => (a.employeeId ?? "").localeCompare(b.employeeId ?? ""));
  const nwPayroll = all.filter((p) => /^NW/i.test(p.employeeId ?? "") && (p.classification === "payroll_converted" || p.exitVerification === "payroll_converted" || p.computedStatus === "payroll_converted"));
  const byName = new Map<string, typeof nwPayroll>();
  for (const p of nwPayroll) { const k = nameKey(p.fullName); byName.set(k, [...(byName.get(k) ?? []), p]); }
  const give = all.filter((p) => p.inDarwin && !p.inTeachos);
  const out = [["uni_employee_id", "name", "on_give_teachos_access_list", "darwin_status", "date_of_joining_university", "department", "designation", "darwin_manager", "work_location", "workspace", "email", "product_in_fcc",
    "suggested_old_nw_id (same name -- CONFIRM)", "suggested_nw_teachos", "suggested_nw_campus", "suggested_nw_capability_manager"].join(",")];
  let withHint = 0;
  for (const p of uni) {
    const hints = byName.get(nameKey(p.fullName)) ?? [];
    if (hints.length) withHint++;
    out.push([p.employeeId, p.fullName, p.inDarwin && !p.inTeachos ? "yes" : "no", p.darwinEmployeeStatus, p.dateOfJoining, p.department, p.designation, p.directManager, p.workLocation, p.workspace, p.orgEmail, productOf(p),
      hints.map((h) => h.employeeId).join("; "), hints.map((h) => (h.inTeachos ? "in TeachOS" : "not in TeachOS")).join("; "), hints.map((h) => (h.institutes ?? []).join("/")).join("; "),
      hints.map((h) => h.teachosManager || h.manualCapabilityManager || "").join("; ")].map(csv).join(","));
  }
  fs.writeFileSync("uni_people.csv", out.join("\n"));
  console.log(`UNI employee IDs in FCC: ${uni.length}`);
  console.log(`  on the Give TeachOS access list (in Darwin, not in TeachOS): ${uni.filter((p) => p.inDarwin && !p.inTeachos).length}`);
  console.log(`  with a same-name payroll-converted NW record (hint only): ${withHint}; with none: ${uni.length - withHint}`);
  console.log(`Give list (in Darwin, not in TeachOS, before the Support / IIT X DSA / leaving filters): ${give.length}, of which UNI: ${give.filter((p) => /^UNI/i.test(p.employeeId ?? "")).length}, NW: ${give.filter((p) => /^NW/i.test(p.employeeId ?? "")).length}`);
  console.log("\nUNI people (ID | name | give list | joined university | department | workspace | suggested NW):");
  for (const p of uni) console.log(`  ${p.employeeId} | ${p.fullName} | ${p.inDarwin && !p.inTeachos ? "give" : "-"} | ${p.dateOfJoining ?? "-"} | ${p.department ?? "-"} | ${p.workspace ?? "-"} | ${(byName.get(nameKey(p.fullName)) ?? []).map((h) => h.employeeId).join("; ") || "—"}`);
  console.log("\nWrote uni_people.csv (HAS NAMES): gzip -kf uni_people.csv, download, then rm uni_people.csv uni_people.csv.gz");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
