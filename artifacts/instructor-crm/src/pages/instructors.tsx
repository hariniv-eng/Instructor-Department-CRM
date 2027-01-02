import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Briefcase, BookOpen, Building2, CalendarDays, ChevronDown, GraduationCap, Layers, MapPin, Search, SlidersHorizontal, UserCheck, Users, UsersRound, Wallet, X } from 'lucide-react';
import { useGetReportsInstructors, useUpdateInstructorGender, useUpdateInstructorSubject, useUpdateInstructorExitVerification, useUpdateInstructorExitDate, getGetReportsInstructorsQueryKey, ApiError } from '@workspace/api-client-react';
import type { AccessSplit, InstructorSummary } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { campusCityAndState } from '@/lib/campusRegions';
import { PageIntro, EmptyState, QueryError, SkeletonBlock, DownloadCsvButton, MiniStat, pct, usePagedRows, TablePager } from '@/components/ui-pieces';
import { downloadCsv, slugify, toCsv } from '@/lib/csv';
import { toast } from '@/hooks/use-toast';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { ActionTakenCell, MovementCell, actionLabel, currentMovements, getKnownMovements, movementLabel, useMovementsByInstructor, type Movement } from '@/components/movement-tracker';

// Manual-entry saves (Gender/Exit Verification/Subject below) used to fail
// completely silently on a rejected request (2026-09-26, per report: "manual
// entry ... is not filling the data") -- none of their mutations had an
// onError handler, so picking a dropdown value while your session had
// expired, or while browsing unauthenticated as "Manager view" (which never
// carries a session cookie at all -- see App.tsx's Guard comment), just
// quietly did nothing: the PATCH 401'd, the query was never invalidated, and
// the <select> snapped back to its old value on the next render with no
// explanation. This turns that same failure into a visible toast instead, so
// it's obvious a save didn't go through rather than looking like the field
// itself is broken.
function describeSaveError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "You're not signed in -- sign in as Admin (top-right) and try again.";
    if (error.status === 403) return "Your account doesn't have permission to change this.";
    return `Server said: ${error.message}`;
  }
  return error instanceof Error ? error.message : 'Could not reach the server -- check your connection and try again.';
}

export type CategoryKey = 'department' | 'instructors' | 'mentors' | 'instructors_mentors' | 'ops_team' | 'exception';

// Each tab's people list is the same union of darwin_only + both + teachos_only
// that backs the matching Overview KPI card's count -- so "165 Instructors" here
// always agrees with the "Instructors" number on the Overview tab. See
// artifacts/api-server/src/routes/reports.ts's accessBreakdown for the source.
// "Instructor Department" (2026-09-09, per request) is the same combined
// Instructors + Mentors + Operations team rollup as the Overview tab's 4th
// KPI card of the same name -- access_breakdown.department already existed
// on the API response for that card, so this tab needed no backend change,
// just wiring up the same field here.
// "Exception" (2026-09-18, per request; scope revised 2026-09-19; revised
// again 2026-09-29, per request: "whenever a capability manager... try to
// edit the exit list... the count of exceptions has to be decreased...
// only show the exceptions number when that manual entry is not
// reviewed") is a review queue, not a fourth population alongside
// Instructors/Mentors/Ops -- anyone still matched to Darwin or TeachOS is
// already counted in exactly one of those three (and in Department), and
// STAYS counted there regardless of what's picked in the Exit column:
// picking any value never changes the headcount -- actually removing
// someone from the active list is a deliberate separate step (the Manual
// Status control on the instructor detail page). This tab lists everyone
// with an exit record that hasn't been reviewed at all yet (the Exit
// column is still blank) -- picking ANY value there (Serving Notice
// Period, Exited, Absconded, or Payroll Converted) clears them from this
// queue, same as Darwinbox's own live exit record already showing
// "Revoked". See reports.ts's exceptionRows comment for the full rule.
//
// 2026-10-05, per request ("for exception if the person is exited then
// there details should be visible in the exception but not removed from
// the exception table"): someone who genuinely exits for good eventually
// drops out of Darwin's own active roster (and may never have had a
// TeachOS record at all) -- at that point they ARE NOT counted in
// Instructors/Mentors/Ops/Department anymore (that part of the rule above
// no longer applies to them), but their row still shows up here, with
// their exit details intact, until a Capability Manager actually reviews
// them. This is deliberate: the whole point of this queue is that an
// unresolved exit gets looked at, and a person quietly vanishing from
// Darwin's feed is exactly the case most likely to get missed otherwise.
const CATEGORY_TABS: { key: CategoryKey; label: string; icon: typeof UsersRound; description: string }[] = [
  { key: 'department', label: 'Instructor Department', icon: Building2, description: 'Instructors + Mentors + Operations team, combined.' },
  { key: 'instructors', label: 'Instructors', icon: UsersRound, description: 'Everyone counted toward the TeachOS instructor count.' },
  { key: 'mentors', label: 'Mentors', icon: GraduationCap, description: 'Darwin — Mentors department.' },
  { key: 'instructors_mentors', label: 'Instructors + Mentors', icon: Users, description: 'Instructors and Mentors combined, without the Operations team.' },
  { key: 'ops_team', label: 'Operations team', icon: Briefcase, description: 'Darwin — Delivery Support (Ops), filed under Operations rather than Instructor or Mentor.' },
  { key: 'exception', label: 'Exception', icon: AlertTriangle, description: 'People still in Darwin or TeachOS with an Approved or Pending With Approver exit record that has not been reviewed yet, and new TeachOS-only people (no Darwin record, no exit record) -- they are no longer made Payroll Converted automatically: set their Employee Status. Use the Exit column to record what happened -- marking someone Serving Notice Period, Exited or Absconded moves them to the Overview tab (Exception 2: Serving notice period / Exit lists); Payroll Converted removes them from the queue.' },
];

function formatCount(value: number | undefined) {
  return typeof value === 'number' ? value.toLocaleString('en-IN') : '—';
}

// Access column (2026-10-06, per request: "for every tab we have both / only
// Darwin / only TeachOS ... get it into the Instructors tab in a column
// format"): which system(s) hold this person's record -- the same three
// buckets the Overview cards break down by. Each person comes out of the
// report already placed in exactly one bucket (see reports.ts's
// buildAccessSplit), so it is tagged here rather than re-derived.
type AccessKind = 'both' | 'darwin_only' | 'teachos_only';
// workload (2026-10-16): all-time Workload from GET /reports/instructors -- the same figure as the Contribution tab with no date filter.
// university_joining_date (2026-12-04): Darwin's date of joining for university-payroll (UNI...) employee IDs; blank otherwise.
export type PersonWithAccess = InstructorSummary & { access: AccessKind; workload?: number | null; university_joining_date?: string | null };
export const ACCESS_LABELS: Record<AccessKind, string> = { both: 'Both', darwin_only: 'Only Darwin', teachos_only: 'Only TeachOS' };

export function mergedPeople(split: AccessSplit | undefined): PersonWithAccess[] {
  if (!split) return [];
  const tag = (list: InstructorSummary[] | undefined, access: AccessKind): PersonWithAccess[] => (list ?? []).map((person) => ({ ...person, access }));
  const merged = [...tag(split.darwin_only?.people, 'darwin_only'), ...tag(split.both?.people, 'both'), ...tag(split.teachos_only?.people, 'teachos_only')];
  return merged.sort((a, b) => a.full_name.localeCompare(b.full_name));
}

function initials(name: string) {
  return name.split(' ').map((part) => part[0]).filter(Boolean).slice(0, 2).join('');
}

// Gender filter (2026-09-09, per request) -- Darwin's raw "Gender" text
// (see reports.ts's toApiInstructorSummary) normalized down to three
// buckets so "male"/"Male"/"M" etc. all count the same way, and anyone with
// no gender on file (most commonly a TeachOS-only row with no Darwin record
// at all -- see the inDarwin gating on that field) falls into "Not on file"
// instead of silently being dropped from any bucket's count.
// Multi-select (2026-09-15, per request): every filter on this page now
// holds an ARRAY of selected keys rather than one -- an empty array means
// "no filter, show everyone" (this used to be the literal key 'all', now
// dropped from every filter's key type/option list since it's no longer a
// selectable checkbox, just the implicit "nothing checked" state). Picking
// more than one value within a single filter is OR'd (e.g. Male OR
// Female); different filters still combine with AND, same as before.
type GenderFilterKey = 'male' | 'female' | 'unknown';
const GENDER_FILTERS: { key: GenderFilterKey; label: string }[] = [
  { key: 'male', label: 'Male' },
  { key: 'female', label: 'Female' },
  { key: 'unknown', label: 'Not on file' },
];
export function normalizeGender(raw: string | null | undefined): 'male' | 'female' | 'unknown' {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'male' || value === 'm') return 'male';
  if (value === 'female' || value === 'f') return 'female';
  return 'unknown';
}

// Subject filter (2026-09-15, per request) -- Darwin's derived teaching-area
// field (dept_area, see departmentTaxonomy.ts) that already backs the
// "Subject" column on this page. Options are computed from whatever values
// are actually present in the active category (see subjectOptions below)
// rather than a hardcoded list -- departmentTaxonomy.ts's areas can grow
// over time and this filter should never silently miss a new one.
// "Not set" (UNSPECIFIED_SUBJECT) covers a null dept_area -- most commonly
// an Operations team row (excluded from the tech/non_tech taxonomy
// entirely) or a TeachOS-only row with no Darwin department match at all.
const UNSPECIFIED_SUBJECT = '__unspecified__';

// Capability Manager filter (2026-09-15, per request), same "same as
// gender" treatment: computed from the manager names actually present in
// the active category rather than a hardcoded list, so this doesn't need
// touching as TeachOS's own roster of managers changes over time.
const NO_CAPABILITY_MANAGER = '__none__';

// Product filter (2026-09-28, per request) -- replaces the Enrolled Plan
// filter above (removed same day, per request) now that Enrolled Plan's
// data feeds the derived Product column instead (see productLabel() below
// this page's PersonRow section). No "not on file" sentinel needed here --
// productLabel() always returns one of the product names (NIAT, Academy, Intensive, IIT X DSA, Support), never null.

// Payroll filter (2026-09-15, per request) -- mirrors the Payroll/Nxtwave
// badge already shown in the table for the Instructors category.
type PayrollFilterKey = 'payroll' | 'nxtwave';
const PAYROLL_FILTERS: { key: PayrollFilterKey; label: string }[] = [
  { key: 'payroll', label: 'Payroll' },
  { key: 'nxtwave', label: 'Nxtwave' },
];

