import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { PageIntro, EmptyState, QueryError, SkeletonBlock, TablePager, TableSearchInput, DownloadCsvButton, usePagedRows, formatKpi } from '@/components/ui-pieces';
import { downloadCsv, slugify, toCsv } from '@/lib/csv';
import { useAuth } from '@/hooks/use-auth';
import { ALL_PRODUCTS, MultiSelectFilter } from './instructors';
import { TaughtTrainingView } from './taught-training';
import { DemoTrainingView } from './demo-training';
import { TopinAssessmentView } from './topin-assessments';
import { TrainingReadinessView } from './training-readiness';
import { DeployedReadinessView } from './deployed-readiness';
import { SemesterButtons, SEMESTER_BUTTONS } from './semester-buttons';

// "Training Stats" (2026-09-23, per request): an instructor's OWN
// training/upskilling progress, distinct from every other tab here, which
// tracks session-TEACHING activity. Sourced from BigQuery's
// niat_instructor_unit_wise_completion_and_best_attempt_details, aggregated
// server-side per (instructor, tracked course) -- see fetchCourseStatusRows
// in api-server/src/lib/connectors/instructorLearningStatus.ts and GET
// /reports/training-stats in reports.ts.
//
// Split into 3 SUB-TABS (2026-09-24, per request): Tech groups the original
// 5 track groups (Frontend Development, Backend Development, DSA, Gen AI,
// DSML) matching Ankush's reference sheet; Math and Aptitude share ONE
// tab/button ("I don't want two separate sheets or two separate tabs for
// math and aptitude. I want it in one only") even though they're still two
// separate track groups in the taxonomy underneath; English (2026-10-14) has 4
// columns (Foundation, Advanced, Applied, Language Analytics) shown only for
// instructors whose subject is English.
//
// EACH TAB SHOWS ONLY ITS OWN SUBJECT'S INSTRUCTORS (2026-09-24, per
// request -- "we know the bifurcation using the teacher's data... if I'm
// trying to open only tech, to only see the tech-related instructors...
// if I'm trying to open English-related learning stats, I need to only see
// the data of English instructors"). This reverses the earlier "same
// roster for every tab" build: rows are now filtered client-side by each
// instructor's `subject_area` (from classifyDepartment() -- see
// TECH_AREAS/subject_area in api-server/src/lib/departmentTaxonomy.ts and
// routes/reports.ts), matched against the active tab's subjectAreas below.
// A row whose subject_area is null (classifyDepartment() couldn't resolve
// one -- e.g. a flat "Mentors" string with no sub-area) won't appear on ANY
// tab until a human fills in Manual Subject for them on the Instructors tab.
//
// Scoped to Instructors + Mentors only, identified by employee_id (per
// request) -- Delivery Support / Instructor Team Operations / other-
// department rows are excluded server-side (see
// TRAINING_STATS_EXCLUDED_CLASSIFICATIONS in reports.ts).
export type CourseStatus = 'COMPLETED' | 'IN_PROGRESS' | 'NOT_STARTED' | 'PENDING_MAPPING' | 'NO_DATA';

export type TrainingCourseDef = {
  key: string;
  label: string;
  trackGroup: string;
  courseTitles: string[];
  courseIds?: string[];
};

// A column is mapped when it has course titles or course ids (2026-10-14, course ids added to match the Faculty-ops app).
const isResolved = (def: TrainingCourseDef): boolean => def.courseTitles.length > 0 || (def.courseIds?.length ?? 0) > 0;

export type TrainingStatsRow = {
  employee_id: string | null;
  full_name: string;
  department: string | null;
  capability_manager: string | null;
  classification: string | null;
  has_training_data: boolean;
  subject_area: string | null;
  // Product (2026-10-15, per request) -- same label as the Instructors tab's Product column.
  product: string;
  courses: Record<string, CourseStatus>;
  // Share of each course's units completed (0-100), only for courses the instructor has data for.
  course_progress?: Record<string, number>;
  // NIAT cohort(s) this person teaches now (2026-10-17) -- the Contribution column.
  niat_cohorts?: string[];
  // Subjects they taught completed sessions in, last 30 days (2026-11-28) -- Contribution's session subjects.
  teaching_subjects?: string[];
};

type TrainingStatsResponse = {
  taxonomy: TrainingCourseDef[];
  tech_areas: string[];
  count: number;
  rows: TrainingStatsRow[];
  synced_at: string | null;
};

const QUERY_KEY = ['reports', 'training-stats'];

// The 3 sub-tab buttons. `trackGroups` names which taxonomy track group(s)
// supply this tab's COLUMNS; `subjectAreas` decides which ROWS (instructors)
// show on it, matched against each row's `subject_area`. Tech's subject
// areas come from the server's `tech_areas` list (the same RULES-derived set
// classifyDepartment() uses) rather than being hardcoded here, so this file
// can't drift out of sync with departmentTaxonomy.ts -- see 'TECH' handling
// below. "english" maps to the English track group (4 courses) in the backend
// trainingCourseTaxonomy.ts.
const SUB_TABS: { key: string; label: string; trackGroups: string[]; subjectAreas: string[] | 'TECH' }[] = [
  // CS Core and Interdisciplinary groups (2026-11-27, per request: Semester 4 courses).
  { key: 'tech', label: 'Tech', trackGroups: ['Frontend Development', 'Backend Development', 'DSA', 'Gen AI', 'DSML', 'CS Core', 'Emerging Tech'], subjectAreas: 'TECH' },
  { key: 'math_aptitude', label: 'Maths and Aptitude', trackGroups: ['Aptitude', 'Maths', 'Interdisciplinary'], subjectAreas: ['Aptitude', 'Maths', 'Interdisciplinary & Applied Sciences'] },
  { key: 'english', label: 'English', trackGroups: ['English'], subjectAreas: ['English'] },
];

function useTrainingStats() {
  return useQuery<TrainingStatsResponse>({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const response = await fetch('/api/reports/training-stats');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
  });
}

// Subject filter (2026-10-14, per request): an instructor's Subject (the same value as the Subject column) -> the course track group
// that measures that subject's training. Selecting a subject shows only that subject's instructors and course columns, and the two
// overview cards (Completed / In Progress) are worked out over exactly those instructors and that track group. A subject with no
// course track here just filters the rows.
export const SUBJECT_TRACK: Record<string, string> = {
  Frontend: 'Frontend Development',
  Backend: 'Backend Development',
  DSA: 'DSA',
  GenAI: 'Gen AI',
  // Artificial Intelligence & Emerging Technologies instructors are judged on the DSML courses (ML, Supervised Learning, Deep Learning, ML Projects, NLP, Data Foundation).
  'Artificial Intelligence & Emerging Technologies': 'DSML',
  Aptitude: 'Aptitude',
  Maths: 'Maths',
  English: 'English',
  // 2026-11-27: Interdisciplinary & Applied Sciences instructors on the Interdisciplinary courses (Environmental Science). CS Core
  // (Computer Networks, Operating Systems) has no instructor subject yet -- its columns show for everyone on the Tech sub-tab.
  'Interdisciplinary & Applied Sciences': 'Interdisciplinary',
  'CS Core': 'CS Core',
  'Emerging Tech': 'Emerging Tech',
};

