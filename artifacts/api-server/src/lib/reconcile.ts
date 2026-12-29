// Name-matching + reconciliation logic — extracted out of routes/uploads.ts
// (unchanged) so routes/sync.ts (live Darwinbox/BigQuery sync) can reuse the
// exact same matching behavior instead of duplicating it. Manual CSV/XLSX
// uploads and live API syncs now both go through these same functions, so
// behavior stays identical regardless of where the rows came from.

import { and, eq } from "drizzle-orm";
import { instructorsTable, darwinboxExitsTable, teachosIdReferenceTable, uploadsTable, darwinboxFullRosterTable, darwinboxActiveTable, employeeIdAliasesTable, instructorArchiveTable, instructorMovementsTable, instructorManualJoiningTable } from "@workspace/db";
import { sdb as db, inSavepoint } from "./syncContext";
import { NEEDS_REVIEW_TEACHOS_ONLY, TEACHOS_ONLY_UNREVIEWED } from "../data/classificationOverrides";
import { hasConfirmedInstructorDesignation, EXCLUDED_EMPLOYEES, type ExcludedOverride, OTHER_DEPARTMENT_EMPLOYEES, type OtherDepartmentOverride } from "../data/classificationOverrides";
import { VALID_CAPABILITY_MANAGERS, CAPABILITY_MANAGER_ALIASES, CAPABILITY_MANAGER_BY_USER_ID } from "../data/validCapabilityManagers";
import { classifyDepartment, classifyDeployment, subjectFromDesignation, subjectFromTeachosCategory } from "./departmentTaxonomy";
import { archiveInstructors } from "./archiveInstructors";

export type SheetRow = Record<string, unknown>;

export const cell = (row: SheetRow, ...keys: string[]) => {
  const found = Object.entries(row).find(([key]) => keys.some((candidate) => key.trim().toLowerCase() === candidate.toLowerCase()));
  return found?.[1] === undefined || found[1] === null ? null : String(found[1]).trim() || null;
};

export const normalize = (value: string) => value.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

// EMPLOYEE ID ONLY (2026-11-09, per request: "whenever we map any instructor or get data, map it using employee ID only"). The
// full-name fallback is removed: it linked a TeachOS instructor to a different Darwin employee with the same name (NW2000452 got a
// Business Development Associate's Darwin details and exit record). No ID -> no match; `name` is kept only so callers don't change.
export const findMatch = (rows: Array<typeof instructorsTable.$inferSelect>, _name: string | null, employeeId?: string | null) => {
  if (!employeeId) return undefined;
  const id = employeeId.trim().toUpperCase();
  return rows.find((item) => (item.employeeId ?? "").trim().toUpperCase() === id);
};

// --- TeachOS instructor-count classification -------------------------------
// Applies the maintained override lists (../data/classificationOverrides.ts)
// plus live Darwinbox exit-record matching on top of whatever
// reconcileDarwin/reconcileTeachos/reconcileExits already wrote. See
// TEACHOS_INSTRUCTOR_COUNT_RULES.md for the narrative rule this encodes.

type InstructorRow = typeof instructorsTable.$inferSelect;

// teachosUserId first (exact match against TeachOS's stable instructor_user_id);
// then employeeId (exact match, when both sides carry one); only falls back
// to a normalized full-name match for an override entry that names no
// employeeId at all. That last fallback used to apply unconditionally,
// which let one override entry silently catch a completely different
// person who merely shared the same full name — e.g. NW0007365 "Shaik
// Musharaf" was being wrongly matched (and excluded) by an entry meant for
// NW0005088, a different "Shaik Musharaf" (2026-09-04). An employeeId
// present on both sides is authoritative enough to rule that out entirely.
function findOverride<T extends { teachosUserId?: string; employeeId?: string; fullName: string }>(row: InstructorRow, list: T[]): T | undefined {
  if (row.teachosUserId) {
    const byId = list.find((entry) => entry.teachosUserId && entry.teachosUserId === row.teachosUserId);
    if (byId) return byId;
  }
  if (row.employeeId) {
    const byEmployeeId = list.find((entry) => entry.employeeId && entry.employeeId === row.employeeId);
    if (byEmployeeId) return byEmployeeId;
  }
  const normalizedRowName = normalize(row.fullName);
  return list.find((entry) => !entry.employeeId && normalize(entry.fullName) === normalizedRowName);
}

interface ExitInfo {
  status: string | null;
  exitDate: string | null;
  // The exit record's "Date Of Exit" = last working day (exitDate above is the
  // day the request was raised).
  lastWorkingDate: string | null;
  // Department/Designation/Gender straight off the exit record itself
  // (2026-09-21, per request: "get missing data of payroll converted
  // instructors ... get that data from the exit, map the payroll instructors
  // with there employee_id with the whole exit data") — same Darwinbox-
  // sourced field names reconcileDarwin()/reconcileCapabilityManager() read
  // elsewhere in this file ("Designation"/"Gender"), plus the "Current
  // Department"/"Top Department" aliases confirmed real for this specific
  // table (see reports.ts's darwin-exit-details route). Populated for every
  // exit record regardless of who matches it; recomputeStatuses() below
  // decides who actually gets to use it (isTeachosOnlyLeftover only).
  department: string | null;
  designation: string | null;
  gender: string | null;
}

// Darwinbox exit records don't carry a stable numeric ordering we can trust
// across sources, and "Exit Date" strings come from Darwinbox as-is (same
// caveat as instructorsTable.exitDate elsewhere in this file — no format
// normalization is done, consistent with the rest of this codebase). This
// parses just well enough to pick a "most recent" record per person when
// more than one comes back (e.g. a resignation that was Approved and later
// Rejected, or Revoked and later re-Approved) — falls back to whichever
// record was inserted last (highest id) when dates can't be compared.
export function parseLooseDate(value: string | null): number {
  if (!value) return -Infinity;
  const iso = Date.parse(value);
  if (!Number.isNaN(iso)) return iso;
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/.exec(value.trim());
  if (dmy) {
    const [, d, m, y] = dmy;
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    const parsed = new Date(year, Number(m) - 1, Number(d)).getTime();
    if (!Number.isNaN(parsed)) return parsed;
  }
  return -Infinity;
}

// Converts a "DD-MM-YYYY" (or "DD/MM/YYYY") string from Darwinbox into the
// ISO "YYYY-MM-DD" format Postgres date columns require. Darwinbox's exit
// report emits dates day-first (e.g. "31-08-2025"), which Postgres's
// default month-first date parser rejects once the day exceeds 12 — exactly
// the failure the live exits sync hit. Returns null for anything that isn't
// a recognizable calendar date, so a bad value is dropped, not crashed on.
export function toISODate(value: string | null): string | null {
  if (!value) return null;
  // A trailing time ("31-08-2025 00:00:00", "2025-08-31T00:00:00Z") is ignored.
  const trimmed = value.trim().replace(/[T\s]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm|z)?$/i, "");
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  // Month-name dates ("05-Oct-2026", "5 Oct 2026", "Oct 5, 2026") -- 2026-10-10, per request to read the exit data's Date Of Exit whatever its format.
  if (/[A-Za-z]{3}/.test(trimmed)) {
    const named = Date.parse(`${trimmed.replace(/(\d)(st|nd|rd|th)\b/i, "$1").replace(/-/g, " ")} UTC`);
    if (!Number.isNaN(named)) return new Date(named).toISOString().slice(0, 10);
  }
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(trimmed);
  if (!dmy) return null;
  const [, d, m, y] = dmy;
  const day = Number(d);
  const month = Number(m);
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

// The exit record's "Date Of Exit" = the person's last working day. It comes
// from one of the Darwinbox enrichment reports (DBX_CHECK_ENRICH_REPORT_IDS in
// connectors/darwinboxExits.ts), merged onto the record under that report's own
// header. ONLY that exact column is read (2026-10-07, per request: "if it is
// blank in the data, take it as blank only"). An earlier version also accepted
// look-alike headers (Last Working Day, LWD, ...) and returned the request date
// for pending resignations -- never "Exit Date" or any other fallback.
function lastWorkingDateOf(rawData: Record<string, unknown>): string | null {
  // ONLY Darwin's "Date Of Exit" (2026-11-11, per request). The "Lwd As Per Notice Period" backup added on 2026-11-09 is removed: it
  // is a projected date that Darwin fills even while the exit is still Pending With Approver, so pending people got a date of exit
  // and landed on the Remove access list. No date of exit in the exit data = no date of exit anywhere (a date typed in FCC still wins).
  return cell(rawData, "Date Of Exit", "date_of_exit");
}

