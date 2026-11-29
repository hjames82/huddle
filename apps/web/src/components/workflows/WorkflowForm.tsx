import { useEffect, useState } from 'react';
import { validateFormValues, type FormField, type WorkflowFormRequest } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Modal } from '../Modal';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { useToast } from '../ui/Toast';

/**
 * Forms from workflows: a modal that renders the form's questions and submits the answers.
 * Opened from a workflow button (Blocks → `huddle:workflow-form` event), right after starting a
 * shortcut, or from Workflows → "Waiting for you".
 */

export const WORKFLOW_FORM_EVENT = 'huddle:workflow-form';

/** Ask the host to open a form (any component can call this). */
export function openWorkflowForm(form: WorkflowFormRequest) {
  window.dispatchEvent(new CustomEvent(WORKFLOW_FORM_EVENT, { detail: form }));
}

/** Mounted once in the workspace layout. */
export function WorkflowFormHost() {
  const [form, setForm] = useState<WorkflowFormRequest | null>(null);
  useEffect(() => {
    const f = (e: Event) => setForm((e as CustomEvent<WorkflowFormRequest>).detail);
    window.addEventListener(WORKFLOW_FORM_EVENT, f);
    return () => window.removeEventListener(WORKFLOW_FORM_EVENT, f);
  }, []);
  if (!form) return null;
  return <WorkflowFormModal key={`${form.runId}:${form.stepId}`} form={form} onClose={() => setForm(null)} onNext={(n) => setForm(n)} />;
}

function initialValues(fields: FormField[], previous?: Record<string, unknown> | null) {
  const v: Record<string, unknown> = {};
  for (const f of fields) v[f.id] = previous?.[f.id] ?? (f.type === 'multi_select' ? [] : '');
  return v;
}

export function WorkflowFormModal({ form, onClose, onNext }: { form: WorkflowFormRequest; onClose: () => void; onNext?: (next: WorkflowFormRequest) => void }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(form.fields, form.previous));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (id: string, v: unknown) => {
    setValues((x) => ({ ...x, [id]: v }));
    setErrors(({ [id]: _gone, ...rest }) => rest);
  };

  async function submit() {
    const check = validateFormValues(form.fields, values);
    setErrors(check.errors);
    if (!check.ok) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.submitWorkflowForm(wid, form.runId, form.stepId, check.values);
      toast(`Sent to ${form.workflowName}`, 'success');
      if (r.next && onNext) onNext(r.next);
      else onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={form.title}
      subtitle={
        <span>
          {form.workflowEmoji ?? '⚡'} {form.workflowName}
        </span>
      }
      onClose={onClose}
      className="wf-form-modal"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={submit}>
            {busy ? 'Sending…' : form.submitLabel}
          </Button>
        </>
      }
    >
      <form
        className="form wf-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {err && <div className="error-box">{err}</div>}
        {form.previous && <p className="muted small">You answered this before; sending again updates your answer.</p>}
        {form.fields.map((f, i) => (
          <FormFieldInput key={f.id} field={f} value={values[f.id]} error={errors[f.id]} autoFocus={i === 0} onChange={(v) => set(f.id, v)} />
        ))}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function FormFieldInput({ field: f, value, error, onChange, autoFocus }: { field: FormField; value: unknown; error?: string; onChange: (v: unknown) => void; autoFocus?: boolean }) {
  const { members, channels } = useWorkspace();
  const label = (
    <>
      {f.label}
      {f.required && <span className="wf-required" aria-hidden> *</span>}
    </>
  );
  const common = { 'aria-invalid': !!error || undefined, 'aria-required': f.required || undefined, autoFocus, placeholder: f.placeholder };
  switch (f.type) {
    case 'long_text':
      return (
        <Field label={label} error={error}>
          <textarea className="input" rows={4} value={String(value ?? '')} maxLength={f.maxLength ?? 3000} onChange={(e) => onChange(e.target.value)} {...common} />
        </Field>
      );
    case 'number':
      return (
        <Field label={label} error={error}>
          <input className="input" type="number" inputMode="decimal" value={String(value ?? '')} min={f.min ?? undefined} max={f.max ?? undefined} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} {...common} />
        </Field>
      );
    case 'date':
      return (
        <Field label={label} error={error}>
          <input className="input" type="date" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} {...common} />
        </Field>
      );
    case 'select':
      return (
        <Field label={label} error={error}>
          <span className="select">
            <select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} {...common}>
              <option value="">Choose…</option>
              {(f.options ?? []).filter(Boolean).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </span>
        </Field>
      );
    case 'multi_select': {
      const list = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset className="field wf-multi" aria-invalid={!!error || undefined}>
          <legend className="field-label">{label}</legend>
          <div className="wf-chips">
            {(f.options ?? []).map((o) => (
              <label key={o} className={`chip-toggle ${list.includes(o) ? 'on' : ''}`}>
                <input type="checkbox" checked={list.includes(o)} onChange={(e) => onChange(e.target.checked ? [...list, o] : list.filter((x) => x !== o))} />
                {o}
              </label>
            ))}
          </div>
          {error && <span className="error-text small">{error}</span>}
        </fieldset>
      );
    }
    case 'user':
      return (
        <Field label={label} error={error}>
          <span className="select">
            <select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} {...common}>
              <option value="">Choose a person…</option>
              {members
                .filter((m) => !m.deactivated)
                .sort((a, b) => a.displayName.localeCompare(b.displayName))
                .map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName}
                  </option>
                ))}
            </select>
          </span>
        </Field>
      );
    case 'channel':
      return (
        <Field label={label} error={error}>
          <span className="select">
            <select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} {...common}>
              <option value="">Choose a channel…</option>
              {channels
                .filter((c) => c.kind === 'public' || c.kind === 'private')
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
            </select>
          </span>
        </Field>
      );
    default:
      return (
        <Field label={label} error={error}>
          <input className="input" value={String(value ?? '')} maxLength={f.maxLength ?? 150} onChange={(e) => onChange(e.target.value)} {...common} />
        </Field>
      );
  }
}