// Campus filter (2026-09-15, per request), same "same as gender" treatment
// -- computed from the institute names actually present in the active
// category, same as Subject and Capability Manager above. Unlike those,
// `institutes` is a LIST per person (someone can be deployed to more than
// one campus at once, or transitioning between two), so this is a
// contains-match against that list rather than an equality check against
// a single value -- see matchesCampus() below. "Not set" (UNSPECIFIED_CAMPUS)
// covers an empty institutes list, e.g. Operations team rows (no Campus
// column at all) or an instructor not yet deployed anywhere.
const UNSPECIFIED_CAMPUS = '__unspecified__';
// Multi-select OR match: a person counts if they're deployed to ANY of the
// selected campuses (or, if "Not set" is among the selected values, if
// they have no institutes at all).
function matchesCampus(person: InstructorSummary, campusFilters: string[]): boolean {
  const institutes = person.institutes ?? [];
  return campusFilters.some((filter) => (filter === UNSPECIFIED_CAMPUS ? institutes.length === 0 : institutes.includes(filter)));
}

// Formats a multi-select filter's current selection for its breakdown card
// title and its trigger button -- one label when a single value is picked,
// a comma-joined list for two or three, else "N selected" so the header
// never runs unbounded.
function selectionSummary(selected: string[], labelFor: (key: string) => string): string {
  if (selected.length <= 3) return selected.map(labelFor).join(', ');
  return `${selected.length} selected`;
}

// Maintained Subject/area roster (2026-09-15, per request) -- mirrors
// departmentTaxonomy.ts's RULES-derived SUBJECT_AREAS exactly, since the
// manual-entry dropdown below must only ever offer names the backend's
// PATCH /instructors/:id/subject route will actually accept (it 400s on
// anything not on that list). Keep these two lists in sync by hand if a
// new area is ever added to that taxonomy.
const SUBJECT_AREAS: string[] = [
  'Frontend',
  'Backend',
  'DSA',
  'GenAI',
  'Artificial Intelligence & Emerging Technologies',
  'Interdisciplinary & Applied Sciences',
  'English',
  'Aptitude',
  'Maths',
];

// URL <-> filter-state sync (2026-09-28, per request: "whenever we go back
// make it go back to the last step not remove all the filters") -- every
// filter/search/category on this page used to live only in local React
// state, so navigating to an instructor's profile and back unmounted and
// remounted this component with fresh defaults, silently dropping whatever
// was selected. These two functions are inverses of each other:
// serializeFilters turns the current state into a query string that's kept
// in sync with the browser's URL (see the useEffect in InstructorsPage
// below) and is also handed to each PersonRow so its link to the profile
// page can carry it forward; parseFilters reads that same query string back
// out, whether it's the real URL this page loaded with (a bookmark, a
// shared link, browser back/forward) or the `back` param
// instructor-detail.tsx decodes and hands back. Anything at its default
// value is simply omitted, so a plain "/instructors" with no filters
// applied stays a clean bare URL, and an unrecognized value (a stale or
// hand-edited URL) is dropped rather than trusted verbatim.
const CATEGORY_KEYS: CategoryKey[] = ['department', 'instructors', 'mentors', 'instructors_mentors', 'ops_team', 'exception'];
const GENDER_KEYS: GenderFilterKey[] = ['male', 'female', 'unknown'];
const PAYROLL_KEYS: PayrollFilterKey[] = ['payroll', 'nxtwave'];

type FilterState = {
  category: CategoryKey;
  search: string;
  genderFilter: GenderFilterKey[];
  subjectFilter: string[];
  capabilityManagerFilter: string[];
  payrollFilter: PayrollFilterKey[];
  campusFilter: string[];
  productFilter: string[];
};

function serializeFilters(state: FilterState): string {
  const params = new URLSearchParams();
  if (state.category !== 'instructors') params.set('category', state.category);
  if (state.search.trim()) params.set('q', state.search);
  if (state.genderFilter.length > 0) params.set('gender', state.genderFilter.join(','));
  if (state.subjectFilter.length > 0) params.set('subject', state.subjectFilter.join(','));
  if (state.capabilityManagerFilter.length > 0) params.set('manager', state.capabilityManagerFilter.join(','));
  if (state.payrollFilter.length > 0) params.set('payroll', state.payrollFilter.join(','));
  if (state.campusFilter.length > 0) params.set('campus', state.campusFilter.join(','));
  if (state.productFilter.length > 0) params.set('product', state.productFilter.join(','));
  return params.toString();
}

function parseFilters(queryString: string): Partial<FilterState> {
  const params = new URLSearchParams(queryString);
  const splitParam = (key: string) => (params.get(key) ?? '').split(',').filter(Boolean);
  const result: Partial<FilterState> = {};
  const category = params.get('category');
  if (category && (CATEGORY_KEYS as string[]).includes(category)) result.category = category as CategoryKey;
  const q = params.get('q');
  if (q) result.search = q;
  const gender = splitParam('gender').filter((key) => (GENDER_KEYS as string[]).includes(key)) as GenderFilterKey[];
  if (gender.length > 0) result.genderFilter = gender;
  const subject = splitParam('subject');
  if (subject.length > 0) result.subjectFilter = subject;
  const manager = splitParam('manager');
  if (manager.length > 0) result.capabilityManagerFilter = manager;
  const payroll = splitParam('payroll').filter((key) => (PAYROLL_KEYS as string[]).includes(key)) as PayrollFilterKey[];
  if (payroll.length > 0) result.payrollFilter = payroll;
  const campus = splitParam('campus');
  if (campus.length > 0) result.campusFilter = campus;
  const product = splitParam('product');
  if (product.length > 0) result.productFilter = product;
  return result;
}

// Faceted filtering (2026-10-05, per request: "when we choose one
// particular filter and ... choose another filter, the numbers ... in that
// particular filter should be changed according to the filter that we have
// chosen at first" -- right now it isn't). Before this, every filter's own
// option list and counts (genderCounts/subjectOptions/
// capabilityManagerOptions/payrollCounts/campusOptions/productOptions
// below) were all computed straight from allPeople, completely ignoring
// whatever OTHER filters were currently active -- so picking Female in
// Gender never changed what Subject's counts showed, for instance. Only
// the final `people` list (the actual table rows) combined every filter
// together correctly.
//
// This applies every filter EXCEPT the one named in `exclude` -- the
// standard faceted-search pattern: a filter dimension's own displayed
// counts should reflect every OTHER active filter, but not collapse down
// to only its own already-selected value(s), so switching that dimension's
// selection to something else still shows a real, comparable count instead
// of a stale or self-narrowed one.
type FilterDimension = 'gender' | 'subject' | 'capabilityManager' | 'payroll' | 'campus' | 'product';
type ActiveFilters = {
  genderFilter: GenderFilterKey[];
  subjectFilter: string[];
  capabilityManagerFilter: string[];
  payrollFilter: PayrollFilterKey[];
  campusFilter: string[];
  productFilter: string[];
};
function facetedPeople(people: InstructorSummary[], exclude: FilterDimension, filters: ActiveFilters): InstructorSummary[] {
  return people.filter((person) => {
    if (exclude !== 'gender' && filters.genderFilter.length > 0 && !filters.genderFilter.includes(normalizeGender(person.gender))) return false;
    if (exclude !== 'subject' && filters.subjectFilter.length > 0 && !filters.subjectFilter.includes(person.dept_area || UNSPECIFIED_SUBJECT)) return false;
    if (exclude !== 'capabilityManager' && filters.capabilityManagerFilter.length > 0 && !filters.capabilityManagerFilter.includes(person.capability_manager || NO_CAPABILITY_MANAGER)) return false;
    if (exclude !== 'payroll' && filters.payrollFilter.length > 0 && !filters.payrollFilter.includes(person.is_payroll ? 'payroll' : 'nxtwave')) return false;
    if (exclude !== 'campus' && filters.campusFilter.length > 0 && !matchesCampus(person, filters.campusFilter)) return false;
    if (exclude !== 'product' && filters.productFilter.length > 0 && !filters.productFilter.includes(productLabel(person))) return false;
    return true;
  });
}