// Builds a lookup of the single most-recent exit record per person, by
// employeeId ONLY, from whatever's currently in darwinboxExitsTable (fully
// replaced on every live exits sync — see storeRaw.ts). Any hit here means
// "flag, don't subtract" per the standing rule — this person still counts
// as an instructor, they're just annotated.
//
// Name-based fallback matching was REMOVED here (2026-09-27, per request:
// "only map the instructors with the same employee id not the names"),
// after cross-checking the Instructors tab's Exception queue against Darwin
// Exit Details turned up real false positives from it: several currently
// active instructors were being exit-flagged purely because an unrelated
// former employee happened to share their exact full name (e.g. a
// "Shrinath Salunke" who exited in Nov 2025 under a different employee ID
// than the currently active instructor of the same name), plus at least one
// case of an employee ID itself being reused across two different real
// people over time (matching by ID alone doesn't fully protect against
// that, but it's a much narrower risk than matching by name, which any two
// unrelated people can share). Employee ID is treated as the only reliable
// join key between the two systems now — a person with no employeeId on
// file simply never gets exit-flagged, rather than risking a wrong match.
async function loadLatestExitsByPerson(): Promise<{ byEmployeeId: Map<string, ExitInfo> }> {
  const exits = await db.select().from(darwinboxExitsTable);
  const byEmployeeId = new Map<string, { info: ExitInfo; rank: number; id: number }>();
  // Date Of Exit fallback (2026-10-10, per request): when the winning record has no "Date Of Exit" value (the
  // enrichment report only merged it onto another record of the same person), use the newest other non-Revoked /
  // non-Rejected record of that employee that does have one.
  const lastWorkingFallback = new Map<string, { value: string; rank: number; id: number }>();
  for (const exit of exits) {
    if (!exit.employeeId) continue;
    const status = cell(exit.rawData, "Status", "status");
    const exitDate = cell(exit.rawData, "Exit Date", "exit_date");
    // "Current Department"/"Current Designation" now checked FIRST, ahead of
    // the plain "Department"/"Designation" fields (2026-09-24, per request:
    // department/designation for payroll-converted instructors should come
    // from the exit record's Current fields, not the possibly-stale plain
    // ones). Safe to change here rather than scoping it further down in
    // recomputeStatuses(): department/designation off this ExitInfo are only
    // ever read for the isTeachosOnlyLeftover (payroll-converted) population
    // — see the exitDeptInfo/classification block below — so this priority
    // flip only affects payroll-converted instructors, nobody else.
    const department = cell(exit.rawData, "Current Department", "Department", "Top Department", "department");
    const designation = cell(exit.rawData, "Current Designation", "Designation", "designation");
    const gender = cell(exit.rawData, "Gender", "gender");
    const lastWorkingDate = lastWorkingDateOf(exit.rawData);
    const info: ExitInfo = { status, exitDate, lastWorkingDate, department, designation, gender };
    const rank = parseLooseDate(exitDate);
    const candidate = { info, rank, id: exit.id };
    const normalizedForFallback = (status ?? "").trim().toLowerCase();
    if (lastWorkingDate && normalizedForFallback !== "revoked" && normalizedForFallback !== "rejected") {
      const existingFallback = lastWorkingFallback.get(exit.employeeId);
      if (!existingFallback || rank > existingFallback.rank || (rank === existingFallback.rank && exit.id > existingFallback.id)) lastWorkingFallback.set(exit.employeeId, { value: lastWorkingDate, rank, id: exit.id });
    }
    // "Most recent record wins" is decided across EVERY status here,
    // including Revoked/Rejected -- see the Revoked/Rejected check below for
    // why those two are excluded only AFTER this ranking, not before it.
    const isNewer = (existing?: { rank: number; id: number }) => !existing || rank > existing.rank || (rank === existing.rank && exit.id > existing.id);
    if (isNewer(byEmployeeId.get(exit.employeeId))) byEmployeeId.set(exit.employeeId, candidate);
  }
  // Revoked and Rejected both mean this particular separation request never
  // actually took effect -- Revoked was cancelled/withdrawn after being
  // raised, Rejected was declined outright. Checked against the WINNING
  // (most recent) record per employee here, not used to exclude candidate
  // records from the ranking above (2026-09-28, fixed same day per
  // follow-up: "if the most recent record on the exit data is reject also
  // dont add in the exception") -- an earlier version of this function
  // skipped Revoked/Rejected records before ranking, which could wrongly
  // resurface an OLDER, stale Approved/Pending record as "the" exit whenever
  // someone's actual most recent record was Revoked/Rejected. Now: find the
  // single most recent record regardless of status, then only treat it as a
  // real exit if THAT record isn't Revoked/Rejected. Someone whose most
  // recent record is Revoked/Rejected gets no exit flag at all; someone
  // whose most recent record is anything else (Approved, Pending With
  // Approver, etc.) is flagged off that record, whatever earlier history
  // they have -- "if an employee have multiple records take the most latest
  // one" is exactly this: rank first, across every status, then judge only
  // the winner.
  const byEmployeeIdFiltered = new Map<string, ExitInfo>();
  for (const [employeeId, candidate] of byEmployeeId) {
    const normalizedStatus = (candidate.info.status ?? "").trim().toLowerCase();
    if (normalizedStatus === "revoked" || normalizedStatus === "rejected") continue;
    byEmployeeIdFiltered.set(employeeId, candidate.info.lastWorkingDate ? candidate.info : { ...candidate.info, lastWorkingDate: lastWorkingFallback.get(employeeId)?.value ?? null });
  }
  return { byEmployeeId: byEmployeeIdFiltered };
}

function findExit(row: InstructorRow, exits: { byEmployeeId: Map<string, ExitInfo> }): ExitInfo | undefined {
  if (!row.employeeId) return undefined;
  return exits.byEmployeeId.get(row.employeeId);
}

