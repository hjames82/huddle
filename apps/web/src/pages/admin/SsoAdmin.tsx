import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  canManageSso,
  SSO_ENFORCEMENT_LABELS,
  SSO_ENFORCEMENTS,
  SSO_PROTOCOL_LABELS,
  ssoConnectionProblems,
  maskedSecret,
  type SsoAdminState,
  type SsoAttributeMap,
  type SsoConnection,
  type SsoConnectionInput,
  type SsoDomain,
  type SsoEnforcement,
  type SsoProtocol,
  type SsoTestResult,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch, TextArea, TextField, Select } from '../../components/ui/Field';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { CopyField, SecretOnce } from '../../components/apps/bits';
import { OwnerOnlyTag } from './HardenAdmin';

/**
 * sso: Admin → Security → Single sign-on. Verified domains (DNS TXT), SAML / OpenID Connect
 * connections (setup wizard with a test sign-in that shows what the identity provider sent),
 * the enforcement policy, just-in-time accounts, and SCIM provisioning tokens. Owners change;
 * admins can look.
 */
export function SsoAdmin() {
  const { wid, me } = useWorkspace();
  const owner = canManageSso(me.role);
  const [s, setS] = useState<SsoAdminState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ id: string | null } | null>(null);
  const [newToken, setNewToken] = useState<string | null>(null);
  const loc = useLocation();
  const nav = useNavigate();
  const testId = new URLSearchParams(loc.search).get('ssoTest');

  const reload = useCallback(() => api.ssoAdmin(wid).then(setS).catch((e) => setErr(errMsg(e))), [wid]);
  useEffect(() => {
    reload();
  }, [reload]);

  if (!s) return err ? <div className="error-box">{err}</div> : <p className="muted">Loading single sign-on…</p>;
  return (
    <div className="sso-admin" id="sso">
      <h2 className="admin-title sso-title">
        <Icon name="shield" size={20} /> Single sign-on
      </h2>
      <p className="muted">
        Let people sign in with your company’s identity provider (Okta, Microsoft Entra ID, Google Workspace or any SAML 2.0 / OpenID Connect provider), and keep the member list in sync with SCIM.
      </p>
      {err && <div className="error-box">{err}</div>}
      <DomainsCard s={s} owner={owner} onChange={reload} />
      <ConnectionsCard s={s} owner={owner} onChange={reload} onEdit={(id) => setWizard({ id })} onAdd={() => setWizard({ id: null })} />
      <PolicyCard s={s} owner={owner} onChange={setS} />
      <ScimCard s={s} owner={owner} onChange={reload} onToken={setNewToken} token={newToken} />
      {wizard && <ConnectionWizard state={s} id={wizard.id} onClose={() => (setWizard(null), reload())} onSaved={reload} />}
      {testId && <TestResultDialog id={testId} onClose={() => (nav(loc.pathname, { replace: true }), reload())} />}
    </div>
  );
}

// ---------------------------------------------------------------- helpers

