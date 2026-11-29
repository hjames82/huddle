import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { maskedSecret, VALUE_SOURCE_LABELS, type SecretStatus, type ValueSource } from '@huddle/shared';
import { errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { Button, IconButton } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';

/** Load something once (and on demand), with loading and error state. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const live = useRef(0);
  const reload = useCallback(() => {
    const id = ++live.current;
    setLoading(true);
    return fn()
      .then((d) => {
        if (id === live.current) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => id === live.current && setError(errMsg(e)))
      .finally(() => id === live.current && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/** "Set here" / "From .env" / "Not set". */
export function SourceTag({ source, noneLabel }: { source: ValueSource; noneLabel?: string }) {
  if (source === 'none' && noneLabel) return <Tag>{noneLabel}</Tag>;
  return <Tag tone={source === 'db' ? 'accent' : source === 'env' ? undefined : 'warn'}>{VALUE_SOURCE_LABELS[source]}</Tag>;
}

export function StatusDot({ tone }: { tone: 'ok' | 'warn' | 'bad' | 'off' }) {
  return <span className={`status-dot ${tone === 'off' ? '' : tone}`} aria-hidden />;
}

export function When({ iso, empty = 'Never' }: { iso: string | null | undefined; empty?: string }) {
  if (!iso) return <span className="muted">{empty}</span>;
  return <span title={fullLabel(iso)}>{relLabel(iso)}</span>;
}

/**
 * A write-only secret: shows "•••• a1b2" and where it comes from, never the value. Replace opens a
 * password field; Clear removes the saved value (an .env value, if any, applies again).
 */
export function SecretField({
  label,
  status,
  placeholder,
  onSave,
}: {
  label: string;
  status: SecretStatus & { source: ValueSource };
  placeholder?: string;
  onSave: (value: string | null) => Promise<void>;
}) {
  const ask = useConfirm();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(v: string | null) {
    setBusy(true);
    setErr(null);
    try {
      await onSave(v);
      setEditing(false);
      setValue('');
      toast(v ? `${label} saved` : `${label} cleared`, 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  if (editing)
    return (
      <form
        className="secret-edit"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) save(value.trim());
        }}
      >
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          aria-label={`New ${label}`}
          placeholder={placeholder ?? `Paste the new ${label}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button variant="ghost" size="sm" onClick={() => (setEditing(false), setValue(''), setErr(null))}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" type="submit" disabled={!value.trim() || busy}>
          Save
        </Button>
        {err && <span className="error-text small">{err}</span>}
      </form>
    );

  return (
    <div className="secret-field">
      {status.set && (
        <span className="secret-value" title={status.updatedAt ? `Saved ${fullLabel(status.updatedAt)}${status.updatedBy ? ` by ${status.updatedBy}` : ''}` : undefined}>
          {maskedSecret(status)}
        </span>
      )}
      <SourceTag source={status.source} />
      <Button size="sm" onClick={() => setEditing(true)}>
        {status.set ? 'Replace' : 'Add'}
      </Button>
      {status.source === 'db' && (
        <Button
          size="sm"
          variant="danger-ghost"
          disabled={busy}
          onClick={async () => {
            if (await ask({ title: `Clear the ${label}?`, body: 'The saved value is deleted. If the .env file has one, that is used again.', confirmLabel: 'Clear', danger: true })) save(null);
          }}
        >
          Clear
        </Button>
      )}
      {err && <span className="error-text small">{err}</span>}
    </div>
  );
}

/** Side panel for details (workspaces, users). Escape and the backdrop close it. */
export function Drawer({ title, subtitle, onClose, children }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const f = (e: KeyboardEvent) => {
      // Let dialogs opened from the drawer (confirmations) handle Escape themselves.
      if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close.current();
    };
    window.addEventListener('keydown', f);
    return () => {
      window.removeEventListener('keydown', f);
      opener?.focus?.({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close.current()}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1} ref={ref}>
        <div className="drawer-head">
          <div className="grow">
            <h2>{title}</h2>
            {subtitle && <div className="hint">{subtitle}</div>}
          </div>
          <IconButton label="Close" icon="close" onClick={() => close.current()} />
        </div>
        <div className="drawer-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return <div className="pager">{total.toLocaleString()} total</div>;
  return (
    <div className="pager">
      <span>
        {((page - 1) * pageSize + 1).toLocaleString()}–{Math.min(total, page * pageSize).toLocaleString()} of {total.toLocaleString()}
      </span>
      <div className="grow" />
      <Button size="sm" icon="back" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <Button size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  );
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