export default function InstructorsPage() {
  const reportQuery = useGetReportsInstructors();
  const report = reportQuery.data;
  // Parsed once, on mount only -- either the real URL this page loaded
  // with, or the `back` param instructor-detail.tsx hands back (see
  // parseFilters above).
  const initialFilters = useMemo(() => parseFilters(typeof window !== 'undefined' ? window.location.search : ''), []);
  const [category, setCategory] = useState<CategoryKey>(initialFilters.category ?? 'instructors');
  const [search, setSearch] = useState(initialFilters.search ?? '');
  const [genderFilter, setGenderFilter] = useState<GenderFilterKey[]>(initialFilters.genderFilter ?? []);
  const [subjectFilter, setSubjectFilter] = useState<string[]>(initialFilters.subjectFilter ?? []);
  const [capabilityManagerFilter, setCapabilityManagerFilter] = useState<string[]>(initialFilters.capabilityManagerFilter ?? []);
  const [payrollFilter, setPayrollFilter] = useState<PayrollFilterKey[]>(initialFilters.payrollFilter ?? []);
  const [campusFilter, setCampusFilter] = useState<string[]>(initialFilters.campusFilter ?? []);
  const [productFilter, setProductFilter] = useState<string[]>(initialFilters.productFilter ?? []);

  // Keeps the URL bar in sync with the current filters/search/category
  // (2026-09-28, per request: "whenever we go back make it go back to the
  // last step not remove all the filters") -- so a person row's link to
  // their profile can carry this exact view forward (see filterQueryString
  // below and PersonRow's backQuery prop), and a bookmarked/shared
  // /instructors link reopens with the same filters applied. This uses the
  // raw History API directly rather than wouter's own navigate() -- this
  // app's Guard/RoutedErrorBoundary (see App.tsx) both key off wouter's
  // location on every render, and driving that through wouter here caused
  // a crash on this tab; a plain replaceState updates the address bar
  // without wouter's router ever seeing it, which is all bookmarking and
  // the back-link need.
  const filterQueryString = serializeFilters({ category, search, genderFilter, subjectFilter, capabilityManagerFilter, payrollFilter, campusFilter, productFilter });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const next = filterQueryString ? `/instructors?${filterQueryString}` : '/instructors';
    if (window.location.pathname + window.location.search !== next) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [filterQueryString]);

  // Resets every filter back to "nothing selected" (= all) in one click
  // (2026-09-15, per request) -- deliberately leaves `search` and
  // `category` alone, since those aren't filters in the same sense (the
  // tab you're on, and a free-text lookup), just the 6 filters above.
  function clearFilters() {
    setGenderFilter([]);
    setSubjectFilter([]);
    setCapabilityManagerFilter([]);
    setPayrollFilter([]);
    setCampusFilter([]);
    setProductFilter([]);
  }

  const split = report?.access_breakdown?.[category];
  const allPeople = useMemo(() => mergedPeople(split), [split]);
  const people = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allPeople.filter((person) => {
      if (genderFilter.length > 0 && !genderFilter.includes(normalizeGender(person.gender))) return false;
      if (subjectFilter.length > 0 && !subjectFilter.includes(person.dept_area || UNSPECIFIED_SUBJECT)) return false;
      if (capabilityManagerFilter.length > 0 && !capabilityManagerFilter.includes(person.capability_manager || NO_CAPABILITY_MANAGER)) return false;
      if (payrollFilter.length > 0 && !payrollFilter.includes(person.is_payroll ? 'payroll' : 'nxtwave')) return false;
      if (campusFilter.length > 0 && !matchesCampus(person, campusFilter)) return false;
      if (productFilter.length > 0 && !productFilter.includes(productLabel(person))) return false;
      if (!query) return true;
      return person.full_name.toLowerCase().includes(query) || (person.employee_id ?? '').toLowerCase().includes(query) || (person.teachos_user_id ?? '').toLowerCase().includes(query);
    });
  }, [allPeople, search, genderFilter, subjectFilter, capabilityManagerFilter, payrollFilter, campusFilter, productFilter]);

  const activeTab = CATEGORY_TABS.find((tab) => tab.key === category)!;

  // Counts per gender bucket for the currently-viewed category (2026-09-09,
  // per request: "add a filter ... to check how many female and male
  // employees we have"). Computed from allPeople, same as the Capability
  // Manager coverage stats below, so switching category updates the counts
  // but the search box doesn't -- this is meant to answer "how many of this
  // category are Male/Female", not "how many of my search results are".
  const activeFilters: ActiveFilters = { genderFilter, subjectFilter, capabilityManagerFilter, payrollFilter, campusFilter, productFilter };
  const genderFacetPeople = useMemo(() => facetedPeople(allPeople, 'gender', activeFilters), [allPeople, subjectFilter, capabilityManagerFilter, payrollFilter, campusFilter, productFilter]);
  const genderCounts = useMemo(() => {
    const counts: Record<GenderFilterKey, number> = { male: 0, female: 0, unknown: 0 };
    for (const person of genderFacetPeople) counts[normalizeGender(person.gender)] += 1;
    return counts;
  }, [genderFacetPeople]);

  // Cross-category breakdown (2026-09-09, per follow-up request): picking a
  // gender from the dropdown shouldn't just filter the table for whichever
  // category tab happens to be active -- it should also answer "how many
  // Female/Male people are there in Instructor Department / Instructors /
  // Mentors / Operations team", all four at once, regardless of which tab
  // is currently selected. Each category's own access_breakdown split is
  // pulled and merged independently here (not derived from `allPeople`,
  // which only ever holds the ACTIVE tab's people).
  const genderBreakdown = useMemo(() => {
    if (genderFilter.length === 0 || !report?.access_breakdown) return null;
    return CATEGORY_TABS.map((tab) => {
      const tabPeople = mergedPeople(report.access_breakdown?.[tab.key]);
      return { key: tab.key, label: tab.label, count: tabPeople.filter((person) => genderFilter.includes(normalizeGender(person.gender))).length, total: tabPeople.length };
    });
  }, [report, genderFilter]);

  // Subject filter options + counts for the currently-viewed category
  // (2026-09-15, per request) -- same "same as gender" treatment as above,
  // but the option set itself is data-driven (see UNSPECIFIED_SUBJECT's
  // comment) rather than a fixed list.
  const subjectFacetPeople = useMemo(() => facetedPeople(allPeople, 'subject', activeFilters), [allPeople, genderFilter, capabilityManagerFilter, payrollFilter, campusFilter, productFilter]);
  const subjectOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const person of subjectFacetPeople) {
      const key = person.dept_area || UNSPECIFIED_SUBJECT;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const areas = [...counts.keys()].filter((key) => key !== UNSPECIFIED_SUBJECT).sort((a, b) => a.localeCompare(b));
    const options = areas.map((area) => ({ key: area, label: area, count: counts.get(area)! }));
    if (counts.has(UNSPECIFIED_SUBJECT)) options.push({ key: UNSPECIFIED_SUBJECT, label: 'Not set', count: counts.get(UNSPECIFIED_SUBJECT)! });
    return options;
  }, [subjectFacetPeople]);

  const subjectBreakdown = useMemo(() => {
    if (subjectFilter.length === 0 || !report?.access_breakdown) return null;
    return CATEGORY_TABS.map((tab) => {
      const tabPeople = mergedPeople(report.access_breakdown?.[tab.key]);
      return { key: tab.key, label: tab.label, count: tabPeople.filter((person) => subjectFilter.includes(person.dept_area || UNSPECIFIED_SUBJECT)).length, total: tabPeople.length };
    });
  }, [report, subjectFilter]);

  // Capability Manager filter options + counts, same pattern as Subject
  // above (2026-09-15, per request).
  const capabilityManagerFacetPeople = useMemo(() => facetedPeople(allPeople, 'capabilityManager', activeFilters), [allPeople, genderFilter, subjectFilter, payrollFilter, campusFilter, productFilter]);
  const capabilityManagerOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const person of capabilityManagerFacetPeople) {
      const key = person.capability_manager || NO_CAPABILITY_MANAGER;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const managers = [...counts.keys()].filter((key) => key !== NO_CAPABILITY_MANAGER).sort((a, b) => a.localeCompare(b));
    const options = managers.map((manager) => ({ key: manager, label: manager, count: counts.get(manager)! }));
    if (counts.has(NO_CAPABILITY_MANAGER)) options.push({ key: NO_CAPABILITY_MANAGER, label: 'Not on file', count: counts.get(NO_CAPABILITY_MANAGER)! });
    return options;
  }, [capabilityManagerFacetPeople]);

  const capabilityManagerBreakdown = useMemo(() => {
    if (capabilityManagerFilter.length === 0 || !report?.access_breakdown) return null;
    return CATEGORY_TABS.map((tab) => {
      const tabPeople = mergedPeople(report.access_breakdown?.[tab.key]);
      return { key: tab.key, label: tab.label, count: tabPeople.filter((person) => capabilityManagerFilter.includes(person.capability_manager || NO_CAPABILITY_MANAGER)).length, total: tabPeople.length };
    });
  }, [report, capabilityManagerFilter]);

  // Payroll filter counts + breakdown, same pattern as Gender above
  // (2026-09-15, per request).
  const payrollFacetPeople = useMemo(() => facetedPeople(allPeople, 'payroll', activeFilters), [allPeople, genderFilter, subjectFilter, capabilityManagerFilter, campusFilter, productFilter]);
  const payrollCounts = useMemo(() => {
    const counts: Record<PayrollFilterKey, number> = { payroll: 0, nxtwave: 0 };
    for (const person of payrollFacetPeople) counts[person.is_payroll ? 'payroll' : 'nxtwave'] += 1;
    return counts;
  }, [payrollFacetPeople]);

  const payrollBreakdown = useMemo(() => {
    if (payrollFilter.length === 0 || !report?.access_breakdown) return null;
    return CATEGORY_TABS.map((tab) => {
      const tabPeople = mergedPeople(report.access_breakdown?.[tab.key]);
      return { key: tab.key, label: tab.label, count: tabPeople.filter((person) => payrollFilter.includes(person.is_payroll ? 'payroll' : 'nxtwave')).length, total: tabPeople.length };
    });
  }, [report, payrollFilter]);

  // Campus filter options + counts for the currently-viewed category
  // (2026-09-15, per request), same pattern as Subject/Capability Manager
  // above -- except a person can count toward more than one option here
  // (see matchesCampus's comment), so these counts don't sum to allPeople.length.
  const campusFacetPeople = useMemo(() => facetedPeople(allPeople, 'campus', activeFilters), [allPeople, genderFilter, subjectFilter, capabilityManagerFilter, payrollFilter, productFilter]);
  const campusOptions = useMemo(() => {
    const counts = new Map<string, number>();
    let unspecified = 0;
    for (const person of campusFacetPeople) {
      const institutes = person.institutes ?? [];
      if (institutes.length === 0) { unspecified += 1; continue; }
      for (const institute of institutes) counts.set(institute, (counts.get(institute) ?? 0) + 1);
    }
    const campuses = [...counts.keys()].sort((a, b) => a.localeCompare(b));
    const options = campuses.map((campus) => ({ key: campus, label: campus, count: counts.get(campus)! }));
    if (unspecified > 0) options.push({ key: UNSPECIFIED_CAMPUS, label: 'Not set', count: unspecified });
    return options;
  }, [campusFacetPeople]);

  const campusBreakdown = useMemo(() => {
    if (campusFilter.length === 0 || !report?.access_breakdown) return null;
    return CATEGORY_TABS.map((tab) => {
      const tabPeople = mergedPeople(report.access_breakdown?.[tab.key]);
      return { key: tab.key, label: tab.label, count: tabPeople.filter((person) => matchesCampus(person, campusFilter)).length, total: tabPeople.length };
    });
  }, [report, campusFilter]);

  // Product filter options + counts (2026-09-28, per request) -- same
  // pattern as Subject/Capability Manager above, but built from the
  // derived productLabel() rather than a raw field, and with no
  // "unspecified" bucket since productLabel() is total (always NIAT,
  // Academy, Intensive, or IIT X DSA).
  const productFacetPeople = useMemo(() => facetedPeople(allPeople, 'product', activeFilters), [allPeople, genderFilter, subjectFilter, capabilityManagerFilter, payrollFilter, campusFilter]);
  const productOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const person of productFacetPeople) {
      const key = productLabel(person);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    // Every product is always offered, even with nobody in the current view (2026-10-08, per
    // request: "add Support as a value in the Product filter") -- previously a product only
    // appeared when the active tab happened to contain someone with it, so Support was
    // invisible everywhere except the tabs that include the Operations team.
    for (const product of ALL_PRODUCTS) if (!counts.has(product)) counts.set(product, 0);
    const products = [...counts.keys()].sort((a, b) => a.localeCompare(b));
    return products.map((product) => ({ key: product, label: product, count: counts.get(product)! }));
  }, [productFacetPeople]);

  const productBreakdown = useMemo(() => {
    if (productFilter.length === 0 || !report?.access_breakdown) return null;
    return CATEGORY_TABS.map((tab) => {
      const tabPeople = mergedPeople(report.access_breakdown?.[tab.key]);
      return { key: tab.key, label: tab.label, count: tabPeople.filter((person) => productFilter.includes(productLabel(person))).length, total: tabPeople.length };
    });
  }, [report, productFilter]);

  const anyFilterActive = genderFilter.length > 0 || subjectFilter.length > 0 || capabilityManagerFilter.length > 0 || payrollFilter.length > 0 || campusFilter.length > 0 || productFilter.length > 0;

  return <div className="mx-auto max-w-[1500px]">
    <PageIntro
      eyebrow="Workforce register / Darwin + TeachOS"
      title="Instructor records"
      description="Instructors, Mentors, and the Operations team -- each list is exactly who the matching Overview card counts."
    />

    <div className="mb-5 flex flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-xs">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-wrap gap-1 rounded-lg bg-secondary p-1" role="group" aria-label="Filter by category">
          {CATEGORY_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = category === tab.key;
            return <button key={tab.key} type="button" data-testid={`button-category-${tab.key}`} onClick={() => setCategory(tab.key)} aria-pressed={isActive} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-bold transition-colors ${isActive ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}>
              <Icon size={14} /> {tab.label}
              <span className="ml-1 font-mono-ui text-[10px] opacity-70">{formatCount(report?.kpis[tab.key === 'department' ? 'department_total_count' : tab.key === 'instructors' ? 'total_instructor_count' : tab.key === 'mentors' ? 'mentors_count' : tab.key === 'instructors_mentors' ? 'instructors_mentors_count' : tab.key === 'ops_team' ? 'ops_team_count' : 'exception_count'])}</span>
            </button>;
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4 border-t border-border/70 pt-3">
        <MultiSelectFilter
          label="Gender"
          options={GENDER_FILTERS.map((filter) => ({ key: filter.key, label: filter.label, count: genderCounts[filter.key] }))}
          selected={genderFilter}
          onChange={(next) => setGenderFilter(next as GenderFilterKey[])}
          testId="select-gender-filter"
          widthClass="w-[170px]"
        />
        <MultiSelectFilter label="Subject" options={subjectOptions} selected={subjectFilter} onChange={setSubjectFilter} testId="select-subject-filter" />
        <MultiSelectFilter label="Capability Manager" options={capabilityManagerOptions} selected={capabilityManagerFilter} onChange={setCapabilityManagerFilter} testId="select-capability-manager-filter" />
        <MultiSelectFilter
          label="Payroll"
          options={PAYROLL_FILTERS.map((filter) => ({ key: filter.key, label: filter.label, count: payrollCounts[filter.key] }))}
          selected={payrollFilter}
          onChange={(next) => setPayrollFilter(next as PayrollFilterKey[])}
          testId="select-payroll-filter"
          widthClass="w-[170px]"
        />
        <MultiSelectFilter label="Campus" options={campusOptions} selected={campusFilter} onChange={setCampusFilter} testId="select-campus-filter" />
        <MultiSelectFilter label="Product" options={productOptions} selected={productFilter} onChange={setProductFilter} testId="select-product-filter" />
        {anyFilterActive && <button type="button" data-testid="button-clear-filters" onClick={clearFilters} className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11px] font-bold text-foreground transition-colors hover:bg-secondary">
          <X size={13} /> Clear filters
        </button>}
        {anyFilterActive && <span className="font-mono-ui text-[10px] text-muted-foreground">Table below is filtered to {activeTab.label.toLowerCase()}; see the breakdown card(s) below for every category.</span>}
        <div className="relative w-full sm:ml-auto sm:w-[300px]"><Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, employee ID, or TeachOS user ID..." data-testid="input-search-instructors" className="h-10 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-[12px] outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-ring/25" /></div>
      </div>
    </div>

    {genderFilter.length > 0 && genderBreakdown && <section className="mb-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#f3e8fb] text-[#7c3aa8]"><Users size={16} /></span>
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Darwin — Gender field</p>
          <h2 className="text-[15px] font-extrabold tracking-[-0.03em]">{selectionSummary(genderFilter, (key) => GENDER_FILTERS.find((filter) => filter.key === key)?.label ?? key)} headcount, by category</h2>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {genderBreakdown.map((row) => <MiniStat key={row.key} label={row.label} value={row.count} meta={`${pct(row.count, row.total)} of ${row.label.toLowerCase()}`} tone="muted" />)}
      </div>
    </section>}

    {subjectFilter.length > 0 && subjectBreakdown && <section className="mb-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#e3f0fb] text-[#1d6fa5]"><BookOpen size={16} /></span>
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Darwin — derived teaching area</p>
          <h2 className="text-[15px] font-extrabold tracking-[-0.03em]">{selectionSummary(subjectFilter, (key) => (key === UNSPECIFIED_SUBJECT ? 'Not set' : key))} headcount, by category</h2>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {subjectBreakdown.map((row) => <MiniStat key={row.key} label={row.label} value={row.count} meta={`${pct(row.count, row.total)} of ${row.label.toLowerCase()}`} tone="muted" />)}
      </div>
    </section>}

    {capabilityManagerFilter.length > 0 && capabilityManagerBreakdown && <section className="mb-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#dff0eb] text-[#256e65]"><UserCheck size={16} /></span>
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.17em] text-muted-foreground">TeachOS — Capability Manager</p>
          <h2 className="text-[15px] font-extrabold tracking-[-0.03em]">{selectionSummary(capabilityManagerFilter, (key) => (key === NO_CAPABILITY_MANAGER ? 'Not on file' : key))} headcount, by category</h2>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {capabilityManagerBreakdown.map((row) => <MiniStat key={row.key} label={row.label} value={row.count} meta={`${pct(row.count, row.total)} of ${row.label.toLowerCase()}`} tone="muted" />)}
      </div>
    </section>}

    {payrollFilter.length > 0 && payrollBreakdown && <section className="mb-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#e6e9fb] text-[#4a4fb0]"><Wallet size={16} /></span>
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Payroll status</p>
          <h2 className="text-[15px] font-extrabold tracking-[-0.03em]">{selectionSummary(payrollFilter, (key) => PAYROLL_FILTERS.find((filter) => filter.key === key)?.label ?? key)} headcount, by category</h2>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {payrollBreakdown.map((row) => <MiniStat key={row.key} label={row.label} value={row.count} meta={`${pct(row.count, row.total)} of ${row.label.toLowerCase()}`} tone="muted" />)}
      </div>
    </section>}

    {campusFilter.length > 0 && campusBreakdown && <section className="mb-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#fbe9e3] text-[#b0511f]"><MapPin size={16} /></span>
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Campus</p>
          <h2 className="text-[15px] font-extrabold tracking-[-0.03em]">{selectionSummary(campusFilter, (key) => (key === UNSPECIFIED_CAMPUS ? 'Not set' : key))} headcount, by category</h2>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {campusBreakdown.map((row) => <MiniStat key={row.key} label={row.label} value={row.count} meta={`${pct(row.count, row.total)} of ${row.label.toLowerCase()}`} tone="muted" />)}
      </div>
    </section>}

    {productFilter.length > 0 && productBreakdown && <section className="mb-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#eef0fb] text-[#4a4fb0]"><Layers size={16} /></span>
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Product</p>
          <h2 className="text-[15px] font-extrabold tracking-[-0.03em]">{selectionSummary(productFilter, (key) => key)} headcount, by category</h2>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {productBreakdown.map((row) => <MiniStat key={row.key} label={row.label} value={row.count} meta={`${pct(row.count, row.total)} of ${row.label.toLowerCase()}`} tone="muted" />)}
      </div>
    </section>}

    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-col gap-1">
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.16em] text-muted-foreground"><span data-testid="text-instructor-count">{people.length}</span> {activeTab.label.toLowerCase()} in view</p>
        <p className="text-[11px] text-muted-foreground">{activeTab.description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* Custom filter (2026-10-07): opens the full-column filter page. */}
        <Link href={filterQueryString ? `/instructors/custom-filter?from=${encodeURIComponent(filterQueryString)}` : '/instructors/custom-filter'} data-testid="button-custom-filter" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-[11px] font-bold text-foreground transition-colors hover:bg-secondary">
          <SlidersHorizontal size={13} /> Custom filter
        </Link>
        <DownloadCsvButton onClick={() => downloadInstructorsCsv(category, people)} disabled={people.length === 0} testId="button-download-instructors-csv" />
      </div>
    </div>

    {reportQuery.isLoading && <div className="overflow-hidden rounded-xl border border-border bg-card"><div className="space-y-3 p-4">{[1, 2, 3, 4, 5].map((item) => <SkeletonBlock key={item} className="h-12" />)}</div></div>}
    {reportQuery.isError && <QueryError message="The instructor register could not be loaded." />}
    {!reportQuery.isLoading && !reportQuery.isError && people.length === 0 && <EmptyState title={`No ${activeTab.label.toLowerCase()} match this search`} description="Try a broader search or clear the search box." />}
    {!reportQuery.isLoading && !reportQuery.isError && people.length > 0 && <CategoryTable category={category} people={people} backQuery={filterQueryString} />}
  </div>;
}

