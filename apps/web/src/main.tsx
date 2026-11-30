import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import { App } from './App';
import { applyAppearance, loadLocalPrefs } from './state/appearance';
import { installKeepFocusVisible } from './lib/keepFocusVisible';
import './styles/index.css';

// Theme, colour mode and density from this browser's last session, before the first paint.
applyAppearance(loadLocalPrefs());
// Text fields stay in view above the on-screen keyboard (phones) while you type.
installKeepFocusVisible();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