// Every subject an instructor belongs to (2026-11-28, per request: "an instructor who has learned / teaches several subjects has to be shown
// under each of them -- if he has done part of Frontend he is shown in Frontend, part of GenAI in GenAI too"): their mapped subject, every
// subject whose learning-portal courses they have started (a course In Progress or Completed), and every subject they taught completed
// sessions in over the last 30 days (Contribution). Each subject's completion is measured on that subject's own courses.
const TRACK_TO_SUBJECT: Record<string, string> = Object.fromEntries(Object.entries(SUBJECT_TRACK).map(([subject, track]) => [track, subject]));
export type SubjectSource = 'mapped' | 'learning' | 'teaching';
export function subjectSourcesOf(row: TrainingStatsRow, taxonomy: TrainingCourseDef[]): Map<string, SubjectSource[]> {
  const out = new Map<string, SubjectSource[]>();
  const add = (subject: string | null | undefined, source: SubjectSource) => {
    if (!subject) return;
    const list = out.get(subject) ?? [];
    if (!list.includes(source)) list.push(source);
    out.set(subject, list);
  };
  add(row.subject_area, 'mapped');
  for (const def of taxonomy) {
    const status = row.courses[def.key];
    if (status === 'COMPLETED' || status === 'IN_PROGRESS' || (row.course_progress?.[def.key] ?? 0) > 0) add(TRACK_TO_SUBJECT[def.trackGroup], 'learning');
  }
  for (const subject of row.teaching_subjects ?? []) if (SUBJECT_TRACK[subject]) add(subject, 'teaching');
  return out;
}

// Groups the flat taxonomy list into [{ trackGroup, defs }] in taxonomy
// order, for the two-row grouped header below.
function groupByTrack(taxonomy: TrainingCourseDef[]): { trackGroup: string; defs: TrainingCourseDef[] }[] {
  const groups: { trackGroup: string; defs: TrainingCourseDef[] }[] = [];
  for (const def of taxonomy) {
    const last = groups[groups.length - 1];
    if (last && last.trackGroup === def.trackGroup) last.defs.push(def);
    else groups.push({ trackGroup: def.trackGroup, defs: [def] });
  }
  return groups;
}

// Labels match Ankush's reference sheet's own status vocabulary verbatim
// (2026-09-23, per request: "it should be added to the application [in] a
// format that i have shared you before") -- emoji + label, same as the
// sheet's cells. "On Hold" (⏸) isn't produced here: completion_status has
// no such value anywhere in the live BigQuery data (confirmed via
// check:instructor-learning-column) -- see the open question in the page
// description below. "Mapping pending" and "No data" are this app's own
// additions for the two situations the reference sheet doesn't have to deal
// with (an unconfirmed course mapping, or an instructor with no synced rows
// at all) -- kept visually distinct (grey, no emoji) so they're never
// mistaken for one of the sheet's real 4 statuses.
const STATUS_BADGE: Record<CourseStatus, { label: string; className: string }> = {
  COMPLETED: { label: '✅ Completed', className: 'bg-[#e5f3ed] text-[#256e65]' },
  IN_PROGRESS: { label: '🟡 In Progress', className: 'bg-[#fff3d6] text-[#8a6a12]' },
  NOT_STARTED: { label: '❌ Not Started', className: 'bg-[#f3f0ec] text-[#8a7a63]' },
  PENDING_MAPPING: { label: 'Mapping pending', className: 'bg-[#f1f2f4] italic text-muted-foreground' },
  NO_DATA: { label: 'No data', className: 'bg-transparent text-muted-foreground' },
};