// Checkbox-list dropdown backing every filter on this page (2026-09-15, per
// request -- "add multiple filter options"). A native <select multiple>
// needs ctrl/cmd-click to pick more than one value, which is not
// discoverable and doesn't work on touch at all -- this is the standard
// checkbox-popover pattern instead: click the trigger to open, check any
// number of options, click outside (or the trigger again) to close.
// `selected`/`onChange` are plain string arrays so gender/payroll's typed
// keys and subject/capability-manager/campus's dynamic string keys can all
// share one component -- callers narrow the type back with `as` where
// needed (see the two typed filters' onChange props in the JSX below).
// Exported 2026-10-16 so the Training Stats tab uses the same filter dropdowns.
export function MultiSelectFilter({ label, options, selected, onChange, testId, widthClass = 'max-w-[220px]' }: {
  label: string;
  options: { key: string; label: string; count: number }[];
  selected: string[];
  onChange: (next: string[]) => void;
  testId: string;
  widthClass?: string;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  function toggle(key: string) {
    onChange(selected.includes(key) ? selected.filter((existing) => existing !== key) : [...selected, key]);
  }

  const summary = selected.length === 0
    ? 'All'
    : selected.length === 1
      ? (options.find((option) => option.key === selected[0])?.label ?? selected[0])
      : `${selected.length} selected`;

  return <div className="flex flex-wrap items-center gap-2">
    <label className="font-mono-ui text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{label}</label>
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid={testId}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex h-9 items-center justify-between gap-2 rounded-lg border bg-background px-2.5 text-[12px] font-bold outline-none transition-colors focus:ring-2 focus:ring-ring/25 ${widthClass} ${selected.length > 0 ? 'border-primary text-primary' : 'border-border text-foreground'}`}
      >
        <span className="truncate">{summary}</span>
        <ChevronDown size={14} className={`shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {/* z-50 (2026-11-09): above the table's frozen header (sticky, z-20), which was covering the open list. */}
      {open && <div role="listbox" className="absolute left-0 top-full z-50 mt-1 max-h-[280px] w-max min-w-[220px] overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-lg">
        {options.length === 0 && <p className="px-2 py-1.5 text-[11px] text-muted-foreground">No options for this category</p>}
        {options.map((option) => <label key={option.key} data-testid={`${testId}-option-${option.key}`} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12px] transition-colors hover:bg-secondary">
          <input type="checkbox" checked={selected.includes(option.key)} onChange={() => toggle(option.key)} className="h-3.5 w-3.5 shrink-0 accent-primary" />
          <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{option.label}</span>
          <span className="shrink-0 font-mono-ui text-[10px] text-muted-foreground">{formatCount(option.count)}</span>
        </label>)}
      </div>}
    </div>
  </div>;
}

