// Permanent instructor archive (2026-09-28, per request: "every time an
// instructor is converted to payroll, his darwin box is getting deleted...
// the only information we're going to have about that payroll instructor is
// in the teachos data... create a whole table where we store all the
// instructor data, even if they're exited"). See instructorArchiveTable's
// own comment in lib/db/src/schema/index.ts for the storage side of this.
//
// Called once at the end of every recomputeStatuses() run (lib/reconcile.ts)
// -- so it runs on the exact same cadence as every Darwin/TeachOS sync,
// manual "Sync Now" clicks and the scheduled background sync alike, per
// request ("all this data will be updated every day").
//
// Every instructorsTable data column is mirrored here, split into two
// treatments:
//   - LIVE-STATUS fields (inDarwin, inTeachos, computedStatus,
//     classification, classificationReason, exitFlag, exitFlagStatus,
//     exitFlagDate, inDarwinFullRoster, deploymentStatus,
//     payrollCandidateMatched, fullName) are copied verbatim every time,
//     even when that means overwriting with null/false -- these are
//     recomputed fresh on every reconcile and a null/false value is a real
//     state (e.g. "no override applies right now"), not data loss.
//   - Everything else (raw Darwin/TeachOS fields, manual-entry fields,
//     exit-derived gap-fill fields, Subject/area classification) is only
//     ever overwritten when the live row actually has a populated value --
//     see keep()/isAbsent() below. A field that's gone null or empty on the
//     live side (most commonly: every Darwin-sourced field, once someone's
//     Darwin record disappears on payroll conversion) simply keeps
//     whatever was archived from the last time it WAS populated.
// No code path here (or anywhere else in the app) ever deletes a row from
// this table -- its row count can only grow.
import { eq } from "drizzle-orm";
import { instructorArchiveTable, instructorsTable, instructorContributionTable, instructorTrainingStatusTable, darwinboxExitsTable, instructorManualJoiningTable } from "@workspace/db";
import { sdb as db } from "./syncContext";
import { toISODate } from "./reconcile";
import { isPinnedConfirmedInstructor } from "../data/classificationOverrides";

type LiveRow = typeof instructorsTable.$inferSelect;
type ArchiveRow = typeof instructorArchiveTable.$inferSelect;

