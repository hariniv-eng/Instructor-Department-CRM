// Export your models here. Add one export per file
// export * from "./posts";
//
// Each model/table should ideally be split into different files.
// Each model/table should define a Drizzle table, insert schema, and types:
//
//   import { pgTable, text, serial } from "drizzle-orm/pg-core";
//   import { createInsertSchema } from "drizzle-zod";
//   import { z } from "zod/v4";
//
//   export const postsTable = pgTable("posts", {
//     id: serial("id").primaryKey(),
//     title: text("title").notNull(),
//   });
//
//   export const insertPostSchema = createInsertSchema(postsTable).omit({ id: true });
//   export type InsertPost = z.infer<typeof insertPostSchema>;
//   export type Post = typeof postsTable.$inferSelect;

import { createInsertSchema } from "drizzle-zod";
import { boolean, date, doublePrecision, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

export const instructorsTable = pgTable("instructors", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id").unique(),
  teachosUserId: text("teachos_user_id").unique(),
  fullName: text("full_name").notNull(),
  orgEmail: text("org_email"),
  mobile: text("mobile"),
  dateOfJoining: date("date_of_joining"),
  department: text("department"),
  subDepartment: text("sub_department"),
  designation: text("designation"),
  directManager: text("direct_manager"),
  workLocation: text("work_location"),
  workspace: text("workspace"),
  gender: text("gender"),
  // Manual fallback for `gender` above (2026-09-09, per request) -- for
  // someone with no current Darwin record (or a Darwin record that just
  // doesn't have gender filled in), Darwin can never supply this, so a
  // human who knows the person can mark it here instead. Never written by
  // any sync path (reconcileDarwin/reconcileDarwinFullRosterFallback/
  // recomputeStatuses) -- like manualStatus/notes below, it only changes via
  // the dedicated PATCH .../gender endpoint, so it survives every sync.
  // Effective gender shown anywhere in the app = Darwin's value when
  // present, else this. See reports.ts's toApiInstructorSummary.
  manualGender: text("manual_gender"),
  currentState: text("current_state"),
  currentCity: text("current_city"),
  darwinEmployeeStatus: text("darwin_employee_status"),
  inDarwin: boolean("in_darwin").notNull().default(false),
  inTeachos: boolean("in_teachos").notNull().default(false),
  teachosRole: text("teachos_role"),
  teachosCategory: text("teachos_category"),
  teachosManager: text("teachos_manager"),
  // TeachOS's "enrolled_plans" column (2026-09-27, per request: "in teachOs
  // data...niat_instructor_details table has a new column...enrolled_plans").
  // Lives on a DIFFERENT copy of the niat_instructor_details table than the
  // one the rest of this connector reads from -- see
  // niatInstructorDetails.ts's fetchNiatInstructorDetailsRows() for the
  // cross-dataset join that pulls it in. No manual fallback (unlike
  // teachosManager above) -- this is a plain TeachOS-sourced display field,
  // shown as its own "Enrolled Plan" column on the Instructors tab.
  enrolledPlans: text("enrolled_plans"),
  // Manual fallback for `teachosManager` above (2026-09-15, per request) --
  // same pattern as manualGender above: for someone TeachOS's own
  // Capability Manager candidates don't resolve to any name on the
  // maintained VALID_CAPABILITY_MANAGERS roster (see
  // ../../../artifacts/api-server/src/data/validCapabilityManagers.ts),
  // a human can mark their real Capability Manager here instead, chosen
  // from that same roster (not free text -- see the dedicated PATCH
  // .../capability-manager endpoint, which validates against it). Never
  // written by any sync path -- it only changes via that endpoint, so it
  // survives every sync. Effective value shown anywhere in the app =
  // TeachOS's value when present, else this. See reports.ts's
  // toApiInstructorSummary.
  manualCapabilityManager: text("manual_capability_manager"),
  institutes: text("institutes").array().notNull().default([]),
  // active | pending_deployment | needs_review | excluded — see
  // recomputeStatuses() in lib/reconcile.ts. "excluded" means this row
  // matched an entry in classificationOverrides.ts's EXCLUDED_EMPLOYEES list
  // (an "Instructor"-looking record that a human has decided isn't actually
  // an instructor for headcount purposes, e.g. Other Department / Non-
  // Department Team) and should be left out of instructor counts by default.
  computedStatus: text("computed_status").notNull().default("needs_review"),
  manualStatus: text("manual_status"),
  exitDate: date("exit_date"),
  convertedUniversityName: text("converted_university_name"),
  notes: text("notes"),
  // --- TeachOS instructor-count classification (standing rule; see
  // artifacts/api-server/src/data/classificationOverrides.ts and
  // TEACHOS_INSTRUCTOR_COUNT_RULES.md) ---
  // Set by recomputeStatuses() matching this row against the maintained
  // override lists in classificationOverrides.ts. One of:
  // "excluded_other_department" | "excluded_non_department_team" |
  // "payroll_converted" | "confirmed_instructor" | null (no override — normal).
  classification: text("classification"),
  // Human-readable reason copied from the matched override list entry.
  classificationReason: text("classification_reason"),
  // Whether this person has a Darwinbox resignation/exit record on file.
  // This is a FLAG, not a status — an exit-flagged instructor still counts
  // in the standing instructor total, per the standing rule; use this to
  // report an "active, no exit record" subtotal separately. Computed live
  // from darwinboxExitsTable on every reconcile — not a maintained override.
  exitFlag: boolean("exit_flag").notNull().default(false),
  // The Darwinbox resignation record's status as of the most recent exit
  // sync, e.g. "Approved", "Pending With Approver", "Rejected", "Revoked".
  exitFlagStatus: text("exit_flag_status"),
  exitFlagDate: date("exit_flag_date"),
  // Manual exit-review label (2026-09-17, per request). One of "exited" |
  // "serving_notice_period" | "payroll_converted" | "absconded" | "revoked"
  // (the last two added 2026-09-19, per request), or null (not yet
  // reviewed). A brief 2026-09-18 change made "exited" auto-remove the
  // person from their category's headcount; that was REVERTED the next day
  // (2026-09-19, per explicit request) because removing someone from the
  // active list needs to stay a deliberate action, not a side effect of
  // picking a dropdown value -- so this is back to being a TRACKING LABEL
  // ONLY again, for every value including "exited"/"absconded": it does not
  // touch computedStatus/manualStatus, and does not change
  // total_instructor_count/mentors_count/ops_team_count/
  // department_total_count in reports.ts. Actually removing someone from the
  // active list/headcount stays a separate, deliberate action (the Manual
  // Status control on the instructor detail page) -- this field's job is
  // just to drive the Instructors tab's Exception queue (see
  // GET /reports/instructors's exceptionRows in reports.ts): anyone
  // exit-flagged and not yet "payroll_converted" or "revoked" (i.e. null,
  // "serving_notice_period", "exited", or "absconded") shows there as
  // something needing a look -- "serving_notice_period" surfaces there
  // purely for visibility, while "exited"/"absconded" are the actual action
  // items (waiting on that separate Manual Status removal). "payroll_converted"
  // and "revoked" mean the situation is resolved -- Darwinbox's own record
  // shows the exit was either converted to payroll or the resignation
  // request was cancelled -- so those drop off the queue. Reachable by
  // either Admin or Manager, same population as manualGender -- see the
  // dedicated PATCH .../exit-verification route. Never written by any sync
  // path, so it survives every sync; the frontend only shows the dropdown
  // for rows where exitFlag is true (see toApiInstructorSummary in
  // reports.ts) -- not enforced server-side.
  exitVerification: text("exit_verification"),
  // When the Employee Status above was last set (2026-12-30): a status set BEFORE the current Darwin exit was raised does not count as a
  // review of that exit (lib/employeeStatus.ts), so the exit goes to CM actions first.
  exitVerificationAt: timestamp("exit_verification_at", { withTimezone: true }),
  // Manual date of exit (2026-10-07, per request) -- only used for PAYROLL
  // instructors, who carry a Darwin exit record (their conversion to payroll)
  // but haven't actually left. Their Capability Manager enters the real exit
  // date here when they do exit (PATCH .../exit-date). Never written by a sync.
  manualExitDate: date("manual_exit_date"),
  // The exit record's own "Date Of Exit" (the person's LAST WORKING DAY) --
  // 2026-10-07, per request. Distinct from exitFlagDate above, which is the
  // record's "Exit Date" (the day the exit request was raised). Computed from
  // darwinbox_exits by recomputeStatuses() every reconcile; never hand-edited.
  exitLastWorkingDate: date("exit_last_working_date"),
  // True when this person was NOT found in the Instructors-department-
  // filtered Darwin data (darwinbox_active) but WAS found via the fallback
  // match against Darwin's full/unfiltered company roster
  // (darwinbox_full_roster) — see reconcileDarwinFullRosterFallback() in
  // lib/reconcile.ts. When this is true, `inDarwin`, `employeeId`,
  // `department`, `darwinEmployeeStatus` etc. were backfilled from that
  // full-roster match rather than from the primary Darwin sync. Purely an
  // audit/reporting flag — recomputeStatuses() treats a full-roster match
  // exactly the same as a primary-dept match once inDarwin is true.
  inDarwinFullRoster: boolean("in_darwin_full_roster").notNull().default(false),
  // --- Department taxonomy + deployment status (see
  // artifacts/api-server/src/lib/departmentTaxonomy.ts) ---
  // "tech" | "non_tech" | null (unclassified — blank/garbage department
  // value, or no department data resolved at all yet).
  deptBucket: text("dept_bucket"),
  // Within deptBucket: e.g. "Frontend", "Backend", "DSA", "GenAI",
  // "Artificial Intelligence & Emerging Technologies", "Interdisciplinary &
  // Applied Sciences", "English", "Aptitude", "Math". null when deptBucket
  // is null, or when only the coarse TeachOS category (not the finer Darwin
  // department string) was available to classify from. One exception
  // (2026-09-21, per request to surface Subject for mentors too): a Mentor
  // embedded within an Instructors sub-department can have a real value
  // here even though deptBucket itself is still forced null for that row
  // (reconcile.ts's isDeptExclusion vs. the narrower isAreaExclusion) --
  // deptBucket only ever means tech/non_tech, so "mentor" was never a value
  // it could hold, but the sub-area classifyDepartment() resolved for that
  // person is still real and worth keeping.
  deptArea: text("dept_area"),
  // Manual fallback for `deptArea` above (2026-09-15, per request) -- same
  // pattern as manualGender/manualCapabilityManager: for someone
  // classifyDepartment() left unclassified (no usable Darwin department
  // string, or a TeachOS-only row with no Darwin match at all -- see
  // departmentTaxonomy.ts), a human who knows the person's real teaching
  // area can mark it here instead, chosen from that same taxonomy's area
  // names (not free text -- see the dedicated PATCH .../subject endpoint,
  // which validates against it). Deliberately NOT offered for Operations
  // team rows -- their deptArea is intentionally null (excluded from the
  // tech/non_tech taxonomy entirely, not a data gap), so the frontend never
  // renders this editor there. Never written by any sync path -- it only
  // changes via that endpoint, so it survives every sync. Effective value
  // shown anywhere in the app = the computed value when present, else this.
  // See reports.ts's toApiInstructorSummary.
  manualDeptArea: text("manual_dept_area"),
  // --- Exit-derived gap-fill for payroll-converted instructors (2026-09-21,
  // per request: "payroll converted instructor dont have data like gender
  // subject and the department and also role ... get that data from the
  // exit, map the payroll instructors with there employee_id with the whole
  // exit data") ---
  // A payroll-converted person (classification "payroll_converted" —
  // isTeachosOnlyLeftover in recomputeStatuses: found in TeachOS, never
  // matched Darwin at all, neither the primary Instructors-department pass
  // nor the full-roster fallback) has no Darwin record, so `department`,
  // `designation`, and `gender` above (all Darwin-sourced) are never
  // populated for them, and deptArea/deptBucket have nothing to classify
  // from either — every one of those columns reads blank. But many of these
  // same people DO have a Darwinbox exit/resignation record on file
  // (darwinboxExitsTable, matched by employeeId — same findExit() lookup
  // recomputeStatuses() already uses for exitFlag/exitFlagStatus above), and
  // that exit record carries its own Department/Designation/Gender fields
  // straight from Darwinbox. These three columns hold exactly that —
  // written ONLY for the isTeachosOnlyLeftover population, so a normal
  // Darwin-matched instructor's row (who may separately have an exit record
  // on file too, per the "flag, don't subtract" rule) never has this
  // secondary source silently override their real Darwin data. Never
  // written by any manual-edit path — purely computed by recomputeStatuses()
  // every reconcile, same as exitFlag/exitFlagStatus/exitFlagDate.
  //
  // Effective value shown anywhere in the app, in priority order: Darwin's
  // own value (when present) > this exit-derived value > the human-entered
  // manual* fallback above (gap-filler of last resort) — same "computed
  // always wins over manual" convention every other gap-filled field in
  // this table follows. See reports.ts's toApiInstructorSummary (department/
  // designation/gender fields) and recomputeStatuses()'s deptArea line
  // (exitDesignation + exitDepartment feed classifyDepartment() the same way
  // a normal Darwin department string would, so Subject gets filled in too —
  // no separate exit_dept_area column needed, it lands in the same deptArea
  // column mentors' computed subject already uses).
  exitDepartment: text("exit_department"),
  exitDesignation: text("exit_designation"),
  exitGender: text("exit_gender"),
  // "deployed" | "in_training" | null — derived from `institutes`: any
  // institute other than the "Training Institute" placeholder counts as a
  // real campus deployment.
  deploymentStatus: text("deployment_status"),
  // --- TeachOS employee-ID mapping pipeline (see reconcileTeachosEmployeeIdReference()
  // and reconcilePayrollCandidates() in lib/reconcile.ts) ---
  // True when this person's name was found in the most recently uploaded
  // "Payroll Candidates" reference file. Combined with the static
  // PAYROLL_CONVERTED_EMPLOYEES override list in classificationOverrides.ts
  // by recomputeStatuses() when deciding classification = "payroll_converted"
  // — either source is sufficient. Reset to false for everyone at the start
  // of every "Payroll Candidates" upload (raw snapshot, fully replaced).
  payrollCandidateMatched: boolean("payroll_candidate_matched").notNull().default(false),
  // Set instead of silently overwriting when a "Payroll Candidates" upload
  // finds a name match whose employee_id conflicts with the employeeId
  // already on file (e.g. from the TeachOS ID reference or Darwin) — mirrors
  // the same conflict-flagging principle classificationOverrides.ts uses,
  // just for upload-derived matches instead of hand-maintained ones. null
  // when there's no conflict to review.
  payrollCandidateNote: text("payroll_candidate_note"),
});

