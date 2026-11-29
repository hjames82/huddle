import { useEffect, useState } from 'react';
import { aiPerHour, MAX_AI_PER_HOUR, maskedSecret, type AiKeyCheck, type WorkspaceAiSettings } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { useInbox } from '../../state/inbox';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch } from '../../components/ui/Field';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { OwnerOnlyTag } from './HardenAdmin';
import { McpAdmin } from './McpAdmin';

/**
 * Admin → AI: this workspace's own Anthropic API key (write-only: only "•••• abcd" ever comes
 * back), a key check, the AI summaries switch and the per-person hourly limit.
 */
export function AiAdmin() {
  const { wid, workspace, refreshWorkspace, me } = useWorkspace();
  const owner = me.role === 'owner'; // harden: only owners change the key
  const { refresh: refreshInbox } = useInbox();
  const ask = useConfirm();
  const toast = useToast();
  const [s, setS] = useState<WorkspaceAiSettings | null>(null);
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [check, setCheck] = useState<AiKeyCheck | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [limit, setLimit] = useState(String(aiPerHour(workspace.settings)));

  useEffect(() => {
    api.workspaceAi(wid).then((r) => (setS(r), setLimit(String(r.perHour)))).catch((e) => setErr(errMsg(e)));
  }, [wid]);

  async function act(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }
  const saveKey = (apiKey: string | null) =>
    act('key', async () => {
      const r = await api.setWorkspaceAiKey(wid, apiKey);
      setS(r);
      setEditing(false);
      setKey('');
      setCheck(null);
      refreshInbox();
      toast(apiKey ? 'API key saved' : 'API key removed', 'success');
    });
  const updateSettings = (patch: { aiSummaries?: boolean; aiSummariesPerHour?: number }) =>
    act('settings', async () => {
      await api.updateWorkspace(wid, { settings: patch });
      await refreshWorkspace();
      setS(await api.workspaceAi(wid));
      refreshInbox();
      toast('Saved', 'success');
    });

  if (!s) return err ? <div className="error-box">{err}</div> : <p className="muted">Loading…</p>;
  const limitNum = Number(limit);
  const limitValid = Number.isInteger(limitNum) && limitNum >= 1 && limitNum <= MAX_AI_PER_HOUR;

  return (
    <div className="policies">
      <p className="muted">
        “Summarize” in channels and threads, and “Catch me up” on Today, using Claude with this workspace’s own Anthropic API key. Only messages the person asking can already see are sent. Members
        never see the key.
      </p>
      {err && <div className="error-box">{err}</div>}

      <section className="card policy-group">
        <div className="integration-head">
          <span className="integration-icon" aria-hidden>
            <Icon name="key" size={18} />
          </span>
          <h3 className="grow">Anthropic API key</h3>
          {s.configured ? <Tag tone="accent">Ready</Tag> : <Tag tone="warn">Not set up</Tag>}
        </div>
        <p className="muted small">
          Create one at platform.claude.com → API keys. It is stored encrypted and never shown again; usage is billed to that Anthropic account.
          {s.keySource === 'server' && ' Until you add one, this workspace uses the server’s key (allowed by the people who run this server).'}
        </p>
        <SettingRow
          title="API key"
          description={s.key.set && s.key.updatedAt ? <span title={fullLabel(s.key.updatedAt)}>Saved {relLabel(s.key.updatedAt)}{s.key.updatedBy ? ` by ${s.key.updatedBy}` : ''}</span> : undefined}
        >
          {editing ? (
            <form
              className="secret-edit"
              onSubmit={(e) => {
                e.preventDefault();
                if (key.trim()) saveKey(key.trim());
              }}
            >
              <input type="password" autoComplete="off" spellCheck={false} autoFocus aria-label="New Anthropic API key" placeholder="sk-ant-…" value={key} onChange={(e) => (setKey(e.target.value), setCheck(null))} />
              <Button size="sm" variant="ghost" onClick={() => (setEditing(false), setKey(''), setCheck(null))}>
                Cancel
              </Button>
              <Button size="sm" disabled={!key.trim() || busy !== null} onClick={() => act('verify', async () => setCheck(await api.verifyWorkspaceAiKey(wid, key.trim())))}>
                {busy === 'verify' ? 'Checking…' : 'Verify'}
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={!key.trim() || busy !== null}>
                Save
              </Button>
            </form>
          ) : (
            <div className="secret-field">
              <span className={`secret-value ${s.key.set ? '' : 'unset'}`}>{maskedSecret(s.key)}</span>
              {s.key.set && (
                <Button size="sm" disabled={busy !== null} onClick={() => act('verify', async () => setCheck(await api.verifyWorkspaceAiKey(wid)))}>
                  {busy === 'verify' ? 'Checking…' : 'Verify key'}
                </Button>
              )}
              {owner ? (
                <Button size="sm" variant={s.key.set ? 'secondary' : 'primary'} onClick={() => setEditing(true)}>
                  {s.key.set ? 'Replace' : 'Add key'}
                </Button>
              ) : (
                <OwnerOnlyTag />
              )}
              {s.key.set && owner && (
                <Button
                  size="sm"
                  variant="danger-ghost"
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await ask({ title: 'Remove the API key?', body: 'AI summaries stop working in this workspace until a new key is added.', confirmLabel: 'Remove key', danger: true })) saveKey(null);
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
          )}
        </SettingRow>
        {check && (
          <div className={`${check.ok ? 'ok-box' : 'error-box'} test-result`} role="status">
            <Icon name={check.ok ? 'checkCircle' : 'warning'} size={16} />
            <span>{check.message}</span>
          </div>
        )}
      </section>

      <section className="card policy-group">
        <h3>Summaries</h3>
        <SettingRow title="AI summaries" description={s.configured ? 'Shows the Summarize and Catch me up buttons to everyone in this workspace.' : 'Add an API key first. Until then the buttons stay hidden.'}>
          <Switch label="AI summaries" on={s.aiSummaries} disabled={!s.configured || busy !== null} onChange={(v) => updateSettings({ aiSummaries: v })} />
        </SettingRow>
        <SettingRow title="Summaries per person per hour" description="Keeps costs predictable. Asking again for the same messages within a few minutes is free.">
          <form
            className="wide-control"
            onSubmit={(e) => {
              e.preventDefault();
              if (limitValid && limitNum !== s.perHour) updateSettings({ aiSummariesPerHour: limitNum });
            }}
          >
            <input type="number" className="num" min={1} max={MAX_AI_PER_HOUR} aria-label="Summaries per person per hour" aria-invalid={!limitValid || undefined} value={limit} onChange={(e) => setLimit(e.target.value)} />
            <Button size="sm" variant="primary" type="submit" disabled={!limitValid || limitNum === s.perHour || busy !== null}>
              Save
            </Button>
          </form>
        </SettingRow>
      </section>

      <McpAdmin configured={s.configured} />
    </div>
  );
}