// `grantTeachosOnlyScope`: pass true only from the Darwin sync -- see
// isDepartmentMember() in archiveInstructors.ts for why TeachOS-only people may
// only be put in the Instructor Archive after a Darwin match has been tried.
export const recomputeStatuses = async (options: { grantTeachosOnlyScope?: boolean } = {}) => {
  const rows = await db.select().from(instructorsTable);
  const exits = await loadLatestExitsByPerson();
  // Darwin employees by employee ID, ACTIVE only (2026-11-11, per request: "if TeachOS gives an employee ID, check it in Darwin; if they
  // are in Darwin but not in the Instructors department, file them as other department, not payroll"). Active only, so people who have
  // left Darwin (payroll-converted instructors) are never caught by it.
  const darwinActiveDept = new Map<string, string>();
  for (const d of await db.select().from(darwinboxFullRosterTable)) {
    const raw = d.rawData as Record<string, unknown>;
    const status = String(raw["Employee Status"] ?? "Active").trim().toLowerCase();
    if (d.employeeId && status === "active") darwinActiveDept.set(d.employeeId.trim().toUpperCase(), String(raw["Department"] ?? "another department"));
  }
  // Never for someone in the Instructors-department pull itself (they are instructors, whatever the link state).
  for (const d of await db.select({ e: darwinboxActiveTable.employeeId }).from(darwinboxActiveTable)) if (d.e) darwinActiveDept.delete(d.e.trim().toUpperCase());
  // Serving notice period -> Exited (2026-11-09, per request): see snpEnded below. Logged after the loop.
  const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const autoExited: string[] = [];
  await Promise.all(rows.map((row) => {
    // Priority: an individual, human-reviewed override (classificationOverrides.ts)
    // always wins first — EXCLUDED_EMPLOYEES, then OTHER_DEPARTMENT_EMPLOYEES
    // (2026-09-04: people who DO match Darwin's Instructors department
    // directly but a human has deliberately filed under "Other department"
    // instead of instructor/mentor) — then the two department-level
    // exclusion rules (Delivery Support -> ops/managers, Mentors -> mentor);
    // then the payroll-converted override; only then the ordinary
    // Darwin/TeachOS presence rules. See departmentTaxonomy.ts for the
    // department matching.
    const excludedOverride = findOverride<ExcludedOverride>(row, EXCLUDED_EMPLOYEES);
    const otherDepartmentOverride = findOverride<OtherDepartmentOverride>(row, OTHER_DEPARTMENT_EMPLOYEES);
    const deptInfo = classifyDepartment(row.department, row.teachosCategory, row.designation);
    const isDeptExclusion = deptInfo.bucket === "excluded_ops_managers" || deptInfo.bucket === "mentor" || deptInfo.bucket === "instructor_ops";
    // Subject/area exclusion is narrower than the bucket exclusion above
    // (2026-09-21, per request: "apply the logic we have used for the
    // instructors to get the subjects for mentors also"). classifyDepartment()
    // already resolves a real sub-area (Frontend/Backend/DSA/GenAI/etc.) for
    // a mentor embedded within an Instructors sub-department -- Darwin
    // department string starts with "Instructors", designation says Mentor
    // (see departmentTaxonomy.ts) -- using the exact same RULES-based
    // matching an ordinary instructor gets. That computed area used to be
    // discarded here along with deptBucket, which is why the Subject column
    // read empty for every mentor even when classifyDepartment had a real
    // answer. Only "excluded_ops_managers" and "instructor_ops" (roles that
    // were never a teaching area in the first place) still null the area
    // out; mentors now keep whatever classifyDepartment resolved -- null for
    // the flat "Mentors" department (that string has no sub-area to read),
    // a real area for one filed under an Instructors sub-department. A
    // mentor left null this way can still be filled in by hand through the
    // same Manual Subject control instructors already use (routes/
    // instructors.ts's PATCH /instructors/:id/subject, SubjectCell on the
    // frontend) -- that path was already open to mentors, it just never had
    // a computed value to fall back past.
    const isAreaExclusion = deptInfo.bucket === "excluded_ops_managers" || deptInfo.bucket === "instructor_ops";
    const exit = findExit(row, exits);
    const deploymentStatus = classifyDeployment(row.institutes);
    // Payroll-converted status is now fully computed for the TeachOS-only
    // "leftover" pool — never matched Darwin at all, neither the primary
    // Instructors-department pass nor the full 3,000+ roster fallback pass
    // (a full-roster match means inDarwin=true here, so falls out of this
    // pool automatically and is handled by the ordinary Darwin/TeachOS
    // presence rules below instead) — via a cascade that replaces the
    // frozen PAYROLL_CONVERTED_EMPLOYEES override list entirely
    // (2026-09-03), later simplified (2026-09-04) to fold the Darwin-exit
    // case into payroll_converted instead of its own bucket, per request:
    //   1. Has a Darwin exit record? -> payroll_converted, with the reason
    //      text noting the exit record. (The separate exitFlag/
    //      exitFlagStatus/exitFlagDate columns below still record this too,
    //      for the "flag, don't subtract" annotation used elsewhere — it's
    //      just no longer its own classification/bucket.)
    //   2. TeachOS institute is IIT Kharagpur? -> iit_kharagpur_team, its
    //      own team, not counted as payroll (reported together with
    //      "other department" as of 2026-09-04 — see reports.ts).
    //   3. Everyone still left in the pool -> payroll_converted.
    const isTeachosOnlyLeftover = !!row.inTeachos && !row.inDarwin;
    // Exit-derived gap-fill (2026-09-21, per request — see exitDepartment/
    // exitDesignation/exitGender's comment in schema/index.ts): scoped to
    // isTeachosOnlyLeftover only, so a normal Darwin-matched instructor who
    // separately has an exit record on file (the "flag, don't subtract"
    // case) never has this secondary source override their real Darwin
    // department/designation/gender. Fed through classifyDepartment() the
    // same way an ordinary Darwin department string would be, purely to
    // resolve a Subject/area for deptArea below (deptInfo above already used
    // row.department, which is always null for this population, so it never
    // has one) — deliberately not used to decide deptBucket/classification;
    // this population's classification stays whatever the cascade below
    // already decides (payroll_converted / iit_kharagpur_team), regardless
    // of what department the exit record happens to name.
    const exitDeptInfo = isTeachosOnlyLeftover && exit && (exit.department || exit.designation)
      ? classifyDepartment(exit.department, null, exit.designation)
      : null;
    // Narrowed back 2026-09-16, per request: institute_name === "IIT
    // Kharagpur" only sets iit_kharagpur_team for someone with NO Darwin
    // match at all (isTeachosOnlyLeftover). Anyone who has a Darwin match
    // AND an IIT Kharagpur TeachOS institute is now treated as an ordinary
    // instructor — falls through to the normal Darwin-based classification
    // below, not iit_kharagpur_team.
    //
    // This reverses the "broadened 2026-09-08" behavior (see git history),
    // which had made this fire unconditionally, even with a Darwin match —
    // motivated at the time by Siddhanth Mosam (NW0002770), an active Darwin
    // instructor (Instructors – Gen AI) whose TeachOS institute is also "IIT
    // kharagpur". Per the 2026-09-16 request, that case (Darwin match + IIT
    // Kharagpur institute) should now count as a normal instructor instead.
    // (2026-11-11: an "IIT KGP" spelling was added here and then taken back, per request -- ARUN MUNOLI stays as he is until TeachOS has
    // his employee ID; then the Darwin-by-employee-ID check below files him.)
    const isIitKharagpurCampus = (row.institutes ?? []).some((institute) => /kharagpur/i.test(institute));

    let classification: string | null = null;
    let classificationReason: string | null = null;
    let computedStatus: string;

    if (excludedOverride) {
      classification = excludedOverride.classification;
      classificationReason = excludedOverride.reason;
      computedStatus = "excluded";
    } else if (otherDepartmentOverride) {
      classification = "other_department_manual";
      classificationReason = otherDepartmentOverride.reason;
      computedStatus = "other_department";
    } else if (/^UNI/i.test(row.employeeId ?? "")) {
      // University payroll (2026-12-04, per request: "these instructors will still be mentioned as payroll converted instructors only").
      // Payroll-converted instructors now have Darwin records under university employee IDs (UNI...); a Darwin match on a UNI ID does
      // not make them NxtWave Darwin instructors -- they stay Payroll Converted. Manual overrides above still win.
      classification = "payroll_converted";
      classificationReason = `University payroll -- Darwin record under university employee ID ${row.employeeId}; payroll-converted instructor.`;
      computedStatus = "payroll_converted";
    } else if (deptInfo.bucket === "excluded_ops_managers") {
      classification = "excluded_ops_managers";
      classificationReason = "Delivery Support (Ops and Central Managers) department — not an instructor role";
      computedStatus = "excluded";
    } else if (deptInfo.bucket === "mentor") {
      classification = "mentor";
      classificationReason = "Mentors department — tracked as its own section, not counted as an instructor";
      computedStatus = "mentor";
    } else if (deptInfo.bucket === "instructor_ops") {
      classification = "instructor_ops";
      classificationReason = "Instructors department, but designation isn't an Instructor or Mentor role — tracked as Instructor Team Operations, not counted as an instructor";
      computedStatus = "instructor_ops";
    } else if (isTeachosOnlyLeftover && NEEDS_REVIEW_TEACHOS_ONLY.some((n) => (n.teachosUserId && n.teachosUserId === row.teachosUserId) || (n.employeeId && n.employeeId === row.employeeId))) {
      // Exception list (2026-11-11): known not to be payroll, not settled -- needs review, not payroll converted.
      classification = null;
      classificationReason = NEEDS_REVIEW_TEACHOS_ONLY.find((n) => (n.teachosUserId && n.teachosUserId === row.teachosUserId) || (n.employeeId && n.employeeId === row.employeeId))!.reason;
      computedStatus = "needs_review";
    } else if (isTeachosOnlyLeftover && row.employeeId && darwinActiveDept.has(row.employeeId.trim().toUpperCase())) {
      // In TeachOS, and Darwin has this employee ID as an active employee outside the Instructors department (2026-11-11, per request).
      classification = "excluded_other_department";
      classificationReason = `In TeachOS; Darwin has employee ID ${row.employeeId} as an active employee in ${darwinActiveDept.get(row.employeeId.trim().toUpperCase())} -- not the Instructors department, so other department (not payroll converted)`;
      computedStatus = "excluded";
    } else if (isTeachosOnlyLeftover && exit) {
      classification = "payroll_converted";
      classificationReason = `No Darwin record anywhere (primary Instructors department or full 3,000+ roster) — payroll-converted, with a Darwin exit record also on file (status: ${exit.status ?? "unknown"}), combined into the Payroll bucket (2026-09-04).`;
      computedStatus = "payroll_converted";
    } else if (isTeachosOnlyLeftover && isIitKharagpurCampus) {
      classification = "iit_kharagpur_team";
      classificationReason = "No Darwin record anywhere (primary Instructors department or full 3,000+ roster), and TeachOS institute is IIT Kharagpur — tracked as its own team, not counted as a payroll-converted instructor.";
      computedStatus = "iit_kharagpur_team";
    } else if (isTeachosOnlyLeftover && (row.classification === "payroll_converted" || !!row.exitVerification)) {
      // 2026-11-11, per request: no longer automatic for NEW people. Stays payroll converted for everyone already filed as payroll
      // converted before this change (the payroll list as of 2026-11-11), and for anyone a Capability Manager has since given an
      // Employee Status (Payroll Converted, or Exited / Serving Notice Period / Absconded -- the existing payroll exit lists).
      classification = "payroll_converted";
      classificationReason = row.exitVerification && row.classification !== "payroll_converted"
        ? `No Darwin record anywhere, no Darwin exit record — Capability Manager set Employee Status (${row.exitVerification}), so filed as payroll converted.`
        : "No Darwin record anywhere (primary Instructors department or full 3,000+ roster), no Darwin exit record, not IIT Kharagpur — remainder of the payroll-conversion pipeline (kept as filed before 2026-11-11).";
      computedStatus = "payroll_converted";
    } else if (isTeachosOnlyLeftover) {
      // 2026-11-11, per request: a NEW TeachOS-only person with no Darwin record and no exit record is NOT payroll converted
      // automatically. Shown in the Overview "CM actions" (Exception) list until a Capability Manager sets their Employee Status;
      // the next sync then files them by the branch above.
      classification = TEACHOS_ONLY_UNREVIEWED;
      classificationReason = "In TeachOS only — no Darwin record and no Darwin exit record. Not payroll converted automatically (since 2026-11-11): waiting for the Capability Manager to set Employee Status.";
      computedStatus = "needs_review";
    } else {
      computedStatus = row.inDarwin && row.darwinEmployeeStatus === "Active"
        ? "active"
        : row.inDarwin && !row.inTeachos
          ? "pending_deployment"
          : "needs_review";
    }

    // THE ONE AUTOMATIC CHANGE TO EMPLOYEE STATUS (2026-11-09, per request: "only if it is first marked Serving Notice Period, and the
    // date of exit has passed the present date, then it should be marked Exited automatically and moved to remove access in TeachOS").
    // Date of exit = the Darwin exit record's "Date Of Exit" (last working day); for a payroll-converted person, the date typed in by
    // hand. Passed = before today (IST), so the person moves the day after their last working day. Nothing else is ever changed.
    // Typed date wins; otherwise Darwin's last working day -- for a payroll person too, since they are marked Serving Notice Period here
    // (2026-11-11, per request: approved SNP people with a Darwin date were never moved on).
    const dateOfExit = row.manualExitDate ?? toISODate(exit?.lastWorkingDate ?? null);
    const snpEnded = row.exitVerification === "serving_notice_period" && !!dateOfExit && dateOfExit < todayIst;
    if (snpEnded) autoExited.push(`${row.employeeId ?? `row ${row.id}`}: serving_notice_period -> exited by the SYNC (date of exit ${dateOfExit} has passed)`);
    return db.update(instructorsTable).set({
      ...(snpEnded ? { exitVerification: "exited" } : {}),
      computedStatus,
      classification,
      classificationReason,
      exitFlag: !!exit,
      exitFlagStatus: exit?.status ?? null,
      exitFlagDate: toISODate(exit?.exitDate ?? null),
      exitLastWorkingDate: toISODate(exit?.lastWorkingDate ?? null),
      // Strict exit flow (2026-10-12, per request): a raised Darwin exit record
      // must ALWAYS land in Exception 1 (CM actions) first -- it can never be
      // pre-marked Payroll Converted by this sync. So:
      //   * the automatic "payroll_converted" default is applied only to
      //     payroll-converted instructors with NO exit record on file;
      //   * when an exit record newly appears for someone sitting on an
      //     automatic/earlier "payroll_converted" mark, that mark is cleared
      //     (null) so they show up in CM actions for review.
      // After that only a Capability Manager's review moves them: Payroll
      // Converted leaves the queue; Exited / Absconded / Serving Notice Period
      // go to Exception 2 (Admin actions) -- see reports.ts. A review set by a
      // CM is never overwritten here once the exit record is already known.
      // NO AUTOMATIC "Payroll Converted" any more (2026-10-24, per request: "it should not get payroll converted automatically -- only
      // people with an exit record get the manual Employee Status, and the Capability Manager marks them Payroll Converted if they are").
      // The sync never fills Employee Status in. It only still clears an old automatic mark when an exit record newly appears, so that
      // person lands in the CM actions queue for review.
      // MANUAL ENTRIES ARE NEVER CHANGED BY THE SYNC (2026-11-09, per request: "whenever changes are done by Capability Managers or
      // anyone in the application, make sure they stay forever"). The rule that cleared a Payroll Converted mark when an exit record
      // newly appeared is removed -- Employee Status is only ever written by PATCH /instructors/:id/exit-verification.
      exitDepartment: isTeachosOnlyLeftover ? (exit?.department ?? null) : null,
      exitDesignation: isTeachosOnlyLeftover ? (exit?.designation ?? null) : null,
      exitGender: isTeachosOnlyLeftover ? (exit?.gender ?? null) : null,
      deptBucket: isDeptExclusion ? null : deptInfo.bucket,
      // Subject rule (2026-10-13, per request): payroll-converted instructors take it from TeachOS (its ENGLISH / APTITUDE /
      // MATH category; TECH has no sub-area there, so the exit record's department fills the gap as before). Everyone else:
      // DESIGNATION first, and only when the designation names no subject, the DEPARTMENT. Ops / Instructor-Ops stay null.
      deptArea: isAreaExclusion
        ? null
        : classification === "payroll_converted"
          ? (subjectFromTeachosCategory(row.teachosCategory) || deptInfo.area || exitDeptInfo?.area || null)
          : (subjectFromDesignation(row.designation) || deptInfo.area || exitDeptInfo?.area || null),
      deploymentStatus,
    }).where(eq(instructorsTable.id, row.id));
  }));
  if (autoExited.length) await db.insert(uploadsTable).values(autoExited.map((filename) => ({ source: "Employee Status change", filename, rowCount: 0 })));
  // Permanent archive (2026-09-28, per request) -- see archiveInstructors.ts.
  // Runs after every row above is fully updated, so it archives this
  // reconcile pass's final state, not a stale pre-update snapshot.
  await archiveInstructors({ grantTeachosOnlyScope: options.grantTeachosOnlyScope ?? false });
};

