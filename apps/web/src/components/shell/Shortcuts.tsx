import { useEffect } from 'react';

/**
 * Shell hotkeys: Cmd/Ctrl+/ (and the palette's "Keyboard shortcuts" command) open the list;
 * Cmd/Ctrl+K jumps, Cmd/Ctrl+Shift+F searches, Cmd/Ctrl+, opens preferences.
 */
export function ShellHotkeys({ onShortcuts, onPalette, onPreferences }: { onShortcuts: () => void; onPalette: (mode: 'jump' | 'search') => void; onPreferences: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === '/') onShortcuts();
      else if (k === 'k' && !e.shiftKey) onPalette('jump');
      else if (k === 'f' && e.shiftKey) onPalette('search');
      else if (k === ',' && !e.shiftKey) onPreferences();
      else return;
      e.preventDefault();
    };
    const open = () => onShortcuts();
    window.addEventListener('keydown', f);
    window.addEventListener('huddle:shortcuts', open);
    return () => {
      window.removeEventListener('keydown', f);
      window.removeEventListener('huddle:shortcuts', open);
    };
  }, [onShortcuts, onPalette, onPreferences]);
  return null;
}