// Permanent instructor archive (2026-09-28, per request: "every time an
// instructor is converted to payroll, his darwin box is getting deleted...
// the only information we're going to have about that payroll instructor is
// in the teachos data... create a whole table where we store all the
// instructor data, even if they're exited"). A full mirror of
// instructorsTable's own data columns, kept ADDITIVE-ONLY -- see
// archiveInstructors() in artifacts/api-server/src/lib/archiveInstructors.ts
// (called at the end of every recomputeStatuses() run, so it updates on the
// same cadence as every Darwin/TeachOS sync):
//   - A person never seen before gets a brand-new row here.
//   - A person already archived gets each field refreshed ONLY where the
//     live instructorsTable row currently has a real (non-null, non-empty)
//     value for it -- a field that's gone null/empty on the live side
//     (e.g. designation/department/work_location after a Darwin record is
//     removed on payroll conversion) simply keeps whatever was archived
//     last time it WAS populated, instead of being overwritten with the
//     gap.
//   - No code path ever deletes a row from this table, including the
//     one-off /admin/reset-instructors wipe in routes/uploads.ts (which
//     only ever touches instructorsTable/uploadsTable/
//     teachosIdReferenceTable) -- this table's row count can only grow.
// matchedBy/firstSeenAt/lastSyncedAt below are archive-only bookkeeping,
// not mirrored from instructorsTable.
export const instructorArchiveTable = pgTable("instructor_archive", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id").unique(),
  teachosUserId: text("teachos_user_id").unique(),
  fullName: text("full_name").notNull(),
  orgEmail: text("org_email"),
  mobile: text("mobile"),
  dateOfJoining: date("date_of_joining"),
  department: text("department"),
  subDepartment: text("sub_department"),
  designation: text("designation"),
  directManager: text("direct_manager"),
  workLocation: text("work_location"),
  workspace: text("workspace"),
  gender: text("gender"),
  manualGender: text("manual_gender"),
  currentState: text("current_state"),
  currentCity: text("current_city"),
  darwinEmployeeStatus: text("darwin_employee_status"),
  inDarwin: boolean("in_darwin").notNull().default(false),
  inTeachos: boolean("in_teachos").notNull().default(false),
  teachosRole: text("teachos_role"),
  teachosCategory: text("teachos_category"),
  teachosManager: text("teachos_manager"),
  enrolledPlans: text("enrolled_plans"),
  manualCapabilityManager: text("manual_capability_manager"),
  institutes: text("institutes").array().notNull().default([]),
  computedStatus: text("computed_status").notNull().default("needs_review"),
  manualStatus: text("manual_status"),
  exitDate: date("exit_date"),
  convertedUniversityName: text("converted_university_name"),
  notes: text("notes"),
  classification: text("classification"),
  classificationReason: text("classification_reason"),
  exitFlag: boolean("exit_flag").notNull().default(false),
  exitFlagStatus: text("exit_flag_status"),
  exitFlagDate: date("exit_flag_date"),
  exitVerification: text("exit_verification"),
  // When the Employee Status above was last set (2026-12-30): a status set BEFORE the current Darwin exit was raised does not count as a
  // review of that exit (lib/employeeStatus.ts), so the exit goes to CM actions first.
  exitVerificationAt: timestamp("exit_verification_at", { withTimezone: true }),
  inDarwinFullRoster: boolean("in_darwin_full_roster").notNull().default(false),
  deptBucket: text("dept_bucket"),
  deptArea: text("dept_area"),
  manualDeptArea: text("manual_dept_area"),
  exitDepartment: text("exit_department"),
  exitDesignation: text("exit_designation"),
  exitGender: text("exit_gender"),
  deploymentStatus: text("deployment_status"),
  payrollCandidateMatched: boolean("payroll_candidate_matched").notNull().default(false),
  payrollCandidateNote: text("payroll_candidate_note"),
  // TeachOS-side snapshot (2026-10-13, per request: "everything that we have in the instructor tab ... should be saved in the
  // instructor archive" so a person who leaves Darwin / is converted to payroll keeps their data). Copied from the
  // contribution and training tables by snapshotTeachosDataIntoArchive() (lib/archiveInstructors.ts) and, like the Darwin
  // fields above, STICKY: only overwritten when the live source actually has data for the person.
  // Needs `pnpm --filter @workspace/db run push` after deploying.
  niatCohorts: text("niat_cohorts").array().notNull().default([]),
  lectureMinutes: integer("lecture_minutes"),
  practiceMinutes: integer("practice_minutes"),
  otherMinutes: integer("other_minutes"),
  sessionsCompleted: integer("sessions_completed"),
  lectureSessions: integer("lecture_sessions"),
  practiceSessions: integer("practice_sessions"),
  sessionDays: integer("session_days"),
  deploymentDate: date("deployment_date"),
  allBatches: text("all_batches").array().notNull().default([]),
  // One entry per course: { course_key, track_group, status, units_total, units_completed }.
  trainingSnapshot: jsonb("training_snapshot").$type<{ course_key: string; track_group: string; status: string; units_total: number; units_completed: number }[]>(),
  // Which key resolved this row to an existing archive entry the last time
  // it was updated: "employee_id" | "teachos_user_id" | "name" | null (row
  // just created, nothing to match against yet). Purely diagnostic -- lets
  // you spot a person only ever matched by fuzzy name if that ever needs
  // auditing.
  archiveMatchedBy: text("archive_matched_by"),
  // Permanent "belongs in the Instructor Archive" marker (2026-10-06, per
  // request: "today ~695 instructors... if five leave and ten join the
  // total is 705, not 5... we're not going to get the exit data of
  // previous instructors... we'll only concentrate from today"). Flipped
  // to true -- and never back to false -- the first time a person passes
  // the live department-membership check during an archiveInstructors()
  // run (see isDepartmentMember() in lib/archiveInstructors.ts). The
  // Archive page shows only rows with this set, so today's department is
  // the baseline, new joiners are added on first sight, leavers stay, and
  // people who had already left before the baseline never appear.
  inArchiveScope: boolean("in_archive_scope").notNull().default(false),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export const uploadsTable = pgTable("uploads", {
  id: serial("id").primaryKey(),
  source: text("source").notNull(),
  filename: text("filename").notNull(),
  rowCount: integer("row_count").notNull(),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
});

// Raw per-source snapshots from the live syncs (Darwinbox Master API,
// Darwinbox Reports Builder exits API, TeachOS/BigQuery). Each live sync
// fully replaces its own table's rows with whatever it just fetched — a
// "latest known state per source" snapshot, kept deliberately separate and
// unmatched. rawData holds the entire fetched row as-is (every column the
// source returned, not just the couple pulled out below for convenience).
// Matching/merging these into `instructorsTable` (and the classification
// pass on top of that) happens in lib/reconcile.ts, invoked right after each
// live sync in routes/sync.ts as well as after a manual upload.
export const darwinboxActiveTable = pgTable("darwinbox_active", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id"),
  fullName: text("full_name"),
  rawData: jsonb("raw_data").notNull().$type<Record<string, unknown>>(),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

// Darwin's FULL/unfiltered company roster (every department, every
// employee — not just the "Instructors" department subset in
// darwinbox_active above). Fetched via the same Darwinbox Master API call
// as darwinbox_active (see fetchDarwinRowsBoth() in
// lib/connectors/darwinbox.ts — one API round trip populates both tables),
// but kept as its own standing table so it can be used as a fallback match
// target: TeachOS instructors who never showed up in the Instructors-
// department export (e.g. their Darwin record is filed under Mentors, or
// under some other department entirely) can still be found here. See
// reconcileDarwinFullRosterFallback() in lib/reconcile.ts.
export const darwinboxFullRosterTable = pgTable("darwinbox_full_roster", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id"),
  fullName: text("full_name"),
  rawData: jsonb("raw_data").notNull().$type<Record<string, unknown>>(),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export const darwinboxExitsTable = pgTable("darwinbox_exits", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id"),
  fullName: text("full_name"),
  rawData: jsonb("raw_data").notNull().$type<Record<string, unknown>>(),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export const teachosDeploymentTable = pgTable("teachos_deployment", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id"),
  instructorName: text("instructor_name"),
  rawData: jsonb("raw_data").notNull().$type<Record<string, unknown>>(),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

// Durable employee-ID bridge from the "TeachOS ID Reference" upload/sync
// (instructor_user_id -> employee_id, plus the name on file at the time).
// Previously this data was only ever applied as a one-time patch onto
// whatever instructorsTable rows already existed
// (reconcileTeachosEmployeeIdReference in lib/reconcile.ts) and then
// discarded — so a later TeachOS upload/sync had no way to use it and could
// only match people by fuzzy full-name string equality, creating a
// duplicate "needs_review" record for anyone whose TeachOS name didn't
// closely match their Darwin name. Persisting it here lets
// reconcileTeachos() consult it directly during matching instead.
export const teachosIdReferenceTable = pgTable("teachos_id_reference", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").unique(),
  employeeId: text("employee_id").notNull(),
  fullName: text("full_name"),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

// Aggregated per-instructor, per-course training-completion status, synced
// from the two "instructor learning status" BigQuery tables (see
// artifacts/api-server/src/lib/connectors/instructorLearningStatus.ts and
// artifacts/api-server/src/data/trainingCourseTaxonomy.ts, 2026-09-23, per
// request: track an instructor's OWN training/upskilling progress, distinct
// from the session-teaching completion the rest of this app already
// tracks). One row per (instructorUserId, courseKey) -- courseKey is a
// fixed slug from trainingCourseTaxonomy.ts (e.g. "react_js", "sql"), NOT a
// raw BigQuery course_title, since the taxonomy combines several
// near-duplicate real course_titles (e.g. "MongoDB" + "Mongo DB") into one
// tracked column. instructorUserId is BigQuery's own hex ID -- join against
// instructorsTable.teachosUserId to resolve a person (same key
// reconcileCapabilityManager() already uses), not stored as a foreign key
// here since a course-status row can arrive for an instructor_user_id this
// app hasn't matched to an employee_id yet.
//
// Full delete-then-insert on every sync (see storeTrainingStatus() in
// lib/storeRaw.ts) -- same convention as teachosDeploymentTable above, no
// unique constraint needed since the whole table is always replaced
// atomically inside one transaction.
export const instructorTrainingStatusTable = pgTable("instructor_training_status", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  courseKey: text("course_key").notNull(),
  trackGroup: text("track_group").notNull(),
  // "COMPLETED" | "IN_PROGRESS" | "NOT_STARTED" -- derived per (instructor,
  // course) from the unit-level completion_status rows: >=85% COMPLETED (was 95% until 2026-10-12) ->
  // COMPLETED (2026-09-23, per request, after real data showed the earlier
  // "literally every unit" rule producing near-zero completions -- see
  // fetchCourseStatusRows()'s own comment in instructorLearningStatus.ts),
  // all YET_TO_START (zero progress) -> NOT_STARTED, else -> IN_PROGRESS.
  // There is no ON_HOLD value coming from BigQuery (confirmed live,
  // 2026-09-23 -- completion_status only ever has those 3 values) -- see
  // the Training Stats page for how that's surfaced.
  status: text("status").notNull(),
  unitsTotal: integer("units_total").notNull().default(0),
  unitsCompleted: integer("units_completed").notNull().default(0),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

// "Taught in class" training (2026-10-19, per request): how much of each course an instructor has TAUGHT to students, a second view
// beside the learning-portal Training Stats above (which stays as it is). One row per (instructor, course they have taught). The
// session view's learning_portal_course_id is the same id as the training table's course_id, so each course taught to students has
// its own topics there; a topic counts as taught when one of the instructor's COMPLETED Lecture/Practice sessions under that course is
// titled like the topic or one of its units (see connectors/taughtTraining.ts). Built by the Training Status sync.
export const instructorTaughtCourseTable = pgTable("instructor_taught_course", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  courseId: text("course_id").notNull(),
  courseTitle: text("course_title").notNull(),
  // The course's subject: the teaching-course list first, then the Training Stats course list; "General" for orientation-type
  // courses; null when the course is on neither list.
  courseSubject: text("course_subject"),
  topicsTotal: integer("topics_total").notNull().default(0),
  topicsTaught: integer("topics_taught").notNull().default(0),
  taughtTopics: jsonb("taught_topics").$type<string[]>().notNull().default([]),
  sessionsCompleted: integer("sessions_completed").notNull().default(0),
  firstTaughtDate: date("first_taught_date"),
  lastTaughtDate: date("last_taught_date"),
  // Session-id based (2026-10-19, per request -- replaces the topic matching above, whose columns are no longer filled): every
  // curriculum session of a course has its own session_id, shared by every section that takes it. curriculumSessions = distinct
  // Lecture/Practice session ids scheduled for this course at the NIAT institutes this instructor teaches it at; completedSessions =
  // the distinct ones THEY completed; scheduledSessions = the distinct ones scheduled for them (completed + pending).
  curriculumSessions: integer("curriculum_sessions").notNull().default(0),
  completedSessions: integer("completed_sessions").notNull().default(0),
  scheduledSessions: integer("scheduled_sessions").notNull().default(0),
  institutes: jsonb("institutes").$type<string[]>().notNull().default([]),
  // Learning-portal course this course's content matches (Training Stats course key) and how well (% of its session titles found).
  portalCourseKey: text("portal_course_key"),
  portalMatchPct: integer("portal_match_pct").notNull().default(0),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});
export type InstructorTaughtCourse = typeof instructorTaughtCourseTable.$inferSelect;

// "Demos" view of Training Stats (2026-10-28, per request): for each instructor and lecture-list course, how many of the course's
// lectures they have recorded a DEMO on (niat_session_wise_qa_rating, evaluation_type DEMO, status Completed -- matched to the lecture by
// topic name, since the demo's topic ID is the QA tool's own ID), and the average QA score (final_score, 0-10) of all those demos.
// Fully replaced on every Training Status sync (connectors/demoTraining.ts).
export const instructorDemoCourseTable = pgTable("instructor_demo_course", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  courseKey: text("course_key").notNull(),
  courseTitle: text("course_title").notNull(),
  courseSubject: text("course_subject").notNull(),
  // "demo" (DEMO + TRAINING_DEMO) or "ai" (AI_ASSESSMENT + TRAINING_AI_ASSESSMENT), 2026-10-29.
  evaluationKind: text("evaluation_kind").notNull().default("demo"),
  lecturesTotal: integer("lectures_total").notNull().default(0),
  lecturesDemoed: integer("lectures_demoed").notNull().default(0),
  demos: integer("demos").notNull().default(0),
  scoreSum: doublePrecision("score_sum").notNull().default(0),
  scored: integer("scored").notNull().default(0),
  // 10-minute rule (2026-11-07, per request): recordings under 10 minutes (audio_duration) are counted but kept apart -- the cell shows
  // lectures covered and the average score of the 10+ minute ones; the hover note shows total / under 10 min / repeats.
  demosShort: integer("demos_short").notNull().default(0),
  lecturesLong: integer("lectures_long").notNull().default(0),
  scoreSumLong: doublePrecision("score_sum_long").notNull().default(0),
  scoredLong: integer("scored_long").notNull().default(0),
  // Repeats: evaluations on a lecture already covered (all / 10+ minutes only).
  repeats: integer("repeats").notNull().default(0),
  repeatsLong: integer("repeats_long").notNull().default(0),
  firstDemoDate: date("first_demo_date"),
  lastDemoDate: date("last_demo_date"),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});
export type InstructorDemoCourse = typeof instructorDemoCourseTable.$inferSelect;

// Daily copy of the Overview's "Exit data" list (2026-10-23, per request: "from now keep yesterday's list" -- the count went 21 -> 20 and
// there was no way to see who dropped off). One set of rows per IST day: today's set is refreshed every time the list is read (and after
// the daily sync), earlier days stay as they were last seen, so the Overview can show who was added / removed since the previous day.
export const exitCardSnapshotTable = pgTable("exit_card_snapshot", {
  id: serial("id").primaryKey(),
  snapshotDate: date("snapshot_date").notNull(),
  employeeId: text("employee_id"),
  fullName: text("full_name").notNull(),
  exitDate: date("exit_date"),
  dateOfExit: date("date_of_exit"),
  takenAt: timestamp("taken_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertInstructorTrainingStatusSchema = createInsertSchema(instructorTrainingStatusTable);
export type InstructorTrainingStatus = typeof instructorTrainingStatusTable.$inferSelect;
export type InsertInstructorTrainingStatus = z.infer<typeof insertInstructorTrainingStatusSchema>;

// Aggregated per-instructor "Contribution" -- actual session-teaching hours
// delivered, sourced from BigQuery's niat_instructor_session_schedule_details
// (see artifacts/api-server/src/lib/connectors/instructorContribution.ts,
// 2026-09-24, per request: replace the manual Contribution sheet Ankush used
// to upload with a live BigQuery source, covering both Instructors and
// Mentors -- "create a new tab for employee contribution, where we have
// data of instructors as well mentor data there"). One row per
// instructorUserId (already aggregated in BigQuery, not one row per raw
// session) -- join against instructorsTable.teachosUserId to resolve a
// person, same key reconcileCapabilityManager()/the Training Stats join
// already use, since a contribution row can arrive for an instructor_user_id
// this app hasn't matched to an employee_id yet.
//
// Only COMPLETED sessions count toward these totals (a PENDING/scheduled
// session hasn't actually happened yet, so it isn't "hours worked"). Minutes
// are summed from session_duration_in_mins_from_schedule_time (computed
// live from each session's actual start/end datetime) rather than the
// table's separate session_duration column, which sample data showed
// returning a flat 60 regardless of the real scheduled window -- see
// fetchContributionRows()'s own comment in instructorContribution.ts.
//
// lectureMinutes/practiceMinutes cover session_type = 'LECTURE' / 'PRACTICE'
// respectively; otherMinutes is every other session_type (EXAM, and
// anything else that shows up later) bucketed together, per request ("how
// many hours of lecture session and also practice hours and also other
// hours he has worked") -- a catch-all rather than an exhaustive enum list,
// so a session_type this app has never seen before still lands somewhere
// instead of being silently dropped.
//
// Full delete-then-insert on every sync, same convention as
// instructorTrainingStatusTable above.
export const instructorContributionTable = pgTable("instructor_contribution", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  lectureMinutes: integer("lecture_minutes").notNull().default(0),
  practiceMinutes: integer("practice_minutes").notNull().default(0),
  otherMinutes: integer("other_minutes").notNull().default(0),
  sessionsCompleted: integer("sessions_completed").notNull().default(0),
  // 2026-10-12, per request: how many of those sessions were Lecture vs Practice, and on how many distinct calendar days
  // the (Lecture + Practice) sessions were taken. Needs `pnpm --filter @workspace/db run push` after deploying.
  lectureSessions: integer("lecture_sessions").notNull().default(0),
  practiceSessions: integer("practice_sessions").notNull().default(0),
  sessionDays: integer("session_days").notNull().default(0),
  // Other sessions (2026-10-15, per request): completed sessions that are neither Lecture nor Practice (exams and any other type). From
  // now sessionsCompleted is the COMPLETE total (Lecture + Practice + Other) and sessionDays counts every day with any completed session.
  // Needs `pnpm --filter @workspace/db run push` after deploying.
  otherSessions: integer("other_sessions").notNull().default(0),
  // Deployment date (2026-10-13, per request): the date of the FIRST session ever scheduled for the instructor in
  // niat_instructor_session_schedule_details (any status). Needs `pnpm --filter @workspace/db run push` after deploying.
  deploymentDate: date("deployment_date"),
  // Batch coverage (2026-09-28, per request) -- every distinct batch_name
  // this instructor has taught a COMPLETED session for, all-time vs. the
  // last 30 days. Same array-column convention as instructorsTable's
  // `institutes` field above.
  allBatches: text("all_batches").array().notNull().default([]),
  recentBatches: text("recent_batches").array().notNull().default([]),
  // NIAT cohort year(s) (2026-09-29, per request) -- e.g. "NIAT 2025" /
  // "NIAT 2026" -- derived from allBatches via BATCH_NAME_TO_NIAT_COHORT
  // in instructorContribution.ts (business logic Ankush gave directly;
  // not something BigQuery's source table has a column for).
  niatCohorts: text("niat_cohorts").array().notNull().default([]),
  // Subject from sessions (2026-10-17, per request): completed sessions in the last 30 days per subject, worked out by matching each
  // session's course to the Training Stats course list (fetchSessionSubjects in instructorContribution.ts), e.g. {"Frontend": 42,
  // "DSA": 6}; "__unmatched" counts sessions whose course matched no subject. Shown beside Subject on the Contribution tab.
  sessionSubjects: jsonb("session_subjects").$type<Record<string, number>>().notNull().default({}),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

// Per-day contribution (2026-10-12, per request: a date filter on the Contribution tab). One row per instructor per
// calendar day on which they completed at least one session, so any from/to range can be summed at read time (see
// /reports/instructor-contribution?from=&to=). Same full delete-then-insert on every sync as the table above.
// Needs `pnpm --filter @workspace/db run push` after deploying.
export const instructorContributionDailyTable = pgTable("instructor_contribution_daily", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  sessionDate: date("session_date").notNull(),
  lectureMinutes: integer("lecture_minutes").notNull().default(0),
  practiceMinutes: integer("practice_minutes").notNull().default(0),
  otherMinutes: integer("other_minutes").notNull().default(0),
  lectureSessions: integer("lecture_sessions").notNull().default(0),
  practiceSessions: integer("practice_sessions").notNull().default(0),
  // Other (non Lecture / Practice) completed sessions that day (2026-10-15, per request). Needs the database push.
  otherSessions: integer("other_sessions").notNull().default(0),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export type InstructorContributionDaily = typeof instructorContributionDailyTable.$inferSelect;

// Demo and AI-assessment hours per instructor per day (2026-10-14, per request), synced from the BigQuery view
// z_niat_instructors_demo_qa_rating_details together with the Contribution sync. One row per instructor per session date per
// evaluation type ("DEMO" or "AI_ASSESSMENT"); seconds is the total recorded audio length of the Completed evaluations that day
// (one per session), evaluations is how many. Full delete-then-insert on every sync. Kept as its own table so a database that has
// not been pushed yet cannot break the Contribution tab -- it is read defensively. Needs `pnpm --filter @workspace/db run push`.
export const instructorEvaluationDailyTable = pgTable("instructor_evaluation_daily", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  sessionDate: date("session_date").notNull(),
  evaluationType: text("evaluation_type").notNull(),
  seconds: integer("seconds").notNull().default(0),
  evaluations: integer("evaluations").notNull().default(0),
  // Scores (2026-10-15, per request: average Demo / AI score): scoreSum is the sum of final_score (0-10) over the evaluations that day
  // that have a score, scored is how many of them have one -- average = total scoreSum / total scored over the chosen date range.
  scoreSum: doublePrecision("score_sum").notNull().default(0),
  scored: integer("scored").notNull().default(0),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

// Learning time per instructor per day (2026-10-15, per request), synced from the BigQuery view
// z_niat_instructor_day_wise_unit_wise_time_spent_details together with the Contribution sync. That view has one row per instructor
// per unit per day; seconds here is the SUM of datewise_total_time_spent_in_sec over all of that instructor's units on that date,
// units is how many distinct units they spent time on. Full delete-then-insert on every sync; read defensively like the evaluation
// table above. Needs `pnpm --filter @workspace/db run push`.
export const instructorTimeSpentDailyTable = pgTable("instructor_time_spent_daily", {
  id: serial("id").primaryKey(),
  instructorUserId: text("instructor_user_id").notNull(),
  activityDate: date("activity_date").notNull(),
  seconds: integer("seconds").notNull().default(0),
  units: integer("units").notNull().default(0),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertInstructorContributionSchema = createInsertSchema(instructorContributionTable);
export type InstructorContribution = typeof instructorContributionTable.$inferSelect;
export type InsertInstructorContribution = z.infer<typeof insertInstructorContributionSchema>;

// Movement Tracker (2026-10-09, per request): a running log of every movement raised for an instructor -- CM
// change, external move, DSA team, product move, deployment -- with a free-text remark (e.g. which Capability
// Manager it should change to) and an "Action Taken" mark (yes / no / not yet) filled in by whoever actions it.
// One row per movement, never overwritten, so the full history is kept. instructor_id points at the live
// instructors row; the name/employee ID are copied at logging time so a row stays readable if that row is ever
// rebuilt. Written from the Instructors tab (routes/movements.ts), not touched by any sync.
export const instructorMovementsTable = pgTable("instructor_movements", {
  id: serial("id").primaryKey(),
  instructorId: integer("instructor_id").notNull(),
  employeeId: text("employee_id"),
  fullName: text("full_name").notNull(),
  movementType: text("movement_type").notNull(),
  remark: text("remark").notNull(),
  requestedBy: text("requested_by").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  actionTaken: text("action_taken"),
  actionBy: text("action_by"),
  actionAt: timestamp("action_at", { withTimezone: true }),
});
export type InstructorMovement = typeof instructorMovementsTable.$inferSelect;

export const insertInstructorSchema = createInsertSchema(instructorsTable);
export const insertUploadSchema = createInsertSchema(uploadsTable);
export const insertDarwinboxActiveSchema = createInsertSchema(darwinboxActiveTable);
export const insertDarwinboxExitsSchema = createInsertSchema(darwinboxExitsTable);
export const insertDarwinboxFullRosterSchema = createInsertSchema(darwinboxFullRosterTable);
export const insertTeachosDeploymentSchema = createInsertSchema(teachosDeploymentTable);
export const insertTeachosIdReferenceSchema = createInsertSchema(teachosIdReferenceTable);
export type Instructor = typeof instructorsTable.$inferSelect;
export type InsertInstructor = z.infer<typeof insertInstructorSchema>;
export type Upload = typeof uploadsTable.$inferSelect;
export type InsertUpload = z.infer<typeof insertUploadSchema>;
export type DarwinboxActive = typeof darwinboxActiveTable.$inferSelect;
export type InsertDarwinboxActive = z.infer<typeof insertDarwinboxActiveSchema>;
export type DarwinboxExit = typeof darwinboxExitsTable.$inferSelect;
export type InsertDarwinboxExit = z.infer<typeof insertDarwinboxExitsSchema>;
export type DarwinboxFullRoster = typeof darwinboxFullRosterTable.$inferSelect;
export type InsertDarwinboxFullRoster = z.infer<typeof insertDarwinboxFullRosterSchema>;
export type TeachosDeployment = typeof teachosDeploymentTable.$inferSelect;
export type InsertTeachosDeployment = z.infer<typeof insertTeachosDeploymentSchema>;
export type TeachosIdReference = typeof teachosIdReferenceTable.$inferSelect;
export type InsertTeachosIdReference = z.infer<typeof insertTeachosIdReferenceSchema>;

// --- App login (Admin / Manager dashboard access) ---
// Two seeded accounts control what the deployed dashboard shows:
//  - "admin": every tab (Overview, Instructors, Darwin Breakdown, TeachOS
//    Breakdown, Source uploads).
//  - "manager": Overview + Instructors only (headcount and the
//    instructor/mentor/ops bifurcation) — no Darwin/TeachOS breakdown detail,
//    no uploads/sync. See requireRole() in
//    artifacts/api-server/src/middlewares/auth.ts for where this is enforced.
// This is unrelated to instructorsTable — that's faculty/instructor records,
// this is who may log into the CRM itself.
export const appUsersTable = pgTable("app_users", {
  id: serial("id").primaryKey(),
  // Always stored lowercased; compare against a lowercased input.
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  passwordSalt: text("password_salt").notNull(),
  fullName: text("full_name").notNull(),
  // "admin" | "manager" — see comment above.
  role: text("role").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  // 2026-12-22: accounts created from the ADMIN_EMAILS secret start with the shared initial password and must set their own on first sign-in.
  mustChangePassword: boolean("must_change_password").notNull().default(false),
});

// Opaque server-side session, looked up by the random token stored in the
// browser's httpOnly session_token cookie (see lib/auth.ts in api-server).
// Deliberately not a signed/JWT cookie — the token itself carries no claims,
// so there's nothing to sign; every request re-checks this row (and
// isActive/expiresAt) rather than trusting anything encoded client-side.
export const appSessionsTable = pgTable("app_sessions", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: integer("user_id").notNull().references(() => appUsersTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// Manual Date of joining (2026-10-14, per request): payroll-converted instructors (and anyone else Darwin has no joining date for)
// have no date in Darwin, so one is typed in on the Contribution tab and kept here, keyed by employee id. A separate small table on
// purpose: syncs and reconciles rebuild instructors/archive rows, and this must never be overwritten by them. Darwin's own date,
// when there is one, always wins; this only fills the gap. Used to work out the Training Duration column.
export const instructorManualJoiningTable = pgTable("instructor_manual_joining", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id").notNull().unique(),
  dateOfJoining: date("date_of_joining").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Employee ID aliases (2026-12-04, per request): payroll-converted instructors got Darwin access again under university-payroll employee IDs
// (UNI...). Their old NxtWave record (NW..., TeachOS account, sessions, archive) is merged into ONE person carrying the UNI ID; this table
// remembers the old NW ID so TeachOS rows that still say NW... are read as the UNI person (lib/reconcile.ts), and keeps the NxtWave date of
// joining (Darwin's date for a UNI ID is the UNIVERSITY joining date). Filled only by _tmp_merge_uni_nw.ts after a person confirms each pair.
export const employeeIdAliasesTable = pgTable("employee_id_aliases", {
  id: serial("id").primaryKey(),
  employeeId: text("employee_id").notNull().unique(), // the current ID, e.g. UNI0000013
  previousEmployeeId: text("previous_employee_id").notNull().unique(), // the old ID, e.g. NW0004155
  nxtwaveJoiningDate: date("nxtwave_joining_date"), // e.g. 2025-04-07 (from the old record / its Darwin exit record)
  mergedAt: timestamp("merged_at", { withTimezone: true }).notNull().defaultNow(),
  note: text("note"),
  // The old NxtWave record's values at the merge (2026-12-07): the Archive shows them next to the current ones wherever they differ.
  previousValues: jsonb("previous_values").$type<Record<string, string | null>>(),
});

export const insertAppUserSchema = createInsertSchema(appUsersTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertAppSessionSchema = createInsertSchema(appSessionsTable).omit({ id: true, createdAt: true });
export type AppUser = typeof appUsersTable.$inferSelect;
export type InsertAppUser = z.infer<typeof insertAppUserSchema>;
export type AppSession = typeof appSessionsTable.$inferSelect;
export type InsertAppSession = z.infer<typeof insertAppSessionSchema>;
