import { useEffect, useState } from 'react';
import { DELETE_ACCOUNT_CONFIRM, type AccountDeletionPreview, type AccountDeletionResult } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../state/auth';
import { Modal } from './Modal';
import { Section } from './Security';
import '../styles/deleteAccount.css';

/**
 * You → Account & security → Delete account (App Store 5.1.1(v), Google Play). Loaded on demand.
 * The server explains what has to happen first (workspaces only this person owns) and how to confirm.
 */
export function DeleteAccountSection() {
  // /account?delete=1 (linked from the website's /delete-account page) opens the dialog straight away.
  const [open, setOpen] = useState(() => window.location.pathname === '/account' && new URLSearchParams(window.location.search).get('delete') === '1');
  return (
    <Section title="Delete account">
      <div className="setting-row">
        <div>Permanently delete your Broken account and sign out everywhere. This can’t be undone.</div>
        <button className="btn sm danger-ghost" onClick={() => setOpen(true)}>
          Delete account…
        </button>
      </div>
      {open && <DeleteAccountDialog onClose={() => setOpen(false)} />}
    </Section>
  );
}

function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const { signOut } = useAuth();
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [codeSent, setCodeSent] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [wsChecked, setWsChecked] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<AccountDeletionResult | null>(null);

  useEffect(() => {
    api
      .accountDeletionPreview()
      .then((r) => setPreview(r.preview))
      .catch((e) => setLoadErr(errMsg(e)));
  }, []);

  if (done) {
    return (
      <Modal title="Your account was deleted" onClose={signOut} size="sm">
        <div className="stack">
          <p>
            {done.mode === 'anonymised'
              ? 'Your account was deleted. Some messages you wrote are under a legal hold set by a workspace, so they are kept without your name while the hold lasts.'
              : 'Your account and personal details were deleted, and you were signed out on every device.'}
          </p>
          {done.deletedWorkspaces.length > 0 && <p>Also deleted: {done.deletedWorkspaces.join(', ')}.</p>}
          <p className="muted">We sent a confirmation to your email address.</p>
          <div className="row-actions">
            <div className="grow" />
            <button className="btn primary" onClick={signOut} autoFocus>
              Done
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  const sole = preview?.soleOwnerWorkspaces ?? [];
  const allWsChosen = sole.every((w) => wsChecked.has(w.id) && !w.legalHold);
  const needs = preview?.requires;
  const ready =
    !!preview &&
    !preview.blocked &&
    allWsChosen &&
    typed.trim() === DELETE_ACCOUNT_CONFIRM &&
    (!needs?.password || !!password) &&
    (!needs?.twoFactor || !!code.trim()) &&
    (!needs?.emailCode || !!emailCode.trim());

  async function sendCode() {
    setErr(null);
    try {
      setCodeSent((await api.requestAccountDeletionCode()).email);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setErr(null);
    setBusy(true);
    try {
      const r = await api.deleteAccount({
        confirm: DELETE_ACCOUNT_CONFIRM,
        password: needs?.password ? password : undefined,
        code: needs?.twoFactor ? code : undefined,
        emailCode: needs?.emailCode ? emailCode : undefined,
        deleteWorkspaceIds: [...wsChecked],
      });
      setDone(r);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Delete your account" onClose={onClose} size="md">
      {!preview ? (
        loadErr ? <div className="error-box">{loadErr}</div> : <p className="muted">Loading…</p>
      ) : (
        <form className="form delete-account" onSubmit={submit}>
          <div className="delete-consequences">
            <b>Deleting your account ({preview.email}):</b>
            <ul>
              <li>signs you out on every device and removes your push notification tokens;</li>
              <li>deletes your profile, photo, email address, sign-in methods (password, Google, Apple, SSO), two-factor settings, API tokens and connected apps;</li>
              <li>removes you from every workspace, along with your drafts, reminders, saved items and preferences;</li>
              <li>keeps messages and files you shared with other people in their conversations, shown as from “Deleted user” (workspace retention settings still apply).</li>
            </ul>
            <p className="muted">
              Want a copy first? Use <b>Your data</b> in Preferences to export your messages and files before you continue.
            </p>
          </div>

          {preview.blocked && <div className="error-box">{preview.blocked}</div>}

          {preview.legalHold && (
            <div className="delete-note">
              A workspace you belong to has placed some of your messages under a legal hold. Your account will be deleted and your name removed, but the held
              messages are kept until the hold is released.
            </div>
          )}

          {sole.length > 0 && (
            <div className="delete-workspaces">
              <b>You’re the only owner of {sole.length === 1 ? 'this workspace' : 'these workspaces'}</b>
              <p className="hint">
                To keep {sole.length === 1 ? 'it' : 'them'} for your team, cancel and make someone else an owner in Admin → Members first. Otherwise
                {sole.length === 1 ? ' it is' : ' they are'} deleted with your account, along with all messages and files.
              </p>
              {sole.map((w) => (
                <label key={w.id} className="check-row">
                  <input
                    type="checkbox"
                    disabled={w.legalHold}
                    checked={wsChecked.has(w.id)}
                    onChange={(e) => {
                      const next = new Set(wsChecked);
                      if (e.target.checked) next.add(w.id);
                      else next.delete(w.id);
                      setWsChecked(next);
                    }}
                  />
                  <span>
                    Delete <b>{w.name}</b>
                    {w.otherMembers > 0 && ` (${w.otherMembers} other ${w.otherMembers === 1 ? 'person' : 'people'} will lose access)`}
                    {w.paidPlan && ' — its paid plan is cancelled'}
                    {w.legalHold && ' — under legal hold, so it can’t be deleted. Make someone else an owner first.'}
                  </span>
                </label>
              ))}
            </div>
          )}

          {needs?.password && (
            <label>
              Your password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
          )}
          {needs?.twoFactor && (
            <label>
              Two-factor code (or a recovery code)
              <input className="otp-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required />
            </label>
          )}
          {needs?.emailCode && (
            <div className="stack">
              <div className="setting-row">
                <div className="hint">{codeSent ? `We emailed a 6-digit code to ${codeSent}.` : 'You don’t sign in with a password, so we’ll email you a code to confirm.'}</div>
                <button type="button" className="btn sm" onClick={sendCode}>
                  {codeSent ? 'Send again' : 'Email me a code'}
                </button>
              </div>
              <label>
                Code from the email
                <input className="otp-input" value={emailCode} onChange={(e) => setEmailCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={8} />
              </label>
            </div>
          )}
          <label>
            Type <b>{DELETE_ACCOUNT_CONFIRM}</b> to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label={`Type ${DELETE_ACCOUNT_CONFIRM} to confirm`} />
          </label>
          {err && <div className="error-box">{err}</div>}
          <div className="row-actions">
            <div className="grow" />
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn danger" disabled={!ready || busy}>
              {busy ? 'Deleting…' : 'Permanently delete my account'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