// An In Progress or Completed course also shows how much of it is done, e.g. "In Progress (62%)" or "Completed (92%)" (2026-10-14, per
// request: a course counts as Completed from 85% of its units, so the actual share is shown to tell 85, 90 and 100 apart).
function StatusBadge({ status, progress }: { status: CourseStatus; progress?: number }) {
  const badge = STATUS_BADGE[status];
  if (status === 'NO_DATA') return <span className="text-[11px] text-muted-foreground">—</span>;
  const label = (status === 'IN_PROGRESS' || status === 'COMPLETED') && progress !== undefined ? `${badge.label} (${Math.round(progress)}%)` : badge.label;
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold ${badge.className}`}>{label}</span>;
}

// Subject-wise completion % (2026-10-12, per request): Completed = 100%, In Progress = 50%, Not Started = 0%, averaged
// over every mapped course of the subject (track group). A course with no training data for the instructor counts as
// 0% (decided with Ankush); a course with no confirmed mapping yet is left out of the average, since nobody can have it.
// An instructor with no synced training data at all gets no percentage (null), shown as a dash, rather than a 0% that
// would look like "has done nothing".
const STATUS_SCORE: Partial<Record<CourseStatus, number>> = { COMPLETED: 100, IN_PROGRESS: 50, NOT_STARTED: 0, NO_DATA: 0 };
export function subjectCompletion(row: TrainingStatsRow, defs: TrainingCourseDef[]): number | null {
  if (!row.has_training_data) return null;
  const scores = defs
    .filter((def) => isResolved(def))
    .map((def) => {
      const status = row.courses[def.key] ?? 'NO_DATA';
      // An In Progress course counts for how much of it is actually done; 50% only if that figure is missing.
      if (status === 'IN_PROGRESS' && row.course_progress?.[def.key] !== undefined) return row.course_progress[def.key];
      return STATUS_SCORE[status];
    })
    .filter((score): score is number => score !== undefined);
  if (scores.length === 0) return null;
  return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}
const formatPercent = (value: number) => `${Math.round(value * 10) / 10}%`;
const percentTone = (value: number) => (value >= 80 ? 'bg-[#e5f3ed] text-[#256e65]' : value >= 40 ? 'bg-[#fff3d6] text-[#8a6a12]' : 'bg-[#f3f0ec] text-[#8a7a63]');

// Completion tally (2026-10-15, per request): how many instructors finished the subject they teach. Each instructor is measured on THEIR OWN
// subject's course track (SUBJECT_TRACK) -- a Frontend instructor on Frontend Development, an English instructor on English -- so a mixed group
// (a whole tab, a product) can be counted together. Completed = 100% on that track, In progress = above 0% and below 100%, Not started = 0%,
// No data = no synced training data (or nothing mapped yet). Instructors whose subject has no course track
// (e.g. a subject not listed in SUBJECT_TRACK) cannot be measured and are counted separately, not in the total or the rate.
// atLeast80 (2026-10-16, per request, replacing the earlier nearComplete): instructors at 80% or more on their track, INCLUDING those at 100%,
// so "80%+ rate" is always at least the completion rate.
// atLeast50 (2026-10-16, per request): the same at 50% or more (including 80%+ and 100%).
// pctSum / pctN (2026-11-28, per request: "rate of completion of each subject" per semester): sum and count of the instructors' completion %,
// for the Avg completion column.
type CompletionTally = { total: number; completed: number; atLeast80: number; atLeast50: number; inProgress: number; notStarted: number; noData: number; untracked: number; pctSum: number; pctN: number };
const NEAR_COMPLETE_PCT = 80;
const HALF_COMPLETE_PCT = 50;
// Semester of each course (2026-10-16, per request). Courses not listed here (Developer Foundation, the DSML courses other than ML) belong to
// no semester yet and only count in the subject / product tables. DSML to follow.
export const COURSE_SEMESTER: Record<string, number> = {
  // Frontend
  html_css_2026: 1, static_web: 1, responsive_design: 1, modern_responsive_ui: 1,
  javascript_sprint: 2, javascript_essentials: 2, dynamic_web_app: 2,
  react_js: 3,
  // Backend
  python: 1, sql: 2, mongodb: 2, node_js: 3,
  // DSA (DSA in semester 2, DAA in 3, IPS in 4)
  dsa: 2, dia: 3, ips: 4,
  // Gen AI
  gen_ai: 1, llm: 2, ai_for_finance: 3,
  // Aptitude
  quantitative_aptitude: 1, numerical_ability: 2, logical_reasoning: 3, advanced_aptitude: 4,
  // Maths (no Maths course in semester 2, as given)
  math_for_cs: 1, probability_statistics: 3, linear_algebra_calculus: 4,
  // English
  english_foundation: 1, english_advanced: 2, english_applied: 3, language_analytics: 4,
  // Semester 4 (2026-11-27, per request, from the CDU Semester 4 prod sequence): Production AI Engineering (Gen AI), Computer Networks and
  // Operating Systems (CS Core), Environmental Science (Interdisciplinary).
  production_ai: 4, computer_networks: 4, operating_systems: 4, environmental_science: 4,
  // DSML: ML was semester 5 (2026-10-16); moved to semester 6 with Deep Learning (2026-11-27, per request, from KKH Batch-2's Semester 6).
  ml: 6, deep_learning: 6,
  // Emerging Tech (2026-11-27, KKH Semester 6).
  practical_software_engineering: 6, iot: 6,
};
const SEMESTERS = [...new Set(Object.values(COURSE_SEMESTER))].sort((a, b) => a - b);

// Next-semester readiness (2026-10-17, per request; on this tab, not Contribution). The semester an instructor teaches NOW comes from the
// NIAT cohort they contribute to: NIAT 2026 -> Sem 1, NIAT 2025 -> Sem 3, NIAT 2024 -> Sem 5. Next term each moves up one (1 -> 2,
// 3 -> 4, 5 -> 6), so readiness = their completion % on THEIR OWN subject's courses of that next semester, scored like Subject
// completion %. Ready = 100%; 80%+ and 50%+ are shown too.
const COHORT_SEMESTER: Record<string, number> = { 'NIAT 2026': 1, 'NIAT 2025': 3, 'NIAT 2024': 5 };
type ReadinessStatus = 'ready' | 'p80' | 'p50' | 'progress' | 'not_started' | 'no_data' | 'no_courses';
type ReadinessItem = { sem: number; next: number; pct: number | null; status: ReadinessStatus; courses: string[] };
const READINESS_LABEL: Record<ReadinessStatus, string> = { ready: 'Ready', p80: '80%+', p50: '50%+', progress: 'In progress', not_started: 'Not started', no_data: 'No training data', no_courses: 'No courses mapped' };
const READINESS_TONE: Record<ReadinessStatus, string> = { ready: 'bg-[#e5f3ed] text-[#256e65]', p80: 'bg-[#e6f0fb] text-[#2b59c3]', p50: 'bg-[#fff3d6] text-[#8a6a12]', progress: 'bg-[#fff3d6] text-[#8a6a12]', not_started: 'bg-[#fdeae5] text-[#9b4434]', no_data: 'bg-secondary text-muted-foreground', no_courses: 'bg-secondary text-muted-foreground' };
function readinessOf(row: TrainingStatsRow, taxonomy: TrainingCourseDef[]): ReadinessItem[] {
  const sems = [...new Set((row.niat_cohorts ?? []).map((c) => COHORT_SEMESTER[c]).filter((v): v is number => v !== undefined))].sort((a, b) => a - b);
  const track = row.subject_area ? SUBJECT_TRACK[row.subject_area] : undefined;
  return sems.map((sem) => {
    const next = sem + 1;
    const defs = track ? taxonomy.filter((d) => d.trackGroup === track && COURSE_SEMESTER[d.key] === next && isResolved(d)) : [];
    if (!defs.length) return { sem, next, pct: null, status: 'no_courses' as const, courses: [] };
    const pct = subjectCompletion(row, defs);
    const status: ReadinessStatus = pct === null ? 'no_data' : pct >= 100 ? 'ready' : pct >= 80 ? 'p80' : pct >= 50 ? 'p50' : pct > 0 ? 'progress' : 'not_started';
    return { sem, next, pct, status, courses: defs.map((d) => d.label) };
  });
}
const readinessText = (it: ReadinessItem) => `Sem ${it.next}: ${it.pct !== null ? `${Math.round(it.pct * 10) / 10}%` : READINESS_LABEL[it.status]}`;

// subject (2026-11-28): measure every row on THIS subject's courses (the subject table, where an instructor counts under each of their
// subjects); without it, each row on its own mapped subject (the product table).
function tallyCompletion(rows: TrainingStatsRow[], taxonomy: TrainingCourseDef[], subject?: string): CompletionTally {
  const tally: CompletionTally = { total: 0, completed: 0, atLeast80: 0, atLeast50: 0, inProgress: 0, notStarted: 0, noData: 0, untracked: 0, pctSum: 0, pctN: 0 };
  for (const row of rows) {
    const subj = subject ?? row.subject_area;
    const track = subj ? SUBJECT_TRACK[subj] : undefined;
    const defs = track ? taxonomy.filter((def) => def.trackGroup === track) : [];
    if (defs.length === 0) { tally.untracked += 1; continue; }
    tally.total += 1;
    const pct = subjectCompletion(row, defs);
    if (pct !== null) { tally.pctSum += pct; tally.pctN += 1; }
    if (pct === null) tally.noData += 1;
    else if (pct >= 100) { tally.completed += 1; tally.atLeast80 += 1; tally.atLeast50 += 1; }
    else if (pct > 0) { tally.inProgress += 1; if (pct >= NEAR_COMPLETE_PCT) tally.atLeast80 += 1; if (pct >= HALF_COMPLETE_PCT) tally.atLeast50 += 1; }
    else tally.notStarted += 1;
  }
  return tally;
}
const avgCompletion = (tally: CompletionTally) => (tally.pctN > 0 ? Math.round((tally.pctSum / tally.pctN) * 10) / 10 : null);
const completionRate = (tally: CompletionTally) => (tally.total > 0 ? Math.round((tally.completed / tally.total) * 1000) / 10 : null);

const atLeast80Rate = (tally: CompletionTally) => (tally.total > 0 ? Math.round((tally.atLeast80 / tally.total) * 1000) / 10 : null);
const atLeast50Rate = (tally: CompletionTally) => (tally.total > 0 ? Math.round((tally.atLeast50 / tally.total) * 1000) / 10 : null);

// Completion tables (2026-10-16, per request: the overview cards were removed and the "Completion by subject" / "Completion by product" tables
// brought back, with an 80%+ count and 80%+ rate). Rows arrive sorted by instructor count, largest first.
function CompletionBreakdown({ title, firstColumn, rows, testId, note }: { title: string; firstColumn: string; rows: { name: string; tally: CompletionTally }[]; testId: string; note?: string }) {
  // Total row (2026-10-16, per request): every row of the table added together, shown ABOVE the column names. The rates are worked out
  // from the summed counts (total completed / total instructors), not averaged across rows.
  const total = rows.reduce<CompletionTally>((sum, { tally }) => ({
    total: sum.total + tally.total, completed: sum.completed + tally.completed, atLeast80: sum.atLeast80 + tally.atLeast80, atLeast50: sum.atLeast50 + tally.atLeast50, inProgress: sum.inProgress + tally.inProgress,
    notStarted: sum.notStarted + tally.notStarted, noData: sum.noData + tally.noData, untracked: sum.untracked + tally.untracked,
    pctSum: sum.pctSum + tally.pctSum, pctN: sum.pctN + tally.pctN,
  }), { total: 0, completed: 0, atLeast80: 0, atLeast50: 0, inProgress: 0, notStarted: 0, noData: 0, untracked: 0, pctSum: 0, pctN: 0 });
  const totalAvg = avgCompletion(total);
  const totalRate = completionRate(total);
  const totalRate80 = atLeast80Rate(total);
  const totalRate50 = atLeast50Rate(total);
  return <div data-testid={testId} className="min-w-[320px] flex-1 overflow-x-auto rounded-md border border-border bg-card">
    <p className="border-b border-border px-4 py-2.5 text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{title}</p>
    <table className="w-full border-collapse text-[12px]">
      <thead>
        <tr data-testid={`${testId}-total`} className="border-b border-border bg-secondary/60 text-foreground">
          <td className="whitespace-nowrap px-4 py-2 font-bold">Total</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.total)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{totalAvg === null ? '—' : `${totalAvg}%`}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.completed)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.atLeast80)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.atLeast50)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.inProgress)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.notStarted)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{formatKpi(total.noData)}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{totalRate === null ? '—' : `${totalRate}%`}</td>
          <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{totalRate80 === null ? '—' : `${totalRate80}%`}</td>
          <td className="px-4 py-2 text-right font-mono-ui font-bold tabular-nums">{totalRate50 === null ? '—' : `${totalRate50}%`}</td>
        </tr>
        <tr className="border-b border-border text-left font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          <th className="whitespace-nowrap px-4 py-2 font-normal">{firstColumn}</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Instructors measured on their own subject's course track">Instructors</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Average of the instructors' completion % on their subject's courses (with a semester picked: that semester's courses); instructors with no synced data are left out">Avg completion</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Every course of their subject at 100%">Completed</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="At 80% or more on their subject, including those at 100%">80%+</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="At 50% or more on their subject, including those at 80%+ and 100%">50%+</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Part-way: above 0% and below 100%">In progress</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="0% on their subject">Not started</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="No synced training data">No data</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Completed divided by Instructors">Completion rate</th>
          <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="80%+ divided by Instructors">80%+ rate</th>
          <th className="whitespace-nowrap px-4 py-2 text-right font-normal" title="50%+ divided by Instructors">50%+ rate</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ name, tally }) => {
          const rate = completionRate(tally);
          const rate80 = atLeast80Rate(tally);
          const rate50 = atLeast50Rate(tally);
          const avg = avgCompletion(tally);
          return <tr key={name} className="border-b border-border last:border-b-0">
            <td className="whitespace-nowrap px-4 py-2 font-semibold text-foreground">{name}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-foreground">{formatKpi(tally.total)}</td>
            <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums text-foreground">{avg === null ? '—' : `${avg}%`}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-foreground">{formatKpi(tally.completed)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-foreground">{formatKpi(tally.atLeast80)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-foreground">{formatKpi(tally.atLeast50)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-foreground">{formatKpi(tally.inProgress)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-muted-foreground">{formatKpi(tally.notStarted)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-muted-foreground">{formatKpi(tally.noData)}</td>
            <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums text-foreground">{rate === null ? '—' : `${rate}%`}</td>
            <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums text-foreground">{rate80 === null ? '—' : `${rate80}%`}</td>
            <td className="px-4 py-2 text-right font-mono-ui font-bold tabular-nums text-foreground">{rate50 === null ? '—' : `${rate50}%`}</td>
          </tr>;
        })}
      </tbody>
    </table>
    {note && <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">{note}</p>}
  </div>;
}

// Two views (2026-10-19, per request): the learning-portal Training Stats below (unchanged) and "Taught in class" (taught-training.tsx),
// built from the topics each instructor has actually taught in completed sessions.
// Names and order (2026-10-29, per request): "Training - LP" (learning portal), "Training - Demos", then "Taught in Class" last.
const TRAINING_VIEWS = [
  { key: 'portal', label: 'Training - LP' },
  // Demos (2026-10-28, per request): lectures each instructor has recorded a demo on, with the average QA score (demo-training.tsx).
  { key: 'demos', label: 'Training - Demos' },
  { key: 'taught', label: 'Taught in Class' },
  // Assessments (2026-11-12, per request): topin trainee exams -- Daily / Weekly exams taken and average best score (topin-assessments.tsx).
  { key: 'assessments', label: 'Training - Assessments' },
  // Readiness (2026-11-16, per request: Pre-Deployment Readiness Phase 1) -- NIAT (Training) instructors, Green / Yellow / Red (training-readiness.tsx).
  { key: 'readiness', label: 'Training - Readiness' },
  // Deployed readiness (2026-11-25, per request: "a system for instructor readiness for the deployed instructors ... add it to fcc now") --
  // NIAT (Deployed) instructors, next / current semester, subject-wise (deployed-readiness.tsx).
  { key: 'deployed', label: 'Deployed - Readiness' },
] as const;
// Manager view (no sign-in, 2026-12-26, per request): only these three views; the rest stay admin-only.
const MANAGER_TRAINING_VIEWS = new Set(['portal', 'readiness', 'deployed']);

export default function TrainingStatsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const views = TRAINING_VIEWS.filter((v) => isAdmin || MANAGER_TRAINING_VIEWS.has(v.key));
  const [view, setView] = useState<'portal' | 'taught' | 'demos' | 'assessments' | 'readiness' | 'deployed'>('portal');
  return <div className="mx-auto max-w-[1600px]">
    <div data-testid="training-view-toggle" className="mb-4 inline-flex rounded-lg border border-border bg-card p-1 shadow-sm">
      {views.map((v) => <button
        key={v.key}
        type="button"
        data-testid={`button-training-view-${v.key}`}
        onClick={() => setView(v.key)}
        className={`rounded-md px-3.5 py-1.5 text-[12px] font-bold transition-colors ${view === v.key ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
      >{v.label}</button>)}
    </div>
    {view === 'portal' ? <LearningPortalStats /> : view === 'taught' ? <TaughtTrainingView /> : view === 'assessments' ? <TopinAssessmentView /> : view === 'readiness' ? <TrainingReadinessView /> : view === 'deployed' ? <DeployedReadinessView /> : <DemoTrainingView />}
  </div>;
}

