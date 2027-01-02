import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GraduationCap, LogOut, MapPin, UsersRound } from 'lucide-react';
import { PageIntro, EmptyState, QueryError, SkeletonBlock, TopStat, TablePager, TableSearchInput, DownloadCsvButton, usePagedRows, formatKpi } from '@/components/ui-pieces';
import { downloadCsv, toCsv } from '@/lib/csv';
import { contributionRegionForInstitutes } from '@/lib/campusRegions';

// Employee master (2027-01-02, per request): the General access's Instructors tab. One row per person in Darwin or TeachOS with the agreed report
// columns. Salary, Qualification, Domain and District have no data yet and are kept as empty columns, to be filled later.
type Row = {
  id: number; employee_id: string | null; instructor_name: string; work_location: string | null; department: string | null;
  capability_manager: string | null; cm_id: string | null; cm_email_id: string | null; contribution: string; campuses: string[];
  reporting_manager: string | null; payroll: string; total_ctc: null; basic: null; hra: null; agp: null; da: null; pf: null; misc: null;
  role: string | null; mobile_no: string | null; email_id: string | null; doj: string | null; qualification: null; domain: null;
  gender: string | null; exit_date: string | null; employee_state: string | null; district: null; city: string | null;
  university_deployment: string | null; training: string | null; exits: string | null; total_headcount: number; product: string;
};
type RowWithRegion = Row & { contribution_region: string };

const COLUMNS: { key: keyof RowWithRegion; label: string }[] = [
  { key: 'employee_id', label: 'Employee ID' }, { key: 'instructor_name', label: 'Instructor Name' }, { key: 'work_location', label: 'Work Location' },
  { key: 'department', label: 'Department' }, { key: 'capability_manager', label: 'Capability Mngr' }, { key: 'contribution', label: 'Contribution' },
  { key: 'contribution_region', label: 'Contribution Region' }, { key: 'reporting_manager', label: 'Reporting Manager' }, { key: 'payroll', label: 'Payroll' },
  { key: 'total_ctc', label: 'TOTAL CTC' }, { key: 'basic', label: 'Basic' }, { key: 'hra', label: 'HRA' }, { key: 'agp', label: 'AGP' },
  { key: 'da', label: 'DA' }, { key: 'pf', label: 'PF' }, { key: 'misc', label: 'Misc' }, { key: 'role', label: 'Role' },
  { key: 'mobile_no', label: 'Mobile No' }, { key: 'email_id', label: 'Email id' }, { key: 'doj', label: 'DOJ' },
  { key: 'qualification', label: 'Qualification' }, { key: 'domain', label: 'Domain' }, { key: 'gender', label: 'Gender' },
  { key: 'cm_id', label: 'CM id' }, { key: 'exit_date', label: 'Exit Date' }, { key: 'employee_state', label: 'Employee State' },
  { key: 'district', label: 'District' }, { key: 'city', label: 'City' }, { key: 'cm_email_id', label: 'CM email id' },
  { key: 'university_deployment', label: 'University Deployment' }, { key: 'training', label: 'Training' }, { key: 'exits', label: 'Exits' },
  { key: 'total_headcount', label: 'Total Headcount' },
];

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  return String(v);
}

