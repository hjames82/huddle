import { useState } from 'react';
import { paletteFor, THEMES, type ColorMode, type Density, type ThemeName } from '@huddle/shared';
import { errMsg } from '../lib/api';
import { useAppearance } from '../state/appearance';
import { Modal } from './Modal';
import { Icon, type IconName } from './ui/Icon';
import { Segmented } from './ui/Tabs';
import { NotificationPrefsPanel } from './NotificationPrefs';
import { SecurityPanel } from './Security';
import { useToast } from './ui/Toast';
import { GifPrefsSection } from './Gif';
import { MyDataPanel } from './MyData';

export type PrefsSection = 'appearance' | 'notifications' | 'account' | 'data';

const SECTIONS: [PrefsSection, string, IconName][] = [
  ['notifications', 'Notifications', 'bell'],
  ['appearance', 'Appearance', 'sun'],
  ['account', 'Account & security', 'shield'],
  ['data', 'Your data', 'archive'], // dataio
];

/** Preferences: notifications, appearance (theme, colour mode, density) and account security. */
export function PreferencesModal({ onClose, initial = 'appearance' }: { onClose: () => void; initial?: PrefsSection }) {
  const [section, setSection] = useState<PrefsSection>(initial);
  return (
    <Modal title="Preferences" onClose={onClose} size="xl" bodyClassName="prefs-body">
      <div className="prefs">
        <nav className="prefs-nav" aria-label="Preference sections">
          {SECTIONS.map(([id, label, icon]) => (
            <button key={id} type="button" className={`prefs-nav-item ${section === id ? 'on' : ''}`} aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </nav>
        <div className="prefs-main">
          {section === 'appearance' && <AppearancePanel />}
          {section === 'notifications' && <NotificationPrefsPanel onClose={onClose} />}
          {section === 'account' && <SecurityPanel />}
          {section === 'data' && <MyDataPanel />}
        </div>
      </div>
    </Modal>
  );
}

/** A miniature of the look in the mode you're using: navigation, list, conversation and accent. */
function ThemePreview({ name, dark }: { name: ThemeName; dark: boolean }) {
  const p = paletteFor(name, dark);
  return (
    <span className="theme-preview" aria-hidden style={{ background: p.bg, borderColor: p.line }}>
      <span className="tp-side" style={{ background: p.nav, borderColor: p.navLine }}>
        <span className="tp-line" style={{ background: p.navText }} />
        <span className="tp-active" style={{ background: p.navActive }}>
          <span className="tp-dot" style={{ background: p.hot }} />
        </span>
        <span className="tp-line short" style={{ background: p.navText }} />
        <span className="tp-line" style={{ background: p.navText }} />
      </span>
      <span className="tp-main" style={{ background: p.surface }}>
        <span className="tp-msg" style={{ background: p.text }} />
        <span className="tp-msg short" style={{ background: p.muted }} />
        <span className="tp-pill" style={{ background: p.accentSoft, borderColor: p.accent }} />
        <span className="tp-send" style={{ background: p.accent }} />
      </span>
    </span>
  );
}

export function AppearancePanel() {
  const { prefs, update, resolvedMode } = useAppearance();
  const toast = useToast();
  const set = (p: Parameters<typeof update>[0]) => update(p).catch((e) => toast(`Saved on this device only: ${errMsg(e)}`, 'error'));
  return (
    <div className="appearance">
      <section>
        <h3>Look</h3>
        <p className="hint">Colours for the whole app — navigation, lists, messages and the accent. Syncs to your other devices.</p>
        <div className="theme-grid" role="radiogroup" aria-label="Look">
          {(Object.keys(THEMES) as ThemeName[]).map((name) => (
            <button key={name} type="button" role="radio" aria-checked={prefs.theme === name} className={`theme-swatch ${prefs.theme === name ? 'on' : ''}`} onClick={() => set({ theme: name })}>
              <ThemePreview name={name} dark={resolvedMode === 'dark'} />
              <span className="theme-name">
                {prefs.theme === name && <Icon name="checkCircle" size={16} />}
                {THEMES[name].label}
              </span>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>Colour mode</h3>
        <p className="hint">System follows your device's light or dark setting.</p>
        <Segmented<ColorMode>
          label="Colour mode"
          value={prefs.colorMode}
          onChange={(v) => set({ colorMode: v })}
          items={[
            { id: 'light', label: 'Light', icon: 'sun' },
            { id: 'dark', label: 'Dark', icon: 'moon' },
            { id: 'system', label: 'System', icon: 'monitor' },
          ]}
        />
      </section>
      <section>
        <h3>Density</h3>
        <fieldset className="radio-group density-group">
          <legend className="sr-only">Density</legend>
          {(
            [
              ['comfortable', 'Comfortable', 'Roomier messages with larger pictures.'],
              ['compact', 'Compact', 'Fit more messages on screen.'],
            ] as [Density, string, string][]
          ).map(([v, l, h]) => (
            <label key={v} className="radio">
              <input type="radio" name="density" checked={prefs.density === v} onChange={() => set({ density: v })} />
              <span>
                <b>{l}</b>
                <span className="hint">{h}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>
      <GifPrefsSection />
    </div>
  );
}
