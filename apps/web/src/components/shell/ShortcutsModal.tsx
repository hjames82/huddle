import { SHORTCUTS } from '@huddle/shared';
import { Modal } from '../Modal';

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  // chan: one registry (shared SHORTCUTS) for the bindings and this list.
  const groups = SHORTCUT_GROUPS.map((g) => [g, SHORTCUTS.filter((x) => x.group === g)] as const);
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} size="lg">
      <div className="shortcut-groups">
        {groups.map(([g, rows]) => (
          <section key={g} aria-label={g}>
            <h3 className="shortcut-group">{g}</h3>
            <dl className="shortcuts">
              {rows.map((r) => (
                <div key={r.id} className="shortcut-row">
                  <dt>{r.label}</dt>
                  <dd>
                    {r.keys.map((k) => (
                      <kbd key={k}>{k === 'Mod' ? mod : k === 'Alt' && mod === '⌘' ? '⌥' : k}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="hint">Shortcuts that type text (like ↑ and Esc) only work when the message box is empty or not focused. Some browsers keep a few combinations for themselves.</p>
    </Modal>
  );
}

const SHORTCUT_GROUPS = ['Navigation', 'Messages', 'Formatting', 'Help'] as const;


