// Resets ONE FCC login back to the shared initial password (2026-12-28, per request: "harini.v@nxtwave.co.in -- reset to the initial
// password"). Uses the ADMIN_INITIAL_PASSWORD Replit Secret (never typed or printed here), sets must_change_password so the person chooses
// their own password at the next sign-in, and signs them out everywhere. Only for an email that has a login.
//   pnpm exec tsx src/scripts/resetToInitialPassword.ts harini.v@nxtwave.co.in
import { eq } from "drizzle-orm";
import { db, appUsersTable, appSessionsTable } from "@workspace/db";
import { hashPassword } from "../lib/auth";

async function main() {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  const initial = process.env.ADMIN_INITIAL_PASSWORD;
  if (!email.includes("@")) throw new Error("give the email: pnpm exec tsx src/scripts/resetToInitialPassword.ts name@nxtwave.co.in");
  if (!initial) throw new Error("ADMIN_INITIAL_PASSWORD is not set in Replit Secrets");
  const [user] = await db.select().from(appUsersTable).where(eq(appUsersTable.email, email));
  if (!user) throw new Error(`no FCC login for ${email}`);
  const { hash, salt } = await hashPassword(initial);
  await db.update(appUsersTable).set({ passwordHash: hash, passwordSalt: salt, mustChangePassword: true, updatedAt: new Date() }).where(eq(appUsersTable.id, user.id));
  await db.delete(appSessionsTable).where(eq(appSessionsTable.userId, user.id));
  console.log(`${email}: password reset to the initial password; signed out everywhere; will be asked to set their own at the next sign-in.`);
  process.exit(0);
}
main().catch((e) => { console.error(String(e.message ?? e)); process.exit(1); });
