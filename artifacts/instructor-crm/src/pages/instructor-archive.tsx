import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, RefreshCw } from 'lucide-react';
import { PageIntro, EmptyState, QueryError, SkeletonBlock, TopStat, TablePager, TableSearchInput, DownloadCsvButton, usePagedRows, formatKpi } from '@/components/ui-pieces';
import { downloadCsv, toCsv } from '@/lib/csv';

// Instructor Archive (2026-10-05, made visible per request: "we will
// create a data base of all the instructor department data ... from now
// everyday ... where ever there a new record added to the darwin data
// there data should be added to this full database, and where there is a
// exit record create on any of the candidates of this table should not
// remove there data but instead they should add there exit date to there
// details"). This data already existed before that request --
// instructor_archive, populated by archiveInstructors() (api-server/src/
// lib/archiveInstructors.ts) at the end of every recomputeStatuses() run,
// so it has been growing on the exact same cadence as every Darwin/TeachOS
// sync since 2026-09-28 (originally built for a related but different
// request: payroll-converted instructors losing their Darwin data).
// Nothing had ever surfaced it until this page -- GET
// /reports/instructor-archive (reports.ts) just reads it back out, scoped
// to the same Instructor Department population (Instructors + Mentors +
// Ops team) the live Instructors tab uses.
//
// Additive-only, like the table backing it: no record is ever removed
// here, including on exit -- a person who leaves keeps their row, with
// Exit Date filled in instead. A resignation that's later Revoked clears
// Exit Date back to blank on that SAME row (no new row), per request: "if
// that is status is revoke no need to create another column, just remove
// the exit date". A genuine rehire gets a new employee_id from Darwinbox,
// so it naturally lands as a brand-new row here instead of overwriting the
// old one, per request: "if it status is approved and the hired then
// obviously they will have new employee_id for them then obviously new
// record".
type ArchiveRow = {
  id: number;
  employee_id: string | null;
  // 2026-12-07: payroll-converted instructors now on a university ID (UNI...) -- their old NxtWave employee ID, and the Darwin date of the
  // UNI record. Null for everyone else.
  previous_employee_id?: string | null;
  university_joining_date?: string | null;
  // Old NxtWave values that differ from today's (merged payroll-converted instructors), keyed by field name.
  previous_values?: Record<string, string>;
  teachos_user_id: string | null;
  full_name: string;
  designation: string | null;
  department: string | null;
  dept_area: string | null;
  classification: string | null;
  institutes: string[];
  // 2026-12-07: Deployed (any real campus) vs Training (Training Institute only); no campus on record -> had a first session = Deployed.
  deployed_or_training?: string;
  deployed_or_training_source?: 'campus' | 'sessions';
  capability_manager: string | null;
  darwin_manager: string | null;
  date_of_joining: string | null;
  org_email: string | null;
  work_location: string | null;
  gender: string | null;
  enrolled_plans: string | null;
  is_payroll: boolean;
  exit_date: string | null;
  date_of_exit: string | null;
  exit_status: string | null;
  status: 'Active' | 'Exited' | 'SNP' | 'Pending';
  first_seen_at: string;
  last_synced_at: string;
};

type ArchiveResponse = {
  people: ArchiveRow[];
  total: number;
  active_count: number;
  exited_count: number;
  snp_count: number;
  pending_count?: number;
};

const QUERY_KEY = ['reports', 'instructor-archive'];

function useArchive() {
  return useQuery<ArchiveResponse>({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const response = await fetch('/api/reports/instructor-archive');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
  });
}

// Same bifurcation labeling as the Instructors tab's own BifurcationCell
// (instructors.tsx) -- classification is the reliable source there too
// (dept_bucket gets nulled for Mentor/Ops rows), kept in sync deliberately.
function bifurcationLabel(classification: string | null): string {
  if (classification === 'mentor') return 'Mentor';
  if (classification === 'excluded_ops_managers') return 'Delivery Support';
  return 'Instructor';
}

