import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (registration) {
          registration.update().catch(() => {});
        }
      },
      onRegisterError(error) {
        console.warn('Service worker registration notice:', error);
      }
    });
  } else {
    // Clean up any stale service workers and caches in dev so new changes always reflect immediately
    const hadController = Boolean(navigator.serviceWorker.controller);
    Promise.all([
      navigator.serviceWorker.getRegistrations().then((registrations) =>
        Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)))
      ),
      typeof caches !== 'undefined'
        ? caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k).catch(() => false))))
        : Promise.resolve([])
    ])
      .then(() => {
        if (hadController) {
          try {
            if (!sessionStorage.getItem('hws_dev_sw_purged')) {
              sessionStorage.setItem('hws_dev_sw_purged', '1');
              window.location.reload();
            }
          } catch {}
        }
      })
      .catch(() => {});
  }
}

createRoot(document.getElementById('root')!).render(<App />);
