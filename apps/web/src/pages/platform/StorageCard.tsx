import { useEffect, useState } from 'react';
import { formatBytes, S3_PROVIDER_PRESETS, type StorageIntegrationPatch, type StorageTestResult } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch } from '../../components/ui/Field';
import { Icon } from '../../components/ui/Icon';
import { Segmented } from '../../components/ui/Tabs';
import { useToast } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ui/Confirm';
import { SecretField, SourceTag, useLoad } from './bits';
import { Card, Status, TextSetting } from './Integrations';

/**
 * scale: Integrations → File storage. Local disk or an S3-compatible bucket (DigitalOcean Spaces,
 * AWS S3, MinIO); the secret is write-only; "Test" writes, reads and deletes a probe object.
 */
export function StorageCard() {
  const { data: s, error, setData } = useLoad(() => api.platformStorage(), []);
  const toast = useToast();
  const ask = useConfirm();
  const [result, setResult] = useState<StorageTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [quota, setQuota] = useState('');
  useEffect(() => setQuota(s ? String(s.defaultQuotaMb ? Math.round((s.defaultQuotaMb / 1024) * 100) / 100 : '') : ''), [s?.defaultQuotaMb]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <div className="error-box">{error}</div>;
  if (!s) return null;
  const save = async (p: StorageIntegrationPatch) => {
    setErr(null);
    try {
      setData(await api.platformUpdateStorage(p));
    } catch (e) {
      setErr(errMsg(e));
      throw e;
    }
  };
  const s3 = s.driver === 's3';
  const statusText = s.active === 's3' ? `S3 · ${s.bucket}` : s3 && !s.s3Configured ? 'S3 chosen but incomplete — using local disk' : 'Local disk';
  return (
    <Card
      icon="box"
      title="File storage"
      status={<Status ok={s.active === 's3' || !s3}>{statusText}</Status>}
      hint={
        <>
          Where uploads, avatars, emoji, canvas images, clips and import/export files are kept. Local disk is fine for one server; use a bucket (DigitalOcean Spaces, AWS S3 or MinIO) for
          durable storage that several servers share. Move existing files with <code>./scripts/migrate-storage.sh --switch</code> — see DEPLOY.md → File storage.
        </>
      }
    >
      <SettingRow title="Driver" description={`${formatBytes(s.usedBytes)} of workspace files tracked.`}>
        <div className="wide-control">
          <Segmented
            label="Storage driver"
            value={s.driver}
            items={[
              { id: 'local', label: 'Local disk', icon: 'folder' },
              { id: 's3', label: 'S3-compatible', icon: 'box' },
            ]}
            onChange={async (v) => {
              if (v === 'local' && s.active === 's3' && !(await ask({ title: 'Store new files on local disk?', body: 'Files already in the bucket stay there and keep working only while the bucket settings are kept. New uploads go to this server’s disk.', confirmLabel: 'Switch to local disk' }))) return;
              await save({ driver: v }).then(() => toast(v === 's3' ? 'New files now go to the bucket' : 'New files now go to local disk', 'success')).catch(() => {});
            }}
          />
          <SourceTag source={s.driverSource} noneLabel="Default" />
        </div>
      </SettingRow>
      {err && <div className="error-box">{err}</div>}
      <div className="storage-presets" role="group" aria-label="Fill in for a provider">
        <span className="muted small">Fill in for:</span>
        {S3_PROVIDER_PRESETS.map((p) => (
          <Button
            key={p.id}
            size="sm"
            variant="ghost"
            title={p.hint}
            onClick={() => save({ endpoint: p.endpoint || null, region: p.region, forcePathStyle: p.id === 'minio' ? true : null }).then(() => toast(`${p.label}: ${p.hint}`, 'success'), () => {})}
          >
            {p.label}
          </Button>
        ))}
      </div>
      <SettingRow title="Endpoint" description="Spaces: https://<region>.digitaloceanspaces.com · MinIO: http://minio:9000 · AWS: leave empty.">
        <TextSetting label="Endpoint" value={s.endpoint} source={s.endpointSource} placeholder="https://nyc3.digitaloceanspaces.com" onSave={(v) => save({ endpoint: v })} noneLabel="AWS" />
      </SettingRow>
      <SettingRow title="Region" description="Spaces: the region in the endpoint (nyc3, ams3…). AWS: the bucket’s region.">
        <TextSetting label="Region" value={s.regionSource === 'none' ? '' : s.region} source={s.regionSource} placeholder={s.region || 'us-east-1'} onSave={(v) => save({ region: v })} noneLabel="us-east-1" />
      </SettingRow>
      <SettingRow title="Bucket" description="Keep it private (no public listing or reads): files are only served through Huddle or short-lived presigned links.">
        <TextSetting label="Bucket" value={s.bucket} source={s.bucketSource} placeholder="huddle-files" onSave={(v) => save({ bucket: v })} />
      </SettingRow>
      <SettingRow title="Access key ID" description="Spaces: API → Spaces Keys. A key limited to this bucket is best.">
        <TextSetting label="Access key ID" value={s.accessKeyId} source={s.accessKeyIdSource} placeholder="DO00…" onSave={(v) => save({ accessKeyId: v })} />
      </SettingRow>
      <SettingRow title="Secret access key" description="Stored encrypted; never shown again.">
        <SecretField label="secret access key" status={s.secretAccessKey} onSave={(v) => save({ secretAccessKey: v })} />
      </SettingRow>
      <SettingRow title="Path prefix" description="Optional folder inside the bucket, e.g. huddle/ (to share a bucket).">
        <TextSetting label="Path prefix" value={s.prefix} source={s.prefixSource} placeholder="huddle/" onSave={(v) => save({ prefix: v })} noneLabel="None" />
      </SettingRow>
      <SettingRow title="Path-style URLs" description="Bucket in the path instead of the host name. MinIO needs it; Spaces and AWS don’t.">
        <div className="wide-control">
          <Switch label="Path-style URLs" on={s.forcePathStyle} onChange={(v) => save({ forcePathStyle: v }).catch(() => {})} />
          <SourceTag source={s.forcePathStyleSource} noneLabel="Automatic" />
        </div>
      </SettingRow>
      <SettingRow title="Downloads straight from the bucket" description="After Huddle checks access, browsers get a 5-minute presigned link to the bucket instead of streaming through this server.">
        <div className="wide-control">
          <Switch label="Presigned downloads" on={s.presignedDownloads} onChange={(v) => save({ presignedDownloads: v }).catch(() => {})} />
          <SourceTag source={s.presignedDownloadsSource} noneLabel="Off" />
        </div>
      </SettingRow>
      <SettingRow title="Default workspace quota" description="File storage per workspace unless set on the workspace (Workspaces → a workspace). Empty or 0: unlimited.">
        <form
          className="wide-control"
          onSubmit={(e) => {
            e.preventDefault();
            const gb = Number(quota || 0);
            if (!Number.isFinite(gb) || gb < 0) return setErr('Enter a number of GB (0 for unlimited)');
            save({ defaultQuotaMb: Math.round(gb * 1024) }).then(() => toast('Default quota saved', 'success'), () => {});
          }}
        >
          <input inputMode="decimal" aria-label="Default quota in GB" placeholder="Unlimited" value={quota} onChange={(e) => setQuota(e.target.value)} className="quota-input" />
          <span className="muted small">GB</span>
          <SourceTag source={s.defaultQuotaMbSource} noneLabel="Unlimited" />
          <Button size="sm" variant="primary" type="submit">
            Save
          </Button>
        </form>
      </SettingRow>
      <SettingRow title="Test" description="Writes, reads and deletes a small probe object with the settings above.">
        <Button
          size="sm"
          icon="refresh"
          disabled={busy || !s.s3Configured}
          onClick={async () => {
            setBusy(true);
            setResult(null);
            try {
              setResult(await api.platformTestStorage());
            } catch (x) {
              setResult({ ok: false, message: errMsg(x) });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Testing…' : 'Test bucket'}
        </Button>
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
