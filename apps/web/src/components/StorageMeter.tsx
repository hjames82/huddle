import { formatBytes, type StorageUsage } from '@huddle/shared';

/** scale: "1.2 GB of 5 GB" with a bar (Admin → Overview, platform console). */
export function StorageMeter({ usage }: { usage: StorageUsage }) {
  const pct = usage.percent ?? 0;
  const tone = pct >= 95 ? 'bad' : pct >= 80 ? 'warn' : 'ok';
  return (
    <div className="storage-meter">
      <div className="storage-meter-line">
        <b>{formatBytes(usage.usedBytes)}</b>
        <span className="muted">
          {usage.quotaBytes ? ` of ${formatBytes(usage.quotaBytes)}${usage.quotaSource === 'platform' ? ' (server default)' : ''}` : ' used · no limit'}
        </span>
        {usage.percent !== null && <span className={`storage-meter-pct ${tone}`}>{usage.percent}%</span>}
      </div>
      {usage.quotaBytes ? (
        <div className={`storage-meter-bar ${tone}`} role="progressbar" aria-label="File storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
          <span style={{ width: `${Math.max(1, pct)}%` }} />
        </div>
      ) : null}
    </div>
  );
}