// Column set is per-category: Instructors, Mentors, the combined
// "Instructor Department" list, and Exception all show the identical
// column set now, Payroll included (2026-09-21, per request -- see
// gridColsClass below for the full explanation). Operations team is the
// one deliberate exception: Department in place of Subject, since ops rows
// aren't teaching one, and no Payroll or Campus either. Campus (the
// institutes list) is common to the other four.
// Department (Darwin's raw department field, e.g. "Instructors -- Frontend")
// is now its own explicit column for Instructors and Mentors too (2026-09-09,
// per request) -- separate from Subject (dept_area, the derived teaching
// area used for the taxonomy) rather than replacing it. Operations team
// already showed this same `department` value in what was labeled "Subject"
// for other categories, so it keeps its single "Department" column as-is
// rather than gaining a second, redundant one.
// Designation (Darwin's raw "Designation" field) is its own explicit column
// for every category (2026-09-09, per request, mirroring the same change on
// the Overview tab's drill-down table) -- it used to be shown only as a
// small line under the person's name; that's removed now that it has its
// own column, to avoid showing the same value twice in one row.
// Rows are Links (for click-through to the instructor detail page), so this
// uses a CSS grid rather than a real <table> -- an <a> can't be a direct
// child of <tbody> -- matching the grid-row pattern this page already used.
// Columns are fixed pixel widths, not fr/minmax, and the header + rows sit
// together inside one horizontally-scrolling container: a full 32-character
// TeachOS user ID doesn't fit alongside the other columns, and letting the
// grid compress it was what made the ID visually run into the Subject
// column next to it. Fixed widths never compress -- the row scrolls
// sideways instead, per the user's explicit ask for a horizontal scrollbar.
// Tailwind's build-time scanner only picks up class names it can find as
// complete literal text in the source, so each category's grid template is
// spelled out in full below rather than assembled from interpolated pieces
// -- a dynamically-built arbitrary-value class silently gets no CSS at all.
// Gender is the last column for every category (2026-09-09, per request) --
// a plain read-only value when it came from Darwin, or a Male/Female
// dropdown when it didn't, so a human can mark it for whoever Darwin can't
// supply it for (150px, added to every literal template below -- see
// PersonRow's gender cell; kept as full literal strings, not interpolated,
// per the Tailwind gotcha explained above).
// Email (Darwin's Org Email Id -- 2026-09-15, per request) sits right after
// TeachOS User ID, alongside the other identity/ID columns, in every
// category's grid template (220px, added to every literal template below --
// kept as full literal strings, not interpolated, per the Tailwind gotcha
// explained above). Location (Darwin's own Work Location field --
// 2026-09-15, per request) sits right after Email -- distinct from Campus
// (institutes, TeachOS deployment), which stays where it was (150px).
// Trailing 190px on every variant below is the new Exit column (2026-09-17,
// per request) -- wide enough for the "Serving Notice Period" dropdown
// option text (the longest of the three) without clipping.
// Enrolled Plan (TeachOS's own enrolled_plans field, 2026-09-27, per
// request) is now the very last column on every variant (170px) -- a plain
// read-only value, same treatment as Capability Manager/Manager (Darwin).
function gridColsClass(category: CategoryKey): string {
  // Payroll is now shown everywhere Subject/Campus are (2026-09-21, per
  // request: "make sure we have all the columns we have one ... for
  // example instructors table we have payroll column but it is not in any
  // other, make sure it is visible in all the tables properly") --
  // Instructors, Mentors, the combined "Instructor Department" list, and
  // Exception all share this identical 14-column set now. is_payroll can
  // only ever be true for a genuine instructor row -- classifyDepartment()/
  // recomputeStatuses() never assigns the payroll_converted classification
  // to a Mentors- or Ops-department row (those are decided by the
  // department-level rules first, before the TeachOS-only-leftover/payroll
  // path is ever reached -- see reconcile.ts) -- so a Mentor or Ops row
  // mixed into Department/Exception just reads "Nxtwave" in this column,
  // same as any non-payroll instructor. Never wrong, just not usually the
  // interesting value there.
  if (category === 'instructors' || category === 'mentors' || category === 'instructors_mentors' || category === 'department' || category === 'exception') return 'grid-cols-[260px_190px_130px_280px_220px_150px_160px_170px_220px_160px_110px_140px_150px_120px_110px_190px_190px_160px_130px_130px_150px_170px_140px_170px_190px_150px_260px_150px]';
  // Operations team keeps its own shape (2026-09-21: not part of the above
  // request) -- no Campus column (ops rows aren't deployed to a teaching
  // campus the way instructors and mentors are), a single Department
  // column instead of Subject+Department, and no Payroll either (same
  // reason it's never meaningful for Mentors: payroll_converted can't be
  // assigned to an ops row).
  return 'grid-cols-[260px_190px_130px_280px_220px_150px_280px_140px_150px_120px_110px_190px_190px_160px_130px_150px_170px_140px_170px_190px_150px_260px_150px]';
}

// Manager (Darwin) (2026-09-22, per request: "in the overview table we have
// darwin(manager) column right i want that to be reflected in the
// instructor tab table also") -- Darwin's own Direct Manager field
// (person.darwin_manager), already shown next to Capability Manager on the
// Overview drill-down (dashboard.tsx) and the instructor detail page; this
// just adds the same read-only column here, right after Capability Manager,
// mirroring that existing pairing. 190px, added to both grid templates
// above and every list below.
//
// Bifurcation (2026-09-22, per request: "create a new column where it
// should show the bifurcation who that employee is such as instructor,
// mentor or Delivery support") -- derived from person.classification, NOT
// dept_bucket: dept_bucket is nulled server-side for every Mentor/Ops row
// (see reports.ts's toApiInstructorSummary comment), so it can't tell those
// apart once mixed into the combined "Instructor Department"/"Exception"
// views. classification is never nulled that way, so it's the reliable
// source -- see bifurcationLabel below. 160px, added to both grid templates
// above and every list below, right after the new Manager (Darwin) column.
export function bifurcationLabel(classification: string | null): string {
  if (classification === 'mentor') return 'Mentor';
  if (classification === 'excluded_ops_managers') return 'Delivery Support';
  // "instructor_ops" is declared in departmentTaxonomy.ts's DeptBucket type
  // but classifyDepartment() doesn't currently ever return it -- handled
  // here anyway so this label stays correct if that ever changes.
  if (classification === 'instructor_ops') return 'Instructor Team Operations';
  // Every other classification this report ever includes (null,
  // "payroll_converted", "iit_kharagpur_team") is an ordinary counted
  // instructor.
  return 'Instructor';
}

// Product (2026-09-28, per request: divide instructors across the
// company's four products -- NIAT, Academy, Intensive, IIT X DSA) --
// derived read-only, same treatment as Bifurcation above: checked in a
// fixed priority order (Academy, then IIT X DSA, then Intensive), with
// NIAT as the default for everyone who matches none of the other three.
//   - Academy (rule changed 2026-10-13, per request): Campus (institutes) has ANY entry containing
//     "academy" (case-insensitive), the same way Intensive works below. The Enrolled Plans history
//     that follows no longer decides this -- kept only as a record of the old rule:
//     (old rule: TeachOS Enrolled Plans field (2026-09-29 finding: this field
//     now holds a numbered, newline-separated list of EVERY plan a person is
//     enrolled in, e.g. "1. CBA_ONBOARDING\n2. NIAT" -- it used to be a
//     single flat plan code, which is why an exact-match check silently
//     stopped matching anyone once the source format changed) contains the
//     code CCBP_ACADEMY_GENIUS_CAREER_PLUS anywhere in that list (the "CCBP
//     Academy Genius Career Plus" plan). Other Academy-adjacent codes exist
//     in the live data (CCBP_ACADEMY_GENIUS without Career Plus,
//     CCBP_ACADEMY_SMART) but are deliberately NOT included here, per
//     explicit confirmation -- only CCBP_ACADEMY_GENIUS_CAREER_PLUS counts.)
//   - IIT X DSA (rule changed 2026-10-08, per request -- the old
//     "software developer" designation test is gone): Darwin Location
//     (work_location -- sourced from Darwin's Workspace field, see
//     reports.ts's toApiInstructorSummary) contains "Kapil Kavuri Hub" or
//     "KKH" (any floor; the live values are inconsistently spaced, hence
//     the loose substring match), AND (clarified 2026-10-08: "it is not
//     'or' it is 'and'") BOTH of
//       - the TeachOS Capability Manager is missing, and
//       - the Darwin manager is Jashwanth Dandu (NW0005864).
//     PLUS (2026-10-09, per request: "also include instructors whose darwin
//     manager is Jashwanth Dandu (NW0005864)") anyone whose Darwin manager is
//     Jashwanth Dandu, wherever they sit and whatever their Capability
//     Manager. The KKH rule above is therefore already covered by this one
//     (it needs that same manager), so in effect: Darwin manager =
//     Jashwanth Dandu (NW0005864). Support (Ops) and Academy are still
//     decided first.
//   - Intensive: Campus (institutes) has ANY entry containing "intensive"
//     (case-insensitive substring match, 2026-10-05, per request: "if the
//     campus column value contains the value intensive then they are
//     considered as intensive product") -- replaces the earlier exact-match
//     list ("Intensive Offline DC", then "Intensive Offline Kukatpally"
//     added the same day) so a new Intensive Offline center added to the
//     live data in the future (a new city/location) is picked up
//     automatically, without needing another code change each time.
//   - Everyone else: NIAT, further split in two (2026-09-28, per request,
//     same day) --
//       - NIAT (Training): Campus (institutes) includes the literal
//         "Training Institute" entry.
//       - NIAT (Deployed): everyone else in the NIAT bucket -- per
//         request, "if they have any name or a college name" in Campus.
//         (2026-10-08, per request: a blank Campus now counts as NIAT
//         (Training) instead -- see productLabel().)
//   - Support (2026-10-08, per request): every Operations team row
//     (classification excluded_ops_managers / instructor_ops). Checked
//     before everything else in productLabel().
// 140px, added to both grid templates below and every list below, as the
// new last column (matching how Enrolled Plan was added as the last column
// on 2026-09-27).
export const ALL_PRODUCTS = ['NIAT (Deployed)', 'NIAT (Training)', 'Academy', 'Intensive', 'IIT X DSA', 'IIT KGP', 'Robotics team', 'Support'];

