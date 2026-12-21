// One-off, READ-ONLY (2026-12-21, per request): step by step --
//   1. every payroll-converted instructor in FCC (classification payroll_converted, or Employee Status marked Payroll Converted);
//   2. of them, who has NOT got the new university Darwin account / UNI employee ID yet (by employee ID only: a UNI ID on the record,
//      an employee_id_aliases entry, or a pair in _tmp_uni_nw_pairs.csv);
//   3. of those, who still has a Darwin account under their NxtWave ID in the FULL Darwin roster (any department), with the reason FCC
//      has them as payroll converted (classification reason, Employee Status mark, Darwin exit record).
// Matching is by employee ID only -- never by name. Writes payroll_status.csv (HAS NAMES -- gzip, download, then delete both).
//   pnpm exec tsx src/lib/connectors/_tmp_payroll_status.ts && gzip -kf payroll_status.csv
import fs from "node:fs";
import path from "node:path";
import { db, instructorsTable, employeeIdAliasesTable, darwinboxFullRosterTable, darwinboxActiveTable, darwinboxExitsTable } from "@workspace/db";
import { cell, toISODate } from "../reconcile";

const csv = (v: unknown) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const up = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();

async function main() {
  const all = await db.select().from(instructorsTable);
  const payroll = all.filter((p) => p.classification === "payroll_converted" || p.exitVerification === "payroll_converted")
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  // UNI links, by ID only.
  const uniOfNw = new Map<string, string>();
  try { for (const a of await db.select().from(employeeIdAliasesTable)) uniOfNw.set(up(a.previousEmployeeId), up(a.employeeId)); } catch { /* table not pushed */ }
  try {
    for (const l of fs.readFileSync(path.resolve("src/lib/connectors/_tmp_uni_nw_pairs.csv"), "utf8").split(/\r?\n/).slice(1)) {
      const [u, n] = l.split(",").map(up);
      if (u && n && !uniOfNw.has(n)) uniOfNw.set(n, u);
    }
  } catch { /* no pair file */ }
  const uniOf = (p: typeof all[number]) => /^UNI/.test(up(p.employeeId)) ? up(p.employeeId) : uniOfNw.get(up(p.employeeId)) ?? null;

  // Full Darwin roster (every department) + the Instructors-department pull, by employee ID.
  type D = { status: string; department: string; designation: string; doj: string | null; from: string };
  const darwin = new Map<string, D>();
  for (const [label, t] of [["Instructors dept", darwinboxActiveTable], ["full roster", darwinboxFullRosterTable]] as const) {
    for (const d of await db.select().from(t)) {
      const k = up(d.employeeId); if (!k || darwin.has(k)) continue;
      const raw = d.rawData as Record<string, unknown>;
      darwin.set(k, {
        status: cell(raw, "Employee Status", "Employment Status", "employee_status") ?? "Active",
        department: cell(raw, "Department", "Current Department", "department") ?? "",
        designation: cell(raw, "Designation", "Current Designation", "designation") ?? "",
        doj: toISODate(cell(raw, "Date Of Joining", "Date of Joining", "date_of_joining") ?? null),
        from: label,
      });
    }
  }
  // Latest Darwin exit record per employee ID (by row number).
  const exit = new Map<string, { id: number; status: string; raised: string | null; lwd: string | null }>();
  for (const x of await db.select().from(darwinboxExitsTable)) {
    const k = up(x.employeeId); if (!k) continue;
    if ((exit.get(k)?.id ?? -1) > x.id) continue;
    const raw = x.rawData as Record<string, unknown>;
    exit.set(k, { id: x.id, status: cell(raw, "Status", "status") ?? "", raised: toISODate(cell(raw, "Exit Date", "exit_date") ?? null), lwd: toISODate(cell(raw, "Date Of Exit", "date_of_exit") ?? null) });
  }
  const whyPayroll = (p: typeof all[number]) => [
    p.classification === "payroll_converted" ? `FCC classification: ${p.classificationReason ?? "payroll converted"}` : "",
    p.exitVerification === "payroll_converted" ? "Employee Status marked Payroll Converted (manual)" : "",
  ].filter(Boolean).join(" + ");

  // 1.
  console.log(`1. PAYROLL-CONVERTED INSTRUCTORS IN FCC: ${payroll.length}  (in TeachOS now: ${payroll.filter((p) => p.inTeachos).length})`);
  for (const p of payroll) console.log(`   ${p.employeeId ?? "-"} | ${p.fullName} | ${p.inTeachos ? "in TeachOS" : "not in TeachOS"} | ${uniOf(p) ? `UNI ${uniOf(p)}` : "no UNI"}`);
  // 2.
  const withUni = payroll.filter((p) => uniOf(p));
  const noUni = payroll.filter((p) => !uniOf(p));
  console.log(`\n2. GOT THE NEW UNIVERSITY DARWIN ACCOUNT / UNI ID: ${withUni.length}.  NOT YET: ${noUni.length}`);
  for (const p of noUni) console.log(`   ${p.employeeId ?? "-"} | ${p.fullName} | ${p.inTeachos ? "in TeachOS" : "not in TeachOS"} | campus ${(p.institutes ?? []).join(", ") || "-"}`);
  // 3.
  const stillInDarwin = noUni.filter((p) => { const d = darwin.get(up(p.employeeId)); return d && /^active$/i.test(d.status.trim()); });
  const inactiveInDarwin = noUni.filter((p) => { const d = darwin.get(up(p.employeeId)); return d && !/^active$/i.test(d.status.trim()); });
  console.log(`\n3. OF THE ${noUni.length} WITHOUT A UNI ID -- STILL ACTIVE IN DARWIN (full roster, own NxtWave ID): ${stillInDarwin.length}; in Darwin but not active: ${inactiveInDarwin.length}; not in Darwin at all: ${noUni.length - stillInDarwin.length - inactiveInDarwin.length}`);
  for (const p of [...stillInDarwin, ...inactiveInDarwin]) {
    const d = darwin.get(up(p.employeeId))!, x = exit.get(up(p.employeeId));
    console.log(`   ${p.employeeId} | ${p.fullName} | Darwin ${d.status} (${d.from}) ${d.department} / ${d.designation}, joined ${d.doj ?? "-"} | exit record: ${x ? `${x.status}, raised ${x.raised ?? "-"}, last day ${x.lwd ?? "-"}` : "none"}`);
    console.log(`        why payroll in FCC: ${whyPayroll(p)}`);
  }

  const out = [["employee_id", "name", "in_teachos", "campus", "uni_employee_id", "step2_no_uni_yet", "darwin_status_own_id", "darwin_source", "darwin_department", "darwin_designation",
    "darwin_joining", "latest_exit_status", "exit_raised", "exit_last_day", "why_payroll_in_fcc"].join(",")];
  for (const p of payroll) {
    const d = darwin.get(up(p.employeeId)), x = exit.get(up(p.employeeId));
    out.push([p.employeeId, p.fullName, p.inTeachos ? "yes" : "no", (p.institutes ?? []).join("; "), uniOf(p) ?? "", uniOf(p) ? "" : "yes", d?.status ?? "not in Darwin", d?.from ?? "", d?.department ?? "", d?.designation ?? "",
      d?.doj ?? "", x?.status ?? "", x?.raised ?? "", x?.lwd ?? "", whyPayroll(p)].map(csv).join(","));
  }
  fs.writeFileSync("payroll_status.csv", out.join("\n") + "\n");
  console.log(`\nWrote payroll_status.csv (${payroll.length} rows, HAS NAMES -- gzip, download, delete).`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
