import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import {
  CONDITION_OPS,
  STEP_INFO,
  TRIGGER_INFO,
  WEEKDAY_NAMES,
  WORKFLOW_EVENT_TYPES,
  APP_EVENT_TYPES,
  type ConditionOp,
  type FormField,
  type FormFieldType,
  type FormStep,
  type HttpHeader,
  type List,
  type WebhookVariable,
  type WorkflowStep,
  type WorkflowTrigger,
  type WorkflowTriggerType,
  type WorkflowVariable,
} from '@huddle/shared';
import { Field, Select, Switch, TextArea, TextField } from '../../components/ui/Field';
import { Button, IconButton } from '../../components/ui/Button';
import { ChannelPicker, MessagePicker, PersonPicker, TemplateInput, VariableSelect } from './bits';
import { fieldId } from './tree';

/** The right-hand editors of the builder: the trigger, and one per step type. */

export function TriggerEditor({ trigger, onChange, timezone, webhook }: { trigger: WorkflowTrigger; onChange: (t: WorkflowTrigger) => void; timezone: string; webhook: ReactNode }) {
  const set = (p: Partial<WorkflowTrigger>) => onChange({ ...trigger, ...p });
  const changeType = (type: WorkflowTriggerType) => {
    const base: WorkflowTrigger = { type, channelId: TRIGGER_INFO[type].inChannel ? (trigger.channelId ?? null) : null };
    if (type === 'reaction_added') base.emoji = '👀';
    if (type === 'message_posted') base.match = { mode: 'contains', pattern: '' };
    if (type === 'schedule') base.schedule = { frequency: 'weekdays', time: '09:00' };
    if (type === 'webhook') base.variables = [{ name: 'text', type: 'text', required: true }];
    if (type === 'app_event') base.eventType = 'channel_created';
    onChange(base);
  };
  return (
    <div className="wf-editor form">
      <h3>Trigger</h3>
      <Select label="Start this workflow…" value={trigger.type} onChange={(e) => changeType(e.target.value as WorkflowTriggerType)} aria-label="Trigger type">
        {(Object.keys(TRIGGER_INFO) as WorkflowTriggerType[]).map((k) => (
          <option key={k} value={k}>
            {TRIGGER_INFO[k].label}
          </option>
        ))}
      </Select>
      <p className="muted small">{TRIGGER_INFO[trigger.type].description}.</p>
      {(TRIGGER_INFO[trigger.type].inChannel || trigger.type === 'app_event') && (
        <ChannelPicker
          label={trigger.type === 'shortcut' ? 'Only in this channel (optional)' : trigger.type === 'app_event' ? 'Only in this channel (optional)' : 'Channel'}
          value={trigger.channelId ?? ''}
          onChange={(v) => set({ channelId: v || null })}
          allowVars={false}
          hint={trigger.type === 'shortcut' ? 'Publishing adds the workflow to this channel. Add it to more channels in Settings.' : 'Channel triggers only fire in channels the workflow is added to; publishing adds it to this one.'}
        />
      )}
      {trigger.type === 'shortcut' && <TextField label="Shortcut name" value={trigger.label ?? ''} maxLength={80} placeholder="Defaults to the workflow name" onChange={(e) => set({ label: e.target.value })} />}
      {trigger.type === 'reaction_added' && <TextField label="Emoji" value={trigger.emoji ?? ''} maxLength={32} onChange={(e) => set({ emoji: e.target.value.trim() })} hint="Paste the emoji, e.g. 👀 or ✅" />}
      {trigger.type === 'message_posted' && (
        <>
          <Select label="When a message" value={trigger.match?.mode ?? 'contains'} onChange={(e) => set({ match: { ...(trigger.match ?? { pattern: '' }), mode: e.target.value as any } })}>
            <option value="contains">contains</option>
            <option value="starts_with">starts with</option>
            <option value="equals">is exactly</option>
            <option value="regex">matches the pattern (regular expression)</option>
          </Select>
          <TextField label={trigger.match?.mode === 'regex' ? 'Pattern' : 'Keyword or phrase'} value={trigger.match?.pattern ?? ''} maxLength={200} onChange={(e) => set({ match: { ...(trigger.match ?? { mode: 'contains' }), pattern: e.target.value } })} />
          <label className="check">
            <input type="checkbox" checked={!!trigger.match?.caseSensitive} onChange={(e) => set({ match: { ...(trigger.match ?? { mode: 'contains', pattern: '' }), caseSensitive: e.target.checked } })} /> Match upper/lower case exactly
          </label>
          <p className="muted small">Messages this workflow posts never trigger it again.</p>
        </>
      )}
      {trigger.type === 'schedule' && trigger.schedule && (
        <>
          <div className="wf-row-fields">
            <Select label="Repeat" value={trigger.schedule.frequency} onChange={(e) => set({ schedule: { ...trigger.schedule!, frequency: e.target.value as any } })}>
              <option value="daily">Every day</option>
              <option value="weekdays">Every weekday (Mon–Fri)</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
            </Select>
            <TextField label="At" type="time" value={trigger.schedule.time} onChange={(e) => set({ schedule: { ...trigger.schedule!, time: e.target.value } })} />
          </div>
          {trigger.schedule.frequency === 'weekly' && (
            <Select label="On" value={String(trigger.schedule.weekday ?? 1)} onChange={(e) => set({ schedule: { ...trigger.schedule!, weekday: Number(e.target.value) } })}>
              {WEEKDAY_NAMES.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </Select>
          )}
          {trigger.schedule.frequency === 'monthly' && (
            <TextField label="Day of the month" type="number" min={1} max={31} value={trigger.schedule.dayOfMonth ?? 1} onChange={(e) => set({ schedule: { ...trigger.schedule!, dayOfMonth: Number(e.target.value) } })} hint="31 means the last day in shorter months." />
          )}
          <TextField
            label="Time zone"
            value={trigger.schedule.timezone ?? ''}
            placeholder={`${timezone} (workspace)`}
            maxLength={64}
            onChange={(e) => set({ schedule: { ...trigger.schedule!, timezone: e.target.value.trim() || null } })}
            hint="Leave empty to use the workspace’s workflow time zone (Admin → Workflows)."
          />
        </>
      )}
      {trigger.type === 'webhook' && <WebhookVars vars={trigger.variables ?? []} onChange={(variables) => set({ variables })} />}
      {trigger.type === 'webhook' && webhook}
      {trigger.type === 'app_event' && (
        <Select label="Event" value={trigger.eventType ?? ''} onChange={(e) => set({ eventType: e.target.value as any })}>
          {WORKFLOW_EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t} — {APP_EVENT_TYPES[t].description}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}

function WebhookVars({ vars, onChange }: { vars: WebhookVariable[]; onChange: (v: WebhookVariable[]) => void }) {
  const set = (i: number, p: Partial<WebhookVariable>) => onChange(vars.map((v, j) => (j === i ? { ...v, ...p } : v)));
  return (
    <fieldset className="wf-sub">
      <legend className="field-label">Variables the webhook sends (JSON keys)</legend>
      {vars.map((v, i) => (
        <div key={i} className="wf-row-fields">
          <input className="input" aria-label="Variable name" value={v.name} maxLength={40} onChange={(e) => set(i, { name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') })} placeholder="name" />
          <span className="select">
            <select aria-label="Variable type" value={v.type} onChange={(e) => set(i, { type: e.target.value as any })}>
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="boolean">True / false</option>
              <option value="user">Person (id or email)</option>
            </select>
          </span>
          <label className="check">
            <input type="checkbox" checked={!!v.required} onChange={(e) => set(i, { required: e.target.checked })} /> Required
          </label>
          <IconButton size="sm" icon="trash" label={`Remove ${v.name || 'variable'}`} onClick={() => onChange(vars.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...vars, { name: `field${vars.length + 1}`, type: 'text' }])}>
        Add variable
      </Button>
    </fieldset>
  );
}

const FIELD_TYPES: Record<FormFieldType, string> = {
  short_text: 'Short answer',
  long_text: 'Paragraph',
  select: 'Pick one',
  multi_select: 'Pick several',
  user: 'Person',
  channel: 'Channel',
  date: 'Date',
  number: 'Number',
};

function FormFields({ fields, onChange }: { fields: FormField[]; onChange: (f: FormField[]) => void }) {
  const set = (i: number, p: Partial<FormField>) => onChange(fields.map((f, j) => (j === i ? { ...f, ...p } : f)));
  return (
    <fieldset className="wf-sub">
      <legend className="field-label">Questions</legend>
      {fields.map((f, i) => (
        <div key={i} className="wf-question">
          <div className="wf-row-fields">
            <input
              className="input grow"
              aria-label={`Question ${i + 1}`}
              value={f.label}
              maxLength={150}
              onChange={(e) => set(i, { label: e.target.value })}
            />
            <span className="select">
              <select aria-label={`Answer type for question ${i + 1}`} value={f.type} onChange={(e) => set(i, { type: e.target.value as FormFieldType, ...(e.target.value.includes('select') && !f.options?.length ? { options: ['Option 1', 'Option 2'] } : {}) })}>
                {(Object.keys(FIELD_TYPES) as FormFieldType[]).map((t) => (
                  <option key={t} value={t}>
                    {FIELD_TYPES[t]}
                  </option>
                ))}
              </select>
            </span>
            <label className="check">
              <input type="checkbox" checked={!!f.required} onChange={(e) => set(i, { required: e.target.checked })} /> Required
            </label>
            <IconButton size="sm" icon="trash" label={`Remove question ${i + 1}`} onClick={() => onChange(fields.filter((_, j) => j !== i))} />
          </div>
          {(f.type === 'select' || f.type === 'multi_select') && (
            <TextArea label="Options (one per line)" rows={3} value={(f.options ?? []).join('\n')} onChange={(e) => set(i, { options: e.target.value.split('\n').map((o) => o.slice(0, 100)).slice(0, 50) })} />
          )}
          {f.type === 'number' && (
            <div className="wf-row-fields">
              <TextField label="Min" type="number" value={f.min ?? ''} onChange={(e) => set(i, { min: e.target.value === '' ? null : Number(e.target.value) })} />
              <TextField label="Max" type="number" value={f.max ?? ''} onChange={(e) => set(i, { max: e.target.value === '' ? null : Number(e.target.value) })} />
            </div>
          )}
          <span className="muted small">
            Variable: <code>{`{{steps.…${f.id}}}`}</code>
          </span>
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        icon="plus"
        onClick={() => {
          const label = `Question ${fields.length + 1}`;
          onChange([...fields, { id: fieldId(label, fields.map((x) => x.id)), label, type: 'short_text' }]);
        }}
      >
        Add question
      </Button>
    </fieldset>
  );
}

function Headers({ headers, onChange }: { headers: HttpHeader[]; onChange: (h: HttpHeader[]) => void }) {
  const set = (i: number, p: Partial<HttpHeader>) => onChange(headers.map((h, j) => (j === i ? { ...h, ...p } : h)));
  return (
    <fieldset className="wf-sub">
      <legend className="field-label">Headers</legend>
      {headers.map((h, i) => (
        <div key={i} className="wf-row-fields">
          <input className="input" aria-label="Header name" placeholder="Authorization" value={h.name} maxLength={64} onChange={(e) => set(i, { name: e.target.value.replace(/[^A-Za-z0-9-]/g, '') })} />
          {h.secret ? (
            <input
              className="input grow"
              type="password"
              autoComplete="off"
              aria-label={`Secret value for ${h.name || 'header'}`}
              placeholder={h.hasValue ? '•••••••• (saved — type to replace)' : 'Secret value'}
              value={h.newValue ?? ''}
              onChange={(e) => set(i, { newValue: e.target.value })}
            />
          ) : (
            <input className="input grow" aria-label={`Value for ${h.name || 'header'}`} value={h.value ?? ''} maxLength={2000} onChange={(e) => set(i, { value: e.target.value })} />
          )}
          <label className="check" data-tooltip="Stored encrypted, never shown again">
            <input type="checkbox" checked={!!h.secret} onChange={(e) => set(i, e.target.checked ? { secret: true, value: undefined } : { secret: false, newValue: undefined, hasValue: undefined, value: '' })} /> Secret
          </label>
          <IconButton size="sm" icon="trash" label={`Remove header ${h.name}`} onClick={() => onChange(headers.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...headers, { name: '', value: '' }])}>
        Add header
      </Button>
    </fieldset>
  );
}

export function StepEditor({ step, onChange, vars }: { step: WorkflowStep; onChange: (p: Partial<WorkflowStep>) => void; vars: WorkflowVariable[] }) {
  const set = onChange as (p: Record<string, unknown>) => void;
  const body = (() => {
    switch (step.type) {
      case 'send_message':
        return (
          <>
            <ChannelPicker label="Channel" value={step.channelId} vars={vars} onChange={(channelId) => set({ channelId })} />
            <TemplateInput label="Message" multiline value={step.text} vars={vars} onChange={(text) => set({ text })} placeholder="Hi {{trigger.user}}!" hint="Formatting works (*bold*, _italic_, lists). People become @mentions." />
            <MessagePicker label="Reply in a thread (optional)" value={step.threadId ?? ''} vars={vars} onChange={(threadId) => set({ threadId: threadId || undefined })} />
          </>
        );
      case 'send_dm':
        return (
          <>
            <PersonPicker label="Send to" value={step.userId} vars={vars} onChange={(userId) => set({ userId })} />
            <TemplateInput label="Message" multiline value={step.text} vars={vars} onChange={(text) => set({ text })} />
          </>
        );
      case 'form':
        return <FormEditor step={step} set={set} vars={vars} />;
      case 'add_to_channel':
        return (
          <>
            <PersonPicker label="Person" value={step.userId} vars={vars} onChange={(userId) => set({ userId })} />
            <ChannelPicker label="Channel" value={step.channelId} vars={vars} onChange={(channelId) => set({ channelId })} />
          </>
        );
      case 'reminder':
        return (
          <>
            <PersonPicker label="Remind" value={step.userId} vars={vars} onChange={(userId) => set({ userId })} />
            <TemplateInput label="About" value={step.text} vars={vars} onChange={(text) => set({ text })} maxLength={1000} />
            <Delay amount={step.amount} unit={step.unit} onChange={set} prefix="In" />
          </>
        );
      case 'add_reaction':
        return (
          <>
            <MessagePicker label="Message" value={step.messageId} vars={vars} onChange={(messageId) => set({ messageId })} />
            <TextField label="Emoji" value={step.emoji} maxLength={32} onChange={(e) => set({ emoji: e.target.value.trim() })} />
          </>
        );
      case 'set_topic':
        return (
          <>
            <ChannelPicker label="Channel" value={step.channelId} vars={vars} onChange={(channelId) => set({ channelId })} />
            <TemplateInput label="New topic" value={step.topic} vars={vars} onChange={(topic) => set({ topic })} maxLength={250} />
          </>
        );
      case 'action_item':
        return (
          <>
            <ChannelPicker label="Post in" value={step.channelId} vars={vars} onChange={(channelId) => set({ channelId })} />
            <TemplateInput label="What needs doing" multiline value={step.text} vars={vars} onChange={(text) => set({ text })} />
            <PersonPicker label="Assign to" value={step.assigneeIds} vars={vars} onChange={(assigneeIds) => set({ assigneeIds })} />
            <TextField label="Due in (days, optional)" type="number" min={0} max={365} value={step.dueInDays ?? ''} onChange={(e) => set({ dueInDays: e.target.value === '' ? null : Number(e.target.value) })} />
          </>
        );
      case 'add_list_row':
        return <ListRowEditor listId={step.listId} values={step.values} vars={vars} onChange={set} />;
      case 'http':
        return (
          <>
            <div className="wf-row-fields">
              <Select label="Method" value={step.method} onChange={(e) => set({ method: e.target.value })}>
                {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </Select>
              <div className="grow">
                <TemplateInput label="URL" value={step.url} vars={vars} onChange={(url) => set({ url })} maxLength={2000} placeholder="https://hooks.zapier.com/…" />
              </div>
            </div>
            <Headers headers={step.headers} onChange={(headers) => set({ headers })} />
            {step.method !== 'GET' && step.method !== 'DELETE' && (
              <TemplateInput label="JSON body" multiline value={step.body ?? ''} vars={vars} onChange={(b) => set({ body: b })} maxLength={20000} hint="Variables are escaped for JSON. Must be valid JSON once filled in." />
            )}
            <p className="muted small">
              Private and internal addresses are blocked. Failed requests (network errors, 429, 5xx) are retried twice. Later steps can use the reply as <code>{`{{steps.${step.id}.body.field}}`}</code>.
            </p>
          </>
        );
      case 'branch':
        return (
          <>
            <VariableSelect label="If" value={step.left} vars={vars} onChange={(left) => set({ left })} />
            <Select label="Condition" value={step.op} onChange={(e) => set({ op: e.target.value as ConditionOp })}>
              {(Object.keys(CONDITION_OPS) as ConditionOp[]).map((o) => (
                <option key={o} value={o}>
                  {CONDITION_OPS[o]}
                </option>
              ))}
            </Select>
            {step.op !== 'is_empty' && step.op !== 'is_not_empty' && <TemplateInput label="Value" value={step.right} vars={vars} onChange={(right) => set({ right })} maxLength={500} />}
            <p className="muted small">Add steps under “Then” and “Otherwise” on the left. Text compares ignore case; numbers compare as numbers.</p>
          </>
        );
      case 'delay':
        return <Delay amount={step.amount} unit={step.unit} onChange={set} prefix="Wait" />;
      case 'approval':
        return (
          <>
            <PersonPicker label="Approver" value={step.approverId} vars={vars} onChange={(approverId) => set({ approverId })} />
            <TemplateInput label="Request" multiline value={step.text} vars={vars} onChange={(text) => set({ text })} />
            <p className="muted small">The approver gets a DM with Approve / Deny. Steps under “If approved” and “If denied” run on the answer.</p>
          </>
        );
    }
  })();
  return (
    <div className="wf-editor form">
      <h3>
        <span aria-hidden>{STEP_INFO[step.type].emoji}</span> {STEP_INFO[step.type].label}
      </h3>
      {body}
    </div>
  );
}

function Delay({ amount, unit, onChange, prefix }: { amount: number; unit: string; onChange: (p: Record<string, unknown>) => void; prefix: string }) {
  return (
    <div className="wf-row-fields">
      <TextField label={prefix} type="number" min={1} value={amount} onChange={(e) => onChange({ amount: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
      <Select label="Unit" value={unit} onChange={(e) => onChange({ unit: e.target.value })}>
        <option value="minutes">minutes</option>
        <option value="hours">hours</option>
        <option value="days">days</option>
      </Select>
    </div>
  );
}

function FormEditor({ step, set, vars }: { step: FormStep; set: (p: Record<string, unknown>) => void; vars: WorkflowVariable[] }) {
  return (
    <>
      <TextField label="Form title" value={step.title} maxLength={150} onChange={(e) => set({ title: e.target.value })} />
      <Field label="Who answers">
        <span className="wf-seg" role="radiogroup" aria-label="Who answers">
          {(['person', 'channel'] as const).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={step.audience === a} className={`btn sm ${step.audience === a ? 'primary' : ''}`} onClick={() => set({ audience: a, postResponses: a === 'channel' ? 'thread' : 'none' })}>
              {a === 'person' ? 'One person (the run waits)' : 'Anyone in a channel'}
            </button>
          ))}
        </span>
      </Field>
      {step.audience === 'person' ? (
        <PersonPicker label="Person" value={step.userId ?? ''} vars={vars} onChange={(userId) => set({ userId })} hint="The person who started a shortcut sees the form right away; anyone else gets a DM with a button." />
      ) : (
        <>
          <ChannelPicker label="Post the form in" value={step.channelId ?? ''} vars={vars} onChange={(channelId) => set({ channelId })} />
          <TemplateInput label="Message with the button" value={step.prompt ?? ''} vars={vars} onChange={(prompt) => set({ prompt })} maxLength={1000} />
        </>
      )}
      <FormFields fields={step.fields} onChange={(fields) => set({ fields })} />
      <TextField label="Submit button" value={step.submitLabel ?? ''} maxLength={40} placeholder="Submit" onChange={(e) => set({ submitLabel: e.target.value })} />
      <Select label="Post each response" value={step.postResponses ?? 'none'} onChange={(e) => set({ postResponses: e.target.value })}>
        <option value="none">Don’t post (use the answers in later steps)</option>
        <option value="channel">In a channel</option>
        {step.audience === 'channel' && <option value="thread">In the form’s thread</option>}
      </Select>
      {step.postResponses === 'channel' && <ChannelPicker label="Responses channel" value={step.postChannelId ?? ''} vars={vars} onChange={(postChannelId) => set({ postChannelId })} />}
    </>
  );
}

export { Switch };

/** collab: “Add a row to a List” — pick a list you can edit, then a template per column. */
function ListRowEditor({ listId, values, vars, onChange }: { listId: string; values: Record<string, string>; vars: WorkflowVariable[]; onChange: (p: Record<string, unknown>) => void }) {
  const { wid } = useWorkspace();
  const [lists, setLists] = useState<{ id: string; title: string; level: string }[] | null>(null);
  const [list, setList] = useState<List | null>(null);
  useEffect(() => {
    api.collabLibrary(wid).then((r) => setLists(r.lists.map((l) => ({ id: l.id, title: l.title, level: l.level }))), () => setLists([]));
  }, [wid]);
  useEffect(() => {
    setList(null);
    if (listId) api.getList(wid, listId).then((r) => setList(r.list), () => setList(null));
  }, [wid, listId]);
  const editable = (lists ?? []).filter((l) => l.level === 'edit');
  return (
    <>
      <Select label="List" value={listId} onChange={(e) => onChange({ listId: e.target.value, values: {} })}>
        <option value="">{lists === null ? 'Loading…' : editable.length ? 'Choose a list' : 'No lists you can edit'}</option>
        {editable.map((l) => (
          <option key={l.id} value={l.id}>
            {l.title}
          </option>
        ))}
      </Select>
      {list &&
        list.columns.map((c) => (
          <TemplateInput
            key={c.id}
            label={`${c.name}${c.type === 'select' ? ` (${(c.options ?? []).map((o) => o.label).join(' / ')})` : c.type === 'person' ? ' (a person variable)' : c.type === 'date' ? ' (YYYY-MM-DD)' : c.type === 'checkbox' ? ' (yes / no)' : ''}`}
            value={values[c.id] ?? ''}
            vars={vars}
            maxLength={2000}
            onChange={(v) => onChange({ values: { ...values, [c.id]: v } })}
          />
        ))}
      <p className="hint">The row is added as you (the person the workflow runs as), so you need to be able to edit the list.</p>
    </>
  );
}