export async function reconcileDarwin(rows: SheetRow[]) {
  let newCount = 0;
  let matchedCount = 0;
  // Full reset of every Darwin-sourced field, not just inDarwin/
  // darwinEmployeeStatus (2026-09-29 fix) -- previously, someone who
  // dropped out of the Darwin match entirely (e.g. converted to payroll,
  // Darwin box removed) correctly got inDarwin flipped to false here, but
  // their department/designation/etc. were left stale from their last
  // actual Darwin match, since only a person matched THIS pass has those
  // fields overwritten below. The classification cascade in
  // recomputeStatuses() reads row.department/row.designation directly
  // (via classifyDepartment()) with no inDarwin guard, so a stale
  // department string could keep misclassifying someone as e.g. a Mentor
  // long after they'd genuinely left Darwin -- instead of correctly
  // falling through to payroll_converted, which is what should happen
  // once there's no current Darwin record at all. Mirrors the equivalent
  // full reset reconcileTeachos() already does for its own fields, just
  // below.
  await db.update(instructorsTable).set({
    inDarwin: false,
    darwinEmployeeStatus: null,
    department: null,
    subDepartment: null,
    designation: null,
    directManager: null,
    workLocation: null,
    workspace: null,
    gender: null,
    currentState: null,
    currentCity: null,
  });
  const people = await db.select().from(instructorsTable);
  for (const item of rows) {
    const fullName = cell(item, "Full Name", "full_name");
    const employeeId = cell(item, "Employee Id", "employee_id");
    if (!fullName) continue;
    const match = findMatch(people, fullName, employeeId);
    const values = {
      employeeId,
      fullName,
      orgEmail: cell(item, "Org Email Id", "org_email"),
      mobile: cell(item, "Primary Mobile Number", "mobile"),
      dateOfJoining: cell(item, "Date Of Joining", "date_of_joining"),
      department: cell(item, "Department", "department"),
      subDepartment: cell(item, "Sub Department", "sub_department"),
      designation: cell(item, "Designation", "designation"),
      directManager: cell(item, "Direct Manager", "direct_manager"),
      workLocation: cell(item, "Work Location", "work_location"),
      workspace: cell(item, "Workspace", "workspace"),
      gender: cell(item, "Gender", "gender"),
      currentState: cell(item, "Current State", "current_state"),
      currentCity: cell(item, "Current City", "current_city"),
      darwinEmployeeStatus: cell(item, "Employee Status", "darwin_employee_status") ?? "Active",
      inDarwin: true,
    };
    if (match) {
      await db.update(instructorsTable).set(values).where(eq(instructorsTable.id, match.id));
      matchedCount += 1;
    } else {
      const [created] = await db.insert(instructorsTable).values({ ...values, inTeachos: false, institutes: [], computedStatus: "pending_deployment", notes: null }).returning();
      people.push(created);
      newCount += 1;
    }
  }
  return { new: newCount, matched: matchedCount, total_rows: rows.length };
}

