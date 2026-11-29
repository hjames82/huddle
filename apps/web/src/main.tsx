import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/lato/400.css';
import '@fontsource/lato/400-italic.css';
import '@fontsource/lato/700.css';
import '@fontsource/lato/900.css';
import { App } from './App';
import { applyAppearance, loadLocalPrefs } from './state/appearance';
import './styles/index.css';

// Theme, colour mode and density from this browser's last session, before the first paint.
applyAppearance(loadLocalPrefs());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
