import { useState } from 'react';
import { GIF_RATINGS, gifSettings, PROFILE_FIELD_TYPES, PROFILE_LIMITS, type GifRating, type GifSettings, type ProfileField, type ProfileFieldType } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useGiphy } from '../../state/giphy';
import { Modal } from '../../components/Modal';
import { Empty } from '../../components/Empty';
import { Icon } from '../../components/ui/Icon';
import { Button, IconButton } from '../../components/ui/Button';
import { Field, SettingRow, Switch } from '../../components/ui/Field';
import { useConfirm } from '../../components/ui/Confirm';

/** Admin → Policies → Messaging: GIFs on/off and the GIPHY content rating. */
export function GifPolicyRows({ value, onChange }: { value: GifSettings | undefined; onChange: (v: GifSettings) => void }) {
  const { gifs } = useGiphy();
  const g = gifSettings({ gifs: value });
  return (
    <>
      <SettingRow
        title="GIFs"
        description={
          gifs.configured
            ? 'People can search GIPHY from the composer and use /giphy. GIFs are shown with GIPHY attribution.'
            : 'GIF search needs a GIPHY API key on the server (Platform admin → Integrations, or GIPHY_API_KEY in .env). Until then nobody sees GIF options.'
        }
      >
        <Switch label="Allow GIFs" on={g.enabled} onChange={(v) => onChange({ ...g, enabled: v })} />
      </SettingRow>
      <SettingRow title="GIF content rating" description="The most mature GIPHY rating that search results may include.">
        <select value={g.rating} disabled={!g.enabled} onChange={(e) => onChange({ ...g, rating: e.target.value as GifRating })} aria-label="GIF content rating">
          {GIF_RATINGS.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label} — {r.hint}
            </option>
          ))}
        </select>
      </SettingRow>
    </>
  );
}

/** Admin → Profile fields: custom fields shown on everyone's profile, like "Team" or "Office". */
export function ProfileFieldsAdmin() {
  const ask = useConfirm();
  const { wid } = useWorkspace();
  const { fields, refreshFields } = useGiphy();
  const [editing, setEditing] = useState<ProfileField | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function move(i: number, d: -1 | 1) {
    const ids = fields.map((f) => f.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    try {
      await api.reorderProfileFields(wid, ids);
      await refreshFields();
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function remove(f: ProfileField) {
    if (!(await ask({ title: `Delete “${f.name}”?`, body: 'Everyone’s answers to this field are deleted too. This can’t be undone.', confirmLabel: 'Delete field', danger: true }))) return;
    try {
      await api.deleteProfileField(wid, f.id);
      await refreshFields();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="profile-fields-admin">
      <section className="card policy-group">
        <div className="row-between">
          <div>
            <h3>Custom profile fields</h3>
            <p className="muted small">Add fields like Team, Office or Start of on-call to everyone’s profile. People fill them in from their profile; admins can edit them for anyone.</p>
          </div>
          <Button variant="primary" size="sm" icon="plus" onClick={() => setEditing('new')} disabled={fields.length >= PROFILE_LIMITS.fields}>
            Add field
          </Button>
        </div>
        {fields.length === 0 ? (
          <Empty icon="user" title="No custom fields yet">
            Profiles already include title, pronouns, working hours, manager, links and expertise.
          </Empty>
        ) : (
          <ul className="pf-list">
            {fields.map((f, i) => (
              <li key={f.id} className="pf-row">
                <div className="grow">
                  <b>{f.name}</b>
                  <div className="muted small">
                    {PROFILE_FIELD_TYPES.find((t) => t.id === f.type)?.label}
                    {f.type === 'select' && ` · ${f.options.join(', ')}`}
                    {' · '}
                    {f.visibility === 'admins' ? (
                      <span>
                        <Icon name="lock" size={12} /> Admins only
                      </span>
                    ) : (
                      'Everyone'
                    )}
                    {f.required && ' · Required'}
                  </div>
                </div>
                <IconButton size="sm" icon="arrowUp" label={`Move ${f.name} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton size="sm" icon="arrowDown" label={`Move ${f.name} down`} disabled={i === fields.length - 1} onClick={() => move(i, 1)} />
                <IconButton size="sm" icon="edit" label={`Edit ${f.name}`} onClick={() => setEditing(f)} />
                <IconButton size="sm" icon="trash" label={`Delete ${f.name}`} onClick={() => remove(f)} />
              </li>
            ))}
          </ul>
        )}
        {err && <div className="error-box">{err}</div>}
      </section>
      {editing && <FieldEditor field={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => refreshFields()} />}
    </div>
  );
}

function FieldEditor({ field, onClose, onSaved }: { field: ProfileField | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { wid } = useWorkspace();
  const [name, setName] = useState(field?.name ?? '');
  const [type, setType] = useState<ProfileFieldType>(field?.type ?? 'text');
  const [options, setOptions] = useState((field?.options ?? []).join('\n'));
  const [visibility, setVisibility] = useState<ProfileField['visibility']>(field?.visibility ?? 'everyone');
  const [required, setRequired] = useState(field?.required ?? false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setErr(null);
    const b = { name: name.trim(), type, options: type === 'select' ? options.split('\n').map((o) => o.trim()).filter(Boolean) : [], visibility, required };
    try {
      if (field) await api.updateProfileField(wid, field.id, b);
      else await api.createProfileField(wid, b);
      await onSaved();
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={field ? `Edit “${field.name}”` : 'Add a profile field'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={busy || !name.trim() || (type === 'select' && !options.trim())}>
            {field ? 'Save' : 'Add field'}
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="Name">
          <input className="input" autoFocus value={name} maxLength={PROFILE_LIMITS.fieldName} onChange={(e) => setName(e.target.value)} placeholder="e.g. Team" />
        </Field>
        <Field label="Type" hint={field && type !== field.type ? 'Answers that don’t fit the new type are cleared.' : undefined}>
          <span className="select">
            <select value={type} onChange={(e) => setType(e.target.value as ProfileFieldType)}>
              {PROFILE_FIELD_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </span>
        </Field>
        {type === 'select' && (
          <Field label="Options" hint="One per line.">
            <textarea className="input" rows={4} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={'Core\nGrowth\nPlatform'} />
          </Field>
        )}
        <Field label="Who can see it">
          <span className="select">
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as ProfileField['visibility'])}>
              <option value="everyone">Everyone in the workspace</option>
              <option value="admins">Admins only (members can’t see or edit it)</option>
            </select>
          </span>
        </Field>
        <SettingRow title="Required" description="People are asked to fill it in, and can’t clear it once set.">
          <Switch label="Required" on={required} onChange={setRequired} />
        </SettingRow>
        {err && <div className="error-box">{err}</div>}
      </div>
    </Modal>
  );
}
