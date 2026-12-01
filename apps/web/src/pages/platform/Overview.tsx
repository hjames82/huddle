import { api } from '../../lib/api';
import { Button } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { formatBytes, StatusDot, useLoad, When } from './bits';
import { WebsiteCard } from './WebsiteCard';

const MAIL_LABEL = { brevo: 'Brevo API', smtp: 'SMTP', console: 'Off — written to the server log' } as const;

export function PlatformOverview() {
  const { data: o, error, reload, loading } = useLoad(() => api.platformOverview(), []);
  if (error) return <div className="error-box">{error}</div>;
  if (!o) return <p className="muted">Loading…</p>;
  const t = o.totals;
  const h = o.health;
  const staleJob = (iso: string | null, hourly: boolean) => !iso || Date.now() - new Date(iso).getTime() > (hourly ? 2 * 3600_000 : 5 * 60_000);
  return (
    <>
      <div className="stat-row">
        <Stat label="Workspaces" value={t.workspaces} sub={t.suspendedWorkspaces ? `${t.suspendedWorkspaces} suspended` : 'None suspended'} />
        <Stat label="People" value={t.users} sub={t.disabledUsers ? `${t.disabledUsers} disabled` : 'None disabled'} />
        <Stat label="Active in 7 days" value={t.activeUsers7d} sub="Used Broken on any device" />
        <Stat label="Messages, 24 hours" value={t.messages24h} sub={`${t.messages7d.toLocaleString()} in 7 days`} />
        <Stat label="Storage used" text={formatBytes(o.storageBytes)} sub="Uploaded files on this server" />
      </div>

      <WebsiteCard />

      <div className="health-grid">
        <section className="card">
          <div className="integration-head">
            <h3 className="grow">System health</h3>
            <Button size="sm" variant="ghost" icon="refresh" disabled={loading} onClick={() => reload()}>
              Refresh
            </Button>
          </div>
          <ul className="check-list">
            <li>
              <StatusDot tone={h.db.ok ? 'ok' : 'bad'} />
              <span className="grow">Database</span>
              <span className="when">{h.db.ok ? `OK · ${h.db.latencyMs ?? '?'} ms` : 'Unreachable'}</span>
            </li>
            <li>
              <StatusDot tone={h.email.configured ? 'ok' : 'warn'} />
              <span className="grow">Email</span>
              <span className="when">{MAIL_LABEL[h.email.active]}</span>
            </li>
            <li>
              <StatusDot tone={!h.giphy.configured ? 'warn' : h.giphy.enabled ? 'ok' : 'off'} />
              <span className="grow">GIFs (GIPHY)</span>
              <span className="when">{!h.giphy.configured ? 'No API key' : h.giphy.enabled ? 'On' : 'Turned off platform-wide'}</span>
            </li>
            <li>
              <StatusDot tone={h.google.configured ? 'ok' : 'off'} />
              <span className="grow">Google sign-in</span>
              <span className="when">{h.google.configured ? 'Set up' : 'Not set up'}</span>
            </li>
            <li>
              <StatusDot tone="ok" />
              <span className="grow">Realtime connections</span>
              <span className="when">{h.realtime.connections.toLocaleString()} on this server</span>
            </li>
            <li>
              <StatusDot tone="ok" />
              <span className="grow">Version</span>
              <span className="when mono">
                {o.version.version}
                {o.version.commit ? ` · ${o.version.commit.slice(0, 10)}` : ''}
              </span>
            </li>
          </ul>
        </section>

        <section className="card">
          <h3>Background jobs</h3>
          <p className="muted small">Last finished run on any server instance.</p>
          <ul className="check-list">
            {h.jobs.map((j) => {
              const hourly = j.label.includes('hourly');
              const tone = j.ok === false ? 'bad' : staleJob(j.lastFinishedAt, hourly) ? 'warn' : 'ok';
              return (
                <li key={j.name} title={j.error ?? undefined}>
                  <StatusDot tone={tone} />
                  <span className="grow">
                    {j.label}
                    {j.ok === false && <span className="danger-text small"> · failed: {j.error}</span>}
                  </span>
                  <span className="when">
                    <When iso={j.lastFinishedAt} empty="Not run yet" />
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      <section className="card migrations-card">
        <h3>Database migrations</h3>
        <p className="muted small">{h.migrations.length} applied. New ones run automatically when the server starts.</p>
        <div className="migrations">
          {h.migrations.map((m) => (
            <span key={m.name} title={`Applied ${new Date(m.appliedAt).toLocaleString()}`}>
              <Tag>{m.name.replace(/\.sql$/, '')}</Tag>
            </span>
          ))}
        </div>
      </section>
    </>
  );
}

function Stat({ label, value, text, sub }: { label: string; value?: number; text?: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{text ?? (value ?? 0).toLocaleString()}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
