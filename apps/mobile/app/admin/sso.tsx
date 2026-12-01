import React from 'react';
import { ScrollView } from 'react-native';
import { SSO_ENFORCEMENT_LABELS } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Empty, ErrorText, ListRow, Loading, Notice, SectionTitle, Tag } from '../../src/components/ui';
import { ManageOnWeb, useLoad } from '../../src/polish/bits';
import { readable } from '../../src/layout/adaptive';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null);

/** polish: Admin → Single sign-on, read-only on the phone (set up and change it on the web). */
function SsoStatus() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { data: s, error } = useLoad(() => api.ssoAdmin(ws.id), [ws.id]);
  if (!s && !error) return <Loading />;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingBottom: 40 }, readable()]}>
      <Notice icon="monitor">Connecting an identity provider, verifying domains and changing enforcement is done on the web. Here you can check how it’s set up.</Notice>
      {error ? <ErrorText>{error}</ErrorText> : null}
      {s ? (
        <>
          <SectionTitle>Enforcement</SectionTitle>
          <ListRow icon="shield" title={SSO_ENFORCEMENT_LABELS[s.settings.enforcement].title} subtitle={SSO_ENFORCEMENT_LABELS[s.settings.enforcement].description} numberOfLines={3} />
          <ListRow icon="user-plus" title={s.settings.jitProvisioning ? 'New people join on first sign-in' : 'Only existing members can sign in'} subtitle="Just-in-time provisioning" />
          <ListRow icon="smartphone" title={s.settings.trustIdpMfa ? 'Identity provider’s MFA counts as two-factor' : 'Broken two-factor still applies'} />

          <SectionTitle>Connections</SectionTitle>
          {s.connections.length === 0 ? <Empty icon="link" title="No identity provider yet" body="Add one on the web to let people sign in with SSO." /> : null}
          {s.connections.map((c) => (
            <ListRow
              key={c.id}
              icon={c.protocol === 'saml' ? 'key' : 'globe'}
              title={c.name}
              subtitle={[c.protocol.toUpperCase(), c.domains.join(', ') || 'No domains', c.lastError ? `Error: ${c.lastError.message}` : c.lastLoginAt ? `Last sign-in ${when(c.lastLoginAt)}` : null]
                .filter(Boolean)
                .join(' · ')}
              numberOfLines={3}
              right={<Tag label={c.enabled ? 'On' : 'Off'} tone={c.enabled ? 'accent' : 'muted'} />}
            />
          ))}

          <SectionTitle>Domains</SectionTitle>
          {s.domains.length === 0 ? <ListRow icon="at-sign" title="No domains" subtitle="Verify a domain by DNS on the web." /> : null}
          {s.domains.map((d) => (
            <ListRow
              key={d.id}
              icon="at-sign"
              title={d.domain}
              subtitle={d.verifiedAt ? `Verified ${when(d.verifiedAt)}` : d.lastCheckError ?? 'Waiting for the DNS record'}
              right={<Tag label={d.verifiedAt ? 'Verified' : 'Pending'} tone={d.verifiedAt ? 'accent' : 'muted'} />}
            />
          ))}

          <SectionTitle>Provisioning (SCIM)</SectionTitle>
          <ListRow
            icon="refresh-cw"
            title={s.scim.tokens.length ? `${s.scim.tokens.length} active token${s.scim.tokens.length === 1 ? '' : 's'}` : 'Not set up'}
            subtitle={
              s.scim.lastError
                ? `Last error: ${s.scim.lastError.message}`
                : s.scim.lastRequestAt
                  ? `${s.scim.provisionedUsers} people · ${s.scim.provisionedGroups} groups · last sync ${when(s.scim.lastRequestAt)}`
                  : `${s.scim.provisionedUsers} people provisioned`
            }
          />
        </>
      ) : null}
      <ManageOnWeb path={`/w/${ws.id}/admin/security`} title="Manage single sign-on on the web" />
    </ScrollView>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <SsoStatus />
    </AdminOnly>
  );
}