// EMPLOYEE ID FIRST (2026-12-29, per request: "if TeachOS now carries a new employee ID, that ID has to be mapped to its Darwin account,
// whether or not an old record exists"). When a TeachOS row's employee ID belongs to a Darwin record that has no TeachOS account, while
// the row's TeachOS account sits on a DIFFERENT, non-Darwin record (the person's old record -- e.g. a payroll instructor who has since
// been given a new Darwin ID), the two records are one person: the old record is folded into the new ID. The old record is kept (it holds
// the TeachOS account and all teaching history), takes the new employee ID and the Darwin fields of the new record, and the new record
// (and its archive row) is removed. The old ID, the original joining date and the old values are saved in employee_id_aliases, and the
// join is logged. By employee ID + TeachOS account only -- never by name.
const DARWIN_FIELDS = ["orgEmail", "mobile", "dateOfJoining", "department", "subDepartment", "designation", "directManager", "workLocation", "workspace",
  "gender", "currentState", "currentCity", "darwinEmployeeStatus", "inDarwin", "inDarwinFullRoster", "deptBucket", "deptArea"] as const;
type Person = typeof instructorsTable.$inferSelect;
async function foldOldRecordIntoNewId(oldRec: Person, darwinRec: Person, people: Person[]) {
  const newId = darwinRec.employeeId!, oldId = oldRec.employeeId;
  const [oldArchive] = oldId ? await db.select().from(instructorArchiveTable).where(eq(instructorArchiveTable.employeeId, oldId)) : [];
  const nxtwaveJoining = oldRec.dateOfJoining ?? oldArchive?.dateOfJoining ?? null;
  const previousValues: Record<string, string | null> = {};
  for (const f of ["fullName", "gender", "designation", "department", "deptArea", "directManager", "workLocation", "workspace", "orgEmail"] as const)
    previousValues[f] = (oldArchive ?? oldRec)[f] == null ? null : String((oldArchive ?? oldRec)[f]);
  const patch: Record<string, unknown> = { employeeId: newId };
  for (const f of DARWIN_FIELDS) patch[f] = darwinRec[f];
  await db.delete(instructorArchiveTable).where(eq(instructorArchiveTable.employeeId, newId));
  if (oldArchive) await db.update(instructorArchiveTable).set({ employeeId: newId }).where(eq(instructorArchiveTable.id, oldArchive.id));
  await db.delete(instructorsTable).where(eq(instructorsTable.id, darwinRec.id));
  await db.update(instructorsTable).set(patch).where(eq(instructorsTable.id, oldRec.id));
  if (oldId) {
    await db.update(instructorMovementsTable).set({ employeeId: newId }).where(eq(instructorMovementsTable.employeeId, oldId));
    const [hasNewManual] = await db.select().from(instructorManualJoiningTable).where(eq(instructorManualJoiningTable.employeeId, newId));
    if (!hasNewManual) await db.update(instructorManualJoiningTable).set({ employeeId: newId }).where(eq(instructorManualJoiningTable.employeeId, oldId));
    // A person merged before (old ID already an alias target) keeps one chain: earlier aliases now point at the new ID.
    await db.update(employeeIdAliasesTable).set({ employeeId: newId }).where(eq(employeeIdAliasesTable.employeeId, oldId));
    await db.insert(employeeIdAliasesTable).values({ employeeId: newId, previousEmployeeId: oldId, nxtwaveJoiningDate: nxtwaveJoining, previousValues,
      note: "joined by the TeachOS sync: TeachOS moved this account to the new employee ID" }).onConflictDoNothing();
  }
  await db.insert(uploadsTable).values({ source: "Record joined (new employee ID)", filename: `${newId}: TeachOS account moved from ${oldId ?? `record ${oldRec.id}`}; old record folded into ${newId}`, rowCount: 0 });
  Object.assign(oldRec, patch);
  const i = people.findIndex((p) => p.id === darwinRec.id);
  if (i >= 0) people.splice(i, 1);
}

