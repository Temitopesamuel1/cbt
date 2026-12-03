import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    registerSW({
      immediate: true,
      onRegisterError(error) {
        console.warn('Service worker registration notice:', error);
      }
    });
  } else {
    // Clean up any stale dev-sw registrations when running Vite dev server with HMR disabled
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      for (const registration of registrations) {
        const scriptUrl =
          registration.active?.scriptURL ||
          registration.waiting?.scriptURL ||
          registration.installing?.scriptURL ||
          '';
        if (scriptUrl.includes('dev-sw.js')) {
          registration.unregister().catch(() => {});
        }
      }
    }).catch(() => {});
  }
}

createRoot(document.getElementById('root')!).render(<App />);
