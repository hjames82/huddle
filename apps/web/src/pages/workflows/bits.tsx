import { useMemo, useRef, type ReactNode } from 'react';
import { TEMPLATE_RE, type VarType, type WorkflowRunStatus, type WorkflowVariable } from '@huddle/shared';
import { useWorkspace } from '../../state/workspace';
import { Field } from '../../components/ui/Field';
import { Menu, type MenuEntry } from '../../components/ui/Menu';
import { Icon } from '../../components/ui/Icon';

/** Workflow builder building blocks: run status, pickers that accept a value or a variable, template inputs. */

const STATUS: Record<WorkflowRunStatus, { label: string; tone: string }> = {
  queued: { label: 'Queued', tone: '' },
  running: { label: 'Running', tone: 'accent' },
  waiting: { label: 'Waiting', tone: 'warn' },
  succeeded: { label: 'Succeeded', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: '' },
};

export function RunStatus({ status }: { status: WorkflowRunStatus }) {
  const s = STATUS[status];
  return <span className={`tag wf-status ${s.tone}`}>{s.label}</span>;
}

export const isVar = (v: string | undefined | null) => !!v && /^\{\{.+\}\}$/.test(v.trim());
const token = (path: string) => `{{${path}}}`;

/** Replace {{tokens}} with their labels, for a readable preview. */
export function previewTemplate(tpl: string, vars: WorkflowVariable[]): ReactNode[] {
  const labels = new Map(vars.map((v) => [v.path, v.label]));
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of tpl.matchAll(TEMPLATE_RE)) {
    if (m.index! > last) out.push(tpl.slice(last, m.index));
    const label = labels.get(m[1]) ?? (m[1].includes('.body.') ? m[1].split('.body.')[1] : null);
    out.push(
      <span key={m.index} className={`wf-var-chip ${label ? '' : 'bad'}`}>
        {label ?? m[1]}
      </span>,
    );
    last = m.index! + m[0].length;
  }
  if (last < tpl.length) out.push(tpl.slice(last));
  return out;
}

function varMenu(vars: WorkflowVariable[], onPick: (v: WorkflowVariable) => void): MenuEntry[] {
  if (!vars.length) return [{ label: <span className="muted">No variables yet</span>, disabled: true, ariaLabel: 'No variables yet' }];
  const groups = [...new Set(vars.map((v) => v.group))];
  return groups.flatMap((g) => [{ heading: g }, ...vars.filter((v) => v.group === g).map((v) => ({ label: v.label, hint: v.type, onSelect: () => onPick(v) }))]);
}

/** Text with {{variables}}: an input/textarea, an "Insert variable" menu, and a preview. */
export function TemplateInput({
  label,
  value,
  onChange,
  vars,
  multiline,
  placeholder,
  hint,
  maxLength = 4000,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  vars: WorkflowVariable[];
  multiline?: boolean;
  placeholder?: string;
  hint?: ReactNode;
  maxLength?: number;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const insert = (v: WorkflowVariable) => {
    const el = ref.current;
    const t = token(v.path);
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + t + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + t.length, start + t.length);
    });
  };
  const hasVars = new RegExp(TEMPLATE_RE.source).test(value);
  return (
    <div className="wf-template-input">
      <div className="wf-template-head">
        <span className="field-label">{label}</span>
        <Menu label={`Insert a variable into ${label}`} className="btn sm ghost wf-insert" items={() => varMenu(vars, insert)} align="end" width={300} tooltip={false}>
          <Icon name="plus" size={12} /> Variable
        </Menu>
      </div>
      {multiline ? (
        <textarea ref={ref} className="input" rows={3} value={value} maxLength={maxLength} placeholder={placeholder} aria-label={label} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input ref={ref} className="input" value={value} maxLength={maxLength} placeholder={placeholder} aria-label={label} onChange={(e) => onChange(e.target.value)} />
      )}
      {hasVars && <div className="wf-preview small">{previewTemplate(value, vars)}</div>}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

/** Pick a fixed value, or a variable of the right type. */
function RefPicker({
  label,
  value,
  onChange,
  vars,
  types,
  options,
  empty,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  vars: WorkflowVariable[];
  types: VarType[];
  options: { value: string; label: string }[];
  empty: string;
  hint?: ReactNode;
}) {
  const fitting = vars.filter((v) => types.includes(v.type));
  const known = !value || options.some((o) => o.value === value) || fitting.some((v) => token(v.path) === value);
  return (
    <Field label={label} hint={hint}>
      <span className="select">
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
          <option value="">{empty}</option>
          {fitting.length > 0 && (
            <optgroup label="From earlier in the workflow">
              {fitting.map((v) => (
                <option key={v.path} value={token(v.path)}>
                  {v.label}
                </option>
              ))}
            </optgroup>
          )}
          {options.length > 0 && (
            <optgroup label={types.includes('channel') ? 'Channels' : 'People'}>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          )}
          {!known && <option value={value}>{value}</option>}
        </select>
      </span>
    </Field>
  );
}

export function ChannelPicker(p: { label: string; value: string; onChange: (v: string) => void; vars?: WorkflowVariable[]; hint?: ReactNode; allowVars?: boolean }) {
  const { channels } = useWorkspace();
  const options = useMemo(
    () => channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && !c.isArchived).map((c) => ({ value: c.id, label: `${c.kind === 'private' ? '🔒 ' : '#'}${c.name}` })),
    [channels],
  );
  return <RefPicker {...p} vars={p.allowVars === false ? [] : (p.vars ?? [])} types={['channel']} options={options} empty="Choose a channel…" />;
}

export function PersonPicker(p: { label: string; value: string; onChange: (v: string) => void; vars: WorkflowVariable[]; hint?: ReactNode }) {
  const { members } = useWorkspace();
  const options = useMemo(
    () =>
      members
        .filter((m) => !m.deactivated)
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .map((m) => ({ value: m.userId, label: m.displayName })),
    [members],
  );
  return <RefPicker {...p} types={['user']} options={options} empty="Choose a person…" />;
}

export function MessagePicker(p: { label: string; value: string; onChange: (v: string) => void; vars: WorkflowVariable[]; hint?: ReactNode }) {
  return <RefPicker {...p} types={['message']} options={[]} empty="Choose a message…" />;
}

/** A variable (any type) or nothing — for conditions. */
export function VariableSelect({ label, value, onChange, vars }: { label: string; value: string; onChange: (v: string) => void; vars: WorkflowVariable[] }) {
  return (
    <Field label={label}>
      <span className="select">
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
          <option value="">Choose a value…</option>
          {[...new Set(vars.map((v) => v.group))].map((g) => (
            <optgroup key={g} label={g}>
              {vars
                .filter((v) => v.group === g)
                .map((v) => (
                  <option key={v.path} value={token(v.path)}>
                    {v.label}
                  </option>
                ))}
            </optgroup>
          ))}
          {value && !vars.some((v) => token(v.path) === value) && <option value={value}>{value}</option>}
        </select>
      </span>
    </Field>
  );
}
