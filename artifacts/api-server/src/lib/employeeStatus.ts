// Effective Employee Status (2026-12-30, per request: "whenever an exit is raised it must show in CM actions first -- not go straight to
// payroll converted"). The Capability Manager's Employee Status (exit_verification) counts for the CURRENT Darwin exit only when it was set
// on or after the day that exit was raised (exit_flag_date). A status left over from before -- e.g. an old "Payroll Converted" mark, which
// FCC found on ~500 active NxtWave instructors -- is ignored while an exit is open, so the exit lands in CM actions for review. With no open
// exit the status is used as it is. Manual entries are never changed: this only decides whether one applies.
type Row = { exitFlag?: boolean | null; exitFlagDate?: string | null; exitVerification?: string | null; exitVerificationAt?: Date | string | null };
const istDay = (d: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
export function effectiveMark(r: Row): string | null {
  if (!r.exitVerification) return null;
  if (!r.exitFlag || !r.exitFlagDate) return r.exitVerification;
  if (!r.exitVerificationAt) return null; // set before change times were kept (2026-12-30) -> not a review of this exit
  return istDay(r.exitVerificationAt) >= r.exitFlagDate ? r.exitVerification : null;
}
