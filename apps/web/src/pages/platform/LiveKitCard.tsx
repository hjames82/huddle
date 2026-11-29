import { useState } from 'react';
import { liveKitUrlProblem, type LiveKitIntegrationPatch, type LiveKitTestResult } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { SettingRow } from '../../components/ui/Field';
import { Icon } from '../../components/ui/Icon';
import { SecretField, useLoad } from './bits';
import { Card, CopyField, Status, TextSetting } from './Integrations';

/** huddles: Integrations → Huddles (LiveKit). URL + key + write-only secret, a connection test and webhook status. */
export function LiveKitCard() {
  const { data: lk, error, setData } = useLoad(() => api.platformLiveKit(), []);
  const [result, setResult] = useState<LiveKitTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <div className="error-box">{error}</div>;
  if (!lk) return null;
  const save = async (p: LiveKitIntegrationPatch) => setData(await api.platformUpdateLiveKit(p));
  return (
    <Card
      icon="headphones"
      title="Huddles (LiveKit)"
      status={<Status ok={lk.configured}>{lk.configured ? 'Set up' : 'Not set up — huddles are hidden'}</Status>}
      hint={
        <>
          Audio/video huddles run on your own LiveKit media server (bundled in docker-compose; <code>./scripts/setup.sh</code> generates the key and secret). Media needs 7881/tcp and 50000–50100/udp
          open in the firewall — see DEPLOY.md → Huddles.
        </>
      }
    >
      <SettingRow title="LiveKit URL" description="What apps connect to. With the bundled setup: wss://<your site>/livekit (Caddy forwards it).">
        <TextSetting label="LiveKit URL" value={lk.url} source={lk.urlSource} placeholder="wss://chat.example.com/livekit" validate={liveKitUrlProblem} onSave={(v) => save({ url: v })} />
      </SettingRow>
      <SettingRow title="API URL (server → LiveKit)" description="Where this server calls LiveKit. Empty: the URL above. In Docker it’s http://livekit:7880.">
        <TextSetting label="API URL" noneLabel="Same as URL" value={lk.apiUrlSource === 'none' ? '' : lk.apiUrl} source={lk.apiUrlSource} placeholder={lk.apiUrl || 'http://livekit:7880'} onSave={(v) => save({ apiUrl: v })} />
      </SettingRow>
      <SettingRow title="API key" description="The key name from LiveKit’s keys (LIVEKIT_API_KEY).">
        <TextSetting label="API key" value={lk.apiKey} source={lk.apiKeySource} placeholder="APIxxxxxxxx" onSave={(v) => save({ apiKey: v })} />
      </SettingRow>
      <SettingRow title="API secret" description="Signs access tokens and verifies webhooks. Stored encrypted; never shown again.">
        <SecretField label="LiveKit API secret" status={lk.apiSecret} onSave={(v) => save({ apiSecret: v })} />
      </SettingRow>
      <SettingRow
        title="Webhook"
        description={
          lk.lastWebhookAt ? (
            <span title={fullLabel(lk.lastWebhookAt)}>Last signed webhook received {relLabel(lk.lastWebhookAt)}.</span>
          ) : (
            'No webhook received yet. Without them, huddle state is still kept by checking LiveKit every 15 seconds.'
          )
        }
      >
        <CopyField value={lk.webhookUrl} label="webhook URL" />
      </SettingRow>
      <SettingRow title="Test connection" description="Calls LiveKit’s API with the key and secret above.">
        <Button
          size="sm"
          icon="refresh"
          disabled={busy || !lk.configured}
          onClick={async () => {
            setBusy(true);
            setResult(null);
            try {
              setResult(await api.platformTestLiveKit());
            } catch (x) {
              setResult({ ok: false, message: errMsg(x) });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Testing…' : 'Test connection'}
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
