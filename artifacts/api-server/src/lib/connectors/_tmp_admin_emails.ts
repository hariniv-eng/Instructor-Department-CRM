// One-off, READ-ONLY (2026-12-22, per request: "put all the admin emails together and give me the secret"). Lists every FCC login
// (email, role, active, last sign-in -- never passwords) and prints the ADMIN_EMAILS value to paste into Replit Secrets: every ACTIVE
// admin account, plus any extra emails given on the command line (e.g. a new admin who has no account yet).
//   pnpm exec tsx src/lib/connectors/_tmp_admin_emails.ts ninitha.h@nxtwave.co.in
import { db, appUsersTable } from "@workspace/db";

async function main() {
  const users = await db.select({ email: appUsersTable.email, role: appUsersTable.role, isActive: appUsersTable.isActive, lastLoginAt: appUsersTable.lastLoginAt }).from(appUsersTable);
  console.log(`FCC logins (${users.length}):`);
  for (const u of users.sort((a, b) => a.email.localeCompare(b.email))) {
    console.log(`   ${u.email} | ${u.role} | ${u.isActive ? "active" : "inactive"} | last sign-in ${u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "never"}`);
  }
  const extra = process.argv.slice(2).map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
  const list = [...new Set([...users.filter((u) => u.isActive && u.role === "admin").map((u) => u.email.toLowerCase()), ...extra])].sort();
  console.log(`\nADMIN_EMAILS value (${list.length}) -- paste this into Replit Secrets:\n\n${list.join(", ")}\n`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
