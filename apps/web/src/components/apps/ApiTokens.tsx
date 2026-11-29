import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BOT_ONLY_SCOPES, PAT_EXPIRY_DAYS, type ApiTokenInfo, type Scope } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel } from '../../lib/time';
import { Button } from '../ui/Button';
import { TextField } from '../ui/Field';
import { useConfirm } from '../ui/Confirm';
import { Section } from '../Security';
import { ScopeChips, ScopePicker, SecretOnce } from './bits';

/**
 * Account & security → API tokens: personal access tokens (hdp_…) for scripts. A token acts as
 * you in this workspace, limited to the permissions you pick, and expires.
 */
export function ApiTokensSection() {
  const { wid } = useParams();
  const ask = useConfirm();
  const [tokens, setTokens] = useState<ApiTokenInfo[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>(['channels:read', 'channels:history']);
  const [days, setDays] = useState<number>(30);
  const [created, setCreated] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => (wid ? api.listApiTokens(wid).then((r) => setTokens(r.tokens)) : Promise.resolve()), [wid]);
  useEffect(() => {
    load().catch(() => setTokens([]));
  }, [load]);
  if (!wid) return null;

  async function create() {
    setErr(null);
    try {
      const r = await api.createApiToken(wid!, { name: name.trim(), scopes, expiresInDays: days });
      setCreated(r.token);
      setCreating(false);
      setName('');
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <Section
      title="API tokens"
      aside={
        !creating && (
          <Button size="sm" onClick={() => (setCreating(true), setCreated(null))}>
            New token
          </Button>
        )
      }
    >
      <p className="hint">For scripts and tools using the Huddle API in this workspace. A token can do what you can, limited to the permissions you pick.</p>
      {err && <div className="error-box">{err}</div>}
      {created && <SecretOnce label="Your new token" value={created} />}
      {creating && (
        <form
          className="form token-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && scopes.length) create();
          }}
        >
          <TextField label="Name" placeholder="e.g. Nightly report" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
          <label className="field">
            <span className="field-label">Expires after</span>
            <span className="select">
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {PAT_EXPIRY_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d === 365 ? '1 year' : `${d} days`}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <ScopePicker value={scopes} onChange={setScopes} exclude={BOT_ONLY_SCOPES} />
          <div className="form-actions">
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!name.trim() || !scopes.length}>
              Create token
            </Button>
          </div>
        </form>
      )}
      {tokens && tokens.length > 0 && (
        <ul className="session-list">
          {tokens.map((t) => (
            <li key={t.id}>
              <div className="grow">
                <b>{t.name}</b> <code className="muted small">{t.hint}</code>
                <div className="hint">
                  {t.lastUsedAt ? `Last used ${relLabel(t.lastUsedAt)}` : 'Never used'} · expires {t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : 'never'}
                </div>
                <ScopeChips scopes={t.scopes} />
              </div>
              <Button
                size="sm"
                variant="danger-ghost"
                onClick={async () => {
                  if (await ask({ title: `Revoke “${t.name}”?`, body: 'Scripts using it stop working right away.', confirmLabel: 'Revoke', danger: true })) api.revokeApiToken(wid, t.id).then(load).catch((e) => setErr(errMsg(e)));
                }}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
