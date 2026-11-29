import { useEffect, useState } from 'react';
import type { PlatformAppsInfo } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { SettingRow, Switch } from '../../components/ui/Field';
import { useToast } from '../../components/ui/Toast';

/** Platform console → Policies: apps on this server, and the "Allow third-party apps" switch. */
export function PlatformAppsCard() {
  const toast = useToast();
  const [info, setInfo] = useState<PlatformAppsInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.platformApps().then(setInfo).catch((e) => setErr(errMsg(e)));
  }, []);
  return (
    <section className="card policy-group">
      <h3>Apps</h3>
      {err && <div className="error-box">{err}</div>}
      {info && (
        <>
          <p className="muted small">
            {info.apps.toLocaleString()} app{info.apps === 1 ? '' : 's'} built on this server, {info.installations.toLocaleString()} active install{info.installations === 1 ? '' : 's'}.
          </p>
          <SettingRow title="Allow third-party apps" description="Apps built in one workspace can be installed in others through OAuth. Off: only a workspace’s own apps work there, and other apps’ tokens stop working.">
            <Switch
              on={info.allowThirdPartyApps}
              label="Allow third-party apps"
              onChange={(v) =>
                api
                  .setPlatformApps({ allowThirdPartyApps: v })
                  .then((r) => (setInfo(r), toast('Saved', 'success')))
                  .catch((e) => setErr(errMsg(e)))
              }
            />
          </SettingRow>
        </>
      )}
    </section>
  );
}
