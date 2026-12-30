// One-off (2026-12-30): fills exit_verification_at -- when each Capability Manager Employee Status was set -- from the change log FCC has kept
// since 9 Nov 2026 ("Employee Status change" rows: "<employee id>: <old> -> <new> on the page ..."), for the instructor and its archive row.
// A status with no log entry stays without a time; while that person has an open Darwin exit, the status then does not count and the exit
// shows in CM actions (lib/employeeStatus.ts). Also lists who that sends to CM actions now. Shows what it would do; --apply writes it.
//   pnpm exec tsx src/lib/connectors/_tmp_backfill_status_times.ts [--apply]
import { eq, ilike } from "drizzle-orm";
import { db, instructorsTable, instructorArchiveTable, uploadsTable } from "@workspace/db";
import { effectiveMark } from "../employeeStatus";

async function main() {
  const apply = process.argv.includes("--apply");
  const log = await db.select().from(uploadsTable).where(ilike(uploadsTable.source, "Employee Status change%"));
  const people = (await db.select().from(instructorsTable)).filter((p) => p.exitVerification);
  let filled = 0;
  const toCm: string[] = [];
  for (const p of people) {
    const id = p.employeeId ?? `row ${p.id}`;
    const hits = log.filter((u) => (u.filename ?? "").startsWith(`${id}:`) && (u.filename ?? "").includes(`-> ${p.exitVerification}`))
      .sort((a, b) => +new Date(b.uploadedAt) - +new Date(a.uploadedAt));
    const at = hits[0] ? new Date(hits[0].uploadedAt) : null;
    if (at) filled++;
    const after = effectiveMark({ ...p, exitVerificationAt: at });
    if (p.exitFlag && after !== p.exitVerification) toCm.push(`${id} | ${p.fullName} | status "${p.exitVerification}" set ${at ? at.toISOString().slice(0, 10) : "before 9 Nov (no log)"} | exit raised ${p.exitFlagDate} (${p.exitFlagStatus ?? "-"})`);
    if (apply && at) {
      await db.update(instructorsTable).set({ exitVerificationAt: at }).where(eq(instructorsTable.id, p.id));
      if (p.employeeId) await db.update(instructorArchiveTable).set({ exitVerificationAt: at }).where(eq(instructorArchiveTable.employeeId, p.employeeId));
    }
  }
  console.log(`${apply ? "WROTE" : "Would write"} change times for ${filled} of ${people.length} people with an Employee Status.`);
  console.log(`\nOpen Darwin exits whose status was set BEFORE the exit was raised -> shown in CM actions for review (${toCm.length}):`);
  for (const l of toCm) console.log(`   ${l}`);
  if (!apply) console.log("\nNothing changed -- add --apply to save the change times.");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
