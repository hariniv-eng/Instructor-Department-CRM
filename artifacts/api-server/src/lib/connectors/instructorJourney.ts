// Instructor journey (2026-12-29, per request: "the life cycle of an instructor from joining to today -- training period, first session,
// first college, sessions there, how long at each university, subjects delivered, called back to the Training Institute"). Built from
// TeachOS's session schedule (COMPLETED sessions only) for ONE instructor, by TeachOS user id. Only LECTURE and PRACTICE sessions count
// (2026-12-29, per request): exams and other session types are left out of the stints, session counts and courses.
//   * one STINT per run of consecutive teaching days at the same campus (the campus with most sessions that day); a new stint starts
//     when the campus changes or after a break of more than GAP_DAYS with no sessions;
//   * TRAINING = joining date to the day before the first session (and any stint at the Training Institute);
//   * a GAP (break of more than GAP_DAYS) between stints = "no sessions" (e.g. called back to training);
//   * after the last session, if it is more than GAP_DAYS ago, a final "no sessions since" period with today's TeachOS campus.
// Cached per instructor for CACHE_MS so opening a profile does not query BigQuery every time.
import { BigQuery } from "@google-cloud/bigquery";
import { config } from "./config";
import { runWithHardTimeout } from "./timeout";
import { SESSION_SCHEDULE_TABLE } from "./instructorContribution";

export const GAP_DAYS = 30;
// A move to a DIFFERENT campus after more than this many days without sessions is a call-back (2026-12-29, per request: "taking sessions
// at one university, a gap of a few days or months, then moved on to another university -- that is a call-back").
export const CALLBACK_MIN_DAYS = 7;
const CACHE_MS = 6 * 60 * 60 * 1000;
const QUERY_TIMEOUT_MS = 60000;
const plain = (v: unknown): string => (v && typeof v === "object" && "value" in (v as object) ? String((v as { value: unknown }).value) : v == null ? "" : String(v));

type DayRow = { d: string; inst: string; type: string; course: string; sessionType: string; n: number };
export type JourneyPeriod = {
  kind: "training" | "campus" | "gap" | "break" | "callback" | "since";
  campus: string | null;
  from: string;
  to: string | null; // null = up to today
  days: number;
  teaching_days: number;
  sessions: number;
  lectures: number;
  practice: number;
  courses: { title: string; sessions: number }[];
  note?: string;
  // For a period with no sessions: what the campus the instructor was at did meanwhile (all instructors, lecture + practice).
  campus_check?: { campus: string; sessions_in_period: number; instructors_in_period: number; per_day_before: number; per_day_in_period: number };
};
export type Journey = { periods: JourneyPeriod[]; first_session: string | null; last_session: string | null; campuses: { campus: string; from: string; to: string; sessions: number }[]; courses: { title: string; sessions: number; from: string; to: string }[]; fetched_at: string; error?: string };

const cache = new Map<string, { at: number; rows: DayRow[] }>();
const campusCache = new Map<string, { at: number; v: { before: number; inPeriod: number; instructors: number } }>();
const bqClient = () => (config.BIGQUERY_CREDENTIALS_JSON
  ? new BigQuery({ projectId: config.BIGQUERY_PROJECT_ID, credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) })
  : new BigQuery({ projectId: config.BIGQUERY_PROJECT_ID }));

// Semester break or not (2026-12-29, per request: "if there are no sessions for a few days or a month, consider it a semester break -- and
// check the other instructors of the same university for the same gap"): completed lecture + practice sessions at the campus, by ALL
// instructors, in the 30 days before the break and during it.
async function campusActivity(campus: string, from: string, to: string): Promise<{ before: number; inPeriod: number; instructors: number }> {
  const key = `${campus}|${from}|${to}`, hit = campusCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.v;
  const ds = `${config.BIGQUERY_PROJECT_ID}.${config.BIGQUERY_DATASET}`;
  const [rows] = await runWithHardTimeout(() => bqClient().query({
    query: `SELECT COUNTIF(d < DATE(@from)) AS before_n, COUNTIF(d >= DATE(@from)) AS in_n,
                   COUNT(DISTINCT IF(d >= DATE(@from), uid, NULL)) AS in_instructors
            FROM (SELECT DISTINCT session_id, DATE(session_start_datetime) AS d, instructor_user_id AS uid
                  FROM \`${ds}.${SESSION_SCHEDULE_TABLE}\`
                  WHERE institute_name = @campus AND UPPER(session_status) = 'COMPLETED' AND UPPER(session_type) IN ('LECTURE', 'PRACTICE')
                    AND DATE(session_start_datetime) BETWEEN DATE_SUB(DATE(@from), INTERVAL 30 DAY) AND DATE(@to))`,
    params: { campus, from, to },
  }), QUERY_TIMEOUT_MS);
  const r0 = (rows as Record<string, unknown>[])[0] ?? {};
  const v = { before: Number(plain(r0.before_n)) || 0, inPeriod: Number(plain(r0.in_n)) || 0, instructors: Number(plain(r0.in_instructors)) || 0 };
  campusCache.set(key, { at: Date.now(), v });
  return v;
}

