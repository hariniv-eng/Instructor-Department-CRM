import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Database } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { getGetCurrentUserQueryKey } from '@workspace/api-client-react';

// First sign-in with the shared initial password (2026-12-22): the account was created from the ADMIN_EMAILS secret, so the person sets
// their own password here before anything else opens. Uses the existing POST /api/auth/password.
export default function ChangePasswordPage() {
  const queryClient = useQueryClient();
  const { logout } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (next.length < 8) return setError('The new password must be at least 8 characters.');
    if (next !== confirm) return setError('The two new passwords do not match.');
    setSaving(true);
    try {
      const response = await fetch('/api/auth/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current_password: current, new_password: next }) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setError(body.error ?? 'Could not change the password. Try again.');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: getGetCurrentUserQueryKey() });
    } finally {
      setSaving(false);
    }
  };

  const input = 'h-11 w-full rounded-lg border border-input bg-background px-3 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-ring/25';
  return <div className="grid min-h-[100dvh] place-items-center bg-background px-4">
    <div className="w-full max-w-[380px]">
      <div className="mb-8 flex flex-col items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm"><Database size={21} strokeWidth={2.4} /></span>
        <p className="text-[15px] font-extrabold tracking-[-0.02em]">Faculty Command Center</p>
      </div>
      <Card>
        <CardContent className="p-6">
          <form onSubmit={submit} className="space-y-4" data-testid="form-change-password">
            <div>
              <h1 className="text-[15px] font-bold">Set your own password</h1>
              <p className="mt-1 text-[12px] text-muted-foreground">You signed in with the initial password. Choose your own to continue.</p>
            </div>
            <label className="block"><span className="mb-1.5 block text-[11px] font-bold">Initial password</span>
              <input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} data-testid="input-current-password" /></label>
            <label className="block"><span className="mb-1.5 block text-[11px] font-bold">New password (8+ characters)</span>
              <input type="password" required autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={input} data-testid="input-new-password" /></label>
            <label className="block"><span className="mb-1.5 block text-[11px] font-bold">New password again</span>
              <input type="password" required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={input} data-testid="input-confirm-password" /></label>
            {error && <p className="text-[12px] font-semibold text-destructive" data-testid="text-password-error">{error}</p>}
            <Button type="submit" className="h-11 w-full" disabled={saving} data-testid="button-save-password">{saving ? 'Saving…' : 'Save password'}</Button>
            <button type="button" onClick={logout} className="w-full text-center text-[11px] text-muted-foreground hover:text-foreground">Sign out</button>
          </form>
        </CardContent>
      </Card>
    </div>
  </div>;
}
