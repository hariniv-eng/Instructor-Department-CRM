// One-off (2026-12-17, per request: NW0001677 -- "mark it as exit"). Sets one person's Employee Status (the Capability Manager dropdown,
// exit_verification) the same way the page does, and logs the change in the uploads log like a page change ("by script, per request").
// Shows the change without --apply; writes it with --apply.
//   pnpm exec tsx src/lib/connectors/_tmp_set_employee_status.ts NW0001677 exited [--apply]
// Values: exited | serving_notice_period | payroll_converted | absconded | none (= clear)
import { eq } from "drizzle-orm";
import { db, instructorsTable, uploadsTable } from "@workspace/db";

const VALUES = ["exited", "serving_notice_period", "payroll_converted", "absconded", "none"];

async function main() {
  const emp = (process.argv[2] ?? "").trim().toUpperCase();
  const value = (process.argv[3] ?? "").trim().toLowerCase();
  if (!emp || !VALUES.includes(value)) throw new Error(`usage: <employee id> <${VALUES.join(" | ")}> [--apply]`);
  const next = value === "none" ? null : value;
  const rows = await db.select().from(instructorsTable).where(eq(instructorsTable.employeeId, emp));
  if (rows.length !== 1) throw new Error(`${rows.length} FCC records with employee ID ${emp} -- expected exactly 1`);
  const p = rows[0];
  console.log(`${emp}: Employee Status ${p.exitVerification ?? "(empty)"} -> ${next ?? "(empty)"}  [exit flag ${p.exitFlag}, Darwin status ${p.exitFlagStatus ?? "-"}]`);
  if (!process.argv.includes("--apply")) { console.log("Nothing changed -- add --apply to save it."); process.exit(0); }
  await db.update(instructorsTable).set({ exitVerification: next }).where(eq(instructorsTable.id, p.id));
  await db.insert(uploadsTable).values({ source: "Employee Status change", filename: `${emp}: ${p.exitVerification ?? "(empty)"} -> ${next ?? "(empty)"} by script, per request`, rowCount: 0 });
  console.log("Saved and logged. The Archive / exit pages show it on the next page load (and after the next sync for exit counts).");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
