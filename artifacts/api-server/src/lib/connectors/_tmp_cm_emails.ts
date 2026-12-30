// One-off, READ-ONLY (2026-12-30, per request: Capability Manager logins -- "we have all the Capability Managers' mail IDs"). For every name on
// FCC's Capability Manager list (data/validCapabilityManagers.ts), suggests the Darwin work email to create their login with:
//   1. by employee ID, where the list notes one (e.g. NW0007823);
//   2. otherwise a Darwin full-roster employee with the same name (letters only, case ignored) -- a HINT to confirm, never used as is.
// Also lists Darwin employees whose designation says "Capability Manager" but who are not on FCC's list. Prints only; changes nothing.
//   pnpm exec tsx src/lib/connectors/_tmp_cm_emails.ts
import fs from "node:fs";
import path from "node:path";
import { db, darwinboxFullRosterTable } from "@workspace/db";
import { cell } from "../reconcile";
import { VALID_CAPABILITY_MANAGERS } from "../../data/validCapabilityManagers";

const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1).sort().join(" ");

async function main() {
  // Employee IDs noted next to names in the list file (e.g. `"Nishut Suman Mahunta", // NW0007823, ...`).
  const src = fs.readFileSync(path.resolve("src/data/validCapabilityManagers.ts"), "utf8");
  const idByName = new Map<string, string>();
  for (const m of src.matchAll(/"([^"]+)",\s*\/\/\s*(NW\d{7})/g)) idByName.set(m[1], m[2]);
  const roster = (await db.select().from(darwinboxFullRosterTable)).map((d) => {
    const raw = d.rawData as Record<string, unknown>;
    return { id: (d.employeeId ?? "").toUpperCase(), name: d.fullName ?? cell(raw, "Full Name", "Employee Name") ?? "",
      email: cell(raw, "Org Email Id", "Official Email Id", "Email") ?? "", desig: cell(raw, "Designation") ?? "", dept: cell(raw, "Department") ?? "", status: cell(raw, "Employee Status") ?? "" };
  });
  const byId = new Map(roster.map((r) => [r.id, r]));
  const seen = new Set<string>();
  console.log("Capability Manager (FCC list) | Suggested employee ID | Suggested email | Darwin designation | Darwin status | How found");
  for (const name of [...new Set(VALID_CAPABILITY_MANAGERS)].sort((a, b) => a.localeCompare(b))) {
    const noted = idByName.get(name);
    let hit = noted ? byId.get(noted) : undefined, how = noted ? `employee ID ${noted} (noted in the list)` : "";
    if (!hit) {
      const same = roster.filter((r) => key(r.name) === key(name) || words(r.name) === words(name));
      if (same.length === 1) { hit = same[0]; how = "SAME NAME in Darwin -- HINT, please confirm"; }
      else if (same.length > 1) how = `${same.length} Darwin employees with this name -- please give the right one`;
      else how = "not found in Darwin by ID or name -- please give the email";
    }
    if (hit) seen.add(hit.id);
    console.log(`${name} | ${hit?.id ?? "-"} | ${hit?.email || "-"} | ${hit?.desig || "-"} | ${hit?.status || "-"} | ${how}`);
  }
  const others = roster.filter((r) => /capability\s*manager/i.test(r.desig) && !seen.has(r.id) && !/inactive|exit|resign/i.test(r.status));
  console.log(`\nDarwin employees with a "Capability Manager" designation who are NOT on FCC's list (${others.length}):`);
  for (const r of others) console.log(`   ${r.id} | ${r.name} | ${r.email || "-"} | ${r.desig} | ${r.dept}`);
  console.log("\nNothing was changed. Confirm or correct the emails, and say which of the extra people (if any) should get a CM login.");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