function LearningPortalStats() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin'; // Sync Now is admin-only (manager view reads the data, 2026-12-26)
  const queryClient = useQueryClient();
  const query = useTrainingStats();
  const data = query.data;
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [activeTab, setActiveTab] = useState(SUB_TABS[0].key);
  // Filters (2026-10-16, per request: the same multi-select dropdowns as the Instructors tab). Empty = no filter; several values are OR'd.
  const [subjects, setSubjects] = useState<string[]>([]);
  // Product filter (2026-10-15, per request): 'ALL' or one product. Kept when switching tabs; a product with nobody on the tab is ignored.
  const [products, setProducts] = useState<string[]>([]);
  // Semester filter (2026-10-16, per request, instead of per-semester columns): 0 = all semesters, otherwise only that semester's courses
  // (COURSE_SEMESTER) are shown and every completion figure on the page -- the per-instructor % column and the completion tables -- is
  // worked out over just those courses.
  const [semesters, setSemesters] = useState<number[]>([]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const syncNow = async () => {
    setSyncing(true);
    setSyncMessage(null);
    try {
      const response = await fetch('/api/sync/training-status', { method: 'POST' });
      const result = await response.json();
      if (result.ok) {
        setSyncMessage({ ok: true, text: `Synced ${formatKpi(result.stored)} course-status rows.` });
        refresh();
      } else {
        setSyncMessage({ ok: false, text: result.error || 'Sync failed.' });
      }
    } catch {
      setSyncMessage({ ok: false, text: 'Sync failed -- could not reach the server.' });
    } finally {
      setSyncing(false);
    }
  };

  const activeSubTab = SUB_TABS.find((t) => t.key === activeTab) ?? SUB_TABS[0];
  const activeTaxonomy = data ? data.taxonomy.filter((d) => activeSubTab.trackGroups.includes(d.trackGroup)) : [];
  const semesterOptions = SEMESTERS.filter((sem) => activeTaxonomy.some((d) => COURSE_SEMESTER[d.key] === sem));
  // Semester buttons (2026-11-28): one semester or none; a semester with no courses on this tab leaves the tab empty, with a note.
  const semSel = semesters;
  const semesterActive = semSel.length > 0;
  const semText = semSel.length === 1 ? `Semester ${semSel[0]}` : `Semesters ${semSel.join(', ')}`;
  const semTaxonomy = semesterActive ? activeTaxonomy.filter((d) => semSel.includes(COURSE_SEMESTER[d.key])) : activeTaxonomy;
  // With a semester chosen, only instructors whose subject HAS courses in that semester are listed (a DSA instructor has nothing in Sem 1).
  // An instructor's subjects (mapped + learning + teaching, 2026-11-28) -- worked out once per row.
  const sourcesByRow = useMemo(() => new Map((data?.rows ?? []).map((row) => [row, subjectSourcesOf(row, data?.taxonomy ?? [])])), [data]);
  const subjectsOfRow = (row: TrainingStatsRow) => [...(sourcesByRow.get(row)?.keys() ?? [])];
  const hasSemCourses = (row: TrainingStatsRow) => !semesterActive || subjectsOfRow(row).some((subj) => (!subjectActive || subjectSel.includes(subj)) && semTaxonomy.some((d) => d.trackGroup === SUBJECT_TRACK[subj]));
  // Each tab shows only ITS OWN subject's instructors (2026-09-24, per
  // request -- see the big comment above SUB_TABS). "TECH" resolves against
  // the server-supplied tech_areas list; the other tabs use their own static
  // list. A row with subject_area === null never matches any tab. Re-derived
  // per tab so page 2 of Tech doesn't carry over confusingly into Math and
  // Aptitude's row list.
  const activeSubjectAreas = activeSubTab.subjectAreas === 'TECH' ? (data?.tech_areas ?? []) : activeSubTab.subjectAreas;
  // A row is on this tab when ANY of its subjects belongs here (2026-11-28) -- a Frontend instructor who has started GenAI courses is on
  // Tech under both; one who teaches English is also on the English tab.
  const onTab = (subj: string) => activeSubjectAreas.includes(subj) || activeSubTab.trackGroups.includes(SUBJECT_TRACK[subj]);
  const activeRows = data ? data.rows.filter((row) => subjectsOfRow(row).some(onTab)) : [];
  // Search box (2026-09-24, per request: "where ever there are tables in
  // the application add search option to search for any person") -- matches
  // name or employee ID, same two fields the Instructors tab's own search
  // already checks. Applied after the subject-area filter above, so a
  // search on the Tech tab only searches among tech instructors, not the
  // whole roster.
  const [search, setSearch] = useState('');
  // Subject filter: the subjects present on this tab, and the rows of the chosen one.
  const subjectOptions = useMemo(() => [...new Set(activeRows.flatMap((row) => subjectsOfRow(row).filter(onTab)))].sort(), [activeRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const subjectSel = subjects.filter((name) => subjectOptions.includes(name));
  const subjectActive = subjectSel.length > 0;
  const subjectText = subjectSel.join(', ');
  const productOptions = useMemo(() => ALL_PRODUCTS.filter((name) => activeRows.some((row) => row.product === name)), [activeRows]);
  const productSel = products.filter((name) => productOptions.includes(name));
  const productActive = productSel.length > 0;
  const productText = productSel.join(', ');
  const subjectRows = useMemo(() => {
    const byProduct = productActive ? activeRows.filter((row) => productSel.includes(row.product)) : activeRows;
    return (subjectActive ? byProduct.filter((row) => subjectsOfRow(row).some((subj) => subjectSel.includes(subj))) : byProduct).filter(hasSemCourses);
  }, [activeRows, subjects, products, subjectOptions, productOptions, semesterActive, semTaxonomy]);
  const selectedTracks = subjectSel.map((name) => SUBJECT_TRACK[name]).filter(Boolean);
  const trackTaxonomy = selectedTracks.length ? semTaxonomy.filter((d) => selectedTracks.includes(d.trackGroup)) : [];
  const displayTaxonomy = trackTaxonomy.length > 0 ? trackTaxonomy : semTaxonomy;
  // Completion tables (2026-10-16, per request). Subject table: every subject on this tab, narrowed by the chosen product. Product table:
  // every product on this tab, narrowed by the chosen subject. Only instructors whose subject has a course track are counted; subjects
  // without one (for example Interdisciplinary & Applied) are listed in a note under the table instead of as a row of zeros.
  // Both sorted by number of instructors, largest first (ties alphabetical).
  const bySize = (a: { name: string; tally: CompletionTally }, b: { name: string; tally: CompletionTally }) => b.tally.total - a.tally.total || a.name.localeCompare(b.name);
  const subjectBreakdown = useMemo(() => {
    const byProduct = productActive ? activeRows.filter((row) => productSel.includes(row.product)) : activeRows;
    const all = subjectOptions.map((name) => ({ name, tally: tallyCompletion(byProduct.filter((row) => subjectsOfRow(row).includes(name)), semTaxonomy, name) }));
    return {
      rows: all.filter((entry) => entry.tally.total > 0).sort(bySize),
      untracked: all.filter((entry) => entry.tally.total === 0 && entry.tally.untracked > 0).map((entry) => `${entry.name} (${formatKpi(entry.tally.untracked)})`),
    };
  }, [activeRows, subjectOptions, products, productOptions, semTaxonomy]);
  const productBreakdown = useMemo(() => {
    const bySubject = subjectActive ? activeRows.filter((row) => subjectsOfRow(row).some((subj) => subjectSel.includes(subj))) : activeRows;
    return productOptions.map((name) => ({ name, tally: tallyCompletion(bySubject.filter((row) => row.product === name), semTaxonomy) })).filter((entry) => entry.tally.total > 0).sort(bySize);
  }, [activeRows, productOptions, subjects, subjectOptions, semTaxonomy]);
  // Readiness table: one row per move (Sem 1 -> 2, 3 -> 4, 5 -> 6) over the rows the filters leave (not search); someone teaching two
  // cohorts counts in both rows. "Measured" leaves out people whose subject has no courses mapped for the next semester.
  const readinessTable = useMemo(() => [1, 3, 5].map((sem) => {
    const items = subjectRows.flatMap((row) => readinessOf(row, data?.taxonomy ?? []).filter((it) => it.sem === sem));
    const measured = items.filter((it) => it.status !== 'no_courses');
    const atLeast = (min: number) => measured.filter((it) => it.pct !== null && it.pct >= min).length;
    return { sem, next: sem + 1, teaching: items.length, measured: measured.length, ready: atLeast(100), p80: atLeast(80), p50: atLeast(50), notStarted: measured.filter((it) => it.status === 'not_started').length, noData: measured.filter((it) => it.status === 'no_data').length, noCourses: items.length - measured.length };
  }), [subjectRows, data]);
  const searchedRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return subjectRows;
    return subjectRows.filter((row) => row.full_name.toLowerCase().includes(query) || (row.employee_id ?? '').toLowerCase().includes(query));
  }, [subjectRows, search]);
  const pager = usePagedRows(searchedRows, 50);
  const groups = groupByTrack(displayTaxonomy);
  // Download CSV (2026-10-15, per request): everything the current tab, subject filter and search match -- every page, not just the one
  // on screen -- with the same columns and status wording the table shows (no emoji), then the subject completion % per track group.
  const downloadTable = () => {
    const statusText = (status: CourseStatus, progress?: number) => {
      if (status === 'NO_DATA') return '';
      const label = status === 'COMPLETED' ? 'Completed' : status === 'IN_PROGRESS' ? 'In Progress' : status === 'NOT_STARTED' ? 'Not Started' : 'Mapping pending';
      return (status === 'IN_PROGRESS' || status === 'COMPLETED') && progress !== undefined ? `${label} (${Math.round(progress)}%)` : label;
    };
    const headers = ['Employee ID', 'Name', 'Department', 'Subject', 'Also under (learning / teaching)', 'Product', 'Capability Manager', 'Teaching now (semester)', 'Next-semester readiness', ...displayTaxonomy.map((def) => `${def.trackGroup} - ${def.label}`), ...groups.map((group) => `${semesterActive ? semText : 'Subject'} completion % - ${group.trackGroup}`)];
    const rows = searchedRows.map((row) => [
      row.employee_id, row.full_name, row.department, row.subject_area,
      [...(sourcesByRow.get(row) ?? new Map<string, SubjectSource[]>())].filter(([subj]) => subj !== row.subject_area).map(([subj, src]) => `${subj} (${src.join(' + ')})`).join('; '),
      row.product, row.capability_manager,
      readinessOf(row, data?.taxonomy ?? []).map((it) => `Sem ${it.sem}`).join(', '), readinessOf(row, data?.taxonomy ?? []).map(readinessText).join('; '),
      ...displayTaxonomy.map((def) => statusText(row.courses[def.key] ?? 'NO_DATA', row.course_progress?.[def.key])),
      ...groups.map((group) => { const pct = subjectCompletion(row, group.defs); return pct === null ? '' : Math.round(pct * 10) / 10; }),
    ]);
    downloadCsv(`training-stats-${slugify(subjectActive ? subjectText : activeSubTab.label)}${productActive ? `-${slugify(productText)}` : ''}${semesterActive ? `-${slugify(semText)}` : ''}.csv`, toCsv(headers, rows));
  };
  const pendingCount = displayTaxonomy.filter((d) => !isResolved(d)).length;

  return <div>
    <PageIntro
      eyebrow="BigQuery / niat_instructor_unit_wise_completion_and_best_attempt_details, aggregated per course"
      title="Training Stats"
      description="Each instructor's OWN training/upskilling completion -- not their session-teaching activity, which the other tabs track. Scoped to Instructors and Mentors only, identified by Employee ID. Columns marked 'Mapping pending' don't have a confirmed real course match yet and show the same placeholder for everyone until that's resolved."
      action={<div className="flex items-center gap-2">
        <button type="button" data-testid="button-refresh-training-stats" onClick={refresh} className="inline-flex items-center gap-2 self-start rounded-lg border border-border bg-card px-3.5 py-2.5 text-[12px] font-bold text-foreground transition-colors hover:bg-secondary lg:self-auto"><RefreshCw size={14} /> Refresh</button>
        {isAdmin && <button type="button" data-testid="button-sync-training-status" onClick={syncNow} disabled={syncing} className="inline-flex items-center gap-2 self-start rounded-lg bg-primary px-3.5 py-2.5 text-[12px] font-bold text-primary-foreground shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md disabled:cursor-not-allowed disabled:opacity-45 lg:self-auto">{syncing ? 'Syncing…' : 'Sync Now'}</button>}
      </div>}
    />

    {syncMessage && <p data-testid="status-sync-training-status" className={`mb-4 max-w-2xl rounded-lg px-3 py-2 text-[12px] font-semibold ${syncMessage.ok ? 'bg-[#e5f3ed] text-[#256e65]' : 'bg-[#fff0ec] text-[#9b4434]'}`}>{syncMessage.text}</p>}

    {data && <SemesterButtons
      value={semSel[0] ?? null}
      onChange={(n) => setSemesters(n === null ? [] : [n])}
      counts={Object.fromEntries(SEMESTER_BUTTONS.map((n) => [n, data.taxonomy.filter((d) => COURSE_SEMESTER[d.key] === n && isResolved(d)).length]))}
      testId="training-semester-buttons"
    />}
    <div className="mb-6 flex flex-wrap gap-2 border-b border-border pb-3">
      {SUB_TABS.map((tab) => <button
        key={tab.key}
        type="button"
        data-testid={`button-tab-${tab.key}`}
        onClick={() => { setActiveTab(tab.key); setSubjects([]); }}
        className={`rounded-full px-4 py-2 text-[12px] font-bold transition-colors ${tab.key === activeTab ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-secondary text-muted-foreground hover:text-foreground'}`}
      >
        {tab.label}
      </button>)}
    </div>

    {data && <div data-testid="training-filters" className="-mt-3 mb-6 flex flex-wrap items-center gap-4">
      {subjectOptions.length > 1 && <MultiSelectFilter
        label="Subject"
        options={subjectOptions.map((name) => ({ key: name, label: name, count: activeRows.filter((row) => subjectsOfRow(row).includes(name)).length }))}
        selected={subjectSel}
        onChange={setSubjects}
        testId="select-training-subject"
      />}
      {productOptions.length > 1 && <MultiSelectFilter
        label="Product"
        options={productOptions.map((name) => ({ key: name, label: name, count: activeRows.filter((row) => row.product === name).length }))}
        selected={productSel}
        onChange={setProducts}
        testId="select-training-product"
      />}
      {(subjectActive || productActive || semesterActive) && <button type="button" data-testid="button-clear-training-filters" onClick={() => { setSubjects([]); setProducts([]); setSemesters([]); }} className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11px] font-bold text-foreground transition-colors hover:bg-secondary">
        <X size={13} /> Clear filters
      </button>}
    </div>}

    {data && semesterActive && semTaxonomy.length === 0 && <p data-testid="training-semester-empty" className="mb-6 rounded-lg bg-secondary px-3 py-2 text-[12px] font-semibold text-muted-foreground">No {semText} courses on the {activeSubTab.label} tab yet{semesterOptions.length ? ` -- this tab has courses in ${semesterOptions.map((n) => `Sem ${n}`).join(', ')}` : ''}.</p>}
    {query.isLoading && <SkeletonBlock className="h-[520px]" />}
    {query.isError && <QueryError message="Training Stats is unavailable right now." />}

    {data && <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <p className="text-[11px] text-muted-foreground">{formatKpi(subjectRows.length)} {subjectActive ? subjectText : activeSubTab.label}{productActive ? ` (${productText})` : ''}{semesterActive ? ` -- ${semText}` : ''} instructors · {data.synced_at ? `last synced ${new Date(data.synced_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'not synced yet -- click Sync Now'}</p>
      {subjectRows.length > 0 && <div className="flex flex-wrap items-center gap-2">
        <DownloadCsvButton onClick={downloadTable} disabled={searchedRows.length === 0} label={`Download CSV (${formatKpi(searchedRows.length)})`} testId="button-download-training-stats-csv" />
        <TableSearchInput value={search} onChange={setSearch} testId="input-search-training-stats" />
      </div>}
    </div>}

    {data && (subjectBreakdown.rows.length > 0 || productBreakdown.length > 0) && <div data-testid="completion-breakdown" className="mb-6 flex flex-wrap gap-4">
      {subjectBreakdown.rows.length > 0 && <CompletionBreakdown
        title={`Completion by subject${semesterActive ? ` -- ${semText}` : ''}${productActive ? ` -- ${productText}` : ''}`}
        firstColumn="Subject"
        rows={subjectBreakdown.rows}
        testId="completion-by-subject"
        note={subjectBreakdown.untracked.length ? `Not measured (no ${semesterActive ? `${semText} ` : 'training '}courses for the subject): ${subjectBreakdown.untracked.join(', ')}` : undefined}
      />}
      {productBreakdown.length > 0 && <CompletionBreakdown title={`Completion by product${subjectActive ? ` -- ${subjectText}` : ` -- ${activeSubTab.label}`}${semesterActive ? ` -- ${semText}` : ''}`} firstColumn="Product" rows={productBreakdown} testId="completion-by-product" />}
    </div>}

    {data && readinessTable.some((r) => r.teaching > 0) && <div data-testid="next-semester-readiness" className="mb-6 overflow-x-auto rounded-md border border-border bg-card">
      <p className="border-b border-border px-4 py-2.5 text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Next-semester readiness <span className="font-normal normal-case tracking-normal">· teaching now from the NIAT cohort (2026 = Sem 1, 2025 = Sem 3, 2024 = Sem 5) · readiness = completion on their subject's next-semester courses</span></p>
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr className="border-b border-border text-left font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            <th className="whitespace-nowrap px-4 py-2 font-normal">Move</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal">Teaching now</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Their subject has courses mapped for the next semester">Measured</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="100% of next-semester courses">Ready</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal">80%+</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal">50%+</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal">Not started</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal">No training data</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Subject has no next-semester courses mapped yet">No courses mapped</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-normal" title="Ready / Measured">Ready rate</th>
            <th className="whitespace-nowrap px-4 py-2 text-right font-normal" title="80%+ / Measured">80%+ rate</th>
          </tr>
        </thead>
        <tbody>
          {readinessTable.filter((r) => r.teaching > 0).map((r) => <tr key={r.sem} className="border-b border-border last:border-b-0">
            <td className="whitespace-nowrap px-4 py-2 font-semibold text-foreground">Sem {r.sem} → Sem {r.next}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums">{formatKpi(r.teaching)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums">{formatKpi(r.measured)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums">{formatKpi(r.ready)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums">{formatKpi(r.p80)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums">{formatKpi(r.p50)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-muted-foreground">{formatKpi(r.notStarted)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-muted-foreground">{formatKpi(r.noData)}</td>
            <td className="px-3 py-2 text-right font-mono-ui tabular-nums text-muted-foreground">{formatKpi(r.noCourses)}</td>
            <td className="px-3 py-2 text-right font-mono-ui font-bold tabular-nums">{r.measured ? `${Math.round((r.ready / r.measured) * 1000) / 10}%` : '—'}</td>
            <td className="px-4 py-2 text-right font-mono-ui font-bold tabular-nums">{r.measured ? `${Math.round((r.p80 / r.measured) * 1000) / 10}%` : '—'}</td>
          </tr>)}
        </tbody>
      </table>
    </div>}

    {data && pendingCount > 0 && <p className="mb-6 max-w-3xl text-[12px] leading-relaxed text-muted-foreground">
      <strong className="font-semibold text-foreground">{pendingCount} column{pendingCount === 1 ? '' : 's'}</strong> ({displayTaxonomy.filter((d) => !isResolved(d)).map((d) => d.label).join(', ')}) don't have a confirmed course mapping yet and show as "Mapping pending" for everyone -- see Instructor_Learning_Status_Course_Mapping_Review.xlsx.
    </p>}

    {data && activeTaxonomy.length > 0 && <p data-testid="note-subject-completion" className="mb-6 max-w-3xl text-[12px] leading-relaxed text-muted-foreground">
      <strong className="font-semibold text-foreground">Subject completion %</strong> averages each course in the subject. A course counts as Completed once 85% or more of its units are done, In Progress below that, and Not Started at zero progress. Both Completed and In Progress show the actual share of units done next to the status (for example Completed (92%)). Scores: Completed = 100%, In Progress = the share of that course's units actually done (shown next to the status), Not Started or no data = 0%. Courses still showing "Mapping pending" are left out. For example, Frontend with 5 courses completed and React JS 60% done is (5 x 100 + 60) / 6 = 93.3%.
    </p>}

    {data && activeTaxonomy.length === 0 && <EmptyState
      title={`No ${activeSubTab.label} courses configured yet`}
      description={`The ${activeSubTab.label} tab is ready, but no courses have been mapped to it yet -- let Claude know which courses to track and this tab will populate the same way the others did.`}
    />}

    {data && activeTaxonomy.length > 0 && data.count === 0 && <EmptyState title="No training-status data yet" description="Click Sync Now to pull the latest from BigQuery." />}

    {data && activeTaxonomy.length > 0 && data.count > 0 && activeRows.length === 0 && <EmptyState
      title={`No ${activeSubTab.label} instructors classified yet`}
      description="No instructor's Subject is set to this area yet -- set it on the Instructors tab (Subject column) and it'll show up here."
    />}

    {data && activeTaxonomy.length > 0 && activeRows.length > 0 && searchedRows.length === 0 && <EmptyState title="No one matches this search" description="Try a broader search or clear the search box." />}

    {data && activeTaxonomy.length > 0 && searchedRows.length > 0 && (
      <div className="rounded-lg border border-border">
        <div className="overflow-x-auto">
          <table className="w-max min-w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-[#f4f7f9]">
                {/* Name first and frozen (2026-10-16, per request), Employee ID second and scrolling. */}
                <th rowSpan={2} className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-[#f4f7f9] px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Name</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Employee ID</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Department</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Subject</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground" title="Same Product as the Instructors tab">Product</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Capability Manager</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground" title="From the NIAT cohort they teach: NIAT 2026 = Sem 1, NIAT 2025 = Sem 3, NIAT 2024 = Sem 5">Teaching now</th>
                <th rowSpan={2} className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground" title="Completion on their subject's courses of the NEXT semester (Ready = 100%)">Next-sem readiness</th>
                {groups.map((group) => <th key={group.trackGroup} colSpan={group.defs.length} className="whitespace-nowrap border-b border-l border-border px-4 py-2 text-center font-mono-ui text-[10px] font-bold uppercase tracking-[0.12em] text-foreground">{group.trackGroup}</th>)}
                <th colSpan={groups.length} data-testid="header-subject-completion" className="whitespace-nowrap border-b border-l-2 border-border bg-[#eef4ee] px-4 py-2 text-center font-mono-ui text-[10px] font-bold uppercase tracking-[0.12em] text-foreground" title="Completed = 100%, In Progress = its actual % done, Not Started or no data = 0%, averaged over the subject's mapped courses">{semesterActive ? `${semText} completion %` : 'Subject completion %'}</th>
              </tr>
              <tr className="border-b border-border bg-[#f4f7f9]">
                {groups.flatMap((group) => group.defs.map((def, i) => <th key={def.key} className={`whitespace-nowrap px-3 py-2.5 text-center font-mono-ui text-[10px] uppercase tracking-[0.1em] text-muted-foreground ${i === 0 ? 'border-l border-border' : ''}`}>{def.label}</th>))}
                {groups.map((group, i) => <th key={`pct-${group.trackGroup}`} className={`whitespace-nowrap bg-[#eef4ee] px-3 py-2.5 text-center font-mono-ui text-[10px] uppercase tracking-[0.1em] text-muted-foreground ${i === 0 ? 'border-l-2 border-border' : ''}`}>{group.trackGroup}</th>)}
              </tr>
            </thead>
            <tbody>
              {pager.pageRows.map((row) => <tr key={row.employee_id ?? row.full_name} className="border-b border-border/70 last:border-0 hover:bg-[#f8fafb]">
                <td className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-card px-4 py-3 text-[12px] font-semibold text-foreground">{row.full_name}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[11px] text-foreground">{row.employee_id || '—'}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.department || '—'}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-foreground" data-testid={`cell-subject-${row.employee_id ?? row.full_name}`}>
                  <div>{row.subject_area || '—'}</div>
                  {(() => { const extra = [...(sourcesByRow.get(row) ?? new Map<string, SubjectSource[]>())].filter(([subj]) => subj !== row.subject_area);
                    return extra.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{extra.map(([subj, src]) => <span key={subj} title={`Also counted under ${subj}: ${src.join(' + ')}`} className="rounded-full bg-[#e6f0fb] px-2 py-0.5 text-[10px] font-bold text-[#2b59c3]">{subj === 'Artificial Intelligence & Emerging Technologies' ? 'AI & ET' : subj} · {src.join(' + ')}</span>)}</div>; })()}
                </td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-foreground" data-testid={`cell-product-${row.employee_id ?? row.full_name}`}>{row.product || '—'}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.capability_manager || '—'}</td>
                {(() => {
                  const items = readinessOf(row, data?.taxonomy ?? []);
                  return <>
                    <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-foreground" data-testid={`cell-teaching-now-${row.employee_id ?? row.full_name}`}>{items.length ? items.map((it) => `Sem ${it.sem}`).join(' + ') : <span className="text-muted-foreground">—</span>}</td>
                    <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px]" data-testid={`cell-readiness-${row.employee_id ?? row.full_name}`}>{items.length ? <div className="flex flex-wrap gap-1">{items.map((it) => <span key={it.sem} title={it.courses.length ? `Sem ${it.next} courses: ${it.courses.join(', ')}` : `No Sem ${it.next} courses mapped for this subject yet`} className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${READINESS_TONE[it.status]}`}>{readinessText(it)}</span>)}</div> : <span className="text-muted-foreground">—</span>}</td>
                  </>;
                })()}
                {displayTaxonomy.map((def, i) => <td key={def.key} className={`px-3 py-2.5 text-center ${i === 0 ? 'border-l border-border' : ''}`}><StatusBadge status={row.courses[def.key] ?? 'NO_DATA'} progress={row.course_progress?.[def.key]} /></td>)}
                {groups.map((group, i) => {
                  const pct = subjectCompletion(row, group.defs);
                  return <td key={`pct-${group.trackGroup}`} data-testid={`cell-subject-completion-${group.trackGroup}`} className={`bg-[#f6faf6] px-3 py-2.5 text-center ${i === 0 ? 'border-l-2 border-border' : ''}`}>{pct === null ? <span className="text-[11px] text-muted-foreground">—</span> : <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold tabular-nums ${percentTone(pct)}`}>{formatPercent(pct)}</span>}</td>;
                })}
              </tr>)}
            </tbody>
          </table>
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
      </div>
    )}
  </div>;
}