// "Absent" for coalescing purposes: SQL null, OR an empty array --
// `institutes` defaults to [] rather than null, so a genuinely empty
// deployment list must count as "nothing new to record" too, otherwise
// someone who's lost their TeachOS deployment would have their Campus
// history erased here the same way it's blanked on the live row.
function isAbsent(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

// Picks the live value when it's actually populated, otherwise keeps
// whatever's already archived.
function keep<T>(liveValue: T, archivedValue: T): T {
  return isAbsent(liveValue) ? archivedValue : liveValue;
}

// Gender and Subject protection (2026-10-13, per request: "we also need gender and the subject of an instructor that he is
// teaching ... save it up in the instructor archive and then use it later when they're converted to payroll"). While the person
// is in Darwin, Darwin is the source of truth, so the archive is refreshed from it. Once they are NOT in Darwin (payroll
// conversion), the live row's gender/subject get re-derived from weaker sources (exit record, TeachOS category), and a plain
// keep() would let those overwrite the Darwin value. So for a person outside Darwin the value already archived wins, and the
// live value is only used to fill a gap.
function keepFromDarwin<T>(inDarwin: boolean, liveValue: T, archivedValue: T): T {
  if (inDarwin) return keep(liveValue, archivedValue);
  return isAbsent(archivedValue) ? liveValue : archivedValue;
}

// Archive scope (2026-10-06, per request: today's department is the
// baseline, new joiners get added, leavers stay, and anyone who left before
// the baseline is never brought in). A person is "in scope" the first time
// this returns true for their LIVE row, and archiveInstructors() below then
// sets instructorArchiveTable.inArchiveScope permanently. This is the same
// five-way department-membership test the live Instructors tab's
// departmentRows uses (computeDepartmentAndExceptionRows in
// routes/reports.ts): Darwin instructors, TeachOS-only payroll-converted,
// TeachOS-only needs-review, mentors, ops team. Kept as a separate copy
// here because lib/ can't import from routes/ (reconcile.ts -> this file ->
// routes/reports.ts -> reconcile.ts would be a cycle) -- if that test ever
// changes there, change it here too.
const isConfirmedDespiteFullRoster = (row: LiveRow): boolean => isPinnedConfirmedInstructor(row);

// Exit date of a live row whose Darwinbox exit record is Approved, else null.
function approvedExitDate(row: LiveRow): string | null {
  return (row.exitFlagStatus ?? "").trim().toLowerCase() === "approved" ? row.exitFlagDate ?? null : null;
}

// `grantTeachosOnlyScope` (2026-10-08): the two TeachOS-only branches below
// (payroll_converted and needs-review) must NOT hand out the permanent
// in-scope marker from a TeachOS sync. A brand-new TeachOS instructor is
// created as a TeachOS-only row, and only the next Darwin sync links them to
// their Darwin record (reconcileDarwinFullRosterFallback). In between, anyone
// whose Darwin record is in another department (Robotics, Operations,
// Physical AI & Robotics, ...) briefly looked like a department member, got
// flagged for good, and then dropped out of the Instructors tab -- 11 such
// people sat in the archive as "Active" with no exit record. So TeachOS-only
// people are only flagged by a pass that follows a Darwin sync, after the
// Darwin match has had its chance. Darwin-matched instructors, mentors and the
// ops team are flagged on any pass, as before.
function isDepartmentMember(liveRow: LiveRow, grantTeachosOnlyScope = true): boolean {
  // Pinned edge case (NW0005068): treated as an ordinary tech instructor on
  // every sync, even if today's Darwin/TeachOS match dropped her.
  const row: LiveRow = isConfirmedDespiteFullRoster(liveRow)
    ? { ...liveRow, inDarwin: true, inDarwinFullRoster: true, classification: null, deptBucket: liveRow.deptBucket === "non_tech" ? "non_tech" : "tech" }
    : liveRow;
  const darwinInstructor = row.inDarwin && (!row.inDarwinFullRoster || isConfirmedDespiteFullRoster(row)) && !row.classification && (row.deptBucket === "tech" || row.deptBucket === "non_tech");
  const teachosOnly = grantTeachosOnlyScope && row.inTeachos && !row.inDarwin;
  const payrollConverted = teachosOnly && row.classification === "payroll_converted";
  const needsReview = teachosOnly
    && row.classification !== "excluded_other_department"
    && row.classification !== "excluded_non_department_team"
    && row.classification !== "iit_kharagpur_team"
    && row.classification !== "payroll_converted";
  const mentor = row.inDarwin && !row.inDarwinFullRoster && row.classification === "mentor";
  const opsTeam = row.classification === "excluded_ops_managers";
  return darwinInstructor || payrollConverted || needsReview || mentor || opsTeam;
}

function findArchiveMatch(archived: ArchiveRow[], row: LiveRow): { match: ArchiveRow | undefined; matchedBy: string | null } {
  if (row.employeeId) {
    const match = archived.find((item) => item.employeeId === row.employeeId);
    if (match) return { match, matchedBy: "employee_id" };
  }
  if (row.teachosUserId) {
    const match = archived.find((item) => item.teachosUserId === row.teachosUserId);
    if (match) return { match, matchedBy: "teachos_user_id" };
  }
  // No name match (2026-11-09, per request: employee ID only) -- a person with neither ID is not linked to an archive entry.
  return { match: undefined, matchedBy: null };
}

// Date of joining in the archive (2026-11-05, per request: "in the Instructor Archive also store the joining date of instructors").
// Darwin's date is archived as before. For people Darwin never gave a date to (payroll-converted instructors) or who left before the
// archive kept it, the date is filled from -- in this order -- their Darwin exit record's "Date Of Joining" (newest record with a usable
// date), then the date typed in by hand on the Contribution tab (instructor_manual_joining). Once stored it stays, like every archived
// field. Same header matching as joiningDateOfExitRecord() in routes/reports.ts (lib cannot import routes) -- keep the two in step.
const JOINING_HEADERS = new Set(["dateofjoining", "doj", "joiningdate", "dateofjoin", "dateofjoiningdoj"]);
function joiningDateOf(rawData: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(rawData ?? {})) {
    if (value === null || value === undefined) continue;
    if (!JOINING_HEADERS.has(key.toLowerCase().replace(/[^a-z]/g, ""))) continue;
    const iso = toISODate(String(value).trim());
    if (iso && iso >= "1990-01-01" && iso <= new Date().toISOString().slice(0, 10)) return iso;
  }
  return null;
}
async function loadJoiningFallback(): Promise<Map<string, string>> {
  const byEmployee = new Map<string, string>();
  try {
    const newest = new Map<string, number>();
    for (const x of await db.select({ id: darwinboxExitsTable.id, employeeId: darwinboxExitsTable.employeeId, rawData: darwinboxExitsTable.rawData }).from(darwinboxExitsTable)) {
      if (!x.employeeId) continue;
      const iso = joiningDateOf(x.rawData as Record<string, unknown>);
      if (iso && x.id > (newest.get(x.employeeId) ?? -1)) { newest.set(x.employeeId, x.id); byEmployee.set(x.employeeId, iso); }
    }
  } catch (err) {
    console.warn("[archive] could not read exit records for joining dates:", (err as Error).message);
  }
  try {
    for (const m of await db.select().from(instructorManualJoiningTable)) if (!byEmployee.has(m.employeeId)) byEmployee.set(m.employeeId, m.dateOfJoining);
  } catch (err) {
    console.warn("[archive] instructor_manual_joining not readable (run the database push):", (err as Error).message);
  }
  return byEmployee;
}

