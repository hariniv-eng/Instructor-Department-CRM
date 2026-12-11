// One-off, READ-ONLY (2026-12-08, per request: "can this be a fault from our end, or our sync?"). For one employee ID, compares what
// Darwinbox's exit report says LIVE right now (same API call the sync makes) with what FCC stored at its last exit sync, and shows when
// FCC's exit data was last refreshed. Only status / date fields are printed (no contact details).
//   pnpm exec tsx src/lib/connectors/_tmp_exit_live.ts NW0004376
import { desc, eq } from "drizzle-orm";
import { db, darwinboxExitsTable, uploadsTable } from "@workspace/db";
import { fetchExitRecords } from "./darwinboxExits";

const FIELDS = /^(status|exit date|date of exit|date of resignation|event date|event type|employment status)$/i;
const show = (r: Record<string, unknown>) => Object.entries(r).filter(([k]) => FIELDS.test(k.trim())).map(([k, v]) => `${k}=${v ?? ""}`).join(" | ");

async function main() {
  const emp = (process.argv[2] ?? "").trim().toUpperCase();
  if (!emp) throw new Error("give an employee ID");
  const ups = await db.select().from(uploadsTable).orderBy(desc(uploadsTable.uploadedAt)).limit(200);
  const exitSyncs = ups.filter((u) => /exit/i.test(`${u.source} ${u.filename ?? ""}`)).slice(0, 5);
  console.log("Last exit-data refreshes in FCC (IST):");
  for (const u of exitSyncs) console.log(`   ${new Date(u.uploadedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} | ${u.source} | rows ${u.rowCount}`);
  const stored = await db.select().from(darwinboxExitsTable).where(eq(darwinboxExitsTable.employeeId, emp));
  console.log(`\nStored in FCC (${stored.length}):`);
  for (const s of stored.sort((a, b) => a.id - b.id)) console.log(`   row #${s.id}: ${show(s.rawData as Record<string, unknown>)}`);
  const live = (await fetchExitRecords()).filter((r) => Object.entries(r).some(([k, v]) => /employee\s*id/i.test(k) && String(v ?? "").trim().toUpperCase() === emp));
  console.log(`\nDarwinbox LIVE now (${live.length}):`);
  for (const r of live) console.log(`   ${show(r)}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
