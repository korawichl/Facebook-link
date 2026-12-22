import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import './index.css';

// Register Vite PWA Workbox Service Worker for offline shell & cached assets
registerSW({
  immediate: true,
  onOfflineReady() {
    // Offline shell cached cleanly
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