export async function archiveInstructors(options: { grantTeachosOnlyScope?: boolean } = {}): Promise<{ created: number; updated: number }> {
  const grantTeachosOnlyScope = options.grantTeachosOnlyScope ?? true;
  const liveRows = await db.select().from(instructorsTable);
  const archivedRows = await db.select().from(instructorArchiveTable);
  let created = 0;
  let updated = 0;
  const joiningFallback = await loadJoiningFallback();
  const joiningOf = (employeeId: string | null) => (employeeId ? joiningFallback.get(employeeId) ?? null : null);

  for (const row of liveRows) {
    const { match, matchedBy } = findArchiveMatch(archivedRows, row);
    // teachos_user_id is unique in the archive too. If a different archive row still
    // holds this person's TeachOS ID (an old name-only twin), release it so the real
    // row can take it -- otherwise the whole sync would fail on the duplicate.
    if (row.teachosUserId) {
      const holder = archivedRows.find((item) => item.teachosUserId === row.teachosUserId && item.id !== match?.id);
      if (holder) {
        await db.update(instructorArchiveTable).set({ teachosUserId: null }).where(eq(instructorArchiveTable.id, holder.id));
        holder.teachosUserId = null;
      }
    }

    const inScopeNow = isDepartmentMember(row, grantTeachosOnlyScope);

    if (!match) {
      const [inserted] = await db.insert(instructorArchiveTable).values({
        inArchiveScope: inScopeNow,
        employeeId: row.employeeId,
        teachosUserId: row.teachosUserId,
        fullName: row.fullName,
        orgEmail: row.orgEmail,
        mobile: row.mobile,
        dateOfJoining: row.dateOfJoining ?? joiningOf(row.employeeId),
        department: row.department,
        subDepartment: row.subDepartment,
        designation: row.designation,
        directManager: row.directManager,
        workLocation: row.workLocation,
        workspace: row.workspace,
        gender: row.gender,
        manualGender: row.manualGender,
        currentState: row.currentState,
        currentCity: row.currentCity,
        darwinEmployeeStatus: row.darwinEmployeeStatus,
        inDarwin: row.inDarwin,
        inTeachos: row.inTeachos,
        teachosRole: row.teachosRole,
        teachosCategory: row.teachosCategory,
        teachosManager: row.teachosManager,
        enrolledPlans: row.enrolledPlans,
        manualCapabilityManager: row.manualCapabilityManager,
        institutes: row.institutes,
        computedStatus: row.computedStatus,
        manualStatus: row.manualStatus,
        exitDate: row.exitDate ?? approvedExitDate(row),
        convertedUniversityName: row.convertedUniversityName,
        notes: row.notes,
        classification: row.classification,
        classificationReason: row.classificationReason,
        exitFlag: row.exitFlag,
        exitFlagStatus: row.exitFlagStatus,
        exitFlagDate: row.exitFlagDate,
        exitVerification: row.exitVerification,
        exitVerificationAt: row.exitVerificationAt,
        inDarwinFullRoster: row.inDarwinFullRoster,
        deptBucket: row.deptBucket,
        deptArea: row.deptArea,
        manualDeptArea: row.manualDeptArea,
        exitDepartment: row.exitDepartment,
        exitDesignation: row.exitDesignation,
        exitGender: row.exitGender,
        deploymentStatus: row.deploymentStatus,
        payrollCandidateMatched: row.payrollCandidateMatched,
        payrollCandidateNote: row.payrollCandidateNote,
      }).returning();
      archivedRows.push(inserted);
      created += 1;
      continue;
    }

    await db.update(instructorArchiveTable).set({
      // -- sticky: kept unless the live row has a real value --
      employeeId: keep(row.employeeId, match.employeeId),
      teachosUserId: keep(row.teachosUserId, match.teachosUserId),
      orgEmail: keep(row.orgEmail, match.orgEmail),
      mobile: keep(row.mobile, match.mobile),
      dateOfJoining: keep(row.dateOfJoining, match.dateOfJoining) ?? joiningOf(row.employeeId ?? match.employeeId),
      department: keep(row.department, match.department),
      subDepartment: keep(row.subDepartment, match.subDepartment),
      designation: keep(row.designation, match.designation),
      directManager: keep(row.directManager, match.directManager),
      workLocation: keep(row.workLocation, match.workLocation),
      workspace: keep(row.workspace, match.workspace),
      gender: keepFromDarwin(row.inDarwin, row.gender, match.gender),
      manualGender: keep(row.manualGender, match.manualGender),
      currentState: keep(row.currentState, match.currentState),
      currentCity: keep(row.currentCity, match.currentCity),
      darwinEmployeeStatus: keep(row.darwinEmployeeStatus, match.darwinEmployeeStatus),
      teachosRole: keep(row.teachosRole, match.teachosRole),
      teachosCategory: keep(row.teachosCategory, match.teachosCategory),
      teachosManager: keep(row.teachosManager, match.teachosManager),
      enrolledPlans: keep(row.enrolledPlans, match.enrolledPlans),
      manualCapabilityManager: keep(row.manualCapabilityManager, match.manualCapabilityManager),
      institutes: keep(row.institutes, match.institutes),
      manualStatus: keep(row.manualStatus, match.manualStatus),
      // Remember Approved exits (2026-10-06, per request: "whoever exit data
      // is approved, get their data"): Darwinbox's exits report is replaced
      // wholesale on every sync, so a record it later drops would otherwise
      // turn an exited person back to Active. The first time a live row
      // carries an Approved exit, stamp its date into this sticky field.
      exitDate: keep(row.exitDate, match.exitDate) ?? approvedExitDate(row),
      convertedUniversityName: keep(row.convertedUniversityName, match.convertedUniversityName),
      notes: keep(row.notes, match.notes),
      // Live-status field (2026-10-08): mirrored verbatim, null included, so the
      // archive's Status (Active / SNP / Exited) follows the Capability Manager's
      // current Employee Status entry instead of a stale one.
      exitVerification: row.exitVerification,
      exitVerificationAt: row.exitVerificationAt,
      deptBucket: keep(row.deptBucket, match.deptBucket),
      deptArea: keepFromDarwin(row.inDarwin, row.deptArea, match.deptArea),
      manualDeptArea: keep(row.manualDeptArea, match.manualDeptArea),
      exitDepartment: keep(row.exitDepartment, match.exitDepartment),
      exitDesignation: keep(row.exitDesignation, match.exitDesignation),
      exitGender: keep(row.exitGender, match.exitGender),
      payrollCandidateNote: keep(row.payrollCandidateNote, match.payrollCandidateNote),
      // -- live-status: always overwritten verbatim, null/false included --
      fullName: row.fullName,
      inDarwin: row.inDarwin,
      inTeachos: row.inTeachos,
      computedStatus: row.computedStatus,
      classification: row.classification,
      classificationReason: row.classificationReason,
      exitFlag: row.exitFlag,
      exitFlagStatus: row.exitFlagStatus,
      exitFlagDate: row.exitFlagDate,
      inDarwinFullRoster: row.inDarwinFullRoster,
      deploymentStatus: row.deploymentStatus,
      payrollCandidateMatched: row.payrollCandidateMatched,
      // -- archive bookkeeping --
      // Sticky: once true, never flipped back (a person who leaves the
      // department stays in the archive, per the "nobody is ever removed"
      // rule).
      inArchiveScope: match.inArchiveScope || inScopeNow,
      archiveMatchedBy: matchedBy,
      lastSyncedAt: new Date(),
    }).where(eq(instructorArchiveTable.id, match.id));
    updated += 1;
  }

  // TeachOS-side data (contribution, cohorts, training) -- see the function below.
  await snapshotTeachosDataIntoArchive();

  // Archived people with no live row any more (left long ago) and still no joining date: fill it from the exit record / manual date.
  for (const a of await db.select({ id: instructorArchiveTable.id, employeeId: instructorArchiveTable.employeeId, dateOfJoining: instructorArchiveTable.dateOfJoining }).from(instructorArchiveTable)) {
    const fill = !a.dateOfJoining ? joiningOf(a.employeeId) : null;
    if (fill) { await db.update(instructorArchiveTable).set({ dateOfJoining: fill }).where(eq(instructorArchiveTable.id, a.id)); updated++; }
  }
  return { created, updated };
}

