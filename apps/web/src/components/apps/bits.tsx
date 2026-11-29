import { useState, type ReactNode } from 'react';
import { SCOPE_GROUPS, SCOPES, type Scope } from '@huddle/shared';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';

/** Copy a value with feedback. */
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      icon={done ? 'check' : 'copy'}
      onClick={() =>
        navigator.clipboard
          ?.writeText(value)
          .then(() => (setDone(true), window.setTimeout(() => setDone(false), 1500)))
          .catch(() => {})
      }
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

/** A secret shown once: monospace, copyable, with a clear warning. */
export function SecretOnce({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="secret-once" role="status">
      <div className="secret-once-head">
        <Icon name="key" size={16} />
        <b>{label}</b>
        <span className="muted small">Copy it now — it won’t be shown again.</span>
      </div>
      <div className="secret-once-row">
        <code className="secret-once-value" data-testid="secret-value">
          {value}
        </code>
        <CopyButton value={value} />
      </div>
      {children}
    </div>
  );
}

/** A read-only value with a copy button (client id, URLs). */
export function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="copy-field">
      <span className="field-label">{label}</span>
      <div className="copy-field-row">
        <code>{value}</code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}

/** Grouped scope checkboxes. */
export function ScopePicker({ value, onChange, exclude = [], disabled }: { value: Scope[]; onChange: (v: Scope[]) => void; exclude?: Scope[]; disabled?: boolean }) {
  const toggle = (s: Scope) => onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s]);
  return (
    <div className="scope-picker">
      {SCOPE_GROUPS.map((g) => {
        const list = g.scopes.filter((s) => !exclude.includes(s));
        if (!list.length) return null;
        return (
          <fieldset key={g.label} className="scope-group">
            <legend>{g.label}</legend>
            {list.map((s) => (
              <label key={s} className="scope-row">
                <input type="checkbox" checked={value.includes(s)} disabled={disabled} onChange={() => toggle(s)} />
                <span>
                  <code>{s}</code>
                  <span className="hint">{SCOPES[s]}</span>
                </span>
              </label>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}

/** Scope chips. */
export function ScopeChips({ scopes }: { scopes: string[] }) {
  if (!scopes.length) return <span className="muted small">No permissions</span>;
  return (
    <span className="scope-chips">
      {scopes.map((s) => (
        <code key={s} className="scope-chip" title={(SCOPES as Record<string, string>)[s]}>
          {s}
        </code>
      ))}
    </span>
  );
}
