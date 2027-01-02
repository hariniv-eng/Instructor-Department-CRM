import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt } from "drizzle-orm";
import { db, appUsersTable, appSessionsTable, type AppUser } from "@workspace/db";

const scrypt = promisify(scryptCallback);

const SCRYPT_KEYLEN = 64;
const SESSION_BYTES = 32;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export const SESSION_COOKIE_NAME = "session_token";

// appUsersTable.role is a plain text column (matching this schema's existing
// convention for enum-like fields — see computedStatus, teachosRole in
// instructorsTable), so nothing enforces this at the DB layer. This is the
// one place call sites should reference instead of a bare string.
export type AppRole = "admin" | "manager" | "general"; // "general" (2027-01-02): the one-person General access -- Overview without actions + Employee master

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  maxAge: SESSION_TTL_MS,
  path: "/",
};

// --- Passwords ---
// Node's built-in scrypt, not bcrypt/argon2 — no extra dependency needed.
// Salt + hash are stored separately (both hex) on appUsersTable.

export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, SCRYPT_KEYLEN)) as Buffer;
  return { hash: derived.toString("hex"), salt };
}

export async function verifyPassword(password: string, hash: string, salt: string): Promise<boolean> {
  const derived = (await scrypt(password, salt, SCRYPT_KEYLEN)) as Buffer;
  const stored = Buffer.from(hash, "hex");
  if (stored.length !== derived.length) return false;
  return timingSafeEqual(derived, stored);
}

// --- Sessions ---
// An opaque random token stored in an httpOnly cookie. The token carries no
// claims of its own (nothing to sign) — every request re-checks this table,
// including expiresAt and the user's isActive flag, rather than trusting
// anything encoded client-side.

export async function createSession(userId: number): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(SESSION_BYTES).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(appSessionsTable).values({ token, userId, expiresAt });
  return { token, expiresAt };
}

export async function destroySession(token: string): Promise<void> {
  await db.delete(appSessionsTable).where(eq(appSessionsTable.token, token));
}

// --- Admin list (2026-12-22, per request: "put all the admin access emails in one secret") ---
// ADMIN_EMAILS (Replit Secret): every admin's email, separated by commas, semicolons or new lines. When it is set, ONLY those emails can
// sign in or keep a session -- removing an email takes that person's access away at once. When it is not set, nothing changes (every
// active admin account works, as before), so deploying this can never lock anyone out by itself.
export function adminEmailList(): string[] {
  return (process.env.ADMIN_EMAILS ?? "").split(/[,;\n]/).map((e) => e.trim().toLowerCase()).filter(Boolean);
}
// General access (2027-01-02, per request: "a new access for one particular person -- Overview without action items, and an Instructors tab with the
// employee-master columns"). GENERAL_ACCESS_EMAILS (Replit Secret): the email(s) allowed in with the "general" role. Logins are created from it at server start
// with ADMIN_INITIAL_PASSWORD, like ADMIN_EMAILS. Not set = no General access login at all.
export function generalEmailList(): string[] {
  return (process.env.GENERAL_ACCESS_EMAILS ?? "").split(/[,;\n]/).map((e) => e.trim().toLowerCase()).filter(Boolean);
}
export function isAllowedGeneral(email: string): boolean {
  return generalEmailList().includes(email.trim().toLowerCase());
}

export function isAllowedAdmin(email: string): boolean {
  const list = adminEmailList();
  return list.length === 0 || list.includes(email.trim().toLowerCase());
}

// Creates a login for every email on ADMIN_EMAILS that has none yet, with the shared initial password from ADMIN_INITIAL_PASSWORD (Replit
// Secret) and must_change_password = true, so each person sets their own password on first sign-in. Existing accounts are never changed.
// Runs at server start. Never logs a password.
export async function ensureAdminAccounts(): Promise<string[]> {
  const initial = process.env.ADMIN_INITIAL_PASSWORD;
  const wanted: [string, AppRole][] = [...adminEmailList().map((e) => [e, "admin"] as [string, AppRole]), ...generalEmailList().map((e) => [e, "general"] as [string, AppRole])];
  if (!wanted.length || !initial) return [];
  const created: string[] = [];
  for (const [email, role] of wanted) {
    const existing = await db.select({ id: appUsersTable.id }).from(appUsersTable).where(eq(appUsersTable.email, email)).limit(1);
    if (existing.length) continue;
    const { hash, salt } = await hashPassword(initial);
    const name = email.split("@")[0].split(/[._-]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || "Admin";
    await db.insert(appUsersTable).values({ email, passwordHash: hash, passwordSalt: salt, fullName: name, role, isActive: true, mustChangePassword: true });
    created.push(email);
  }
  return created;
}

export async function getSessionUser(token: string | undefined): Promise<AppUser | null> {
  if (!token) return null;

  const rows = await db
    .select({ user: appUsersTable })
    .from(appSessionsTable)
    .innerJoin(appUsersTable, eq(appSessionsTable.userId, appUsersTable.id))
    .where(and(eq(appSessionsTable.token, token), gt(appSessionsTable.expiresAt, new Date())))
    .limit(1);

  const user = rows[0]?.user;
  if (!user || !user.isActive) return null;
  if (user.role === "general" ? !isAllowedGeneral(user.email) : !isAllowedAdmin(user.email)) return null;
  return user;
}

export function toSafeAppUser(user: AppUser) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.fullName,
    role: user.role,
    is_active: user.isActive,
    last_login_at: user.lastLoginAt,
    must_change_password: user.mustChangePassword,
  };
}
