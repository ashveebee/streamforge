import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowRight, Check, CircleAlert, LoaderCircle, Lock, User, UserRound } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import type { User as AppUser } from '@/lib/types';
import { LogoMark } from '@/components/layout/Logo';
import { LanguagePicker } from '@/components/ui/LanguagePicker';
import { Loader } from '@/components/ui/Loader';
import { useT } from '@/i18n';

type Info = { valid: false } | { valid: true; kind: 'invite' | 'reset'; note?: string; username?: string; name?: string; expiresAt: string };

const inputCls =
  'h-12 w-full rounded-xl border border-line-strong bg-white/[0.03] pr-3 pl-10 text-sm text-ink placeholder:text-ink-4 outline-none transition focus:border-brand/60 focus:ring-4 focus:ring-brand/10';

function Field({ icon: Icon, label, hint, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { icon: typeof User; label: string; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-3">{label}</span>
      <span className="relative block">
        <Icon className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-4" />
        <input className={inputCls} {...props} />
      </span>
      {hint && <span className="mt-1 block text-[11px] text-ink-4">{hint}</span>}
    </label>
  );
}

/** An invite link (create a StreamForge account) or a password reset link. */
export default function InvitePage() {
  const t = useT();
  const { token = '' } = useParams();
  const { signedIn } = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState<Info>();
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [resetDone, setResetDone] = useState(false);

  useEffect(() => {
    api<Info>(`/auth/invite/${encodeURIComponent(token)}`).then(setInfo, () => setInfo({ valid: false }));
  }, [token]);
  useEffect(() => {
    if (info?.valid && info.kind === 'invite' && info.note) setName(info.note);
  }, [info]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError(t('acct.invite.mismatch'));
    setBusy(true);
    setError(undefined);
    try {
      if (info?.valid && info.kind === 'reset') {
        await api(`/auth/invite/${encodeURIComponent(token)}`, { method: 'POST', body: { password } });
        setResetDone(true);
      } else {
        const r = await api<{ user: AppUser }>(`/auth/invite/${encodeURIComponent(token)}`, { method: 'POST', body: { username, name, password } });
        signedIn(r.user);
        navigate('/', { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const reset = info?.valid && info.kind === 'reset';
  return (
    <div className="relative grid min-h-dvh place-items-center px-4 pt-[calc(2.5rem+env(safe-area-inset-top))] pb-[calc(2.5rem+env(safe-area-inset-bottom))]">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_50%_0%,rgb(139_92_246/0.18),transparent)]" />
      <div className="w-full max-w-[420px]">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark size={56} />
          <h1 className="mt-6 text-[26px] font-semibold tracking-tight">{reset ? t('acct.invite.resetTitle') : t('acct.invite.title')}</h1>
          {info?.valid && (
            <p className="mt-1.5 text-sm text-ink-3">{reset ? t('acct.invite.resetIntro', { name: info.name ?? '', username: info.username ?? '' }) : t('acct.invite.intro')}</p>
          )}
        </div>
        {!info ? (
          <Loader className="min-h-40" />
        ) : !info.valid ? (
          <div className="glass rounded-3xl p-6 text-center sm:p-7">
            <CircleAlert className="mx-auto size-6 text-warn" />
            <p className="mt-3 text-sm font-medium">{t('acct.invite.invalid')}</p>
            <p className="mt-1 text-xs text-ink-3">{t('acct.invite.invalidHint')}</p>
            <Link to="/login" className="mt-4 inline-block text-xs text-brand hover:underline">{t('acct.invite.toSignIn')}</Link>
          </div>
        ) : resetDone ? (
          <div className="glass rounded-3xl p-6 text-center sm:p-7">
            <Check className="mx-auto size-6 text-ok" />
            <p className="mt-3 text-sm">{t('acct.invite.resetDone')}</p>
            <Link to="/login" className="mt-4 inline-flex items-center gap-1 text-sm text-brand hover:underline">
              {t('acct.invite.toSignIn')} <ArrowRight className="size-4" />
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="glass space-y-4 rounded-3xl p-6 shadow-[0_40px_80px_-30px_rgb(0_0_0/0.8)] sm:p-7">
            {!reset && (
              <>
                <Field icon={UserRound} label={t('acct.invite.name')} placeholder={t('acct.invite.namePlaceholder')} autoComplete="name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
                <Field
                  icon={User}
                  label={t('acct.invite.username')}
                  hint={t('acct.invite.usernameHint')}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  maxLength={32}
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase())}
                />
              </>
            )}
            <Field icon={Lock} label={t('acct.invite.password')} hint={t('acct.invite.passwordHint')} type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
            <Field icon={Lock} label={t('acct.invite.confirm')} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            {error && <p role="alert" className="rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</p>}
            <button
              type="submit"
              disabled={busy || password.length < 10 || (!reset && !username)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-500 via-fuchsia-500 to-cyan-400 text-sm font-semibold text-white shadow-[0_12px_32px_-12px_rgb(168_85_247/0.8)] transition hover:brightness-110 disabled:opacity-50"
            >
              {busy ? <LoaderCircle className="size-4 animate-spin" /> : <>{reset ? t('acct.invite.resetSave') : t('acct.invite.create')} <ArrowRight className="size-4" /></>}
            </button>
            <p className="text-center text-[11px] text-ink-4">{t('acct.invite.expires', { when: new Date(info.expiresAt).toLocaleString() })}</p>
          </form>
        )}
        <div className="mt-6 flex justify-center">
          <LanguagePicker compact />
        </div>
      </div>
    </div>
  );
}
