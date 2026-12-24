// One-off, READ-ONLY (2026-12-23, per request: new Capability Manager added -- did instructors get him after the sync?). Shows how many
// FCC instructors now have the given Capability Manager, and every spelling in the TeachOS manager source that looks like the name
// (any one of its words), with how many instructors each spelling covers and whether FCC accepts that spelling.
//   pnpm exec tsx src/lib/connectors/_tmp_cm_check.ts "Nishut Suman Mahunta"
import { db, instructorsTable } from "@workspace/db";
import { fetchCapabilityManagerRows } from "./capabilityManager";
import { VALID_CAPABILITY_MANAGERS, CAPABILITY_MANAGER_ALIASES } from "../../data/validCapabilityManagers";

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

async function main() {
  const name = process.argv[2] ?? "";
  if (!name) throw new Error('give the name, e.g. "Nishut Suman Mahunta"');
  const all = await db.select({ teachosUserId: instructorsTable.teachosUserId, fullName: instructorsTable.fullName, teachosManager: instructorsTable.teachosManager, manual: instructorsTable.manualCapabilityManager, inTeachos: instructorsTable.inTeachos }).from(instructorsTable);
  const mine = all.filter((p) => norm(p.teachosManager ?? "") === norm(name));
  console.log(`FCC instructors with ${name} as Capability Manager (from TeachOS): ${mine.length}; set by hand: ${all.filter((p) => norm(p.manual ?? "") === norm(name)).length}`);
  const accepted = new Set([...VALID_CAPABILITY_MANAGERS, ...Object.keys(CAPABILITY_MANAGER_ALIASES)].map(norm));
  const words = norm(name).split(" ").filter((w) => w.length >= 3);
  const rows = await fetchCapabilityManagerRows();
  const counts = new Map<string, Set<string>>();
  for (const r of rows as Record<string, unknown>[]) {
    const m = String(r.instructor_manager ?? "").trim();
    if (!m || !words.some((w) => norm(m).includes(w))) continue;
    if (!counts.has(m)) counts.set(m, new Set());
    counts.get(m)!.add(String(r.instructor_user_id ?? ""));
  }
  console.log(`\nTeachOS manager-source spellings that look like "${name}": ${counts.size}`);
  for (const [m, ids] of [...counts].sort((a, b) => b[1].size - a[1].size)) console.log(`   "${m}" -- ${ids.size} instructor(s) -- ${accepted.has(norm(m)) ? "accepted by FCC" : "NOT accepted (not on the list / no alias)"}`);
  // Those instructors in FCC: their current Capability Manager, and every other manager TeachOS lists for them (2026-12-24).
  const ids = new Set([...counts.values()].flatMap((x) => [...x]).map((x) => x.replace(/-/g, "").toLowerCase()));
  const others = new Map<string, Set<string>>();
  for (const r of rows as Record<string, unknown>[]) {
    const id = String(r.instructor_user_id ?? "").replace(/-/g, "").toLowerCase();
    if (ids.has(id)) { if (!others.has(id)) others.set(id, new Set()); others.get(id)!.add(String(r.instructor_manager ?? "").trim()); }
  }
  // Grouped by the spelling TeachOS uses (2026-12-24, per request: "the 20 under Nishut Mahunta and the 3 under Nishut Sumanth Mahunta").
  const empId = await db.select({ t: instructorsTable.teachosUserId, e: instructorsTable.employeeId }).from(instructorsTable);
  const empOf = new Map(empId.filter((x) => x.t).map((x) => [x.t!.replace(/-/g, "").toLowerCase(), x.e]));
  for (const [m, set] of [...counts].sort((a, b) => b[1].size - a[1].size)) {
    console.log(`\nUnder "${m}" in TeachOS (${set.size}):`);
    let n = 0;
    for (const raw of set) {
      const id = raw.replace(/-/g, "").toLowerCase();
      const p = all.find((x) => (x.teachosUserId ?? "").replace(/-/g, "").toLowerCase() === id);
      console.log(`   ${++n}. ${p ? p.fullName : "(no FCC record)"} | ${empOf.get(id) ?? "-"} | ${p ? (p.inTeachos ? "in TeachOS" : "not in TeachOS") : `TeachOS id ${id}`}`);
    }
  }
  console.log(`\nThose ${ids.size} instructors in FCC now:`);
  for (const id of ids) {
    const p = all.find((x) => (x.teachosUserId ?? "").replace(/-/g, "").toLowerCase() === id);
    console.log(`   ${p ? p.fullName : `(no FCC record for TeachOS id ${id})`} | FCC CM now: ${p?.teachosManager ?? "-"}${p?.manual ? ` (manual: ${p.manual})` : ""} | TeachOS lists: ${[...(others.get(id) ?? [])].join(" / ")}`);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
