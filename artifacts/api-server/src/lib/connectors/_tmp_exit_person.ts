// One-off, READ-ONLY (2026-12-08, per request: NW0004376 revoked her resignation today -- a new row in the exit data -- but FCC shows her
// as exited). Prints every Darwin exit record of one employee ID (status, request date, Date Of Exit, other date-like fields, row id),
// the FCC record's exit fields, and the Instructor Archive status FCC computes for her now.
//   pnpm exec tsx src/lib/connectors/_tmp_exit_person.ts NW0004376 [--all = every field of each record]
import { eq } from "drizzle-orm";
import { db, darwinboxExitsTable, instructorsTable } from "@workspace/db";
import { loadArchivePeople } from "../../routes/reports";

async function main() {
  const emp = (process.argv[2] ?? "").trim().toUpperCase();
  if (!emp) throw new Error("give an employee ID");
  const exits = await db.select().from(darwinboxExitsTable).where(eq(darwinboxExitsTable.employeeId, emp));
  console.log(`Darwin exit records for ${emp}: ${exits.length}`);
  for (const x of exits.sort((a, b) => a.id - b.id)) {
    const raw = x.rawData as Record<string, unknown>;
    const all = process.argv.includes("--all");
    const pick = Object.entries(raw).filter(([k]) => all || /status|date|exit|lwd|resign|revok|notice/i.test(k)).map(([k, v]) => `${k}=${v ?? ""}`).join(" | ");
    console.log(`  row #${x.id}: ${pick}`);
  }
  const [p] = await db.select().from(instructorsTable).where(eq(instructorsTable.employeeId, emp));
  if (p) console.log(`FCC record: exitFlag ${p.exitFlag}, exitFlagStatus ${p.exitFlagStatus}, exitFlagDate ${p.exitFlagDate}, exitLastWorkingDate ${p.exitLastWorkingDate}, Employee Status (CM) ${p.exitVerification ?? "-"}, typed exit date ${p.manualExitDate ?? "-"}, manualStatus ${p.manualStatus ?? "-"}, computedStatus ${p.computedStatus}, classification ${p.classification ?? "-"}`);
  const a = (await loadArchivePeople()).find((x) => (x.employee_id ?? "").toUpperCase() === emp);
  console.log(a ? `Archive: status ${a.status}, exit_date ${a.exit_date ?? "-"}, date_of_exit ${a.date_of_exit ?? "-"}, exit_status ${a.exit_status ?? "-"}` : "Archive: not listed");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
