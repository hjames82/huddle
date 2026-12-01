import { useState } from 'react';
import type { PlatformSiteStatus } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Button } from '../../components/ui/Button';
import { Switch } from '../../components/ui/Field';
import { useConfirm } from '../../components/ui/Confirm';
import { StatusDot, useLoad } from './bits';

/**
 * comingsoon: Website: Offline (Coming Soon) / Online. The switch is stored as a platform setting and wins
 * over COMING_SOON in the server's environment (the default). Only the public website is affected: the web
 * app, the mobile apps and the API always work, and new accounts need an invite while it's offline.
 */
export function WebsiteCard() {
  const { data, error, setData } = useLoad(() => api.platformSite(), []);
  const ask = useConfirm();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(offline: boolean | null) {
    setBusy(true);
    setErr(null);
    try {
      setData(await api.platformSetSite(offline));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(online: boolean) {
    const ok = await ask(
      online
        ? { title: 'Put the website online?', body: 'Everyone can see the website again, and anyone can sign up (as your sign-up policy allows).', confirmLabel: 'Put online' }
        : {
            title: 'Take the website offline?',
            body: 'Visitors see the Coming Soon page instead of the website. Help, privacy and terms pages stay visible. Signed-in teams keep using Broken, and new accounts need an invite.',
            confirmLabel: 'Take offline',
          },
    );
    if (ok) await save(!online);
  }

  const s: PlatformSiteStatus | null = data;
  return (
    <section className="card website-card">
      <div className="integration-head">
        <h3 className="grow">Website</h3>
        {s && (
          <span className="website-state">
            <StatusDot tone={s.offline ? 'warn' : 'ok'} />
            {s.offline ? 'Offline (Coming Soon)' : 'Online'}
          </span>
        )}
      </div>
      {error && <div className="error-box">{error}</div>}
      {s && (
        <>
          <p className="muted small">
            {s.offline
              ? 'Visitors see a Coming Soon page instead of the public website. Help, privacy and terms pages stay visible. The web app, mobile apps and API work as usual; new accounts need an invite. You can preview the website because you’re a platform admin.'
              : 'Everyone can see the public website at /, /pricing, /help and the other website pages.'}
          </p>
          <div className="website-actions">
            <label className="website-switch">
              <Switch label="Website online" on={!s.offline} disabled={busy} onChange={(v) => void toggle(v)} />
              <span>{s.offline ? 'Offline' : 'Online'}</span>
            </label>
            <Button size="sm" icon="external" onClick={() => window.open('/?site', '_blank', 'noopener')}>
              Preview website
            </Button>
          </div>
          <p className="hint small">
            {s.source === 'db' ? (
              <>
                Set here. The server’s default (COMING_SOON) is {s.envDefault ? 'offline' : 'online'}.{' '}
                {s.offline !== s.envDefault && (
                  <button type="button" className="link" disabled={busy} onClick={() => void save(null)}>
                    Use the server default
                  </button>
                )}
              </>
            ) : (
              <>Following the server’s COMING_SOON setting. Switching it here takes effect at once, without a restart.</>
            )}
          </p>
          {err && <div className="error-box">{err}</div>}
        </>
      )}
    </section>
  );
}
