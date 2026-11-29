import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Modal } from '../Modal';

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Require typing this exact text first (e.g. the workspace name before deleting it). */
  typeToConfirm?: string;
}

type Ask = (o: ConfirmOptions) => Promise<boolean>;
const Ctx = createContext<Ask>(async () => false);

/** `const ask = useConfirm(); if (!(await ask({ title: 'Delete?' }))) return;` — a styled, accessible confirm(). */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<ConfirmOptions | null>(null);
  const [typed, setTyped] = useState('');
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const ask = useCallback<Ask>(
    (o) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setTyped('');
        setOpen(o);
      }),
    [],
  );
  const done = (v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    setOpen(null);
  };
  const blocked = !!open?.typeToConfirm && typed.trim() !== open.typeToConfirm;
  return (
    <Ctx.Provider value={ask}>
      {children}
      {open && (
        <Modal
          title={open.title}
          size="sm"
          onClose={() => done(false)}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => done(false)}>
                {open.cancelLabel ?? 'Cancel'}
              </button>
              <button type="button" className={`btn ${open.danger ? 'danger' : 'primary'}`} disabled={blocked} data-autofocus={open.typeToConfirm ? undefined : true} onClick={() => done(true)}>
                {open.confirmLabel ?? 'OK'}
              </button>
            </>
          }
        >
          {open.body && <div className="confirm-text">{open.body}</div>}
          {open.typeToConfirm && (
            <label className="field confirm-type">
              <span className="field-label">
                Type <b>{open.typeToConfirm}</b> to confirm
              </span>
              <input
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !blocked && done(true)}
              />
            </label>
          )}
        </Modal>
      )}
    </Ctx.Provider>
  );
}

export const useConfirm = () => useContext(Ctx);