export function productLabel(person: InstructorSummary): string {
  // Every Operations team row is the "Support" product (2026-10-08, per request) -- checked
  // first so none of the instructor rules below (IIT X DSA, Training, ...) ever apply to them.
  if (person.classification === 'excluded_ops_managers' || person.classification === 'instructor_ops') return 'Support';
  // Robotics team (2027-01-02, per request): Darwin department NIAT_Robotics / Physical AI & Robotics -- same rule as productOf() in product.ts.
  if (/robotics|nwd_pai&r/i.test(person.department ?? '')) return 'Robotics team';
  // Academy (rule changed 2026-10-13, per request): Campus (institutes) has ANY entry containing "academy"
  // (case-insensitive) -- replaces the old TeachOS Enrolled Plans (CCBP_ACADEMY_GENIUS_CAREER_PLUS) test.
  if ((person.institutes ?? []).some((i) => i.toLowerCase().includes('academy'))) return 'Academy';
  // IIT X DSA (rule changed 2026-10-08, per request -- designation no longer matters): Darwin
  // location is KKH AND the TeachOS Capability Manager is missing AND the
  // Darwin manager is Jashwanth Dandu (NW0005864) -- all three, not "or" -- OR (2026-10-09) the
  // Darwin manager is Jashwanth Dandu (NW0005864) on his own, at any location.
  // (The KKH + no-Capability-Manager conditions are implied: that rule already needed this same manager.)
  const darwinManager = (person.darwin_manager ?? '').toLowerCase();
  const reportsToJashwanth = darwinManager.includes('nw0005864') || darwinManager.includes('jashwanth dandu');
  // OR (2026-10-24, per request) any Campus is "NxtWave Institute of Advanced Technology - DSA" (case / spaces / punctuation ignored).
  // Same rule as isIitxDsaCampus() in api-server/src/lib/product.ts -- keep the two in step.
  // 2026-11-05: "Technology" or "Technologies" (TeachOS uses the plural).
  const dsaCampus = (person.institutes ?? []).some((i) => { const k = i.toLowerCase().replace(/[^a-z0-9]+/g, ''); return /^n(e)?xtwaveinstituteofadvancedtechnolog(y|ies)/.test(k) && k.endsWith('dsa'); });
  if (reportsToJashwanth || dsaCampus) return 'IIT X DSA';
  // IIT KGP campus (2026-11-05, per request): its own product, not NIAT (Deployed). Same rule as isIitKgpCampus() in product.ts.
  if ((person.institutes ?? []).some((i) => { const k = i.toLowerCase().replace(/[^a-z0-9]+/g, ''); return k.includes('iitkgp') || k.includes('kharagpur'); })) return 'IIT KGP';
  if ((person.institutes ?? []).some((i) => i.toLowerCase().includes('intensive'))) return 'Intensive';
  if ((person.institutes ?? []).includes('Training Institute')) return 'NIAT (Training)';
  // Blank campus = NIAT training instructor (2026-10-08, per request: "if the campus
  // is empty/blank then consider them as NIAT training instructors") -- they have not
  // been deployed to any campus yet. (Operations team rows never get here: Support, above.)
  if ((person.institutes ?? []).length === 0) return 'NIAT (Training)';
  return 'NIAT (Deployed)';
}

// Name column header/label is per-category -- "Instructor Department" mixes
// all three roles, so it gets a neutral "Person" rather than "Instructor".
// Experience (2026-10-15, per request): how long the person has worked in the organization, in years, from their date of joining to
// today -- or to their date of exit once they have one (an exited person stops accruing). Blank when there is no joining date (for example
// payroll-converted people, whose Darwin date is not shown on this tab) or the dates do not make sense. Worked out here from the two dates
// already on the row, so it is always current and needs no sync.
function parseDay(value: string | null | undefined): Date | null {
  const text = (value ?? '').trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (dmy) return new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
  const named = Date.parse(`${text.replace(/-/g, ' ')} UTC`);
  return Number.isNaN(named) ? null : new Date(named);
}
export function experienceOf(person: { date_of_joining?: string | null; date_of_exit?: string | null }): { years: number; label: string; detail: string } | null {
  const joined = parseDay(person.date_of_joining);
  if (!joined) return null;
  const exited = parseDay(person.date_of_exit);
  const now = new Date();
  const end = exited ?? new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const days = (end.getTime() - joined.getTime()) / 86400000;
  if (days < 0) return null;
  const years = days / 365.25;
  let wholeYears = end.getUTCFullYear() - joined.getUTCFullYear();
  let months = end.getUTCMonth() - joined.getUTCMonth();
  if (end.getUTCDate() < joined.getUTCDate()) months -= 1;
  if (months < 0) { wholeYears -= 1; months += 12; }
  return { years, label: `${(Math.round(years * 10) / 10).toFixed(1)} yrs`, detail: `${wholeYears} years ${months} months${exited ? ' (until date of exit)' : ' (until today)'}` };
}

function nameColumnLabel(category: CategoryKey): string {
  if (category === 'ops_team') return 'Team member';
  if (category === 'mentors') return 'Mentor';
  if (category === 'department' || category === 'exception' || category === 'instructors_mentors') return 'Person';
  return 'Instructor';
}

// Column set mirrors gridColsClass/CategoryTable below exactly, so the CSV
// always matches what's on screen for the active category tab.
export function downloadInstructorsCsv(category: CategoryKey, people: PersonWithAccess[], fileName?: string) {
  const headers = [nameColumnLabel(category), 'Designation', 'Employee ID', 'TeachOS User ID', 'Email', 'Location (Darwin)'];
  if (category === 'ops_team') headers.push('Department'); else headers.push('Subject', 'Department');
  if (category !== 'ops_team') headers.push('Campus', 'campus_city', 'campus_state');
  headers.push('Date of joining');
  headers.push('University joining date');
  headers.push('Experience (years)');
  headers.push('Workload');
  headers.push('Capability Manager');
  headers.push('Manager (Darwin)');
  headers.push('Bifurcation');
  headers.push('Access');
  if (category !== 'ops_team') headers.push('Payroll');
  headers.push('Gender');
  headers.push('Enrolled Plan');
  headers.push('Product');
  headers.push('Contribution');
  headers.push('Employee Status');
  headers.push('date_of_exit');
  headers.push('Movement Tracker');
  headers.push('Action Taken');
  const knownMovements = getKnownMovements();

  const rows = people.map((person) => {
    const row: string[] = [person.full_name, person.designation ?? '', person.employee_id ?? '', person.teachos_user_id ?? '', person.org_email ?? '', person.work_location ?? ''];
    if (category === 'ops_team') row.push(person.department ?? ''); else row.push(person.dept_area ?? '', person.department ?? '');
    if (category !== 'ops_team') { const place = campusCityAndState(person.institutes); row.push(person.institutes?.join(', ') ?? '', place.city, place.state); }
    row.push(person.date_of_joining ?? '');
    row.push(person.university_joining_date ?? '');
    row.push(experienceOf(person) ? String(Math.round(experienceOf(person)!.years * 10) / 10) : '');
    row.push(person.workload != null ? person.workload.toFixed(2) : '');
    row.push(person.capability_manager ?? '');
    row.push(person.darwin_manager ?? '');
    row.push(bifurcationLabel(person.classification));
    row.push(ACCESS_LABELS[person.access]);
    if (category !== 'ops_team') row.push(person.is_payroll ? 'Payroll' : 'Nxtwave');
    row.push(person.gender ?? '');
    row.push(person.enrolled_plans ?? '');
    row.push(productLabel(person));
    row.push(person.niat_cohorts?.join(', ') ?? '');
    // Blank when there's no exit record at all; "Not reviewed" when one
    // exists but no Capability Manager has verified it yet; otherwise the
    // reviewed label -- mirrors ExitCell's dash-vs-dropdown split below.
    row.push(person.exit_flag ? EXIT_VERIFICATION_LABELS[person.exit_verification ?? ''] ?? 'Not reviewed' : '');
    row.push(person.date_of_exit ?? '');
    // Latest logged movement (type + remark) and its Action Taken -- see components/movement-tracker.tsx.
    const latestMovements = currentMovements(knownMovements.get(person.id) ?? []);
    row.push(latestMovements.map((movement) => `${movementLabel(movement.movement_type)}: ${movement.remark}`).join(' | '));
    row.push(latestMovements.length > 0 && latestMovements.every((movement) => movement.action_taken === latestMovements[0].action_taken) ? actionLabel(latestMovements[0].action_taken) : '');
    return row;
  });

  downloadCsv(fileName ?? `${slugify(category)}.csv`, toCsv(headers, rows));
}

// Frozen name column (2026-10-09, per request: "freeze the instructor name column even when scrolling
// through the table"): the first cell of the header and of every row sticks to the left edge while the
// table scrolls sideways, so the person stays visible next to whichever column is being checked. The
// -ml-5/pl-5 pair stretches the cell over the row's own left padding so nothing scrolls through that gap;
// bg-card (and the row-hover tint) keep it opaque.
const NO_MOVEMENTS: Movement[] = [];
const STICKY_NAME_CELL = 'sticky left-0 z-10 -ml-5 pl-5 pr-3 border-r border-border/60 shadow-[4px_0_6px_-4px_rgba(15,23,42,0.12)]';

export function CategoryTable({ category, people, backQuery, linkMode = 'row', backPrefix = '' }: { category: CategoryKey; people: PersonWithAccess[]; backQuery: string; linkMode?: 'row' | 'name'; backPrefix?: string }) {
  const columns = gridColsClass(category);
  const pager = usePagedRows(people, 50);
  const movementsByInstructor = useMovementsByInstructor();
  // Frozen header row (2026-11-05, per request: "fix the column-name row so it stays while scrolling, and keep the name visible when
  // scrolling sideways"): the table scrolls inside its own box (up to the window height), so the header row can stick to the top of
  // that box (sticky top-0, above the rows) while the name column keeps sticking to the left (STICKY_NAME_CELL). Both directions
  // scroll in the same box, so the top-left "Name" header cell stays put in both.
  return <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
    <div data-testid="instructor-table-scroll" className="max-h-[calc(100vh-160px)] overflow-auto">
      <div className="w-max min-w-full">
        <div className={`sticky top-0 z-20 grid gap-4 border-b border-border bg-[#f4f7f9] px-5 py-3.5 text-left font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground ${columns}`}>
          <span className={`${STICKY_NAME_CELL} bg-[#f4f7f9]`}>{nameColumnLabel(category)}</span>
          <span>Designation</span>
          <span>Employee ID</span>
          <span>TeachOS User ID</span>
          <span>Email</span>
          <span>Location (Darwin)</span>
          {category === 'ops_team' ? <span>Department</span> : <><span>Subject</span><span>Department</span></>}
          {category !== 'ops_team' && <><span>Campus</span><span>campus_city</span><span>campus_state</span></>}
          <span>Date of joining</span>
          <span title="University payroll (UNI...) employee IDs: the day they joined the university payroll">University joining date</span>
          <span>Experience</span>
          <span className="text-center" title="Same as the Contribution tab's Workload (all-time): Avg Hrs / Day + Learning Hrs / Day + Avg Demo / AI Hrs">Workload</span>
          <span>Capability Manager</span>
          <span>Manager (Darwin)</span>
          <span>Bifurcation</span>
          <span>Access</span>
          {category !== 'ops_team' && <span>Payroll</span>}
          <span>Gender</span>
          <span>Enrolled Plan</span>
          <span>Product</span>
          <span>Contribution</span>
          <span>Employee Status</span>
          <span>date_of_exit</span>
          <span>Movement Tracker</span>
          <span>Action Taken</span>
        </div>
        <div>{pager.pageRows.map((person) => <PersonRow key={person.id} category={category} person={person} columns={columns} backQuery={backQuery} linkMode={linkMode} backPrefix={backPrefix} movements={movementsByInstructor.get(person.id) ?? NO_MOVEMENTS} />)}</div>
      </div>
    </div>
    <TablePager
      page={pager.page}
      pageCount={pager.pageCount}
      pageSize={pager.pageSize}
      start={pager.start}
      end={pager.end}
      total={pager.total}
      onPageChange={pager.setPage}
      onPageSizeChange={pager.setPageSize}
    />
  </div>;
}