// Contribution + training snapshot (2026-10-13, per request: "everything that we have in the instructor tab ... should be
// saved in the instructor archive"). Copies each person's contribution totals, NIAT cohorts, batches, deployment date and
// per-course training status from the live tables (keyed by TeachOS user id) onto their archive row. STICKY, same rule as
// the Darwin fields above: a person with no rows in the live tables right now (left TeachOS, or BigQuery stopped returning
// them) keeps whatever was archived last time. Runs at the end of every archive pass and after the contribution and
// training syncs, because those two syncs run on their own, not as part of the Darwin/TeachOS reconcile.
export async function snapshotTeachosDataIntoArchive(): Promise<{ updated: number }> {
  const archived = await db.select({ id: instructorArchiveTable.id, teachosUserId: instructorArchiveTable.teachosUserId }).from(instructorArchiveTable);
  const withTeachos = archived.filter((row) => !!row.teachosUserId);
  if (withTeachos.length === 0) return { updated: 0 };

  const contributionRows = await db.select().from(instructorContributionTable);
  const contributionById = new Map(contributionRows.map((c) => [c.instructorUserId, c]));
  const trainingRows = await db.select().from(instructorTrainingStatusTable);
  const trainingById = new Map<string, NonNullable<ArchiveRow["trainingSnapshot"]>>();
  for (const t of trainingRows) {
    const list = trainingById.get(t.instructorUserId) ?? [];
    list.push({ course_key: t.courseKey, track_group: t.trackGroup, status: t.status, units_total: t.unitsTotal, units_completed: t.unitsCompleted });
    trainingById.set(t.instructorUserId, list);
  }

  let updated = 0;
  for (const row of withTeachos) {
    const contribution = contributionById.get(row.teachosUserId!);
    const training = trainingById.get(row.teachosUserId!);
    if (!contribution && !training) continue;
    const set: Partial<typeof instructorArchiveTable.$inferInsert> = {};
    if (contribution) {
      set.niatCohorts = contribution.niatCohorts;
      set.allBatches = contribution.allBatches;
      set.lectureMinutes = contribution.lectureMinutes;
      set.practiceMinutes = contribution.practiceMinutes;
      set.otherMinutes = contribution.otherMinutes;
      set.sessionsCompleted = contribution.sessionsCompleted;
      set.lectureSessions = contribution.lectureSessions;
      set.practiceSessions = contribution.practiceSessions;
      set.sessionDays = contribution.sessionDays;
      if (contribution.deploymentDate) set.deploymentDate = contribution.deploymentDate;
    }
    if (training) set.trainingSnapshot = training;
    await db.update(instructorArchiveTable).set(set).where(eq(instructorArchiveTable.id, row.id));
    updated += 1;
  }
  return { updated };
}