export async function reconcileTeachos(rows: SheetRow[]) {
  let newCount = 0;
  let matchedCount = 0;
  await db.update(instructorsTable).set({ inTeachos: false, teachosRole: null, teachosCategory: null, teachosManager: null, enrolledPlans: null, institutes: [] });
  const people = await db.select().from(instructorsTable);
  // Durable employee-ID bridge from the most recent "TeachOS ID Reference"
  // upload/sync (see teachosIdReferenceTable + reconcileTeachosEmployeeIdReference
  // below). Consulting it here — not just as a later one-off patch step —
  // lets a TeachOS instructor whose name string doesn't closely match their
  // Darwin name (nickname, spacing, transliteration, honorific) still
  // resolve to the SAME existing person instead of being inserted as a
  // duplicate "needs_review" record.
  const bridgeByTeachosId = new Map(
    (await db.select().from(teachosIdReferenceTable))
      .filter((row) => row.instructorUserId)
      .map((row) => [row.instructorUserId as string, row.employeeId]),
  );
  // Old -> new employee IDs (2026-12-04, employee_id_aliases): a TeachOS row that still carries a payroll-converted instructor's old NW ID
  // is read as their new university ID (UNI...), so it lands on the one merged person and never writes the old ID back over the new one.
  const aliasNew = new Map((await db.select().from(employeeIdAliasesTable)).map((a) => [a.previousEmployeeId.toUpperCase(), a.employeeId]));
  const currentId = (id: string | undefined | null) => (id ? aliasNew.get(id.trim().toUpperCase()) ?? id : id ?? undefined);
  for (const item of rows) {
    const fullName = cell(item, "instructor_name", "Instructor Name");
    if (!fullName) continue;
    // "Only ACTIVE TeachOS instructors count" needs to be guaranteed HERE,
    // not left to whatever query/upload produced `rows` (2026-09-09 fix).
    // It used to be enforced only inside fetchNiatInstructorDetailsRows()'s
    // own SQL WHERE clause -- which protected the live BigQuery sync, but
    // left both the manual "TeachOS" CSV upload (routes/uploads.ts) and the
    // reconcile:from-csv script wide open: neither of those ever filtered
    // status before handing rows to this function, so a manually uploaded
    // export that includes inactive instructors would set inTeachos=true
    // for them same as anyone active. A status value is treated
    // permissively when the column is simply missing/blank (some sources,
    // e.g. bigquery.ts's older table, don't always populate it, and a
    // manual CSV may not carry this column at all) -- only an EXPLICIT
    // non-"ACTIVE" value excludes a row, same spirit as the BigQuery query
    // this mirrors.
    const status = cell(item, "instructor_status", "Instructor Status");
    if (status && status.trim().toUpperCase() !== "ACTIVE") continue;
    const teachosUserId = cell(item, "instructor_user_id", "TeachOS User Id");
    // Prefer an employee_id carried directly on the row itself — true as of
    // the niat_instructor_details source (switched from
    // niat_instructor_managers_and_instructors_details, which had no
    // employee-ID column at all) — over the separately-persisted bridge
    // table, which exists as a fallback for any source that doesn't carry
    // employee_id inline.
    const rowEmployeeId = currentId(cell(item, "Employee Id", "employee_id"));
    const bridgedEmployeeId = currentId(teachosUserId ? bridgeByTeachosId.get(teachosUserId) : undefined);
    // Employee ID first (2026-12-29): the row's employee ID has its own Darwin record without TeachOS, and the row's TeachOS account sits on
    // an older non-Darwin record -> fold the old record into the new ID (foldOldRecordIntoNewId above), so the TeachOS account maps to it.
    if (teachosUserId && rowEmployeeId) {
      const acctRec = people.find((p) => p.teachosUserId === teachosUserId);
      const empRec = people.find((p) => (p.employeeId ?? "").toUpperCase() === rowEmployeeId.trim().toUpperCase());
      if (acctRec && empRec && acctRec.id !== empRec.id && empRec.inDarwin && !empRec.teachosUserId && !acctRec.inDarwin) {
        try { await inSavepoint(() => foldOldRecordIntoNewId(acctRec, empRec, people)); }
        catch (err) { console.warn(`[reconcile] could not join ${acctRec.employeeId ?? acctRec.id} into ${empRec.employeeId}:`, (err as Error).message); }
      }
    }
    // TeachOS account first (2026-11-09), then employee ID -- never the name.
    const match = (teachosUserId ? people.find((p) => p.teachosUserId === teachosUserId) : undefined) ?? findMatch(people, fullName, rowEmployeeId ?? bridgedEmployeeId);
    const institute = cell(item, "institute_name", "Institute Name");
    const values = {
      teachosUserId: cell(item, "instructor_user_id", "TeachOS User Id"),
      fullName,
      teachosRole: cell(item, "instructor_role", "Instructor Role"),
      teachosCategory: cell(item, "instructor_category", "Instructor Category"),
      teachosManager: cell(item, "instructor_manager", "Instructor Manager"),
      // enrolled_plans (2026-09-27, per request) -- pulled in via
      // niatInstructorDetails.ts's cross-dataset join; see enrolledPlans'
      // comment in the schema for where this actually lives in BigQuery.
      enrolledPlans: cell(item, "enrolled_plans", "Enrolled Plans"),
      inTeachos: true,
      institutes: institute ? [institute] : [],
      // Only set when the row actually carries one (niat_instructor_details
      // does; older/manual sources may not) — omitted entirely rather than
      // set to null/undefined so a match found purely by name doesn't wipe
      // out an employeeId already on file from Darwin.
      ...(rowEmployeeId ? { employeeId: rowEmployeeId } : {}),
    };
    // instructorsTable has TWO separate unique constraints that a TeachOS row
    // can collide with: employee_id (this person's employee_id is already on
    // a different record) and teachos_user_id (this exact TeachOS account is
    // already on a different record — e.g. leftover state from an earlier
    // reconciliation run, or a genuine duplicate/legacy account). Retry with
    // whichever specific field(s) postgres names as the conflict dropped,
    // rather than assuming it's always employeeId — a wrong assumption here
    // previously surfaced as an unhandled 500 on the whole upload/sync
    // instead of a per-row skip. See classificationOverrides.ts-style
    // conflict-flagging used elsewhere in this file for the same pattern.
    const write = async (vals: typeof values | Omit<typeof values, "employeeId" | "teachosUserId">) => {
      if (match) {
        const institutes = institute ? Array.from(new Set([...match.institutes, institute])) : match.institutes;
        await db.update(instructorsTable).set({ ...vals, institutes }).where(eq(instructorsTable.id, match.id));
        match.institutes = institutes;
        if ("employeeId" in vals && vals.employeeId) match.employeeId = vals.employeeId;
        matchedCount += 1;
      } else {
        const [created] = await db.insert(instructorsTable).values({ ...vals, inDarwin: false, computedStatus: "needs_review", notes: null }).returning();
        people.push(created);
        newCount += 1;
      }
    };
    // Each attempt runs in its own savepoint (2026-10-08): inside a sync's single
    // transaction, Postgres refuses every later command once one statement has
    // failed ("current transaction is aborted"), so a unique-constraint
    // conflict that this code is MEANT to catch and work around would otherwise
    // kill the whole sync. The savepoint rolls back just the failed write.
    try {
      await inSavepoint(() => write(values));
    } catch (e) {
      // node-postgres populates .constraint on a unique_violation (23505),
      // but check .detail too (e.g. 'Key (teachos_user_id)=(...) already
      // exists.') in case it doesn't survive drizzle's error wrapping —
      // belt-and-suspenders so a naming quirk here can't reproduce the
      // unhandled-500 failure mode this replaces.
      const cause = (e as { cause?: { constraint?: string; detail?: string } })?.cause;
      const signal = `${cause?.constraint ?? ""} ${cause?.detail ?? ""}`;
      // The TeachOS ID already sits on a DIFFERENT row (2026-10-08, per report: three
      // Darwin instructors showed "Both" but had no TeachOS ID). That other row is
      // normally a stale leftover -- a name-only record created before this person's
      // employee ID was known, now in neither Darwin nor TeachOS. The ID belongs to the
      // real person (TeachOS itself lists their employee ID), so move it over instead of
      // dropping it. Only a leftover with no live presence is ever touched; a row that is
      // still in Darwin or TeachOS keeps the ID and the old "needs manual review" flag
      // below still applies. Own savepoint: if the retry fails, nothing here sticks.
      if (match && teachosUserId && signal.includes("teachos_user_id")) {
        try {
          await inSavepoint(async () => {
            const [holder] = await db.select().from(instructorsTable).where(eq(instructorsTable.teachosUserId, teachosUserId));
            if (!holder || holder.id === match.id || holder.inTeachos || holder.inDarwin) throw new Error("teachos_user_id holder is not a stale leftover");
            await db.update(instructorsTable).set({ teachosUserId: null }).where(eq(instructorsTable.id, holder.id));
            const hadOurNote = (match.notes ?? "").startsWith("TeachOS lists teachos_user_id");
            await write(values);
            if (hadOurNote) await db.update(instructorsTable).set({ notes: null }).where(eq(instructorsTable.id, match.id));
          });
          continue;
        } catch {
          // fall through to the original drop-and-flag handling below
        }
      }
      const droppedFields: string[] = [];
      let safeValues = { ...values };
      if (signal.includes("employee_id") || signal.trim() === "") {
        const { employeeId: _e, ...rest } = safeValues;
        safeValues = rest as typeof safeValues;
        droppedFields.push(`employee_id ${rowEmployeeId}`);
      }
      if (signal.includes("teachos_user_id")) {
        const { teachosUserId: _t, ...rest } = safeValues;
        safeValues = rest as typeof safeValues;
        droppedFields.push(`teachos_user_id ${teachosUserId}`);
      }
      try {
        await inSavepoint(() => write(safeValues));
      } catch {
        // Still conflicting even with both unique fields dropped — give up
        // on this row rather than crashing the whole upload/sync; it'll show
        // up as a name-only "needs_review" entry for manual cleanup.
        droppedFields.push("(and a second conflict on retry — needs manual review)");
        if (!match) console.warn(`reconcileTeachos: dropped row for "${fullName}" (${teachosUserId}) — repeated unique-constraint conflict on insert.`);
      }
      if (match) {
        await db.update(instructorsTable).set({
          notes: `TeachOS lists ${droppedFields.join(", ")} for this person, but that value is already assigned to a different record. Needs manual review.`,
        }).where(eq(instructorsTable.id, match.id));
      }
    }
  }
  return { new: newCount, matched: matchedCount, total_rows: rows.length };
}

