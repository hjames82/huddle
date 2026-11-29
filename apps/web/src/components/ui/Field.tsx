import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

/** Label + control + hint/error, laid out by `.field`. */
export function Field({ label, hint, error, children, inline }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; inline?: boolean }) {
  return (
    <label className={`field ${inline ? 'inline' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && !error && <span className="hint">{hint}</span>}
      {error && <span className="error-text small">{error}</span>}
    </label>
  );
}

export function TextField({ label, hint, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode; error?: ReactNode }) {
  return (
    <Field label={label} hint={hint} error={error}>
      <input className="input" aria-invalid={!!error || undefined} {...rest} />
    </Field>
  );
}

export function TextArea({ label, hint, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <textarea className="input" {...rest} />
    </Field>
  );
}

export function Select({ label, hint, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label?: ReactNode; hint?: ReactNode }) {
  const sel = (
    <span className="select">
      <select {...rest}>{children}</select>
    </span>
  );
  if (!label) return sel;
  return (
    <Field label={label} hint={hint}>
      {sel}
    </Field>
  );
}

/** On/off switch (role="switch"). */
export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

/** A settings row: title + description on the left, a control on the right. */
export function SettingRow({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="setting-row" aria-labelledby={id}>
      <div>
        <b id={id}>{title}</b>
        {description && <div className="hint">{description}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