async function fetchDays(uid: string): Promise<DayRow[]> {
  const hit = cache.get(uid);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.rows;
  const ds = `${config.BIGQUERY_PROJECT_ID}.${config.BIGQUERY_DATASET}`;
  const [rows] = await runWithHardTimeout(() => bqClient().query({
    query: `SELECT CAST(DATE(session_start_datetime) AS STRING) AS d, IFNULL(institute_name, '') AS inst, IFNULL(institute_type, '') AS itype,
                   IFNULL(learning_portal_course_title, '') AS course, UPPER(IFNULL(session_type, '')) AS st, COUNT(DISTINCT session_id) AS n
            FROM \`${ds}.${SESSION_SCHEDULE_TABLE}\`
            WHERE REPLACE(LOWER(instructor_user_id), '-', '') = @uid AND UPPER(session_status) = 'COMPLETED' AND session_start_datetime IS NOT NULL
              AND UPPER(session_type) IN ('LECTURE', 'PRACTICE')
            GROUP BY 1, 2, 3, 4, 5 ORDER BY 1`,
    params: { uid: uid.replace(/-/g, "").toLowerCase() },
  }), QUERY_TIMEOUT_MS);
  const out = (rows as Record<string, unknown>[]).map((r) => ({ d: plain(r.d), inst: plain(r.inst).trim(), type: plain(r.itype), course: plain(r.course).trim(), sessionType: plain(r.st), n: Number(plain(r.n)) || 0 }));
  cache.set(uid, { at: Date.now(), rows: out });
  return out;
}

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const addDays = (a: string, n: number) => { const d = new Date(`${a}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const isTrainingCampus = (c: string) => /training/i.test(c);

export async function buildInstructorJourney(uid: string | null, joining: string | null, currentCampuses: string[]): Promise<Journey> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const empty: Journey = { periods: [], first_session: null, last_session: null, campuses: [], courses: [], fetched_at: new Date().toISOString() };
  let rows: DayRow[] = [];
  if (uid) {
    try { rows = await fetchDays(uid); } catch (err) { empty.error = `Session data is not readable right now: ${(err as Error).message.slice(0, 160)}`; }
  }
  // Main campus per day = the one with most sessions that day.
  const byDay = new Map<string, Map<string, number>>();
  for (const r of rows) { const m = byDay.get(r.d) ?? new Map<string, number>(); m.set(r.inst || "(campus not recorded)", (m.get(r.inst || "(campus not recorded)") ?? 0) + r.n); byDay.set(r.d, m); }
  const days = [...byDay.keys()].sort();
  type S = { campus: string; from: string; to: string; dayList: string[] };
  const stints: S[] = [];
  for (const d of days) {
    const main = [...byDay.get(d)!].sort((a, b) => b[1] - a[1])[0][0];
    const cur = stints[stints.length - 1];
    if (cur && cur.campus === main && dayDiff(cur.to, d) <= GAP_DAYS) { cur.to = d; cur.dayList.push(d); }
    else stints.push({ campus: main, from: d, to: d, dayList: [d] });
  }
  const periodOf = (s: S): JourneyPeriod => {
    const set = new Set(s.dayList);
    const mine = rows.filter((r) => set.has(r.d) && (r.inst || "(campus not recorded)") === s.campus);
    const courses = new Map<string, number>();
    for (const r of mine) if (r.course) courses.set(r.course, (courses.get(r.course) ?? 0) + r.n);
    return {
      kind: isTrainingCampus(s.campus) ? "training" : "campus", campus: s.campus, from: s.from, to: s.to, days: dayDiff(s.from, s.to) + 1, teaching_days: s.dayList.length,
      sessions: mine.reduce((a, r) => a + r.n, 0), lectures: mine.filter((r) => r.sessionType === "LECTURE").reduce((a, r) => a + r.n, 0),
      practice: mine.filter((r) => r.sessionType === "PRACTICE").reduce((a, r) => a + r.n, 0),
      courses: [...courses].sort((a, b) => b[1] - a[1]).map(([title, sessions]) => ({ title, sessions })),
    };
  };
  const periods: JourneyPeriod[] = [];
  const blank = (kind: JourneyPeriod["kind"], from: string, to: string | null, campus: string | null, note: string): JourneyPeriod =>
    ({ kind, campus, from, to, days: dayDiff(from, to ?? today) + 1, teaching_days: 0, sessions: 0, lectures: 0, practice: 0, courses: [], note });
  if (joining && (!stints.length || joining < stints[0].from)) {
    const end = stints.length ? addDays(stints[0].from, -1) : null;
    periods.push(blank("training", joining, end, stints.length ? "Training Institute" : (currentCampuses.join(", ") || "Training Institute"), stints.length ? "From joining to the first session" : "No completed sessions yet"));
  }
  stints.forEach((s, i) => {
    if (i > 0) {
      const prev = stints[i - 1], gap = dayDiff(prev.to, s.from) - 1;
      if (s.campus !== prev.campus && gap > CALLBACK_MIN_DAYS)
        periods.push(blank("callback", addDays(prev.to, 1), addDays(s.from, -1), "Training Institute", `Back at the Training Institute: no sessions for ${gap} days between ${prev.campus} and ${s.campus}`));
      else if (s.campus === prev.campus && gap > GAP_DAYS) { const g = blank("gap", addDays(prev.to, 1), addDays(s.from, -1), prev.campus, ""); (g as JourneyPeriod & { _sameAfter?: boolean })._sameAfter = true; periods.push(g); }
    }
    periods.push(periodOf(s));
  });
  const last = stints.length ? stints[stints.length - 1].to : null;
  if (last && dayDiff(last, today) > GAP_DAYS) {
    const nowCampus = currentCampuses.join(", ") || null;
    periods.push(blank("since", addDays(last, 1), null, nowCampus, `No sessions since ${last}${nowCampus ? ` -- TeachOS campus now: ${nowCampus}` : ""}${nowCampus && isTrainingCampus(nowCampus) ? " (back at the Training Institute)" : ""}`));
  }
  // Each period with no sessions: did the campus pause too (semester break) or keep running without this instructor?
  // Semester break = the campus ran at less than a quarter of its usual daily rate (the 30 days before) during the period.
  for (const g of periods.filter((x) => x.kind === "gap" || x.kind === "since")) {
    const campus = g.kind === "gap" ? g.campus : (stints.length ? stints[stints.length - 1].campus : null);
    const sameAfter = (g as JourneyPeriod & { _sameAfter?: boolean })._sameAfter;
    delete (g as JourneyPeriod & { _sameAfter?: boolean })._sameAfter;
    const gapDays = dayDiff(g.from, g.to ?? today) + 1;
    if (!campus || isTrainingCampus(campus) || campus.startsWith("(")) { if (g.kind === "gap") g.note = `No sessions for ${gapDays} days`; continue; }
    try {
      const a = await campusActivity(campus, g.from, g.to ?? today);
      const perBefore = Math.round((a.before / 30) * 10) / 10, perIn = Math.round((a.inPeriod / gapDays) * 10) / 10;
      g.campus_check = { campus, sessions_in_period: a.inPeriod, instructors_in_period: a.instructors, per_day_before: perBefore, per_day_in_period: perIn };
      const campusPaused = perBefore > 0 && perIn < perBefore * 0.25;
      if (g.kind === "gap") {
        g.kind = campusPaused ? "break" : "gap";
        g.campus = campusPaused ? campus : null;
        g.note = campusPaused
          ? `Semester break -- ${campus} also paused (${a.inPeriod} sessions by ${a.instructors} instructors in ${gapDays} days, against about ${perBefore} a day before)${sameAfter ? "; back at the same campus for the next semester" : ""}`
          : `No sessions for ${gapDays} days while ${campus} kept running (${a.inPeriod} sessions by ${a.instructors} instructors) -- e.g. called back to training or between assignments`;
      } else {
        g.note = `${g.note ?? ""}${campusPaused ? ` -- ${campus} has also paused (likely a semester break)` : ` -- ${campus} is still running (${a.inPeriod} sessions by ${a.instructors} instructors since then)`}`;
      }
    } catch (err) {
      if (g.kind === "gap") g.note = `No sessions for ${gapDays} days (campus check not available: ${(err as Error).message.slice(0, 80)})`;
    }
  }
  // Campus and course summaries.
  const camp = new Map<string, { campus: string; from: string; to: string; sessions: number }>();
  const crs = new Map<string, { title: string; sessions: number; from: string; to: string }>();
  for (const r of rows) {
    const c = r.inst || "(campus not recorded)";
    const a = camp.get(c) ?? { campus: c, from: r.d, to: r.d, sessions: 0 }; a.sessions += r.n; if (r.d < a.from) a.from = r.d; if (r.d > a.to) a.to = r.d; camp.set(c, a);
    if (r.course) { const b = crs.get(r.course) ?? { title: r.course, sessions: 0, from: r.d, to: r.d }; b.sessions += r.n; if (r.d < b.from) b.from = r.d; if (r.d > b.to) b.to = r.d; crs.set(r.course, b); }
  }
  return {
    periods, first_session: days[0] ?? null, last_session: last,
    campuses: [...camp.values()].sort((a, b) => a.from.localeCompare(b.from)),
    courses: [...crs.values()].sort((a, b) => a.from.localeCompare(b.from)),
    fetched_at: new Date().toISOString(), ...(empty.error ? { error: empty.error } : {}),
  };
}
