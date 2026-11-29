import { useState } from 'react';
import { THEMES, type ColorMode, type Density, type ThemeName } from '@huddle/shared';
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

function ThemePreview({ name }: { name: ThemeName }) {
  const t = THEMES[name];
  return (
    <span className="theme-preview" aria-hidden style={{ background: t.frame }}>
      <span className="tp-side" style={{ background: t.sidebar }}>
        <span className="tp-line" />
        <span className="tp-line short" />
        <span className="tp-active" style={{ background: t.active }} />
        <span className="tp-line" />
      </span>
      <span className="tp-main">
        <span className="tp-msg" />
        <span className="tp-msg short" />
        <span className="tp-send" style={{ background: t.accent }} />
      </span>
    </span>
  );
}

export function AppearancePanel() {
  const { prefs, update } = useAppearance();
  const toast = useToast();
  const set = (p: Parameters<typeof update>[0]) => update(p).catch((e) => toast(`Saved on this device only: ${errMsg(e)}`, 'error'));
  return (
    <div className="appearance">
      <section>
        <h3>Theme</h3>
        <p className="hint">Colours for the top bar, workspace rail and sidebar. Syncs to your other devices.</p>
        <div className="theme-grid" role="radiogroup" aria-label="Theme">
          {(Object.keys(THEMES) as ThemeName[]).map((name) => (
            <button key={name} type="button" role="radio" aria-checked={prefs.theme === name} className={`theme-swatch ${prefs.theme === name ? 'on' : ''}`} onClick={() => set({ theme: name })}>
              <ThemePreview name={name} />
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