const ACCESS_PILL_CLASSES: Record<AccessKind, string> = {
  both: 'bg-[#dff0eb] text-[#256e65]',
  darwin_only: 'bg-[#e1eaf1] text-primary',
  teachos_only: 'bg-[#f6e4de] text-[#9b4434]',
};

function AccessCell({ access }: { access: AccessKind }) {
  return <div><span data-testid={`access-${access}`} className={`inline-flex rounded-full px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] ${ACCESS_PILL_CLASSES[access]}`}>{ACCESS_LABELS[access]}</span></div>;
}

// linkMode 'row' (the Instructors tab): the whole row is a link to the profile.
// linkMode 'name' (Custom filter page, 2026-10-07, per request: scrolling/dragging
// through the long table kept jumping into a profile): only the person's name
// is a link, everything else is plain, so clicking or dragging elsewhere in a
// row never navigates. backPrefix tags where the profile's back link should
// return to (see instructor-detail.tsx).
function PersonRow({ category, person, columns, backQuery, linkMode = 'row', backPrefix = '', movements }: { category: CategoryKey; person: PersonWithAccess; columns: string; backQuery: string; linkMode?: 'row' | 'name'; backPrefix?: string; movements: Movement[] }) {
  const campus = person.institutes && person.institutes.length > 0 ? person.institutes.join(', ') : '—';
  // Carries the Instructors tab's current filters/search/category forward
  // to this profile page (2026-09-28, per request) so its back link can
  // restore exactly this view -- see instructor-detail.tsx's backHref,
  // which decodes this same `back` param.
  const href = backQuery || backPrefix ? `/instructors/${person.id}?back=${encodeURIComponent(backPrefix + backQuery)}` : `/instructors/${person.id}`;
  const nameBlock = <>
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#e1eaf1] text-[11px] font-extrabold text-primary">{initials(person.full_name)}</span>
    <span className="min-w-0">
      <span className={`block truncate text-[13px] font-bold text-foreground ${linkMode === 'name' ? 'group-hover/name:text-primary group-hover/name:underline' : ''}`}>{person.full_name}</span>
    </span>
  </>;
  const inner = <>
    {linkMode === 'name'
      ? <Link href={href} data-testid={`link-instructor-${person.id}`} className={`group/name flex min-w-0 items-center gap-3 bg-card group-hover:bg-[#f8fafb] ${STICKY_NAME_CELL}`}>{nameBlock}</Link>
      : <div className={`flex min-w-0 items-center gap-3 bg-card group-hover:bg-[#f8fafb] ${STICKY_NAME_CELL}`}>{nameBlock}</div>}
    <div className="truncate text-[12px] text-muted-foreground">{person.designation || '—'}</div>
    <div className="truncate font-mono-ui text-[11px] text-muted-foreground">{person.employee_id || '—'}</div>
    <div className="truncate font-mono-ui text-[11px] text-muted-foreground">{person.teachos_user_id || ''}</div>
    {/* No Darwin access right now -> blank, not "--", same gating as
        date_of_joining below -- see org_email's comment in reports.ts. */}
    <div className="truncate text-[12px] text-muted-foreground">{person.org_email || ''}</div>
    <div className="truncate text-[12px] text-muted-foreground">{person.work_location || ''}</div>
    {category === 'ops_team' ? <div className="truncate text-[12px] text-muted-foreground">{person.department || '—'}</div> : <>
      <SubjectCell person={person} />
      <div className="truncate text-[12px] text-muted-foreground">{person.department || '—'}</div>
    </>}
    {category !== 'ops_team' && <><div className="truncate text-[12px] text-muted-foreground">{campus}</div><div className="truncate text-[12px] text-muted-foreground">{campusCityAndState(person.institutes).city || '—'}</div><div className="truncate text-[12px] text-muted-foreground">{campusCityAndState(person.institutes).state || '—'}</div></>}
    {/* No Darwin access right now -> blank (not "--"), per request: this
        column is specifically Darwin's date of joining, not a general
        "unknown" placeholder. See date_of_joining's gating in reports.ts. */}
    <div className="truncate font-mono-ui text-[11px] text-muted-foreground">{person.date_of_joining || ''}</div>
    <div data-testid={`cell-university-joining-${person.id}`} className="truncate font-mono-ui text-[11px] text-muted-foreground">{person.university_joining_date || ''}</div>
    <div data-testid={`cell-experience-${person.id}`} title={experienceOf(person)?.detail} className="truncate text-[12px] font-semibold tabular-nums text-foreground">{experienceOf(person)?.label ?? ''}</div>
    <div data-testid={`cell-workload-${person.id}`} title="All-time: Avg Hrs / Day + Learning Hrs / Day + Avg Demo / AI Hrs (same as the Contribution tab)" className="truncate text-center text-[12px] font-semibold tabular-nums text-foreground">{person.workload != null ? person.workload.toFixed(2) : ''}</div>
    <CapabilityManagerCell person={person} />
    <div className="truncate text-[12px] text-muted-foreground">{person.darwin_manager || '—'}</div>
    <BifurcationCell person={person} />
    <AccessCell access={person.access} />
    {category !== 'ops_team' && <div>{person.is_payroll ? <span className="inline-flex rounded-full bg-[#e6e9fb] px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] text-[#4a4fb0]">Payroll</span> : <span className="inline-flex rounded-full bg-secondary px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] text-muted-foreground">Nxtwave</span>}</div>}
    <GenderCell person={person} />
    <div className="truncate text-[12px] text-muted-foreground">{person.enrolled_plans || '—'}</div>
    <div className="truncate text-[12px] text-muted-foreground">{productLabel(person)}</div>
    <div className="truncate text-[12px] text-muted-foreground">{person.niat_cohorts && person.niat_cohorts.length > 0 ? person.niat_cohorts.join(', ') : '—'}</div>
    <ExitCell person={person} />
    <DateOfExitCell person={person} />
    <MovementCell instructorId={person.id} fullName={person.full_name} movements={movements} />
    <ActionTakenCell movements={movements} />
  </>;
  const rowClass = `group grid items-center gap-4 border-b border-border/70 px-5 py-4 transition-colors last:border-0 hover:bg-[#f8fafb] ${columns}`;
  if (linkMode === 'name') return <div data-testid={`row-instructor-${person.id}`} className={rowClass}>{inner}</div>;
  return <Link href={href} data-testid={`link-instructor-${person.id}`} className={rowClass}>{inner}</Link>;
}

// Gender is read-only text when Darwin supplied it (person.gender_source ===
// 'darwin') -- Darwin's own value is never overridden here. Otherwise
// (no Darwin record, or a Darwin record with gender left blank) this shows
// an editable Male/Female dropdown so whoever knows the person can mark it
// (2026-09-09, per request). Reachable by either Admin or Manager -- see
// the dedicated PATCH /instructors/:id/gender route (requireAuth only, no
// requireRole, unlike the other manual-edit fields on the detail page).
// preventDefault + stopPropagation on the wrapping div are BOTH required:
// PersonRow's whole row is a wouter <Link>, rendered as a real <a href=...>.
// stopPropagation alone (2026-09-15's original fix) isn't enough -- it stops
// wouter's own onClick (attached to that <a>) from firing, but wouter's
// onClick is also what calls preventDefault() to stop the browser's native
// anchor navigation. Block that handler from ever running and the native
// "follow this link" behavior fires unopposed instead of being suppressed --
// clicking the dropdown was redirecting straight to the instructor detail
// page (2026-09-16, per report), the opposite of the intended fix. Calling
// preventDefault() here too suppresses the browser's default action for the
// whole dispatch regardless of which element's listener calls it.
function GenderCell({ person }: { person: InstructorSummary }) {
  const queryClient = useQueryClient();
  const updateGender = useUpdateInstructorGender({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetReportsInstructorsQueryKey() });
      },
      onError: (error) => {
        toast({ variant: 'destructive', title: "Couldn't save gender", description: describeSaveError(error) });
      },
    },
  });

  if (person.gender_source === 'darwin') {
    return <div className="truncate text-[12px] text-muted-foreground">{person.gender ?? '—'}</div>;
  }

  const value = person.gender === 'male' || person.gender === 'female' ? person.gender : '';
  return <div onClick={(event) => { event.preventDefault(); event.stopPropagation(); }} className="text-[12px]">
    <select
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        updateGender.mutate({ id: person.id, data: { manual_gender: next === '' ? null : (next as 'male' | 'female') } });
      }}
      disabled={updateGender.isPending}
      data-testid={`select-manual-gender-${person.id}`}
      title="No gender on file from Darwin -- mark it manually"
      className="h-8 w-full rounded-md border border-border bg-background px-1.5 text-[11px] font-semibold text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-ring/25 disabled:opacity-60"
    >
      <option value="">Not on file</option>
      <option value="male">Male</option>
      <option value="female">Female</option>
    </select>
  </div>;
}

export const EXIT_VERIFICATION_LABELS: Record<string, string> = {
  exited: 'Exited',
  serving_notice_period: 'Serving Notice Period',
  payroll_converted: 'Payroll Converted',
  absconded: 'Absconded',
  revoked: 'Revoked',
};