function PayrollBadge({ isPayroll }: { isPayroll: boolean }) {
  return isPayroll
    ? <span className="inline-flex rounded-full bg-[#e6e9fb] px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] text-[#4a4fb0]">Payroll</span>
    : <span className="inline-flex rounded-full bg-secondary px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] text-muted-foreground">Nxtwave</span>;
}

// Pending approval (2026-11-19): Darwin exit raised but still Pending With Approver -- not counted as an exit until it is Approved.
const statusLabel = (status: ArchiveRow['status']) => (status === 'Pending' ? 'Pending approval' : status);

function StatusBadge({ status }: { status: ArchiveRow['status'] }) {
  const toneClass = status === 'Active' ? 'bg-[#e5f3ed] text-[#256e65]' : status === 'SNP' ? 'bg-[#fff4dc] text-[#9a6b0c]' : status === 'Pending' ? 'bg-[#e7f1fb] text-[#2f5f8f]' : 'bg-[#fdeeea] text-[#b45436]';
  return <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.06em] ${toneClass}`}>{statusLabel(status)}</span>;
}

// Merged payroll-converted instructors (2026-12-07): the old NxtWave value under today's one, only where they differ.
function Was({ row, k }: { row: ArchiveRow; k: string }) {
  const old = row.previous_values?.[k];
  return old ? <span className="block text-[10px] text-muted-foreground opacity-75" title="Value on the old NxtWave record, before the move to university payroll">was {old} (NxtWave)</span> : null;
}
// CSV: "today / was old (NxtWave)" in one cell when they differ.
function both(row: ArchiveRow, k: string): string {
  const now = String((row as unknown as Record<string, unknown>)[k] ?? '');
  const old = row.previous_values?.[k];
  return old ? `${now} / was ${old} (NxtWave)` : now;
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function InstructorArchivePage() {
  const queryClient = useQueryClient();
  const query = useArchive();
  const data = query.data;
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'snp' | 'pending' | 'exited'>('all');
  // Payroll converted section (2026-12-11, per request): payroll-converted instructors on their own, with the NEW (university, UNI...)
  // employee ID in Employee ID and the OLD NxtWave employee ID in its own column.
  const [section, setSection] = useState<'all' | 'payroll'>('all');
  const payrollView = section === 'payroll';

  const refresh = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const filteredRows = useMemo(() => {
    if (!data) return [];
    let rows = data.people;
    if (payrollView) rows = rows.filter((row) => row.is_payroll);
    if (statusFilter === 'active') rows = rows.filter((row) => row.status === 'Active');
    if (statusFilter === 'snp') rows = rows.filter((row) => row.status === 'SNP');
    if (statusFilter === 'pending') rows = rows.filter((row) => row.status === 'Pending');
    if (statusFilter === 'exited') rows = rows.filter((row) => row.status === 'Exited');
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => row.full_name.toLowerCase().includes(q) || (row.employee_id ?? '').toLowerCase().includes(q) || (row.previous_employee_id ?? '').toLowerCase().includes(q));
  }, [data, search, statusFilter, payrollView]);
  const pager = usePagedRows(filteredRows, 50);

  // Downloads EVERYTHING the current search + status filter matches (all
  // pages, not just the one on screen), same columns as the table.
  const handleDownload = () => {
    const headers = ['Name', 'Employee ID', 'Previous NxtWave employee ID', 'Gender', 'Designation', 'Bifurcation', 'Subject', 'Department', 'Campus', 'Deployed / Training', 'Capability Manager', 'Manager (Darwin)', 'Date of joining', 'University joining date', 'Payroll', 'Status', 'Date of Exit', 'Exit Status (Darwin)'];
    const rows = filteredRows.map((row) => [
      both(row, 'full_name'), row.employee_id ?? '', row.previous_employee_id ?? '', both(row, 'gender'), both(row, 'designation'), bifurcationLabel(row.classification), both(row, 'dept_area'), both(row, 'department'),
      row.institutes.join(', '), row.deployed_or_training ?? '', row.capability_manager ?? '', both(row, 'darwin_manager'), row.date_of_joining ?? '', row.university_joining_date ?? '', row.is_payroll ? 'Payroll' : 'Nxtwave',
      statusLabel(row.status), row.date_of_exit ?? '', row.exit_status ?? '',
    ]);
    const suffix = statusFilter === 'all' ? '' : `-${statusFilter}`;
    downloadCsv(`instructor-archive${suffix}.csv`, toCsv(headers, rows));
  };

  const filterButtons: { key: typeof statusFilter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'active', label: 'Active' },
    { key: 'snp', label: 'SNP' },
    { key: 'pending', label: 'Pending approval' },
    { key: 'exited', label: 'Exited' },
  ];

  return <div className="mx-auto max-w-[1500px]">
    <PageIntro
      eyebrow="instructor_archive — additive-only, grows with every Darwin/TeachOS sync"
      title="Instructor Archive"
      description="The permanent record of everyone who's ever been part of the Instructor Department. Nobody is ever removed from this list -- someone who exits keeps their row here, with their Date of Exit filled in."
      action={<button type="button" data-testid="button-refresh-archive" onClick={refresh} className="inline-flex items-center gap-2 self-start rounded-lg border border-border bg-card px-3.5 py-2.5 text-[12px] font-bold text-foreground transition-colors hover:bg-secondary lg:self-auto"><RefreshCw size={14} /> Refresh</button>}
    />

    {query.isLoading && <SkeletonBlock className="h-[520px]" />}
    {query.isError && <QueryError message="Instructor Archive is unavailable right now." />}

    {data && <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="grid max-w-4xl grid-cols-1 gap-3 sm:grid-cols-5">
        <TopStat
          label="Total ever recorded"
          value={formatKpi(data.total)}
          meta="Instructors + Mentors + Ops, all-time"
          icon={<Archive size={16} />}
          tone="navy"
        />
        <TopStat
          label="Currently active"
          value={formatKpi(data.active_count)}
          meta="No exit on file right now"
          icon={<Archive size={16} />}
          tone="teal"
        />
        <TopStat
          label="Serving notice (SNP)"
          value={formatKpi(data.snp_count)}
          meta="Marked Serving Notice Period"
          icon={<Archive size={16} />}
          tone="amber"
        />
        <TopStat
          label="Pending approval"
          value={formatKpi(data.pending_count ?? 0)}
          meta="Exit raised in Darwin, not approved yet"
          icon={<Archive size={16} />}
          tone="amber"
        />
        <TopStat
          label="Exited"
          value={formatKpi(data.exited_count)}
          meta="Kept on record, with a date of exit"
          icon={<Archive size={16} />}
          tone="amber"
        />
      </div>
      {data.total > 0 && <div className="flex flex-col items-end gap-2">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <TableSearchInput value={search} onChange={setSearch} testId="input-search-archive" />
          <DownloadCsvButton onClick={handleDownload} disabled={filteredRows.length === 0} label={`Download CSV (${filteredRows.length})`} testId="button-download-archive-csv" />
        </div>
        <div className="flex gap-1.5">
          {filterButtons.map((btn) => <button
            key={btn.key}
            type="button"
            data-testid={`button-filter-${btn.key}`}
            onClick={() => setStatusFilter(btn.key)}
            className={`rounded-full px-3 py-1 text-[11px] font-bold transition-colors ${statusFilter === btn.key ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:bg-secondary/70'}`}
          >{btn.label}</button>)}
        </div>
      </div>}
    </div>}

    {data && data.total > 0 && <div data-testid="archive-sections" className="mb-4 flex flex-wrap items-center gap-2">
      {([['all', 'All instructors', data.people.length], ['payroll', 'Payroll converted', data.people.filter((p) => p.is_payroll).length]] as const).map(([key, label, n]) =>
        <button key={key} type="button" data-testid={`button-archive-section-${key}`} onClick={() => setSection(key)}
          className={`rounded-lg px-3.5 py-2 text-[12px] font-bold transition-colors ${section === key ? 'bg-foreground text-background shadow-sm' : 'border border-border bg-card text-muted-foreground hover:text-foreground'}`}>
          {label} <span className="ml-1 tabular-nums opacity-70">{formatKpi(n)}</span>
        </button>)}
      {payrollView && <span className="text-[11px] text-muted-foreground">Employee ID = current (university) ID; NxtWave employee ID = their ID before the move to university payroll.</span>}
    </div>}

    {data && data.total === 0 && <EmptyState title="No archive data yet" description="This fills in automatically the next time Darwin/TeachOS data syncs." />}

    {data && data.total > 0 && filteredRows.length === 0 && <EmptyState title="No one matches this search" description="Try a broader search, clear the search box, or change the status filter." />}

    {data && data.total > 0 && filteredRows.length > 0 && (
      <div className="rounded-lg border border-border">
        <div className="overflow-x-auto">
          <table className="w-max min-w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-[#f4f7f9]">
                <th className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-[#f4f7f9] px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Name</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Employee ID</th>
                {payrollView && <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">NxtWave employee ID</th>}
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Gender</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Designation</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Bifurcation</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Subject</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Department</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Campus</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Deployed / Training</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Capability Manager</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Manager (Darwin)</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Date of joining</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Payroll</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Status</th>
                <th className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Date of Exit</th>
                <th className="whitespace-nowrap px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Exit Status (Darwin)</th>
              </tr>
            </thead>
            <tbody>
              {pager.pageRows.map((row) => <tr key={row.id} className="border-b border-border/70 last:border-0 hover:bg-[#f8fafb]">
                <td className="sticky left-0 z-10 whitespace-nowrap border-r border-border bg-card px-4 py-3 text-[12px] font-semibold text-foreground">{row.full_name}<Was row={row} k="full_name" /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[11px] text-muted-foreground">{row.employee_id || '—'}{!payrollView && row.previous_employee_id && <span className="block text-[10px] opacity-75" title="NxtWave employee ID before the move to university payroll">was {row.previous_employee_id} (NxtWave)</span>}</td>
                {payrollView && <td className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[11px] text-muted-foreground" title={row.previous_employee_id ? 'NxtWave employee ID before the move to university payroll' : 'No university ID merged yet'}>{row.previous_employee_id || '—'}</td>}
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground" data-testid={`cell-archive-gender-${row.id}`}>{row.gender || '—'}<Was row={row} k="gender" /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.designation || '—'}<Was row={row} k="designation" /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{bifurcationLabel(row.classification)}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.dept_area || '—'}<Was row={row} k="dept_area" /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.department || '—'}<Was row={row} k="department" /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.institutes.length > 0 ? row.institutes.join(', ') : '—'}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px]" title={row.deployed_or_training_source === 'sessions' ? 'No campus on record -- decided by whether they ever had a session scheduled' : 'Decided by campus: Training Institute = Training, any other campus = Deployed'}>
                  {row.deployed_or_training ? <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${row.deployed_or_training === 'Deployed' ? 'bg-[#e6f2f0] text-[#256e65]' : 'bg-[#fbf1dc] text-[#8a6212]'}`}>{row.deployed_or_training}</span> : '—'}
                </td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.capability_manager || '—'}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 text-[12px] text-muted-foreground">{row.darwin_manager || '—'}<Was row={row} k="darwin_manager" /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[11px] text-muted-foreground">{formatDate(row.date_of_joining)}{row.university_joining_date && <span className="block text-[10px] opacity-75" title="Date of joining the university payroll (new Darwin record)">University: {formatDate(row.university_joining_date)}</span>}</td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3"><PayrollBadge isPayroll={row.is_payroll} /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3"><StatusBadge status={row.status} /></td>
                <td className="whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[11px] text-muted-foreground">{formatDate(row.date_of_exit)}</td>
                <td className="whitespace-nowrap px-4 py-3 text-[12px] text-muted-foreground">{row.exit_status || '—'}</td>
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