// --- Darwin full-roster fallback match --------------------------------------
// After the primary reconcileDarwin() pass (Instructors-department-filtered
// Darwin data), some TeachOS instructors may still show inDarwin=false —
// their Darwinbox record exists, it's just filed under a department other
// than "Instructors" (Mentors is the confirmed real case; there may be
// others). This pass takes Darwin's FULL/unfiltered company roster
// (darwinbox_full_roster — see fetchDarwinRowsBoth() in
// lib/connectors/darwinbox.ts and storeDarwinboxFullRoster() in
// lib/storeRaw.ts) and re-checks exactly those remaining people against it.
// A match here sets inDarwin=true (this person genuinely is in Darwinbox,
// the primary sync just couldn't see them) plus inDarwinFullRoster=true as
// an audit flag, and backfills department/status/manager fields so
// recomputeStatuses()'s classifyDepartment() call picks the right bucket
// (e.g. Mentors, or Delivery Support/Ops) exactly as it would have if the
// primary sync had found them directly.
//
// Must run AFTER reconcileDarwin() (which needs a clean, freshly-matched
// inDarwin state to know who's still unmatched) and does not depend on
// reconcileTeachos() having *just* run — it reads whatever inTeachos state
// is currently in instructorsTable, which reflects the most recent TeachOS
// sync regardless of when that was.
export async function reconcileDarwinFullRosterFallback(fullRosterRows: SheetRow[]) {
  // Reset first so a person who dropped out of the full roster (or is now
  // matched by the primary sync instead) doesn't keep a stale flag.
  await db.update(instructorsTable).set({ inDarwinFullRoster: false });

  const byEmployeeId = new Map<string, SheetRow>();
  for (const row of fullRosterRows) {
    const employeeId = cell(row, "Employee Id", "employee_id");
    if (employeeId && !byEmployeeId.has(employeeId)) byEmployeeId.set(employeeId, row);
  }

  const candidates = await db
    .select()
    .from(instructorsTable)
    .where(and(eq(instructorsTable.inTeachos, true), eq(instructorsTable.inDarwin, false)));

  // Which row already owns each employee ID (2026-10-09). employee_id is UNIQUE, so a name-only
  // TeachOS row must never be handed an ID that another row already has -- that update used to
  // fail with "instructors_employee_id_unique" and take the WHOLE Darwin sync down with it
  // (NW2000737). When the ID belongs to another row, that row is the real Darwin record and this
  // candidate is just a duplicate TeachOS-side twin, so it is skipped (it stays TeachOS-only).
  const idOwner = new Map<string, number>();
  for (const row of await db.select({ id: instructorsTable.id, employeeId: instructorsTable.employeeId }).from(instructorsTable)) {
    if (row.employeeId) idOwner.set(row.employeeId, row.id);
  }

  let matchedCount = 0;
  for (const person of candidates) {
    // Employee ID only (2026-11-09) -- the full-name lookup is removed.
    const match = person.employeeId ? byEmployeeId.get(person.employeeId) : undefined;
    if (!match) continue;

    const employeeId = cell(match, "Employee Id", "employee_id");
    if (employeeId && idOwner.has(employeeId) && idOwner.get(employeeId) !== person.id) {
      console.warn(`reconcileDarwinFullRosterFallback: skipped "${person.fullName}" -- employee ID ${employeeId} already belongs to another record.`);
      continue;
    }
    const department = cell(match, "Department", "department");
    const darwinEmployeeStatus = cell(match, "Employee Status", "darwin_employee_status") ?? "Active";

    if (employeeId) idOwner.set(employeeId, person.id);
    await db.update(instructorsTable).set({
      inDarwin: true,
      inDarwinFullRoster: true,
      employeeId: employeeId ?? person.employeeId,
      orgEmail: cell(match, "Org Email Id", "org_email") ?? person.orgEmail,
      mobile: cell(match, "Primary Mobile Number", "mobile") ?? person.mobile,
      dateOfJoining: cell(match, "Date Of Joining", "date_of_joining") ?? person.dateOfJoining,
      department: department ?? person.department,
      designation: cell(match, "Designation", "designation") ?? person.designation,
      directManager: cell(match, "Direct Manager", "direct_manager") ?? person.directManager,
      workLocation: cell(match, "Work Location", "work_location") ?? person.workLocation,
      workspace: cell(match, "Workspace", "workspace") ?? person.workspace,
      gender: cell(match, "Gender", "gender") ?? person.gender,
      currentState: cell(match, "Current State", "current_state") ?? person.currentState,
      currentCity: cell(match, "Current City", "current_city") ?? person.currentCity,
      darwinEmployeeStatus,
    }).where(eq(instructorsTable.id, person.id));
    matchedCount += 1;
  }

  // Confirmed-designation pass (2026-10-07): anyone whose Darwin designation
  // is on CONFIRMED_INSTRUCTOR_DESIGNATIONS ("Software Development Instructor
  // (NWD_NIAT_AC_I&M_SD_IN)") is an instructor, even when they aren't in
  // TeachOS at all -- so they must exist as a live row to be counted. Active
  // people only (exits go through the exit data). Existing rows are only
  // switched on if the sync left them out of Darwin; missing ones are created.
  let designationAdded = 0;
  const everyone = await db.select().from(instructorsTable);
  for (const match of fullRosterRows) {
    if (!hasConfirmedInstructorDesignation(cell(match, "Designation", "designation"))) continue;
    const status = cell(match, "Employee Status", "darwin_employee_status") ?? "Active";
    if (status.trim().toLowerCase() !== "active") continue;
    const employeeId = cell(match, "Employee Id", "employee_id");
    const fullName = cell(match, "Full Name", "full_name");
    if (!fullName) continue;
    if (!employeeId) continue; // employee ID only (2026-11-09)
    const existing = everyone.find((p) => p.employeeId === employeeId);
    if (existing && existing.inDarwin) continue;
    // Same employee_id guard as above: never hand this ID to a row when another row already has it.
    if (employeeId && existing && existing.employeeId !== employeeId && everyone.some((p) => p.id !== existing.id && p.employeeId === employeeId)) continue;
    const values = {
      inDarwin: true,
      inDarwinFullRoster: true,
      employeeId: employeeId ?? existing?.employeeId ?? null,
      orgEmail: cell(match, "Org Email Id", "org_email") ?? existing?.orgEmail ?? null,
      mobile: cell(match, "Primary Mobile Number", "mobile") ?? existing?.mobile ?? null,
      dateOfJoining: cell(match, "Date Of Joining", "date_of_joining") ?? existing?.dateOfJoining ?? null,
      department: cell(match, "Department", "department") ?? existing?.department ?? null,
      designation: cell(match, "Designation", "designation"),
      directManager: cell(match, "Direct Manager", "direct_manager") ?? existing?.directManager ?? null,
      workLocation: cell(match, "Work Location", "work_location") ?? existing?.workLocation ?? null,
      workspace: cell(match, "Workspace", "workspace") ?? existing?.workspace ?? null,
      gender: cell(match, "Gender", "gender") ?? existing?.gender ?? null,
      currentState: cell(match, "Current State", "current_state") ?? existing?.currentState ?? null,
      currentCity: cell(match, "Current City", "current_city") ?? existing?.currentCity ?? null,
      darwinEmployeeStatus: status,
    };
    if (existing) {
      await db.update(instructorsTable).set(values).where(eq(instructorsTable.id, existing.id));
    } else {
      const [created] = await db.insert(instructorsTable).values({ ...values, fullName, inTeachos: false, institutes: [], computedStatus: "pending_deployment", notes: null }).returning();
      everyone.push(created);
    }
    designationAdded += 1;
  }

  return { candidates: candidates.length, matched: matchedCount, designationAdded };
}

export async function reconcileExits(rows: SheetRow[]) {
  let matchedCount = 0;
  let unmatchedCount = 0;
  const people = await db.select().from(instructorsTable);
  for (const item of rows) {
    const match = findMatch(people, cell(item, "Full Name", "full_name"), cell(item, "Employee Id", "employee_id"));
    if (!match) {
      unmatchedCount += 1;
      continue;
    }
    await db.update(instructorsTable).set({
      manualStatus: "exited",
      exitDate: cell(item, "Exit Date", "exit_date"),
      notes: cell(item, "Reason", "reason") ?? match.notes,
    }).where(eq(instructorsTable.id, match.id));
    matchedCount += 1;
  }
  return { matched: matchedCount, unmatched: unmatchedCount, total_rows: rows.length };
}