// Exit column (2026-09-17, per request; Absconded/Revoked added 2026-09-19;
// Revoked removed again from this dropdown the same day -- see below): for
// anyone with a live Darwinbox exit record on file (person.exit_flag),
// shows an editable dropdown so a Capability Manager can record their read
// on the situation -- Exited, Serving Notice Period, Payroll Converted, or
// Absconded. This is a TRACKING LABEL ONLY (see exitVerification's comment
// in the schema): picking a value here never changes computed/manual status
// or the standing instructor headcount -- that stays the separate Manual
// Status control on the instructor detail page. It does drive the
// Instructors tab's Exception queue though -- see reports.ts's
// exceptionRows: everything except Payroll Converted (and anyone Darwinbox
// itself reports as "Revoked" via the live exit sync -- reports.ts's
// hasRevokedExitStatus) keeps showing there. Everyone else (no exit record)
// just gets a dash, same as e.g. designation's fallback above. "Revoked" was
// dropped as a selectable option here (per request) since that automatic
// Darwinbox-status check already excludes revoked exits from the queue --
// a manual "Revoked" label was redundant with it. Reachable by either Admin
// or Manager, same population as Gender above -- see the dedicated PATCH
// /instructors/:id/exit-verification route (requireAuth only, no
// requireRole). preventDefault + stopPropagation on the wrapping div are
// BOTH required here too -- see GenderCell's comment above for why.
function ExitCell({ person }: { person: InstructorSummary }) {
  const queryClient = useQueryClient();
  const updateExitVerification = useUpdateInstructorExitVerification({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetReportsInstructorsQueryKey() });
      },
      onError: (error) => {
        toast({ variant: 'destructive', title: "Couldn't save exit verification", description: describeSaveError(error) });
      },
    },
  });

  // Dropdown for anyone with a Darwin exit record AND for every payroll
  // instructor (2026-10-07: payroll people have no exit record but carry a
  // manual entry, default Payroll Converted, that managers can change later).
  // Only people WITH an exit record get the manual Employee Status (2026-10-24, per request: "for no-exit-record people the manual entry
  // should not be activated"). Payroll alone no longer opens it.
  // Back to the pre-2026-10-16 rule (2026-10-24, per request): dropdown for anyone with a Darwin exit record AND every payroll
  // instructor. A payroll person with nothing saved yet shows Payroll Converted (worked out here, not written by the sync).
  // New TeachOS-only people waiting for review (2026-11-11) get the dropdown too.
  if (!person.exit_flag && !person.is_payroll && person.classification !== 'teachos_only_unreviewed') {
    return <div className="truncate text-[12px] text-muted-foreground">—</div>;
  }

  const value = person.exit_verification ?? (person.is_payroll && !person.exit_flag ? 'payroll_converted' : '');
  return <div onClick={(event) => { event.preventDefault(); event.stopPropagation(); }} className="text-[12px]">
    <select
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        updateExitVerification.mutate({ id: person.id, data: { exit_verification: next === '' ? null : (next as 'exited' | 'serving_notice_period' | 'payroll_converted' | 'absconded') } });
      }}
      disabled={updateExitVerification.isPending}
      data-testid={`select-exit-verification-${person.id}`}
      title="Exit record on file -- verify what's actually going on with this person"
      className="h-8 w-full rounded-md border border-border bg-background px-1.5 text-[11px] font-semibold text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-ring/25 disabled:opacity-60"
    >
      <option value="">Not reviewed</option>
      <option value="exited">{EXIT_VERIFICATION_LABELS.exited}</option>
      <option value="serving_notice_period">{EXIT_VERIFICATION_LABELS.serving_notice_period}</option>
      <option value="payroll_converted">{EXIT_VERIFICATION_LABELS.payroll_converted}</option>
      <option value="absconded">{EXIT_VERIFICATION_LABELS.absconded}</option>
    </select>
  </div>;
}

// date_of_exit column (2026-10-07, per request). Active instructors have no
// exit record, so it is blank; once a Darwinbox exit record exists it shows
// that record's Exit Date (read-only). PAYROLL instructors always carry an
// exit record without having left, so for them it is a manual date input:
// their Capability Manager (Admin or Manager) enters the date when they
// actually exit, and can clear it again. Same preventDefault +
// stopPropagation wrapper as GenderCell/ExitCell (the whole row is a link).
function DateOfExitCell({ person }: { person: InstructorSummary }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const saved = person.date_of_exit ?? '';
  const updateExitDate = useUpdateInstructorExitDate({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetReportsInstructorsQueryKey() });
      },
      onError: (error) => {
        toast({ variant: 'destructive', title: "Couldn't save date of exit", description: describeSaveError(error) });
      },
    },
  });

  // Manual date for payroll people (TeachOS-only, or CM-marked Payroll Converted) -- 2026-10-24 (later).
  if (!person.is_payroll) {
    return <div className="truncate font-mono-ui text-[11px] text-muted-foreground">{person.date_of_exit || ''}</div>;
  }
  // Calendar pop-up (2026-11-06, per request: "when we click on it, open a calendar beside it, with year, month and date to pick"):
  // click the box -> a calendar opens next to it with Month and Year dropdowns; clicking a day saves it at once. "Clear" removes it.
  // Replaces the typed date box, whose browser picker did not open inside the row link. The row is a link to the profile, so every
  // click here is stopped from reaching it (the pop-up is rendered outside the row, but React still passes its clicks up the tree).
  const stop = (event: React.SyntheticEvent) => { event.stopPropagation(); };
  const toIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const selected = saved ? new Date(`${saved}T00:00:00`) : undefined;
  const save = (next: string | null) => {
    setOpen(false);
    if ((next ?? '') === saved) return;
    updateExitDate.mutate({ id: person.id, data: { exit_date: next } });
  };
  const thisYear = new Date().getFullYear();
  return <div onClick={(event) => { event.preventDefault(); event.stopPropagation(); }} className="text-[12px]">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOpen((value) => !value); }}
          data-testid={`input-exit-date-${person.id}`}
          title="Payroll instructor -- the Capability Manager picks the date of exit here when they actually exit."
          className="inline-flex h-8 w-full items-center justify-between gap-1.5 rounded-md border border-border bg-background px-2 text-left text-[11px] font-semibold text-foreground transition-colors hover:border-primary disabled:opacity-60"
          disabled={updateExitDate.isPending}
        >
          <span className={saved ? '' : 'font-normal text-muted-foreground'}>{saved ? new Date(`${saved}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Pick date'}</span>
          <CalendarDays size={13} className="shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-auto p-0" onClick={stop} onPointerDown={stop} data-testid={`calendar-exit-date-${person.id}`}>
        <Calendar
          mode="single"
          captionLayout="dropdown"
          startMonth={new Date(2020, 0)}
          endMonth={new Date(thisYear + 1, 11)}
          defaultMonth={selected ?? new Date()}
          selected={selected}
          onSelect={(day) => { if (day) save(toIso(day)); }}
        />
        <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
          <span className="text-[10px] text-muted-foreground">Click a day to save</span>
          {saved && <button type="button" onClick={() => save(null)} className="rounded-md px-2 py-1 text-[11px] font-bold text-[#9b4434] hover:bg-[#f6e4de]">Clear</button>}
        </div>
      </PopoverContent>
    </Popover>
  </div>;
}

// Capability Manager is always read-only text here -- the manual-entry
// dropdown this cell used to show for people with no TeachOS-matched
// Capability Manager was removed (2026-09-16, per request): a missing
// Capability Manager here means the person isn't in TeachOS at all yet, not
// a data gap someone should paper over by hand -- once they're added to
// TeachOS, their real Capability Manager comes through the normal sync
// like everyone else's. The dedicated PATCH /instructors/:id/capability-
// manager route (and manual_capability_manager column) are left in place
// server-side in case a manual override is wanted again later; nothing in
// this page calls it anymore.
//
// A manually-set value from before this change (capability_manager_source
// === 'manual') still displays normally here -- this only removes the
// ability to set new ones, not existing data.
function CapabilityManagerCell({ person }: { person: InstructorSummary }) {
  // No valid Capability Manager name matched among this person's TeachOS
  // candidates and none has been set manually either -- flagged distinctly
  // (not just a blank/dash) so a gap in this data is easy to spot at a
  // glance while scanning the table, per the coverage section above.
  return <div className="truncate text-[12px]">{person.capability_manager ? <span className="text-foreground">{person.capability_manager}</span> : <span className="inline-flex rounded-full bg-[#fff7db] px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] text-[#8b6207]">Missing</span>}</div>;
}

// Bifurcation column (2026-09-22, per request) -- read-only, same badge
// treatment as the Payroll/Nxtwave cell above so it's easy to scan at a
// glance, especially on the combined "Instructor Department" and
// "Exception" tabs where all three roles show up mixed together. See
// bifurcationLabel's comment above for why this reads person.classification
// rather than person.dept_bucket.
function BifurcationCell({ person }: { person: InstructorSummary }) {
  const label = bifurcationLabel(person.classification);
  const toneClass = label === 'Mentor'
    ? 'bg-[#e3f3ea] text-[#1f7a4d]'
    : label === 'Delivery Support'
      ? 'bg-[#fdeadd] text-[#a15417]'
      : label === 'Instructor Team Operations'
        ? 'bg-[#fdeadd] text-[#a15417]'
        : 'bg-[#e6e9fb] text-[#4a4fb0]';
  return <div><span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] ${toneClass}`}>{label}</span></div>;
}

// Subject is read-only text when classifyDepartment() resolved one
// (person.dept_area_source === 'computed') -- the computed value is never
// overridden here. Otherwise (no usable Darwin department string, or a
// TeachOS-only row with no Darwin match at all -- see
// departmentTaxonomy.ts) this shows an editable dropdown, populated from
// that same taxonomy's recognized areas, so a human who knows the
// person's real teaching area can mark it (2026-09-15, per request).
// PersonRow only renders this for non-Operations-team categories -- ops
// rows never had a Subject column, and their null dept_area is
// intentional, not a gap this editor should fill.
//
// Reachable by either Admin or Manager, same population as Gender/Exit
// above (2026-09-26, per request: "make sure the manual entry is also
// accessed by the manager access") -- see the dedicated PATCH
// /instructors/:id/subject route (requireAuth removed entirely). This
// used to also gate on `user` being signed in (there being no separate
// Manager login, `user` truthy meant Admin), which hid the dropdown
// completely for unauthenticated Manager view -- now that the backend
// route accepts unauthenticated requests too, that gate is gone; the
// only remaining reason this renders read-only is a resolved Subject
// (dept_area_source === 'computed'), same as before. Same
// preventDefault + stopPropagation requirement as GenderCell above (the
// whole row is a wouter <Link>, rendered as a real <a href=...> -- see
// GenderCell's comment for why stopPropagation alone isn't enough).
function SubjectCell({ person }: { person: InstructorSummary }) {
  const queryClient = useQueryClient();
  const updateSubject = useUpdateInstructorSubject({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetReportsInstructorsQueryKey() });
      },
      onError: (error) => {
        toast({ variant: 'destructive', title: "Couldn't save subject", description: describeSaveError(error) });
      },
    },
  });

  // No department string classifyDepartment() could resolve, and none has
  // been set manually either -- flagged distinctly (not just a blank/dash)
  // so a gap in this data is easy to spot at a glance while scanning the
  // table.
  if (person.dept_area_source === 'computed') {
    return <div className="truncate text-[12px]">{person.dept_area ? <span className="text-muted-foreground">{person.dept_area}</span> : <span className="inline-flex rounded-full bg-[#fff7db] px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] text-[#8b6207]">Missing</span>}</div>;
  }

  const value = person.dept_area_source === 'manual' && person.dept_area ? person.dept_area : '';
  return <div onClick={(event) => { event.preventDefault(); event.stopPropagation(); }} className="text-[12px]">
    <select
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        updateSubject.mutate({ id: person.id, data: { manual_dept_area: next === '' ? null : next } });
      }}
      disabled={updateSubject.isPending}
      data-testid={`select-manual-subject-${person.id}`}
      title="No Subject resolved from Darwin's department -- mark it manually"
      className={`h-8 w-full rounded-md border bg-background px-1.5 text-[11px] font-semibold outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-ring/25 disabled:opacity-60 ${value ? 'border-border text-foreground' : 'border-[#f0d78c] text-[#8b6207]'}`}
    >
      <option value="">Missing -- pick one</option>
      {SUBJECT_AREAS.map((area) => <option key={area} value={area}>{area}</option>)}
    </select>
  </div>;
}
