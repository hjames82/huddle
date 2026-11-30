import { useEffect, useState, type ReactNode } from 'react';
import { APPLE_ID_PATTERN, APPLE_TEN_CHAR_PATTERN, EMAIL_PROVIDERS, GIF_RATINGS, mailFromProblem, type EmailProvider, type GifRating, type Integrations, type IntegrationsPatch } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Button, IconButton } from '../../components/ui/Button';
import { SettingRow, Switch } from '../../components/ui/Field';
import { Icon, type IconName } from '../../components/ui/Icon';
import { Segmented } from '../../components/ui/Tabs';
import { useToast } from '../../components/ui/Toast';
import { SecretField, SourceTag, StatusDot, useLoad } from './bits';
import { LiveKitCard } from './LiveKitCard';
import { StorageCard } from './StorageCard';

const ACTIVE_LABEL = { brevo: 'Sending with Brevo', smtp: 'Sending with SMTP', console: 'Not sending — emails go to the server log' } as const;

export function PlatformIntegrations() {
  const { data, error, setData } = useLoad(() => api.platformIntegrations(), []);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  const save = async (patch: IntegrationsPatch) => setData(await api.platformUpdateIntegrations(patch));
  return (
    <>
      <p className="muted">
        Keys are stored encrypted on the server and are never shown again after you save them. Values you leave empty here fall back to the server’s <code>.env</code> file. Changes apply right away, no
        restart needed.
      </p>
      <EmailCard i={data} save={save} />
      <GiphyCard i={data} save={save} />
      <GoogleCard i={data} save={save} />
      <AppleCard i={data} save={save} />
      <ApnsCard i={data} save={save} />
      <AiCard i={data} save={save} />
      <LiveKitCard />
      <StorageCard />
    </>
  );
}

type CardProps = { i: Integrations; save: (p: IntegrationsPatch) => Promise<void> };

export function Card({ icon, title, status, children, hint }: { icon: IconName; title: string; status: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="card policy-group">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name={icon} size={18} />
        </span>
        <h3 className="grow">{title}</h3>
        {status}
      </div>
      {hint && <p className="muted small">{hint}</p>}
      {children}
    </section>
  );
}

export function Status({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span className="ai-key-status small">
      <StatusDot tone={ok ? 'ok' : 'warn'} />
      {children}
    </span>
  );
}

/** A plain text setting with Save, a source tag and validation. */
export function TextSetting({ value, source, placeholder, validate, onSave, label, noneLabel }: { value: string; source: 'db' | 'env' | 'none'; placeholder?: string; validate?: (v: string) => string | null; onSave: (v: string | null) => Promise<void>; label: string; noneLabel?: string }) {
  const toast = useToast();
  const [v, setV] = useState(value);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(value), [value]);
  const dirty = v.trim() !== value;
  async function save(next: string | null) {
    const problem = next && validate ? validate(next) : null;
    if (problem) return setErr(problem);
    setBusy(true);
    setErr(null);
    try {
      await onSave(next);
      toast(`${label} saved`, 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="wide-control"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save(v.trim() || null);
      }}
    >
      <input value={v} placeholder={placeholder} aria-label={label} aria-invalid={!!err || undefined} onChange={(e) => (setV(e.target.value), setErr(null))} />
      <SourceTag source={source} noneLabel={noneLabel} />
      {dirty ? (
        <Button size="sm" variant="primary" type="submit" disabled={busy}>
          Save
        </Button>
      ) : (
        source === 'db' && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(null)} title="Use the .env value (or the default) again">
            Reset
          </Button>
        )
      )}
      {err && <span className="error-text small">{err}</span>}
    </form>
  );
}