// TeachOS's own API/BigQuery data has no employee ID at all (see bigquery.ts
// header comment) — this is the standing workaround: a periodically-uploaded
// reference file that DOES carry employee_id per TeachOS instructor (from a
// separate bulk-load/onboarding export), matched here by teachos_user_id
// first, normalized name as fallback, same precedence classificationOverrides.ts
// uses. Only ever fills in employeeId on an EXISTING inTeachos=true row —
// never creates new instructors and never touches anyone not already in
// TeachOS's own roster. People with no match here simply keep employeeId
// null and are set aside per the standing pipeline (see
// TEACHOS_INSTRUCTOR_COUNT_RULES.md) until a future reference file resolves
// them.
export async function reconcileTeachosEmployeeIdReference(rows: SheetRow[]) {
  let matchedCount = 0;
  let unmatchedCount = 0;
  let conflictCount = 0;
  const people = await db.select().from(instructorsTable).where(eq(instructorsTable.inTeachos, true));
  const byTeachosId = new Map(people.filter((p) => p.teachosUserId).map((p) => [p.teachosUserId as string, p]));
  for (const item of rows) {
    const teachosUserId = cell(item, "Instructor User Id", "instructor_user_id");
    const employeeId = cell(item, "Employee Id", "employee_id");
    const fullName = cell(item, "Employee Name", "Instructor Name", "instructor_name", "full_name");
    if (!employeeId) continue;
    // Persist this instructor_user_id -> employee_id mapping durably, so a
    // later reconcileTeachos() run (a fresh upload, or the live TeachOS
    // sync) can consult it during matching instead of relying on fuzzy
    // full-name string equality alone. Keyed on instructorUserId — a row
    // without one can't be looked back up by a future TeachOS row anyway
    // (reconcileTeachos matches on instructor_user_id), so it's skipped here.
    if (teachosUserId) {
      await db
        .insert(teachosIdReferenceTable)
        .values({ instructorUserId: teachosUserId, employeeId, fullName })
        .onConflictDoUpdate({ target: teachosIdReferenceTable.instructorUserId, set: { employeeId, fullName, syncedAt: new Date() } });
    }
    const match = teachosUserId ? byTeachosId.get(teachosUserId) : undefined; // TeachOS user id only (2026-11-09) -- no name match
    if (!match) {
      unmatchedCount += 1;
      continue;
    }
    try {
      // Own savepoint: a unique-constraint failure here must not abort the sync's transaction.
      await inSavepoint(async () => {
        await db.update(instructorsTable).set({ employeeId }).where(eq(instructorsTable.id, match.id));
      });
      match.employeeId = employeeId;
      matchedCount += 1;
    } catch {
      // Unique constraint on employeeId — this employee_id is already on a
      // DIFFERENT row (a genuine data conflict between sources). Leave that
      // other row's employeeId as-is rather than crashing the whole upload;
      // flag it for manual review the same way classificationOverrides.ts
      // conflicts are flagged.
      await db.update(instructorsTable).set({
        notes: `TeachOS ID reference file lists employee_id ${employeeId} for this person, but that id is already assigned to a different record. Needs manual review.`,
      }).where(eq(instructorsTable.id, match.id));
      conflictCount += 1;
    }
  }
  return { matched: matchedCount, unmatched: unmatchedCount, conflicts: conflictCount, total_rows: rows.length };
}

// Supplementary enrichment pass, same shape as reconcileTeachosEmployeeIdReference()
// above: patches ONE field (teachosManager -- exposed to the frontend as
// "Capability Manager" for Instructors/Mentors, see reports.ts's
// toApiInstructorSummary) onto rows the primary TeachOS sync already
// matched, keyed on teachos_user_id. Never creates rows, never touches
// anyone not already inTeachos=true. See capabilityManager.ts's header
// comment for why this needs its own separate BigQuery table/query at all
// -- the live sync's main table (niat_instructor_details) dropped the
// manager column entirely when it switched over for reliable employee-ID
// matching (2026-09), so this is how that assignment gets back onto each
// row without reintroducing the employee-ID matching problems that switch
// was meant to fix.
// The BigQuery source this reads from carries up to ~8 candidate
// "instructor_manager" rows per instructor -- stale/historical assignments
// mixed in alongside the current one, evidently -- so a manager name has to
// actually be on the maintained VALID_CAPABILITY_MANAGERS roster (see
// ../data/validCapabilityManagers.ts) to be accepted. Every other candidate
// is skipped rather than written, so a person's teachosManager only ever
// ends up as either a real, confirmed Capability Manager or left unset --
// never an arbitrary/wrong name (e.g. "Ranjith", "Rajat" -- both observed
// candidates for real instructors, neither an actual Capability Manager).
//
// Maps a candidate's normalized form to the canonical full name that should
// actually get written -- both the roster names themselves (self-mapped)
// and CAPABILITY_MANAGER_ALIASES's raw-variant spellings (e.g. "Riya" ->
// "Riya Rai"), so a candidate accepted via an alias still writes the same
// canonical name a directly-matching candidate would, not the raw variant.
const CANONICAL_CAPABILITY_MANAGER_BY_NORMALIZED = new Map<string, string>([
  ...VALID_CAPABILITY_MANAGERS.map((name) => [normalize(name), name] as const),
  ...Object.entries(CAPABILITY_MANAGER_ALIASES).map(([alias, canonical]) => [normalize(alias), canonical] as const),
]);

// "Garlapati Prudhvi Raj" is a real Capability Manager, but he also shows up
// as a candidate row for far more instructors than the others -- evidently
// some kind of default/fallback assignee in the source data, not always the
// person's real manager (2026-09-08, per request). So he's treated as
// lowest priority: if an instructor has ANY other valid Capability Manager
// among their candidate rows, that one wins and Prudhvi is dropped, even if
// his row is also present. He's only accepted when he's the sole valid
// candidate for that person.
const LOW_PRIORITY_MANAGER = normalize("Garlapati Prudhvi Raj");

export async function reconcileCapabilityManager(rows: SheetRow[]) {
  let matchedCount = 0;
  let unmatchedCount = 0;
  let invalidCount = 0;
  let droppedLowPriorityCount = 0;
  // Wipe first, same as reconcileTeachos() does for its own fields -- a
  // stale/invalid value from before this filter existed (e.g. "Ranjith",
  // written when any of the up-to-8 BigQuery candidates was accepted
  // uncritically) must not linger just because this run doesn't happen to
  // find a *replacement* value for that person.
  await db.update(instructorsTable).set({ teachosManager: null }).where(eq(instructorsTable.inTeachos, true));
  const people = await db.select().from(instructorsTable).where(eq(instructorsTable.inTeachos, true));
  const byTeachosId = new Map(people.filter((p) => p.teachosUserId).map((p) => [p.teachosUserId as string, p]));

  // Group every valid candidate row by teachos_user_id first -- can't
  // decide anything per-row anymore now that Prudhvi's priority depends on
  // what ELSE that same instructor was mapped to among their up-to-8 rows.
  const validCandidatesByTeachosId = new Map<string, string[]>();
  const forcedByTeachosId = new Map<string, string>();
  for (const item of rows) {
    const teachosUserId = cell(item, "instructor_user_id", "Instructor User Id");
    const manager = cell(item, "instructor_manager", "Instructor Manager");
    // Manager picked by the manager's own user id (2026-10-19, see CAPABILITY_MANAGER_BY_USER_ID) -- wins over every name candidate.
    const managerUserId = (cell(item, "instructor_manager_user_id") ?? "").replace(/-/g, "").toLowerCase();
    if (teachosUserId && managerUserId && CAPABILITY_MANAGER_BY_USER_ID[managerUserId]) forcedByTeachosId.set(teachosUserId, CAPABILITY_MANAGER_BY_USER_ID[managerUserId]);
    if (!teachosUserId || !manager) continue;
    const canonicalManager = CANONICAL_CAPABILITY_MANAGER_BY_NORMALIZED.get(normalize(manager));
    if (!canonicalManager) {
      invalidCount += 1;
      continue;
    }
    const list = validCandidatesByTeachosId.get(teachosUserId) ?? [];
    if (!list.includes(canonicalManager)) list.push(canonicalManager);
    validCandidatesByTeachosId.set(teachosUserId, list);
  }

  for (const [teachosUserId, forced] of forcedByTeachosId) validCandidatesByTeachosId.set(teachosUserId, [forced]);
  for (const [teachosUserId, candidates] of validCandidatesByTeachosId) {
    const nonLowPriority = candidates.filter((c) => normalize(c) !== LOW_PRIORITY_MANAGER);
    let manager: string;
    if (nonLowPriority.length > 0) {
      manager = nonLowPriority[0];
      if (candidates.length > nonLowPriority.length) droppedLowPriorityCount += 1;
    } else {
      // Only candidate(s) present are Prudhvi -- accept him as the fallback.
      manager = candidates[0];
    }
    const match = byTeachosId.get(teachosUserId);
    if (!match) {
      unmatchedCount += 1;
      continue;
    }
    if (match.teachosManager !== manager) {
      await db.update(instructorsTable).set({ teachosManager: manager }).where(eq(instructorsTable.id, match.id));
      match.teachosManager = manager;
    }
    matchedCount += 1;
  }
  return { matched: matchedCount, unmatched: unmatchedCount, invalid: invalidCount, droppedLowPriority: droppedLowPriorityCount, total_rows: rows.length };
}

// reconcilePayrollCandidates() was removed 2026-09-03 — payroll-converted
// status is now fully computed by recomputeStatuses() above (exit check,
// then IIT Kharagpur campus check, then remainder = payroll_converted) for
// the TeachOS-only pool that never matches Darwin at all. The
// PAYROLL_CONVERTED_EMPLOYEES hand-maintained override list was retired the
// same day for the same reason. A "Payroll Candidates" upload no longer
// does anything; the upload option was removed from the frontend too.
