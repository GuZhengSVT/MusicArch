import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/wall.css';
import './styles/bravais.css';
import './styles/bravaisPoster.css';
import './styles/floatingCapsule.css';
import './styles/wallTools.css';
import './styles/overlays.css';
import { App } from './App';

document.title = import.meta.env.VITE_SITE_TITLE?.trim() || 'MusicArch';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