function EmailCard({ i, save }: CardProps) {
  const { user } = useAuth();
  const e = i.email;
  const [to, setTo] = useState(user?.email ?? '');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const provider = e.provider ?? 'auto';
  return (
    <Card icon="mail" title="Email" status={<Status ok={e.configured}>{ACTIVE_LABEL[e.active]}</Status>} hint="Invites, password resets, sign-in confirmations and notification emails.">
      <SettingRow
        title="Provider"
        description={provider === 'auto' ? 'Automatic: a Brevo key wins, then SMTP, else emails are only logged (the .env behaviour).' : EMAIL_PROVIDERS.find((p) => p.id === provider)?.hint}
      >
        <Segmented<EmailProvider | 'auto'>
          label="Email provider"
          value={provider}
          onChange={(v) => save({ email: { provider: v === 'auto' ? null : v } }).catch((x) => setErr(errMsg(x)))}
          items={[{ id: 'auto', label: 'Automatic' }, ...EMAIL_PROVIDERS.map((p) => ({ id: p.id, label: p.label }))]}
        />
      </SettingRow>
      {err && <div className="error-box">{err}</div>}
      <SettingRow title="Brevo API key" description="Brevo → SMTP & API → API keys. The sender address must be verified in Brevo.">
        <SecretField label="Brevo API key" status={e.brevoApiKey} placeholder="xkeysib-…" onSave={(v) => save({ email: { brevoApiKey: v } })} />
      </SettingRow>
      <SettingRow title="SMTP URL" description="smtp://user:password@smtp.example.com:587, or smtps://…:465. Stored as a secret (it contains the password).">
        <SecretField label="SMTP URL" status={e.smtpUrl} placeholder="smtp://user:password@host:587" onSave={(v) => save({ email: { smtpUrl: v } })} />
      </SettingRow>
      <SettingRow title="Sender" description="Who emails come from, as Name <address>.">
        <TextSetting label="Sender" noneLabel="Default" value={e.from} source={e.fromSource} placeholder="Huddle <no-reply@example.com>" validate={mailFromProblem} onSave={(v) => save({ email: { from: v } })} />
      </SettingRow>
      <SettingRow title="Send a test email" description="Uses the settings above. If the provider refuses, its error is shown here.">
        <form
          className="wide-control"
          onSubmit={async (ev) => {
            ev.preventDefault();
            setBusy(true);
            setResult(null);
            try {
              setResult(await api.platformTestEmail(to.trim()));
            } catch (x) {
              setResult({ ok: false, message: errMsg(x) });
            } finally {
              setBusy(false);
            }
          }}
        >
          <input type="email" required value={to} aria-label="Send test email to" placeholder="you@example.com" onChange={(ev) => setTo(ev.target.value)} />
          <Button type="submit" size="sm" icon="send" disabled={busy || !to.trim()}>
            {busy ? 'Sending…' : 'Send test'}
          </Button>
        </form>
      </SettingRow>
      {result && (
        <div className={`${result.ok ? 'ok-box' : 'error-box'} test-result`} role="status">
          <Icon name={result.ok ? 'checkCircle' : 'warning'} size={16} />
          <span>{result.message}</span>
        </div>
      )}
    </Card>
  );
}

function GiphyCard({ i, save }: CardProps) {
  const g = i.giphy;
  const [q, setQ] = useState('hello');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = (p: IntegrationsPatch) => save(p).catch((x) => setErr(errMsg(x)));
  return (
    <Card
      icon="gif"
      title="GIFs (GIPHY)"
      status={<Status ok={g.configured && g.enabled}>{!g.configured ? 'No API key' : g.enabled ? 'On' : 'Off for everyone'}</Status>}
      hint="GIF search in the composer and /giphy. Searches go through this server; the key never reaches apps."
    >
      {err && <div className="error-box">{err}</div>}
      <SettingRow title="GIPHY API key" description="Free from developers.giphy.com → Create an App → API.">
        <SecretField label="GIPHY API key" status={g.apiKey} onSave={(v) => save({ giphy: { apiKey: v } })} />
      </SettingRow>
      <SettingRow title="GIFs on this server" description="Off hides GIFs in every workspace. When on, each workspace can still turn them off.">
        <Switch label="GIFs on this server" on={g.enabled} onChange={(v) => run({ giphy: { enabled: v } })} />
      </SettingRow>
      <SettingRow title="Content rating for new workspaces" description="Workspace admins can change their own later.">
        <span className="select">
          <select value={g.defaultRating} aria-label="Default GIF rating" onChange={(ev) => run({ giphy: { defaultRating: ev.target.value as GifRating } })}>
            {GIF_RATINGS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} — {r.hint}
              </option>
            ))}
          </select>
        </span>
      </SettingRow>
      <SettingRow title="Test search" description="Runs one search with the saved key.">
        <form
          className="wide-control"
          onSubmit={async (ev) => {
            ev.preventDefault();
            setBusy(true);
            setResult(null);
            try {
              setResult(await api.platformTestGiphy(q));
            } catch (x) {
              setResult({ ok: false, message: errMsg(x) });
            } finally {
              setBusy(false);
            }
          }}
        >
          <input value={q} aria-label="Test search words" maxLength={50} onChange={(ev) => setQ(ev.target.value)} />
          <Button type="submit" size="sm" icon="search" disabled={busy || !g.configured}>
            {busy ? 'Searching…' : 'Test search'}
          </Button>
        </form>
      </SettingRow>
      {result && (
        <div className={`${result.ok ? 'ok-box' : 'error-box'} test-result`} role="status">
          <Icon name={result.ok ? 'checkCircle' : 'warning'} size={16} />
          <span>{result.message}</span>
        </div>
      )}
    </Card>
  );
}

