// One-off, READ-ONLY (2027-01-02, per request: "who is the Capability Manager of these people"). For each employee ID given: name, the
// Capability Manager FCC shows (from TeachOS, else set by hand), the Darwin manager, TeachOS campus, and every manager name TeachOS lists for
// them (in case FCC shows none because the name is not on the Capability Manager list). By employee ID only.
//   pnpm exec tsx src/lib/connectors/_tmp_who_is_cm.ts NW2000717 NW2000761 ...
import { inArray } from "drizzle-orm";
import { db, instructorsTable } from "@workspace/db";
import { fetchCapabilityManagerRows } from "./capabilityManager";

async function main() {
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--")).flatMap((a) => a.split(",")).map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (!ids.length) throw new Error("give employee IDs");
  const people = await db.select().from(instructorsTable).where(inArray(instructorsTable.employeeId, ids));
  let raw: Record<string, unknown>[] = [];
  try { raw = (await fetchCapabilityManagerRows()) as Record<string, unknown>[]; } catch (e) { console.warn("TeachOS manager list not readable:", (e as Error).message); }
  const norm = (s: unknown) => String(s ?? "").replace(/-/g, "").toLowerCase();
  const loc = process.argv.includes("--location");
  console.log(loc ? "Employee ID | Name | Darwin work location | Darwin workspace | Darwin department | In Darwin | TeachOS campus"
    : "Employee ID | Name | Capability Manager (FCC) | Darwin manager | TeachOS campus | Manager names TeachOS lists");
  for (const id of ids) {
    const p = people.find((x) => (x.employeeId ?? "").toUpperCase() === id);
    if (!p) { console.log(`${id} | (not in FCC) | - | - | - | -`); continue; }
    // Darwin location (2027-01-02, per request): work location + workspace from the person's Darwin record.
    if (loc) { console.log(`${id} | ${p.fullName} | ${p.workLocation ?? "-"} | ${p.workspace ?? "-"} | ${p.department ?? "-"} | ${p.inDarwin ? "yes" : "no"} | ${(p.institutes ?? []).join(", ") || "-"}`); continue; }
    const cands = p.teachosUserId ? [...new Set(raw.filter((r) => norm(r.instructor_user_id) === norm(p.teachosUserId)).map((r) => String(r.instructor_manager ?? "").trim()).filter(Boolean))] : [];
    const cm = p.teachosManager || (p.manualCapabilityManager ? `${p.manualCapabilityManager} (set by hand)` : "-");
    console.log(`${id} | ${p.fullName} | ${cm} | ${p.directManager ?? "-"} | ${(p.institutes ?? []).join(", ") || "-"} | ${cands.join(" / ") || (p.teachosUserId ? "none" : "no TeachOS account")}`);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