export default function EmployeeMasterPage() {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'exited' | 'training'>('active');
  const query = useQuery({
    queryKey: ['employee-master'],
    queryFn: async () => {
      const response = await fetch('/api/reports/employee-master');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as { rows: Row[]; total: number };
    },
  });
  const rows: RowWithRegion[] = useMemo(() => (query.data?.rows ?? []).map((r) => ({ ...r, contribution_region: contributionRegionForInstitutes(r.campuses) })), [query.data]);
  const counts = useMemo(() => ({
    active: rows.filter((r) => !r.exit_date).length,
    exited: rows.filter((r) => r.exit_date).length,
    training: rows.filter((r) => !r.exit_date && r.training).length,
    deployed: rows.filter((r) => !r.exit_date && r.university_deployment).length,
  }), [rows]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter === 'active' && r.exit_date) return false;
      if (filter === 'exited' && !r.exit_date) return false;
      if (filter === 'training' && (r.exit_date || !r.training)) return false;
      if (!q) return true;
      return [r.instructor_name, r.employee_id, r.email_id, r.capability_manager, r.department, r.university_deployment].some((v) => (v ?? '').toLowerCase().includes(q));
    });
  }, [rows, search, filter]);
  const pager = usePagedRows(filtered, 50);

  const handleDownload = () => {
    downloadCsv(`employee_master_${new Date().toISOString().slice(0, 10)}.csv`, toCsv(COLUMNS.map((c) => c.label), filtered.map((r) => COLUMNS.map((c) => show(r[c.key])))));
  };

  return <div className="mx-auto max-w-[1500px]">
    <PageIntro title="Instructors" description="Everyone in the Instructor Department, with the employee-master columns. Salary, Qualification, Domain and District have no data yet." />

    {query.isLoading && <SkeletonBlock className="h-64" />}
    {query.isError && <QueryError message="Employee data is unavailable right now." />}

    {query.data && <>
      <section className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TopStat label="Total headcount" value={formatKpi(counts.active)} meta="Active — in Darwin or TeachOS" icon={<UsersRound size={16} />} tone="navy" />
        <TopStat label="University deployment" value={formatKpi(counts.deployed)} meta="Active, on a campus" icon={<MapPin size={16} />} tone="green" />
        <TopStat label="Training" value={formatKpi(counts.training)} meta="Active, still in training" icon={<GraduationCap size={16} />} tone="amber" />
        <TopStat label="Exits" value={formatKpi(counts.exited)} meta="With an exit date" icon={<LogOut size={16} />} tone="saffron" />
      </section>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {([['active', 'Active', counts.active], ['training', 'Training', counts.training], ['exited', 'Exits', counts.exited], ['all', 'All', rows.length]] as const).map(([key, label, n]) =>
          <button key={key} type="button" data-testid={`button-employee-master-${key}`} onClick={() => setFilter(key)}
            className={`rounded-lg px-3.5 py-2 text-[12px] font-bold transition-colors ${filter === key ? 'bg-foreground text-background shadow-sm' : 'border border-border bg-card text-muted-foreground hover:text-foreground'}`}>
            {label} <span className="ml-1 tabular-nums opacity-70">{formatKpi(n)}</span>
          </button>)}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <TableSearchInput value={search} onChange={setSearch} placeholder="Search name, ID, email, CM, campus..." testId="input-search-employee-master" />
          <DownloadCsvButton onClick={handleDownload} disabled={filtered.length === 0} label={`Download CSV (${filtered.length})`} testId="button-download-employee-master" />
        </div>
      </div>

      {filtered.length === 0 ? <EmptyState title="No one matches" description="Try a broader search or another filter." /> :
        <div className="rounded-lg border border-border">
          <div className="overflow-x-auto">
            <table className="w-max min-w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-border bg-[#f4f7f9]">
                  {COLUMNS.map((c, i) => <th key={c.key} className={`whitespace-nowrap border-r border-border px-4 py-3 font-mono-ui text-[10px] uppercase tracking-[0.12em] text-muted-foreground ${i === 1 ? 'sticky left-0 z-10 bg-[#f4f7f9]' : ''}`}>{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((r) => <tr key={r.id} className="border-b border-border/70 last:border-0 hover:bg-[#f8fafb]">
                  {COLUMNS.map((c, i) => <td key={c.key} className={`whitespace-nowrap border-r border-border px-4 py-3 text-[12px] ${i === 1 ? 'sticky left-0 z-10 bg-card font-semibold text-foreground' : 'text-muted-foreground'}`}>{show(r[c.key]) || '—'}</td>)}
                </tr>)}
              </tbody>
            </table>
          </div>
          <TablePager page={pager.page} pageCount={pager.pageCount} pageSize={pager.pageSize} start={pager.start} end={pager.end} total={pager.total} onPageChange={pager.setPage} onPageSizeChange={pager.setPageSize} />
        </div>}
    </>}
  </div>;
}
