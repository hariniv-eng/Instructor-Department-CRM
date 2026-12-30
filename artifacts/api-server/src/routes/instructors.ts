import { Router, type IRouter } from "express";
import { and, arrayContains, asc, eq, ilike, or } from "drizzle-orm";
import { db, instructorsTable, instructorArchiveTable, uploadsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../middlewares/auth";
import { VALID_CAPABILITY_MANAGERS } from "../data/validCapabilityManagers";
import { SUBJECT_AREAS, normalizeSubjectArea } from "../lib/departmentTaxonomy";
import { isPayrollPerson } from "./reports";
import { SESSION_COOKIE_NAME, getSessionUser } from "../lib/auth";

// Who made a change (2026-11-23, per request: "who marked NW2000671 as payroll converted, and when?" -- the log only said "on the page").
// These routes are open to Manager view, which has no login, so a change there is recorded as "Manager view (no login)"; a signed-in
// user is recorded by e-mail. The log row's time is uploaded_at.
async function changedBy(req: { cookies?: Record<string, string> }): Promise<string> {
  try {
    const user = await getSessionUser(req.cookies?.[SESSION_COOKIE_NAME]);
    return user?.email ? `by ${user.email}` : "by Manager view (no login)";
  } catch {
    return "by (unknown)";
  }
}

const router: IRouter = Router();
const toApiInstructor = (row: typeof instructorsTable.$inferSelect) => ({
  id: row.id,
  employee_id: row.employeeId,
  teachos_user_id: row.teachosUserId,
  full_name: row.fullName,
  org_email: row.orgEmail,
  mobile: row.mobile,
  date_of_joining: row.dateOfJoining,
  department: row.department,
  sub_department: row.subDepartment,
  designation: row.designation,
  direct_manager: row.directManager,
  work_location: row.workLocation,
  workspace: row.workspace,
  gender: row.gender,
  manual_gender: row.manualGender,
  current_state: row.currentState,
  current_city: row.currentCity,
  darwin_employee_status: row.darwinEmployeeStatus,
  in_darwin: row.inDarwin,
  in_teachos: row.inTeachos,
  teachos_role: row.teachosRole,
  teachos_category: row.teachosCategory,
  teachos_manager: row.teachosManager,
  manual_capability_manager: row.manualCapabilityManager,
  institutes: row.institutes,
  computed_status: row.computedStatus,
  manual_status: row.manualStatus,
  exit_date: row.exitDate,
  converted_university_name: row.convertedUniversityName,
  notes: row.notes,
  // TeachOS instructor-count classification — see
  // artifacts/api-server/src/data/classificationOverrides.ts and
  // TEACHOS_INSTRUCTOR_COUNT_RULES.md.
  classification: row.classification,
  classification_reason: row.classificationReason,
  exit_flag: row.exitFlag,
  exit_flag_status: row.exitFlagStatus,
  exit_flag_date: row.exitFlagDate,
  exit_verification: row.exitVerification,
  // Department taxonomy + deployment status — see
  // artifacts/api-server/src/lib/departmentTaxonomy.ts.
  dept_bucket: row.deptBucket,
  dept_area: normalizeSubjectArea(row.deptArea),
  manual_dept_area: normalizeSubjectArea(row.manualDeptArea),
  deployment_status: row.deploymentStatus,
  in_darwin_full_roster: row.inDarwinFullRoster,
});

// The Instructor Details UI's three-way "Classification" filter (Instructor
// / Mentor / Excluded) is coarser than the deptBucket column itself:
// deptBucket "tech" and "non_tech" both mean "counted as an instructor",
// and "excluded_ops_managers"/"instructor_ops" both mean "excluded". This
// maps the UI-facing value onto the set of deptBucket values it covers —
// see lib/departmentTaxonomy.ts for what each deptBucket value means.
const CLASSIFICATION_GROUPS: Record<string, string[]> = {
  instructor: ["tech", "non_tech"],
  mentor: ["mentor"],
  excluded: ["excluded_ops_managers", "instructor_ops"],
};

router.get("/instructors", async (req, res) => {
  const {
    search,
    status,
    sub_department: subDepartment,
    designation,
    source,
    classification,
    exit_flag: exitFlag,
    dept_bucket: deptBucketParam,
    dept_area: deptArea,
    institute,
  } = req.query as Record<string, string | undefined>;
  const conditions = [];
  if (search) conditions.push(or(ilike(instructorsTable.fullName, `%${search}%`), ilike(instructorsTable.employeeId, `%${search}%`), ilike(instructorsTable.orgEmail, `%${search}%`)));
  if (status) conditions.push(or(eq(instructorsTable.manualStatus, status), eq(instructorsTable.computedStatus, status)));
  if (subDepartment) conditions.push(eq(instructorsTable.subDepartment, subDepartment));
  if (designation) conditions.push(eq(instructorsTable.designation, designation));
  if (source === "darwin") conditions.push(eq(instructorsTable.inDarwin, true));
  if (source === "teachos") conditions.push(eq(instructorsTable.inTeachos, true));
  if (source === "both") conditions.push(and(eq(instructorsTable.inDarwin, true), eq(instructorsTable.inTeachos, true)));
  if (classification) conditions.push(eq(instructorsTable.classification, classification));
  if (exitFlag === "true") conditions.push(eq(instructorsTable.exitFlag, true));
  if (exitFlag === "false") conditions.push(eq(instructorsTable.exitFlag, false));
  // dept_bucket accepts either a raw deptBucket value ("tech", "non_tech",
  // "mentor", "excluded_ops_managers", "instructor_ops") or one of the
  // three UI-facing group names above ("instructor" / "mentor" / "excluded").
  if (deptBucketParam) {
    const group = CLASSIFICATION_GROUPS[deptBucketParam];
    conditions.push(group ? or(...group.map((value) => eq(instructorsTable.deptBucket, value))) : eq(instructorsTable.deptBucket, deptBucketParam));
  }
  if (deptArea) conditions.push(eq(instructorsTable.deptArea, deptArea));
  if (institute) conditions.push(arrayContains(instructorsTable.institutes, [institute]));
  const rows = await db.select().from(instructorsTable).where(conditions.length ? and(...conditions) : undefined).orderBy(asc(instructorsTable.fullName));
  res.json(rows.map(toApiInstructor));
});

router.get("/instructors/:id", async (req, res): Promise<void> => {
  const [row] = await db.select().from(instructorsTable).where(eq(instructorsTable.id, Number(req.params.id)));
  if (!row) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  res.json(toApiInstructor(row));
});

// Reads (list/detail) are public — this is what the no-login "Manager view"
// reads for the Overview + Instructors tabs (see routes/index.ts). Writes
// stay Admin-only: with no login on the read side there's no identity to
// hold accountable for a create/edit, so those two routes self-protect here
// rather than relying on router-level mounting.
router.post("/instructors", requireAuth, requireRole("admin"), async (req, res) => {
  const body = req.body as Record<string, string | null | undefined>;
  const [row] = await db.insert(instructorsTable).values({
    fullName: body.fullName ?? body.full_name ?? "Unnamed instructor",
    employeeId: body.employeeId ?? body.employee_id,
    orgEmail: body.orgEmail ?? body.org_email,
    subDepartment: body.subDepartment ?? body.sub_department,
    designation: body.designation,
    inDarwin: true,
    darwinEmployeeStatus: "Active",
    computedStatus: "active",
  }).returning();
  res.status(201).json(toApiInstructor(row));
});

router.patch("/instructors/:id", requireAuth, requireRole("admin"), async (req, res): Promise<void> => {
  const body = req.body as Record<string, string | null | undefined>;
  const [row] = await db.update(instructorsTable).set({
    manualStatus: body.manual_status,
    exitDate: body.exit_date,
    convertedUniversityName: body.converted_university_name,
    notes: body.notes,
  }).where(eq(instructorsTable.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  res.json(toApiInstructor(row));
});

// Manual Gender is its own narrower endpoint, separate from the general
// PATCH /instructors/:id above -- that one edits Manual Status, Exit Date,
// etc. and is deliberately Admin-only. Gender was asked to be editable by
// EITHER role (Admin or Manager) (2026-09-09, per request) -- a dedicated
// route keeps that wider access scoped to just this one low-stakes field
// instead of loosening the other, more sensitive manual fields to Manager
// too. Public, no requireAuth (2026-09-26, per request: "make sure the
// manual entry is also accessed by the manager access") -- this used to sit
// behind requireAuth alone, which worked as "either role" back when Manager
// had its own login, but since that Manager login was removed (2026-09,
// "no Manager login anymore" -- see App.tsx's Guard comment), Manager view
// never carries a session at all, so requireAuth had silently become
// Admin-only in practice, exactly contradicting this comment's own stated
// intent. Dropped entirely so Manager view (unauthenticated, per its
// design) can actually reach this, matching how the base GET routes in this
// same router are already public for the same reason (see routes/index.ts).
router.patch("/instructors/:id/gender", async (req, res): Promise<void> => {
  const raw = (req.body as { manual_gender?: string | null }).manual_gender;
  if (raw !== "male" && raw !== "female" && raw !== null) {
    res.status(400).json({ error: 'manual_gender must be "male", "female", or null' });
    return;
  }
  const [row] = await db.update(instructorsTable).set({ manualGender: raw }).where(eq(instructorsTable.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  // Mirror onto the Instructor Archive row right away (2026-10-13), not only at the next sync.
  const archiveKey = row.employeeId
    ? eq(instructorArchiveTable.employeeId, row.employeeId)
    : row.teachosUserId ? eq(instructorArchiveTable.teachosUserId, row.teachosUserId) : null;
  if (archiveKey) await db.update(instructorArchiveTable).set({ manualGender: raw }).where(archiveKey);
  res.json(toApiInstructor(row));
});

// Manual Capability Manager (2026-09-15, per request): for people TeachOS's
// own Capability Manager candidates don't resolve to anyone on the
// maintained VALID_CAPABILITY_MANAGERS roster (see
// reconcileCapabilityManager() in lib/reconcile.ts and that roster file's
// own comment for why so many candidate rows get discarded), a human who
// knows the person can mark their real Capability Manager here instead --
// constrained to that same roster, not free text, so this can't drift into
// a name that isn't actually a Capability Manager. Unlike Gender, this
// stays Admin-only (requireRole("admin")), matching the general manual-edit
// PATCH above -- there was no explicit ask to widen this one to Manager
// the way Gender was.
router.patch("/instructors/:id/capability-manager", requireAuth, requireRole("admin"), async (req, res): Promise<void> => {
  const raw = (req.body as { manual_capability_manager?: string | null }).manual_capability_manager;
  if (raw !== null && !VALID_CAPABILITY_MANAGERS.includes(raw as string)) {
    res.status(400).json({ error: "manual_capability_manager must be one of the maintained Capability Manager names, or null" });
    return;
  }
  const [row] = await db.update(instructorsTable).set({ manualCapabilityManager: raw }).where(eq(instructorsTable.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  res.json(toApiInstructor(row));
});

// Manual Subject (2026-09-15, per request): for people classifyDepartment()
// left unclassified -- no usable Darwin department string, or a
// TeachOS-only row with no Darwin match at all -- a human who knows the
// person's real teaching area can mark it here instead, constrained to
// departmentTaxonomy.ts's own SUBJECT_AREAS rather than free text, so this
// can't drift into an area name the taxonomy doesn't recognize. Was
// Admin-only; opened up to Manager too (2026-09-26, per request), same
// reasoning as Gender above -- dropped requireAuth/requireRole entirely
// since Manager view carries no session to check in the first place.
router.patch("/instructors/:id/subject", async (req, res): Promise<void> => {
  const raw = (req.body as { manual_dept_area?: string | null }).manual_dept_area;
  if (raw !== null && !SUBJECT_AREAS.includes(raw as string)) {
    res.status(400).json({ error: "manual_dept_area must be one of departmentTaxonomy.ts's recognized area names, or null" });
    return;
  }
  const [row] = await db.update(instructorsTable).set({ manualDeptArea: raw }).where(eq(instructorsTable.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  // Mirror onto the Instructor Archive row right away (2026-10-13), not only at the next sync.
  const archiveKey = row.employeeId
    ? eq(instructorArchiveTable.employeeId, row.employeeId)
    : row.teachosUserId ? eq(instructorArchiveTable.teachosUserId, row.teachosUserId) : null;
  if (archiveKey) await db.update(instructorArchiveTable).set({ manualDeptArea: raw }).where(archiveKey);
  res.json(toApiInstructor(row));
});

const EXIT_VERIFICATION_VALUES = ["exited", "serving_notice_period", "payroll_converted", "absconded"] as const;

// Exit verification (2026-09-17, per request; Absconded/Revoked added
// 2026-09-19; Revoked removed again as a settable value 2026-09-19 --
// see below): lets a Capability Manager record their read on an
// exit-flagged record -- exited / serving notice period / payroll converted
// / absconded -- directly from the Exit column on the Instructors tab
// table. Reachable by either Admin or Manager, same population as Gender
// above -- there was an explicit ask for Capability Managers themselves to
// be able to set this. Public, no requireAuth (2026-09-26, per request --
// see Gender's comment above for the full reasoning: Manager view carries
// no session at all since its own login was removed, so requireAuth here
// had quietly become Admin-only, blocking exactly the access this comment
// already said it should have). Deliberately does NOT touch
// manualStatus/computedStatus: this is a tracking label only, same
// "flag, don't subtract" philosophy as exitFlag itself (see
// recomputeStatuses() and its comment in the schema) -- actually excluding
// someone from the headcount stays the separate Manual Status control on
// the instructor detail page (Admin-only). Only meaningful for exit-flagged
// rows, but not enforced server-side -- the frontend only shows the
// dropdown when exit_flag is true; setting this for a non-flagged row is
// harmless (it just won't be visible anywhere) rather than blocked outright.
// "revoked" was dropped from this list (per request, 2026-09-19) now that
// reports.ts's exceptionRows already auto-excludes anyone Darwinbox's own
// live exit sync reports as "Revoked" (see hasRevokedExitStatus/
// exitFlagStatus there) -- a manual "Revoked" label was redundant with that
// automatic check. Any instructor row still carrying a historic manual
// exit_verification of "revoked" from before this change keeps being
// excluded from the Exception queue (reports.ts still checks for it), it
// just can no longer be newly set through this dropdown/endpoint.
router.patch("/instructors/:id/exit-verification", async (req, res): Promise<void> => {
  const raw = (req.body as { exit_verification?: string | null }).exit_verification;
  if (raw !== null && !EXIT_VERIFICATION_VALUES.includes(raw as (typeof EXIT_VERIFICATION_VALUES)[number])) {
    res.status(400).json({ error: 'exit_verification must be "exited", "serving_notice_period", "payroll_converted", "absconded", or null' });
    return;
  }
  // Employee Status can only be SET for someone with an exit record, or a TeachOS-only (payroll) person (2026-10-24, per request); clearing it (null) is always allowed.
  const [current] = await db.select({ exitFlag: instructorsTable.exitFlag, classification: instructorsTable.classification, exitVerification: instructorsTable.exitVerification }).from(instructorsTable).where(eq(instructorsTable.id, Number(req.params.id)));
  if (!current) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  if (raw !== null && !current.exitFlag && current.classification !== "payroll_converted" && current.classification !== "teachos_only_unreviewed") {
    res.status(400).json({ error: "Employee Status can only be set for someone with a Darwin exit record or a TeachOS-only (payroll) instructor." });
    return;
  }
  const [row] = await db.update(instructorsTable).set({ exitVerification: raw, exitVerificationAt: raw === null ? null : new Date() }).where(eq(instructorsTable.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  // Mirror straight onto the Instructor Archive row (2026-10-08): the
  // archive's Status (Active / SNP / Exited) follows this dropdown, and
  // should change now, not at the next sync.
  const archiveKey = row.employeeId
    ? eq(instructorArchiveTable.employeeId, row.employeeId)
    : row.teachosUserId ? eq(instructorArchiveTable.teachosUserId, row.teachosUserId) : null;
  if (archiveKey) await db.update(instructorArchiveTable).set({ exitVerification: raw, exitVerificationAt: raw === null ? null : new Date() }).where(archiveKey);
  // Change log (2026-11-09): every Employee Status saved from the page, old -> new, in the uploads log (see recomputeStatuses for the sync side).
  await db.insert(uploadsTable).values({ source: "Employee Status change", filename: `${row.employeeId ?? `row ${row.id}`}: ${current.exitVerification ?? "(empty)"} -> ${raw ?? "(empty)"} on the page ${await changedBy(req)}`, rowCount: 0 }).catch(() => {});
  res.json(toApiInstructor(row));
});

// Manual date of exit (2026-10-07, per request) -- for payroll instructors
// only in the UI (they have a Darwin exit record but haven't actually left, so
// their Capability Manager enters the real date when they do). Reachable by
// Admin or Manager like the exit-verification route above. null clears it.
router.patch("/instructors/:id/exit-date", async (req, res): Promise<void> => {
  const raw = (req.body as { exit_date?: string | null }).exit_date;
  // A real calendar date with a believable year (2026-10-15: half-typed values such as 0002-10-15 used to be accepted and saved).
  const isRealDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(Date.parse(v)).toISOString().slice(0, 10) === v && Number(v.slice(0, 4)) >= 2000 && Number(v.slice(0, 4)) <= 2100;
  const valid = raw === null || (typeof raw === "string" && isRealDate(raw));
  if (!valid) {
    res.status(400).json({ error: "exit_date must be a real YYYY-MM-DD date (year 2000 or later), or null" });
    return;
  }
  // 2026-11-12, per request (NW2000736 got a wrong typed date while he was briefly shown as payroll): a date can only be SET for a
  // payroll person -- the same rule as the screen, which shows the calendar only for them. Clearing (null) is always allowed. Every
  // change is logged in the uploads table ("Date of exit change"), like Employee Status changes.
  const [current] = await db.select().from(instructorsTable).where(eq(instructorsTable.id, Number(req.params.id)));
  if (!current) {
    res.status(404).json({ error: "Instructor not found" });
    return;
  }
  if (raw !== null && !isPayrollPerson(current)) {
    res.status(400).json({ error: "A date of exit can only be typed for a payroll instructor. For everyone else it comes from Darwin's exit data." });
    return;
  }
  const [row] = await db.update(instructorsTable).set({ manualExitDate: raw }).where(eq(instructorsTable.id, current.id)).returning();
  if ((current.manualExitDate ?? null) !== (raw ?? null)) {
    await db.insert(uploadsTable).values({ source: "Date of exit change", filename: `${current.employeeId ?? `row ${current.id}`}: ${current.manualExitDate ?? "(empty)"} -> ${raw ?? "(empty)"} on the page ${await changedBy(req)}`, rowCount: 0 }).catch(() => {});
  }
  res.json(toApiInstructor(row));
});

export default router;
