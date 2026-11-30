import { useEffect, useState } from 'react';
import { formatBytes } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../components/ui/Toast';
import { StorageMeter } from '../../components/StorageMeter';
import { useLoad } from './bits';

/** scale: a workspace's file storage use and its own quota (platform console → Workspaces → a workspace). */
export function WorkspaceStorage({ id, name }: { id: string; name: string }) {
  const toast = useToast();
  const { data, error, setData } = useLoad(() => api.platformWorkspaceStorage(id), [id]);
  const [gb, setGb] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setGb(data?.quotaMb == null ? '' : String(Math.round((data.quotaMb / 1024) * 100) / 100)), [data?.quotaMb]);
  async function save(quotaMb: number | null) {
    setBusy(true);
    setErr(null);
    try {
      setData(await api.platformSetWorkspaceQuota(id, quotaMb));
      toast(quotaMb == null ? `${name} uses the default quota` : `Quota for ${name} saved`, 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="drawer-section" aria-label="File storage">
      <h3>File storage</h3>
      {error && <div className="error-box">{error}</div>}
      {data && (
        <>
          <StorageMeter usage={data.usage} />
          <form
            className="action-form quota-form"
            onSubmit={(e) => {
              e.preventDefault();
              const v = gb.trim();
              if (v === '') return void save(null);
              const n = Number(v);
              if (!Number.isFinite(n) || n < 0) return setErr('Enter a number of GB (0 for unlimited)');
              save(Math.round(n * 1024));
            }}
          >
            <label className="muted small" htmlFor={`quota-${id}`}>
              Quota (GB)
            </label>
            <input id={`quota-${id}`} className="quota-input" inputMode="decimal" placeholder="Default" value={gb} onChange={(e) => setGb(e.target.value)} />
            <Button size="sm" variant="primary" type="submit" disabled={busy}>
              Save
            </Button>
            {data.quotaMb != null && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(null)}>
                Use default
              </Button>
            )}
          </form>
          <p className="muted small">Empty: the platform default (Integrations → File storage). 0: unlimited. {formatBytes(data.usage.usedBytes)} used now.</p>
          {err && <div className="error-box">{err}</div>}
        </>
      )}
    </section>
  );
}
