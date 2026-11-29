import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Switch } from '../ui/primitives';
import { Text } from '../ui/Text';
import { SIGN_IN_METHOD_LABELS, SIGN_IN_METHODS, type SignInMethod, type WorkspaceSecurityOverview, type WorkspaceSettings } from '@huddle/shared';
import { api } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { SectionTitle } from './ui';
import { useProviders } from './AuthBits';
import { OwnerOnlyLabel } from './HardenBits';

type AuthPolicy = Pick<WorkspaceSettings, 'allowedSignInMethods' | 'require2fa' | 'requireVerifiedEmail'>;

/** Admin → Policies → Security: sign-in methods, required 2FA, confirmed email to join. */
export function SecurityPolicySection({ value, onChange, readOnly = false }: { value: AuthPolicy; onChange: (p: Partial<AuthPolicy>) => void; /** harden: owner-only */ readOnly?: boolean }) {
  const t = useTheme();
  const { state } = useStore();
  const providers = useProviders();
  const [overview, setOverview] = useState<WorkspaceSecurityOverview | null>(null);
  const [my2fa, setMy2fa] = useState<boolean | null>(null);
  const wid = state.workspace?.id;
  useEffect(() => {
    if (!wid) return;
    api.workspaceSecurity(wid).then((r) => setOverview(r.overview)).catch(() => {});
    api.accountSecurity().then((r) => setMy2fa(r.security.twoFactorEnabled)).catch(() => {});
  }, [wid]);

  const toggle = (m: SignInMethod, on: boolean) => {
    const next = on ? [...new Set([...value.allowedSignInMethods, m])] : value.allowedSignInMethods.filter((x) => x !== m);
    if (next.length) onChange({ allowedSignInMethods: SIGN_IN_METHODS.filter((x) => next.includes(x)) });
  };

  function Item({ title, help, on, disabled, onValue }: { title: string; help: string; on: boolean; disabled?: boolean; onValue: (v: boolean) => void }) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{title}</Text>
          <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 2 }}>{help}</Text>
          {readOnly ? <OwnerOnlyLabel /> : null}
        </View>
        <Switch value={on} disabled={disabled || readOnly} onValueChange={onValue} />
      </View>
    );
  }

  const only = value.allowedSignInMethods.length === 1;
  // signin: methods the server doesn't offer (platform policy or not configured) can't be newly allowed.
  const offered = (m: SignInMethod) =>
    !providers ? true : m === 'password' ? providers.password : m === 'email_link' ? !!providers.emailLink : m === 'google' ? providers.google : m === 'sso' ? providers.sso !== false : !!(providers.apple || providers.appleNative);
  return (
    <>
      <SectionTitle>Security</SectionTitle>
      {SIGN_IN_METHODS.map((m) => (
        <Item
          key={m}
          title={`Allow sign-in with ${SIGN_IN_METHOD_LABELS[m]}`}
          help={
            !offered(m) ? 'Not available on this server right now.' : 'People signed in another way are asked to sign in again.'
          }
          on={value.allowedSignInMethods.includes(m)}
          disabled={(only && value.allowedSignInMethods.includes(m)) || (!offered(m) && !value.allowedSignInMethods.includes(m))}
          onValue={(v) => toggle(m, v)}
        />
      ))}
      <Item
        title="Require two-factor authentication"
        help={`Members set it up before using the workspace.${overview ? ` ${overview.twoFactorEnabled} of ${overview.members} have it on.` : ''}${my2fa === false && !value.require2fa ? ' Turn it on for your own account first.' : ''}`}
        on={value.require2fa}
        disabled={my2fa === false && !value.require2fa}
        onValue={(require2fa) => onChange({ require2fa })}
      />
      <Item
        title="Require a confirmed email to join"
        help="New people must click the link we email them before they can join."
        on={value.requireVerifiedEmail}
        onValue={(requireVerifiedEmail) => onChange({ requireVerifiedEmail })}
      />
    </>
  );
}
