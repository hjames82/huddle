import { useEffect, useMemo, useState } from 'react';
import { ANNOUNCEMENT_LEVELS, ANNOUNCEMENT_MAX, HARD_MAX_UPLOAD_MB, type AnnouncementLevel, type PlatformPolicies, type PlatformPoliciesPatch } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch } from '../../components/ui/Field';
import { Icon } from '../../components/ui/Icon';
import { Segmented } from '../../components/ui/Tabs';
import { useConfirm } from '../../components/ui/Confirm';
import { AnnouncementBar } from '../../components/AnnouncementBanner';
import { useLoad } from './bits';

interface Draft {
  workspaceCreation: PlatformPolicies['workspaceCreation'];
  openSignup: boolean;
  announcementText: string;
  announcementLevel: AnnouncementLevel;
  maxUploadMb: string;
  require2faForAdmins: boolean;
}

const toDraft = (p: PlatformPolicies): Draft => ({
  workspaceCreation: p.workspaceCreation,
  openSignup: p.openSignup,
  announcementText: p.announcement?.text ?? '',
  announcementLevel: p.announcement?.level ?? 'info',
  maxUploadMb: p.maxUploadMb === null ? '' : String(p.maxUploadMb),
  require2faForAdmins: p.require2faForAdmins,
});

export function PlatformPoliciesPage({ twoFactorEnabled }: { twoFactorEnabled: boolean }) {
  const ask = useConfirm();
  const { data, error, setData } = useLoad(() => api.platformPolicies(), []);
  const [d, setD] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (data) setD(toDraft(data));
  }, [data]);

  const patch = useMemo((): PlatformPoliciesPatch | null => {
    if (!data || !d) return null;
    const p: PlatformPoliciesPatch = {};
    if (d.workspaceCreation !== data.workspaceCreation) p.workspaceCreation = d.workspaceCreation;
    if (d.openSignup !== data.openSignup) p.openSignup = d.openSignup;
    if (d.require2faForAdmins !== data.require2faForAdmins) p.require2faForAdmins = d.require2faForAdmins;
    const mb = d.maxUploadMb.trim() === '' ? null : Number(d.maxUploadMb);
    if (mb !== data.maxUploadMb) p.maxUploadMb = mb;
    const text = d.announcementText.trim();
    const cur = data.announcement;
    if (!text && cur) p.announcement = null;
    else if (text && (text !== cur?.text || d.announcementLevel !== cur?.level)) p.announcement = { text, level: d.announcementLevel };
    return p;
  }, [d, data]);

  if (error) return <div className="error-box">{error}</div>;
  if (!data || !d || !patch) return <p className="muted">Loading…</p>;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => (setOk(false), setD((x) => (x ? { ...x, [k]: v } : x)));
  const dirty = Object.keys(patch).length > 0;
  const mbInvalid = d.maxUploadMb.trim() !== '' && !(Number.isInteger(Number(d.maxUploadMb)) && Number(d.maxUploadMb) >= 1 && Number(d.maxUploadMb) <= HARD_MAX_UPLOAD_MB);

  async function save() {
    if (!patch) return;
    if (patch.openSignup === false && !(await ask({ title: 'Make sign-up invite-only?', body: 'New people can only create an account with an invite from a workspace. Existing accounts aren’t affected.', confirmLabel: 'Turn off open sign-up' }))) return;
    setBusy(true);
    setErr(null);
    try {
      setData(await api.platformUpdatePolicies(patch));
      setOk(true);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="policies">
      <p className="muted">Rules for the whole server, above every workspace’s own policies. Every change is recorded in the audit log.</p>

      <section className="card policy-group">
        <h3>Accounts & workspaces</h3>
        <SettingRow title="Who can create workspaces" description="With “Platform admins only”, everyone else can still join workspaces they’re invited to.">
          <Segmented
            label="Who can create workspaces"
            value={d.workspaceCreation}
            onChange={(v) => set('workspaceCreation', v)}
            items={[
              { id: 'anyone', label: 'Anyone' },
              { id: 'platform_admins', label: 'Platform admins only' },
            ]}
          />
        </SettingRow>
        <SettingRow title="Open sign-up" description="Off: only people invited to a workspace (by email, or with an invite link) can create an account. Addresses in PLATFORM_ADMIN_EMAILS always can.">
          <Switch label="Open sign-up" on={d.openSignup} onChange={(v) => set('openSignup', v)} />
        </SettingRow>
        <SettingRow title="Maximum upload size" description={`Per file, in MB, for every workspace (their own limit can only be lower). Leave blank for the ${HARD_MAX_UPLOAD_MB} MB maximum.`}>
          <span className="wide-control">
            <input
              type="number"
              className="num"
              min={1}
              max={HARD_MAX_UPLOAD_MB}
              placeholder={String(HARD_MAX_UPLOAD_MB)}
              aria-label="Maximum upload size in MB"
              aria-invalid={mbInvalid || undefined}
              value={d.maxUploadMb}
              onChange={(e) => set('maxUploadMb', e.target.value)}
            />{' '}
            MB
          </span>
        </SettingRow>
      </section>

      <section className="card policy-group">
        <h3>Security</h3>
        <SettingRow
          title="Require two-factor authentication for platform admins"
          description={twoFactorEnabled ? 'Platform admins without 2FA can’t open this console until they set it up.' : 'Turn on two-factor authentication for your own account first (Preferences → Security).'}
        >
          <Switch label="Require two-factor authentication for platform admins" on={d.require2faForAdmins} disabled={!twoFactorEnabled && !d.require2faForAdmins} onChange={(v) => set('require2faForAdmins', v)} />
        </SettingRow>
      </section>

      <section className="card policy-group">
        <h3>Announcement banner</h3>
        <p className="muted small">Shown at the top of Huddle to everyone who is signed in, on web and mobile. People can dismiss it; they see it again when you change it. Leave empty for no banner.</p>
        <div className="announcement-editor">
          <textarea
            rows={2}
            maxLength={ANNOUNCEMENT_MAX}
            aria-label="Announcement text"
            placeholder="e.g. Huddle will be down for maintenance on Sunday from 22:00 to 23:00 UTC."
            value={d.announcementText}
            onChange={(e) => set('announcementText', e.target.value)}
          />
          <div className="spread-row">
            <Segmented label="Level" value={d.announcementLevel} onChange={(v) => set('announcementLevel', v)} items={ANNOUNCEMENT_LEVELS.map((l) => ({ id: l.id, label: l.label }))} />
            <span className="muted small">
              {d.announcementText.length}/{ANNOUNCEMENT_MAX}
            </span>
          </div>
          {d.announcementText.trim() && (
            <div className="announcement-preview" aria-label="Preview">
              <AnnouncementBar text={d.announcementText.trim()} level={d.announcementLevel} />
            </div>
          )}
        </div>
      </section>

      {(dirty || ok || err) && (
        <div className={`save-bar ${dirty ? 'show' : ''}`}>
          {err && <span className="error-text">{err}</span>}
          {ok && !dirty && (
            <span className="ok-text">
              <Icon name="checkCircle" size={14} /> Saved
            </span>
          )}
          {dirty && !err && <span>You have unsaved changes</span>}
          <div className="grow" />
          <Button variant="ghost" disabled={!dirty} onClick={() => (setD(toDraft(data)), setErr(null))}>
            Discard
          </Button>
          <Button variant="primary" disabled={!dirty || busy || mbInvalid} onClick={save}>
            Save changes
          </Button>
        </div>
      )}
    </div>
  );
}