function GoogleCard({ i, save }: CardProps) {
  const g = i.google;
  const toast = useToast();
  return (
    <Card icon="google" title="Google sign-in" status={<Status ok={g.configured}>{g.configured ? 'Set up' : 'Not set up'}</Status>} hint="The “Sign in with Google” button appears once both values are set.">
      <SettingRow title="Authorized redirect URI" description="Paste this into Google Cloud → APIs & Services → Credentials → your OAuth client.">
        <div className="copy-field">
          <code>{g.redirectUri}</code>
          <IconButton
            label="Copy redirect URI"
            icon="copy"
            size="sm"
            onClick={() =>
              navigator.clipboard
                ?.writeText(g.redirectUri)
                .then(() => toast('Copied', 'success'))
                .catch(() => toast('Couldn’t copy — select the text instead', 'error'))
            }
          />
        </div>
      </SettingRow>
      <SettingRow title="Client ID" description="Ends with .apps.googleusercontent.com">
        <TextSetting label="Client ID" value={g.clientId} source={g.clientIdSource} placeholder="1234-abc.apps.googleusercontent.com" onSave={(v) => save({ google: { clientId: v } })} />
      </SettingRow>
      <SettingRow title="Client secret">
        <SecretField label="Google client secret" status={g.clientSecret} placeholder="GOCSPX-…" onSave={(v) => save({ google: { clientSecret: v } })} />
      </SettingRow>
    </Card>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const toast = useToast();
  return (
    <div className="copy-field">
      <code>{value}</code>
      <IconButton
        label={`Copy ${label}`}
        icon="copy"
        size="sm"
        onClick={() =>
          navigator.clipboard
            ?.writeText(value)
            .then(() => toast('Copied', 'success'))
            .catch(() => toast('Couldn’t copy — select the text instead', 'error'))
        }
      />
    </div>
  );
}

/** signin: Sign in with Apple. The web flow needs all four web values; native iOS needs a bundle ID. */
function AppleCard({ i, save }: CardProps) {
  const a = i.apple;
  const status = a.configured && a.nativeConfigured ? 'Web and iOS' : a.configured ? 'Web only' : a.nativeConfigured ? 'iOS app only' : 'Not set up';
  const tenChar = (what: string) => (v: string) => (APPLE_TEN_CHAR_PATTERN.test(v.toUpperCase()) ? null : `The ${what} is 10 letters and digits`);
  const appleId = (what: string) => (v: string) => (APPLE_ID_PATTERN.test(v) ? null : `That doesn’t look like a ${what}`);
  return (
    <Card
      icon="lock"
      title="Sign in with Apple"
      status={<Status ok={a.configured || a.nativeConfigured}>{status}</Status>}
      hint={
        <>
          Needs an Apple Developer account (see DEPLOY.md → Sign in with Apple). The web button appears once the Services ID, Team ID, Key ID and private key are set; the iOS app’s native
          button once a bundle ID is listed. Apple only accepts https return URLs on a real domain.
        </>
      }
    >
      <SettingRow title="Return URL" description="Register it on your Services ID (Sign in with Apple → Configure → Return URLs).">
        <CopyField value={a.returnUrl} label="return URL" />
      </SettingRow>
      {a.domain && (
        <SettingRow title="Domain" description="Register it on the same screen (Domains and Subdomains).">
          <CopyField value={a.domain} label="domain" />
        </SettingRow>
      )}
      <SettingRow title="Services ID" description="The identifier of your Services ID (the web client ID), e.g. com.example.huddle.web">
        <TextSetting label="Services ID" value={a.servicesId} source={a.servicesIdSource} placeholder="com.example.huddle.web" validate={appleId('Services ID')} onSave={(v) => save({ apple: { servicesId: v } })} />
      </SettingRow>
      <SettingRow title="Team ID" description="Top right of developer.apple.com, 10 characters.">
        <TextSetting label="Team ID" value={a.teamId} source={a.teamIdSource} placeholder="A1B2C3D4E5" validate={tenChar('Team ID')} onSave={(v) => save({ apple: { teamId: v } })} />
      </SettingRow>
      <SettingRow title="Key ID" description="Certificates, IDs & Profiles → Keys → your Sign in with Apple key.">
        <TextSetting label="Key ID" value={a.keyId} source={a.keyIdSource} placeholder="ABC123DEFG" validate={tenChar('Key ID')} onSave={(v) => save({ apple: { keyId: v } })} />
      </SettingRow>
      <SettingRow title="Private key (.p8)" description="Paste the whole AuthKey_….p8 file. Stored encrypted; never shown again.">
        <SecretField label="Apple private key" status={a.privateKey} placeholder="-----BEGIN PRIVATE KEY-----…" onSave={(v) => save({ apple: { privateKey: v } })} />
      </SettingRow>
      <SettingRow title="iOS bundle IDs" description="Apps allowed to use native Sign in with Apple (comma-separated), e.g. com.example.huddle">
        <TextSetting
          label="Bundle IDs"
          value={a.bundleIds.join(', ')}
          source={a.bundleIdsSource}
          placeholder="com.example.huddle"
          validate={(v) => (v.split(',').map((x) => x.trim()).filter(Boolean).every((x) => APPLE_ID_PATTERN.test(x)) ? null : 'Use bundle IDs like com.example.huddle, separated by commas')}
          onSave={(v) => save({ apple: { bundleIds: v ? v.split(',').map((x) => x.trim()).filter(Boolean) : null } })}
        />
      </SettingRow>
    </Card>
  );
}

/** ios: push straight to Apple for iOS builds made in Xcode (phones with an Expo push token keep using Expo). */
function ApnsCard({ i, save }: CardProps) {
  const a = i.apns;
  const tenChar = (what: string) => (v: string) => (APPLE_TEN_CHAR_PATTERN.test(v.toUpperCase()) ? null : `The ${what} is 10 letters and digits`);
  const devices = `${a.devices} ${a.devices === 1 ? 'device' : 'devices'}`;
  return (
    <Card
      icon="bell"
      title="Push notifications (APNs)"
      status={<Status ok={a.configured}>{a.configured ? `On · ${devices}` : a.devices ? `Not set up · ${devices} waiting` : 'Not set up'}</Status>}
      hint={
        <>
          For the iOS app built in Xcode without Expo’s services: the server sends pushes straight to Apple. Needs an Apple Developer Program team and a key with the Apple Push Notifications service
          (APNs) enabled (see apps/mobile/README.md → Push notifications). Phones that registered with Expo keep using Expo’s push service.
        </>
      }
    >
      <SettingRow title="Team ID" description="Top right of developer.apple.com, 10 characters.">
        <TextSetting label="Team ID" value={a.teamId} source={a.teamIdSource} placeholder="A1B2C3D4E5" validate={tenChar('Team ID')} onSave={(v) => save({ apns: { teamId: v } })} />
      </SettingRow>
      <SettingRow title="Key ID" description="Certificates, IDs & Profiles → Keys → your key with Apple Push Notifications service (APNs).">
        <TextSetting label="Key ID" value={a.keyId} source={a.keyIdSource} placeholder="ABC123DEFG" validate={tenChar('Key ID')} onSave={(v) => save({ apns: { keyId: v } })} />
      </SettingRow>
      <SettingRow title="Private key (.p8)" description="Paste the whole AuthKey_….p8 file. Stored encrypted; never shown again.">
        <SecretField label="APNs private key" status={a.privateKey} placeholder="-----BEGIN PRIVATE KEY-----…" onSave={(v) => save({ apns: { privateKey: v } })} />
      </SettingRow>
      <SettingRow title="Bundle ID" description="The iOS app’s bundle identifier (the push topic), e.g. com.example.huddle">
        <TextSetting
          label="Bundle ID"
          value={a.bundleId}
          source={a.bundleIdSource}
          placeholder="com.example.huddle"
          validate={(v) => (APPLE_ID_PATTERN.test(v) ? null : 'Use a bundle ID like com.example.huddle')}
          onSave={(v) => save({ apns: { bundleId: v } })}
        />
      </SettingRow>
    </Card>
  );
}

function AiCard({ i, save }: CardProps) {
  const a = i.ai;
  const [err, setErr] = useState<string | null>(null);
  return (
    <Card
      icon="bulb"
      title="AI summaries (Claude)"
      status={<span className="muted small">Per workspace</span>}
      hint="Each workspace adds its own Anthropic API key in Admin → AI. Workspaces without one don’t see the AI buttons."
    >
      {err && <div className="error-box">{err}</div>}
      <SettingRow
        title="Let workspaces without a key use the server’s key"
        description={
          a.serverKeyPresent
            ? 'Uses ANTHROPIC_API_KEY from the server’s .env for every workspace that hasn’t added its own (for older installs). You pay for their usage.'
            : 'Only available when ANTHROPIC_API_KEY is set in the server’s .env (older installs).'
        }
      >
        <Switch label="Use the server’s Anthropic key as a fallback" on={a.allowServerKey} disabled={!a.serverKeyPresent && !a.allowServerKey} onChange={(v) => save({ ai: { allowServerKey: v } }).catch((x) => setErr(errMsg(x)))} />
      </SettingRow>
    </Card>
  );
}
