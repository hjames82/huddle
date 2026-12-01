import { useEffect, useState, type ReactNode } from 'react';
import { SIGN_IN_METHOD_LABELS, SIGN_IN_METHODS, type Member, type SignInMethod, type WorkspaceSecurityOverview, type WorkspaceSettings } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Toggle } from '../../components/Toggle';
import { useProviders } from '../AuthExtras';
import { useAccountSecurity } from '../../components/Security';
import { useConfirm } from '../../components/ui/Confirm';
import { OwnerLock, OwnerOnlyTag } from './HardenAdmin';

type AuthPolicy = Pick<WorkspaceSettings, 'allowedSignInMethods' | 'require2fa' | 'requireVerifiedEmail'>;

function Row({ title, hint, children, locked }: { title: string; hint?: ReactNode; children: ReactNode; locked?: boolean }) {
  // harden: these are owner-only policies; admins see them read-only.
  return (
    <div className={`setting-row${locked ? ' locked' : ''}`}>
      <div>
        <b>{title}</b> <OwnerOnlyTag />
        {hint && <div className="hint">{hint}</div>}
      </div>
      <div className="setting-control">
        <OwnerLock locked={!!locked}>{children}</OwnerLock>
      </div>
    </div>
  );
}

/** Sign-in methods, 2FA and email-confirmation policies (part of Admin → Policies → Security). */
export function SecurityPolicyRows({ value, onChange, readOnly = false }: { value: AuthPolicy; onChange: (patch: Partial<AuthPolicy>) => void; readOnly?: boolean }) {
  const { wid } = useWorkspace();
  const providers = useProviders();
  const { security } = useAccountSecurity();
  const [overview, setOverview] = useState<WorkspaceSecurityOverview | null>(null);
  useEffect(() => {
    api.workspaceSecurity(wid).then((r) => setOverview(r.overview)).catch(() => {});
  }, [wid]);

  const toggleMethod = (m: SignInMethod, on: boolean) => {
    const next = on ? [...new Set([...value.allowedSignInMethods, m])] : value.allowedSignInMethods.filter((x) => x !== m);
    if (next.length) onChange({ allowedSignInMethods: SIGN_IN_METHODS.filter((x) => next.includes(x)) });
  };
  // signin: methods the server doesn't offer (platform policy or not configured) can't be newly allowed.
  const offered = (m: SignInMethod) =>
    !providers ? true : m === 'password' ? providers.password : m === 'email_link' ? !!providers.emailLink : m === 'google' ? providers.google : m === 'sso' ? providers.sso !== false : !!(providers.apple || providers.appleNative);
  const unavailable = SIGN_IN_METHODS.filter((m) => !offered(m));
  const no2fa = security && !security.twoFactorEnabled;

  return (
    <>
      <Row
        locked={readOnly}
        title="Allowed sign-in methods"
        hint={
          <>
            People signed in any other way are asked to sign in again before they can use this workspace.
            {unavailable.length > 0 && ` Not available on this server: ${unavailable.map((m) => SIGN_IN_METHOD_LABELS[m]).join(', ')} (set up by the people who run it).`}
          </>
        }
      >
        <div className="check-group">
          {SIGN_IN_METHODS.map((m) => (
            <label key={m} className="check">
              <input
                type="checkbox"
                checked={value.allowedSignInMethods.includes(m)}
                disabled={(value.allowedSignInMethods.length === 1 && value.allowedSignInMethods.includes(m)) || (!offered(m) && !value.allowedSignInMethods.includes(m))}
                onChange={(e) => toggleMethod(m, e.target.checked)}
              />
              {SIGN_IN_METHOD_LABELS[m]}
            </label>
          ))}
        </div>
      </Row>
      <Row
        locked={readOnly}
        title="Require two-factor authentication"
        hint={
          <>
            Members without it are asked to set it up before they can use the workspace.
            {overview && ` ${overview.twoFactorEnabled} of ${overview.members} members have it on.`}
            {no2fa && !value.require2fa && ' Turn it on for your own account first (Preferences, Account & security).'}
          </>
        }
      >
        <Toggle label="Require two-factor authentication" on={value.require2fa} disabled={!!no2fa && !value.require2fa} onChange={(v) => onChange({ require2fa: v })} />
      </Row>
      <Row
        locked={readOnly}
        title="Require a confirmed email to join"
        hint={`New people must click the link we email them before they can join.${overview ? ` ${overview.emailVerified} of ${overview.members} current members have confirmed.` : ''}`}
      >
        <Toggle label="Require a confirmed email" on={value.requireVerifiedEmail} onChange={(v) => onChange({ requireVerifiedEmail: v })} />
      </Row>
    </>
  );
}

/** Admin → Members: sign someone out on every device. */
export function SignOutEverywhereButton({ member, onError }: { member: Member; onError: (msg: string) => void }) {
  const ask = useConfirm();
  const { wid } = useWorkspace();
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn sm"
      disabled={done}
      title="Signs them out of Broken on every phone and computer. They can sign in again."
      onClick={async () => {
        if (!(await ask({ title: `Sign ${member.displayName} out everywhere?`, body: 'They are signed out on all their devices and can sign in again right away.', confirmLabel: 'Sign out everywhere', danger: true }))) return;
        try {
          await api.revokeMemberSessions(wid, member.userId);
          setDone(true);
        } catch (e) {
          onError(errMsg(e));
        }
      }}
    >
      {done ? 'Signed out' : 'Sign out everywhere'}
    </button>
  );
}