function useAction(onError?: (m: string | null) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    onError?.(null);
    try {
      await fn();
    } catch (e) {
      setError(errMsg(e));
      onError?.(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run, setError };
}

/** Open the identity provider for a test (redirect URL, or a POST form for the HTTP-POST binding). */
function launch(l: { url: string } | { form: { action: string; fields: Record<string, string> } }) {
  if ('url' in l) return window.location.assign(l.url);
  const f = document.createElement('form');
  f.method = 'post';
  f.action = l.form.action;
  for (const [k, v] of Object.entries(l.form.fields)) {
    const i = document.createElement('input');
    i.type = 'hidden';
    i.name = k;
    i.value = v;
    f.appendChild(i);
  }
  document.body.appendChild(f);
  f.submit();
}

function Card({ icon, title, tag, children }: { icon: Parameters<typeof Icon>[0]['name']; title: string; tag?: ReactNode; children: ReactNode }) {
  return (
    <section className="card policy-group sso-card">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name={icon} size={18} />
        </span>
        <h3 className="grow">{title}</h3>
        {tag}
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- domains

function DomainsCard({ s, owner, onChange }: { s: SsoAdminState; owner: boolean; onChange: () => void }) {
  const { wid } = useWorkspace();
  const [domain, setDomain] = useState('');
  const a = useAction();
  const ask = useConfirm();
  const verified = s.domains.filter((d) => d.verifiedAt).length;
  return (
    <Card icon="globe" title="Verified domains" tag={verified ? <Tag tone="accent">{verified} verified</Tag> : <Tag tone="warn">None verified</Tag>}>
      <p className="muted small">
        Claim your company’s email domains. Only addresses on a verified domain can sign in with SSO or be provisioned with SCIM. Add the TXT record at your DNS host, then press Verify.
      </p>
      {s.domains.length > 0 && (
        <ul className="sso-domains">
          {s.domains.map((d) => (
            <DomainRow key={d.id} d={d} s={s} owner={owner} busy={a.busy} onVerify={() => a.run(`v:${d.id}`, async () => (await api.verifySsoDomain(wid, d.id), onChange()))} onBind={(cid) => a.run(`b:${d.id}`, async () => (await api.setSsoDomainConnection(wid, d.id, cid), onChange()))} onRemove={async () => {
              if (await ask({ title: `Remove ${d.domain}?`, body: 'People on this domain can no longer sign in with SSO or be provisioned with SCIM.', confirmLabel: 'Remove', danger: true }))
                a.run(`r:${d.id}`, async () => (await api.removeSsoDomain(wid, d.id), onChange()));
            }} />
          ))}
        </ul>
      )}
      {owner ? (
        <form
          className="sso-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (domain.trim()) a.run('add', async () => (await api.addSsoDomain(wid, domain.trim()), setDomain(''), onChange()));
          }}
        >
          <input className="input" placeholder="example.com" aria-label="Domain to claim" value={domain} onChange={(e) => setDomain(e.target.value)} />
          <Button type="submit" icon="plus" disabled={!domain.trim() || a.busy !== null}>
            Add domain
          </Button>
        </form>
      ) : (
        <OwnerOnlyTag />
      )}
      {a.error && <div className="error-box">{a.error}</div>}
    </Card>
  );
}

function DomainRow({ d, s, owner, busy, onVerify, onBind, onRemove }: { d: SsoDomain; s: SsoAdminState; owner: boolean; busy: string | null; onVerify: () => void; onBind: (cid: string | null) => void; onRemove: () => void }) {
  return (
    <li className="sso-domain">
      <div className="sso-domain-head">
        <b className="grow">{d.domain}</b>
        {d.verifiedAt ? (
          <Tag tone="accent">
            <Icon name="checkCircle" size={12} /> Verified
          </Tag>
        ) : (
          <Tag tone="warn">Waiting for DNS</Tag>
        )}
        {owner && !d.verifiedAt && (
          <Button size="sm" variant="primary" onClick={onVerify} disabled={busy !== null}>
            {busy === `v:${d.id}` ? 'Checking…' : 'Verify'}
          </Button>
        )}
        {owner && (
          <Button size="sm" variant="danger-ghost" onClick={onRemove} disabled={busy !== null} aria-label={`Remove ${d.domain}`}>
            Remove
          </Button>
        )}
      </div>
      {!d.verifiedAt && (
        <>
          <CopyField label={`TXT record for ${d.domain}`} value={d.record} />
          {d.lastCheckError && (
            <p className="hint sso-warn">
              <Icon name="warning" size={12} /> {d.lastCheckError}
              {d.lastCheckedAt && <span title={fullLabel(d.lastCheckedAt)}> · checked {relLabel(d.lastCheckedAt)}</span>}
            </p>
          )}
        </>
      )}
      {d.verifiedAt && s.connections.length > 0 && (
        <div className="sso-domain-bind">
          <span className="hint">Signs in with</span>
          <Select aria-label={`Connection for ${d.domain}`} value={d.connectionId ?? ''} disabled={!owner || busy !== null} onChange={(e) => onBind(e.target.value || null)}>
            <option value="">No connection</option>
            {s.connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({SSO_PROTOCOL_LABELS[c.protocol]})
              </option>
            ))}
          </Select>
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- connections

function ConnectionsCard({ s, owner, onChange, onEdit, onAdd }: { s: SsoAdminState; owner: boolean; onChange: () => void; onEdit: (id: string) => void; onAdd: () => void }) {
  const { wid } = useWorkspace();
  const a = useAction();
  const ask = useConfirm();
  const toast = useToast();
  return (
    <Card icon="key" title="Identity providers" tag={s.connections.some((c) => c.enabled) ? <Tag tone="accent">On</Tag> : <Tag>Off</Tag>}>
      {!s.connections.length && <p className="muted small">No identity provider yet. Add one to let people sign in with SSO.</p>}
      <ul className="sso-connections">
        {s.connections.map((c) => {
          const problems = ssoConnectionProblems(c);
          return (
            <li key={c.id} className="sso-connection">
              <div className="sso-connection-head">
                <div className="grow">
                  <b>{c.name}</b> <Tag>{SSO_PROTOCOL_LABELS[c.protocol]}</Tag>
                  <div className="hint">
                    {c.domains.length ? c.domains.join(', ') : 'No verified domain uses this connection yet'}
                    {c.lastLoginAt && <> · last sign-in {relLabel(c.lastLoginAt)}</>}
                    {c.lastTest && (
                      <>
                        {' '}
                        · test {c.lastTest.ok ? 'passed' : 'failed'} {relLabel(c.lastTest.at)}
                      </>
                    )}
                  </div>
                </div>
                <Switch
                  label={`${c.name} on`}
                  on={c.enabled}
                  disabled={!owner || a.busy !== null || (!c.enabled && problems.length > 0)}
                  onChange={(on) => a.run(`e:${c.id}`, async () => (await api.updateSsoConnection(wid, c.id, { enabled: on }), onChange(), toast(on ? 'Connection on' : 'Connection off', 'success')))}
                />
              </div>
              {problems.length > 0 && <p className="hint sso-warn">Still needed: {problems.join(', ')}.</p>}
              {c.lastError && (
                <p className="hint sso-warn" title={fullLabel(c.lastError.at)}>
                  <Icon name="warning" size={12} /> Last problem ({relLabel(c.lastError.at)}): {c.lastError.message}
                </p>
              )}
              {owner && (
                <div className="row-actions">
                  <Button size="sm" icon="edit" onClick={() => onEdit(c.id)}>
                    Set up
                  </Button>
                  <Button size="sm" icon="play" disabled={problems.length > 0 || a.busy !== null} onClick={() => a.run(`t:${c.id}`, async () => launch(await api.testSsoConnection(wid, c.id)))}>
                    Test sign-in
                  </Button>
                  <Button
                    size="sm"
                    variant="danger-ghost"
                    disabled={a.busy !== null}
                    onClick={async () => {
                      if (await ask({ title: `Delete ${c.name}?`, body: 'People can no longer sign in through this identity provider.', confirmLabel: 'Delete', danger: true }))
                        a.run(`d:${c.id}`, async () => (await api.deleteSsoConnection(wid, c.id), onChange()));
                    }}
                  >
                    Delete
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {owner ? (
        <Button icon="plus" variant={s.connections.length ? 'secondary' : 'primary'} onClick={onAdd}>
          Add identity provider
        </Button>
      ) : (
        <OwnerOnlyTag />
      )}
      {a.error && <div className="error-box">{a.error}</div>}
    </Card>
  );
}

// ---------------------------------------------------------------- policy

function PolicyCard({ s, owner, onChange }: { s: SsoAdminState; owner: boolean; onChange: (s: SsoAdminState) => void }) {
  const { wid } = useWorkspace();
  const a = useAction();
  const toast = useToast();
  const save = (patch: Parameters<typeof api.updateSsoSettings>[1]) => a.run('save', async () => (onChange(await api.updateSsoSettings(wid, patch)), toast('Saved', 'success')));
  const live = s.connections.some((c) => c.enabled && c.domains.length);
  return (
    <Card icon="lock" title="Sign-in policy">
      <fieldset className="sso-enforcement" disabled={!owner || a.busy !== null}>
        <legend className="field-label">Who must sign in with SSO</legend>
        {SSO_ENFORCEMENTS.map((e: SsoEnforcement) => (
          <label key={e} className={`sso-choice ${s.settings.enforcement === e ? 'on' : ''}`}>
            <input type="radio" name="sso-enforcement" checked={s.settings.enforcement === e} disabled={e !== 'optional' && !live} onChange={() => save({ enforcement: e })} />
            <span>
              <b>{SSO_ENFORCEMENT_LABELS[e].title}</b>
              <span className="hint">{SSO_ENFORCEMENT_LABELS[e].description}</span>
            </span>
          </label>
        ))}
        {!live && <p className="hint">Turn on an identity provider with a verified domain to require SSO.</p>}
      </fieldset>
      <SettingRow title="Create accounts on first sign-in" description="People on your verified domains who sign in with SSO get an account and join this workspace as members (just-in-time provisioning).">
        {owner ? <Switch label="Create accounts on first sign-in" on={s.settings.jitProvisioning} disabled={a.busy !== null} onChange={(v) => save({ jitProvisioning: v })} /> : <OwnerOnlyTag />}
      </SettingRow>
      <SettingRow title="Trust the identity provider’s multi-factor sign-in" description="SSO sign-ins skip Broken’s own two-factor step and meet the workspace’s 2FA requirement. Turn on only if your identity provider enforces MFA.">
        {owner ? <Switch label="Trust the identity provider’s MFA" on={s.settings.trustIdpMfa} disabled={a.busy !== null} onChange={(v) => save({ trustIdpMfa: v })} /> : <OwnerOnlyTag />}
      </SettingRow>
      {a.error && <div className="error-box">{a.error}</div>}
    </Card>
  );
}

// ---------------------------------------------------------------- SCIM

function ScimCard({ s, owner, onChange, onToken, token }: { s: SsoAdminState; owner: boolean; onChange: () => void; onToken: (t: string | null) => void; token: string | null }) {
  const { wid } = useWorkspace();
  const a = useAction();
  const ask = useConfirm();
  const [label, setLabel] = useState('');
  const sc = s.scim;
  return (
    <Card icon="users" title="SCIM provisioning" tag={sc.tokens.length ? <Tag tone="accent">On</Tag> : <Tag>Off</Tag>}>
      <p className="muted small">
        Your identity provider creates, updates and deactivates members, and keeps user groups in sync (SCIM 2.0). Deactivated people are signed out of this workspace at once.
      </p>
      <CopyField label="SCIM base URL" value={sc.baseUrl} />
      <div className="sso-scim-status">
        <span>
          <b>{sc.provisionedUsers}</b> people · <b>{sc.provisionedGroups}</b> groups managed by SCIM
        </span>
        <span className="hint">
          {sc.lastRequestAt ? (
            <span title={fullLabel(sc.lastRequestAt)}>
              Last sync {relLabel(sc.lastRequestAt)}
              {sc.lastOperation && ` (${sc.lastOperation})`}
            </span>
          ) : (
            'No sync yet'
          )}
        </span>
      </div>
      {sc.lastError && (
        <p className="hint sso-warn" title={fullLabel(sc.lastError.at)}>
          <Icon name="warning" size={12} /> Last error {relLabel(sc.lastError.at)}: {sc.lastError.message}
        </p>
      )}
      {token && (
        <SecretOnce label="New SCIM token" value={token}>
          <Button size="sm" variant="ghost" onClick={() => onToken(null)}>
            Done
          </Button>
        </SecretOnce>
      )}
      {sc.tokens.length > 0 && (
        <ul className="sso-tokens">
          {sc.tokens.map((t) => (
            <li key={t.id}>
              <Icon name="key" size={14} />
              <span className="grow">
                <b>{t.label}</b> <code className="secret-value">{t.prefix}…</code>
                <span className="hint">
                  {' '}
                  Created {relLabel(t.createdAt)}
                  {t.createdBy && ` by ${t.createdBy}`} · {t.lastUsedAt ? `last used ${relLabel(t.lastUsedAt)}` : 'never used'}
                </span>
              </span>
              {owner && (
                <Button
                  size="sm"
                  variant="danger-ghost"
                  disabled={a.busy !== null}
                  onClick={async () => {
                    if (await ask({ title: 'Revoke this token?', body: 'Provisioning stops until the identity provider has a new token.', confirmLabel: 'Revoke', danger: true }))
                      a.run(`r:${t.id}`, async () => (await api.revokeScimToken(wid, t.id), onChange()));
                  }}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {owner ? (
        <form
          className="sso-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            a.run('token', async () => {
              const r = await api.createScimToken(wid, label.trim());
              onToken(r.token);
              setLabel('');
              onChange();
            });
          }}
        >
          <input className="input" placeholder="Label, e.g. Okta" aria-label="Token label" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
          <Button type="submit" icon="key" disabled={a.busy !== null}>
            Generate token
          </Button>
        </form>
      ) : (
        <OwnerOnlyTag />
      )}
      {a.error && <div className="error-box">{a.error}</div>}
    </Card>
  );
}

// ---------------------------------------------------------------- setup wizard

type Step = 'protocol' | 'provider' | 'details' | 'test';
const STEPS: { id: Step; label: string }[] = [
  { id: 'protocol', label: 'Protocol' },
  { id: 'provider', label: 'Your provider' },
  { id: 'details', label: 'Connect' },
  { id: 'test', label: 'Test' },
];

function ConnectionWizard({ state, id, onClose, onSaved }: { state: SsoAdminState; id: string | null; onClose: () => void; onSaved: () => void }) {
  const { wid } = useWorkspace();
  const [connId, setConnId] = useState<string | null>(id);
  const [step, setStep] = useState<Step>(id ? 'details' : 'protocol');
  const conn = state.connections.find((c) => c.id === connId) ?? null;
  const [c, setC] = useState<SsoConnection | null>(conn);
  useEffect(() => setC(state.connections.find((x) => x.id === connId) ?? null), [state, connId]);
  const a = useAction();
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);

  const create = (protocol: SsoProtocol) =>
    a.run('create', async () => {
      const r = await api.createSsoConnection(wid, { protocol, name: protocol === 'saml' ? 'SAML identity provider' : 'OpenID Connect provider' });
      setConnId(r.connection.id);
      setC(r.connection);
      onSaved();
      setStep('provider');
    });

  const save = (patch: SsoConnectionInput, next?: Step) =>
    a.run('save', async () => {
      const r = await api.updateSsoConnection(wid, connId!, patch);
      setC(r.connection);
      setDiscoveryError(r.discoveryError);
      onSaved();
      if (next && !r.discoveryError) setStep(next);
    });

  const idx = STEPS.findIndex((s) => s.id === step);
  return (
    <Modal className="sso-wizard" title={c ? `Set up ${c.name}` : 'Add an identity provider'} onClose={onClose} size="lg" subtitle={c ? SSO_PROTOCOL_LABELS[c.protocol] : 'Single sign-on'}>
      <ol className="sso-steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s.id} className={i === idx ? 'on' : i < idx ? 'done' : ''} aria-current={i === idx ? 'step' : undefined}>
            <span className="sso-step-n">{i < idx ? <Icon name="check" size={12} /> : i + 1}</span> {s.label}
          </li>
        ))}
      </ol>
      {step === 'protocol' && (
        <div className="sso-protocols">
          {(['oidc', 'saml'] as SsoProtocol[]).map((p) => (
            <button key={p} type="button" className="sso-protocol" disabled={a.busy !== null} onClick={() => create(p)}>
              <Icon name={p === 'saml' ? 'shield' : 'key'} size={22} />
              <b>{SSO_PROTOCOL_LABELS[p]}</b>
              <span className="hint">{p === 'saml' ? 'Okta, Microsoft Entra ID, Google Workspace, OneLogin, ADFS…' : 'Okta, Microsoft Entra ID, Auth0, Keycloak, Google…'}</span>
            </button>
          ))}
        </div>
      )}
      {step === 'provider' && c && (
        <div className="stack">
          <p className="muted">Create an app in your identity provider and give it these values.</p>
          {c.saml && (
            <>
              <CopyField label="Single sign-on URL (ACS URL)" value={c.saml.sp.acsUrl} />
              <CopyField label="Audience URI (SP entity ID)" value={c.saml.sp.entityId} />
              <CopyField label="SP metadata URL" value={c.saml.sp.metadataUrl} />
              <p className="hint">Name ID format: email address. Sign the assertion (SHA-256). Send attributes email, firstName and lastName (or map them in the next step).</p>
            </>
          )}
          {c.oidc && (
            <>
              <CopyField label="Redirect URI" value={c.oidc.redirectUri} />
              <p className="hint">Application type: web, authorization code flow with PKCE. Scopes: openid, email, profile.</p>
            </>
          )}
          <div className="form-actions">
            <Button variant="primary" onClick={() => setStep('details')}>
              Next
            </Button>
          </div>
        </div>
      )}
      {step === 'details' && c && <DetailsStep c={c} busy={a.busy !== null} onSave={save} discoveryError={discoveryError} onNext={() => setStep('test')} />}
      {step === 'test' && c && <TestStep c={c} onClose={onClose} onSaved={(conn) => (setC(conn), onSaved())} />}
      {a.error && <div className="error-box">{a.error}</div>}
    </Modal>
  );
}

function DetailsStep({ c, busy, onSave, discoveryError, onNext }: { c: SsoConnection; busy: boolean; onSave: (p: SsoConnectionInput, next?: Step) => void; discoveryError: string | null; onNext: () => void }) {
  const [name, setName] = useState(c.name);
  const [metadata, setMetadata] = useState('');
  const [manual, setManual] = useState(!!c.saml?.idpSsoUrl);
  const [entityId, setEntityId] = useState(c.saml?.idpEntityId ?? '');
  const [ssoUrl, setSsoUrl] = useState(c.saml?.idpSsoUrl ?? '');
  const [cert, setCert] = useState('');
  const [idpInitiated, setIdpInitiated] = useState(!!c.saml?.idpInitiated);
  const [issuer, setIssuer] = useState(c.oidc?.issuer ?? '');
  const [clientId, setClientId] = useState(c.oidc?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [map, setMap] = useState<SsoAttributeMap>(c.attributeMap ?? {});
  const problems = ssoConnectionProblems(c);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const patch: SsoConnectionInput = { name: name.trim() || c.name, attributeMap: map };
    if (c.protocol === 'saml') {
      if (!manual && metadata.trim()) patch.metadataXml = metadata;
      if (manual) Object.assign(patch, { idpEntityId: entityId.trim(), idpSsoUrl: ssoUrl.trim(), ...(cert.trim() ? { idpCertificates: [cert] } : {}) });
      patch.idpInitiated = idpInitiated;
    } else {
      Object.assign(patch, { issuer: issuer.trim(), clientId: clientId.trim(), ...(secret ? { clientSecret: secret } : {}) });
    }
    onSave(patch, 'test');
  };

  const readFile = (f: File | undefined) => f && f.size < 256 * 1024 && f.text().then(setMetadata);

  return (
    <form className="stack" onSubmit={submit}>
      <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      {c.saml && (
        <>
          <div className="sso-mode">
            <label>
              <input type="radio" checked={!manual} onChange={() => setManual(false)} /> Upload IdP metadata
            </label>
            <label>
              <input type="radio" checked={manual} onChange={() => setManual(true)} /> Enter details by hand
            </label>
          </div>
          {!manual ? (
            <>
              <TextArea label="IdP metadata XML" hint="Paste the metadata from your identity provider, or pick the file." rows={6} value={metadata} onChange={(e) => setMetadata(e.target.value)} placeholder="<md:EntityDescriptor …>" spellCheck={false} />
              <input type="file" accept=".xml,text/xml,application/xml,application/samlmetadata+xml" aria-label="Metadata file" onChange={(e) => readFile(e.target.files?.[0])} />
            </>
          ) : (
            <>
              <TextField label="Identity provider entity ID (issuer)" value={entityId} onChange={(e) => setEntityId(e.target.value)} placeholder="http://www.okta.com/exk…" />
              <TextField label="Identity provider sign-in URL" value={ssoUrl} onChange={(e) => setSsoUrl(e.target.value)} placeholder="https://example.okta.com/app/…/sso/saml" type="url" />
              <TextArea label="Signing certificate (X.509, PEM)" hint={c.saml.certificates.length ? 'Leave empty to keep the current certificate.' : undefined} rows={5} value={cert} onChange={(e) => setCert(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" spellCheck={false} />
            </>
          )}
          {c.saml.certificates.map((x) => (
            <p key={x.fingerprint} className={`hint ${x.expired ? 'sso-warn' : ''}`}>
              <Icon name="lock" size={12} /> {x.subject} · SHA-256 {x.fingerprint.slice(0, 23)}… · {x.expired ? 'expired' : 'valid until'} {new Date(x.notAfter).toLocaleDateString()}
            </p>
          ))}
          <SettingRow title="Allow sign-in from the identity provider’s dashboard" description="IdP-initiated sign-in. Off is safer: every sign-in then starts in Broken.">
            <Switch label="Allow IdP-initiated sign-in" on={idpInitiated} onChange={setIdpInitiated} />
          </SettingRow>
        </>
      )}
      {c.oidc && (
        <>
          <TextField label="Issuer URL" value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="https://example.okta.com" hint="We read /.well-known/openid-configuration from here." />
          <TextField label="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
          <TextField
            label="Client secret"
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="off"
            placeholder={c.oidc.clientSecret.set ? maskedSecret(c.oidc.clientSecret) : ''}
            hint={c.oidc.clientSecret.set ? 'Stored encrypted. Leave empty to keep it.' : 'Stored encrypted and never shown again.'}
          />
          {c.oidc.discovered && (
            <p className="hint">
              <Icon name="checkCircle" size={12} /> Discovered {relLabel(c.oidc.discovered.at)}: {c.oidc.discovered.authorizationEndpoint}
            </p>
          )}
        </>
      )}
      <details className="sso-mapping">
        <summary>Attribute mapping (optional)</summary>
        <p className="hint">Leave empty to use the usual names ({c.protocol === 'saml' ? 'email, firstName, lastName, displayName and the standard claim URIs' : 'email, given_name, family_name, name'}).</p>
        <div className="sso-mapping-grid">
          {(['email', 'firstName', 'lastName', 'displayName'] as const).map((k) => (
            <TextField key={k} label={{ email: 'Email', firstName: 'First name', lastName: 'Last name', displayName: 'Display name' }[k]} value={map[k] ?? ''} onChange={(e) => setMap({ ...map, [k]: e.target.value })} spellCheck={false} />
          ))}
        </div>
      </details>
      {discoveryError && <div className="error-box">{discoveryError}</div>}
      <div className="form-actions">
        {problems.length === 0 && (
          <Button variant="ghost" onClick={onNext}>
            Skip to test
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save and continue'}
        </Button>
      </div>
    </form>
  );
}

function TestStep({ c, onClose, onSaved }: { c: SsoConnection; onClose: () => void; onSaved: (c: SsoConnection) => void }) {
  const { wid } = useWorkspace();
  const a = useAction();
  const problems = ssoConnectionProblems(c);
  return (
    <div className="stack">
      {problems.length ? (
        <div className="error-box">Still needed: {problems.join(', ')}.</div>
      ) : (
        <>
          <p className="muted">
            Run a test sign-in with your identity provider. You’ll come back here and see exactly what it sent — nobody is signed in and no account is created.
          </p>
          {c.lastTest && (
            <div className={`${c.lastTest.ok ? 'ok-box' : 'error-box'} test-result`}>
              <Icon name={c.lastTest.ok ? 'checkCircle' : 'warning'} size={16} /> Last test {c.lastTest.ok ? 'passed' : 'failed'} {relLabel(c.lastTest.at)}
            </div>
          )}
          <SettingRow title="Turn this connection on" description={c.domains.length ? `People on ${c.domains.join(', ')} can sign in with it.` : 'Verify a domain and choose this connection for it, so people can find it.'}>
            <Switch
              label="Connection on"
              on={c.enabled}
              disabled={a.busy !== null}
              onChange={(on) => a.run('enable', async () => onSaved((await api.updateSsoConnection(wid, c.id, { enabled: on })).connection))}
            />
          </SettingRow>
        </>
      )}
      {a.error && <div className="error-box">{a.error}</div>}
      <div className="form-actions">
        <Button variant="ghost" onClick={onClose}>
          Done
        </Button>
        <Button variant="primary" icon="play" disabled={problems.length > 0 || a.busy !== null} onClick={() => a.run('test', async () => launch(await api.testSsoConnection(wid, c.id)))}>
          Test sign-in
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- test result

function TestResultDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { wid } = useWorkspace();
  const [r, setR] = useState<SsoTestResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.ssoTestResult(wid, id).then((x) => setR(x.result)).catch((e) => setErr(errMsg(e)));
  }, [wid, id]);
  const attrs = r ? Object.entries(r.attributes) : [];
  return (
    <Modal title="Test sign-in result" onClose={onClose} size="lg">
      {err && <div className="error-box">{err}</div>}
      {!r && !err && <p className="muted">Loading…</p>}
      {r && (
        <div className="stack">
          <div className={`${r.ok ? 'ok-box' : 'error-box'} test-result`} role="status">
            <Icon name={r.ok ? 'checkCircle' : 'warning'} size={16} />
            <span>{r.ok ? 'The identity provider’s response checked out.' : (r.error ?? 'The test failed.')}</span>
          </div>
          {r.outcome && r.ok && <p>{r.outcome}</p>}
          {r.profile && (
            <dl className="sso-profile">
              <dt>Subject</dt>
              <dd>
                <code>{r.profile.subject}</code>
              </dd>
              <dt>Email</dt>
              <dd>{r.profile.email ?? <span className="sso-warn">Missing — map the email attribute</span>}</dd>
              <dt>First name</dt>
              <dd>{r.profile.firstName ?? '—'}</dd>
              <dt>Last name</dt>
              <dd>{r.profile.lastName ?? '—'}</dd>
              <dt>Display name</dt>
              <dd>{r.profile.displayName ?? '—'}</dd>
            </dl>
          )}
          {attrs.length > 0 && (
            <>
              <h4 className="section-title">Everything the identity provider sent</h4>
              <div className="table-wrap">
                <table className="table sso-attrs">
                  <thead>
                    <tr>
                      <th>Attribute</th>
                      <th>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attrs.map(([k, v]) => (
                      <tr key={k}>
                        <td>
                          <code>{k}</code>
                        </td>
                        <td>{Array.isArray(v) ? v.join(', ') : v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <div className="form-actions">
            <Button variant="primary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Audit log wording for SSO and SCIM entries (actor is empty for SCIM: the identity provider). */
export const SSO_AUDIT_LABELS: Record<string, string> = {
  'sso.connection_created': 'added an SSO identity provider',
  'sso.connection_updated': 'changed an SSO identity provider',
  'sso.connection_deleted': 'removed an SSO identity provider',
  'sso.tested': 'ran an SSO test sign-in',
  'sso.domain_added': 'claimed an email domain',
  'sso.domain_verified': 'verified an email domain',
  'sso.domain_updated': 'changed which identity provider a domain uses',
  'sso.domain_removed': 'removed an email domain',
  'sso.scim_token_created': 'created a SCIM token',
  'sso.scim_token_revoked': 'revoked a SCIM token',
  'sso.user_provisioned': 'created an account through SSO',
  'scim.user_provisioned': 'provisioned a member (SCIM)',
  'scim.user_updated': 'updated a member (SCIM)',
  'scim.user_deleted': 'removed a member (SCIM)',
};
