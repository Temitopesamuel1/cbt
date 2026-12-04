import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const PWA_MANIFEST = {
  id: '/',
  name: "Honey's World High School CBT Portal",
  short_name: 'HWHS CBT',
  description:
    "Official Computer Based Testing, Continuous Assessment, Campus Chat, and Academic Management Portal for Honey's World High School, Ilorin.",
  lang: 'en-NG',
  dir: 'ltr' as const,
  categories: ['education', 'productivity'],
  theme_color: '#0f172a',
  background_color: '#ffffff',
  display: 'standalone' as const,
  display_override: ['standalone', 'minimal-ui'] as ('standalone' | 'minimal-ui')[],
  orientation: 'any' as const,
  start_url: '/',
  scope: '/',
  prefer_related_applications: false,
  shortcuts: [
    {
      name: 'Student Portal',
      short_name: 'Students',
      description: 'Sign in to take CBT exams and check results',
      url: '/student/login',
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }]
    },
    {
      name: 'Staff & Teacher Portal',
      short_name: 'Teachers',
      description: 'Sign in to manage exams and continuous assessment',
      url: '/teacher/login',
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }]
    },
    {
      name: 'Campus Chat',
      short_name: 'Chat',
      description: 'Open Honey\'s World Campus WhatsApp Chat',
      url: '/?openChat=campus-general',
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }]
    }
  ],
  screenshots: [
    {
      src: '/screenshot-desktop.jpg',
      sizes: '1280x720',
      type: 'image/jpeg',
      form_factor: 'wide' as const,
      label: "Honey's World High School Campus & CBT Portal"
    },
    {
      src: '/screenshot-mobile.jpg',
      sizes: '720x1280',
      type: 'image/jpeg',
      form_factor: 'narrow' as const,
      label: "Honey's World High School Mobile App Experience"
    }
  ],
  icons: [
    {
      src: '/pwa-192x192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any'
    },
    {
      src: '/pwa-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any'
    },
    {
      src: '/pwa-maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable'
    }
  ]
};

function devManifestPlugin(): Plugin {
  const selfDestructSw = `
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {}
    try {
      await self.registration.unregister();
    } catch {}
    try {
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) {
        client.navigate(client.url);
      }
    } catch {}
  })());
});
`.trim();

  return {
    name: 'dev-pwa-manifest-without-hmr',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (_req, res) => {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.end(JSON.stringify(PWA_MANIFEST, null, 2));
      });
      // Replace any previously cached dev-sw.js or sw.js in users' browsers so fresh code loads immediately
      server.middlewares.use('/dev-sw.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.end(selfDestructSw);
      });
      server.middlewares.use('/sw.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.end(selfDestructSw);
      });
      server.middlewares.use('/.well-known/assetlinks.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const target = path.resolve(import.meta.dirname || '.', 'public/.well-known/assetlinks.json');
        res.end(fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : '[]');
      });
    },
    transformIndexHtml(html) {
      if (html.includes('rel="manifest"')) return html;
      return html.replace(
        '</head>',
        '  <link rel="manifest" href="/manifest.webmanifest" />\n  </head>'
      );
    }
  };
}

export default defineConfig(() => {
  const enableDevSw = process.env.DISABLE_HMR !== 'true';
  return {
    plugins: [
      react(),
      tailwindcss(),
      devManifestPlugin(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'favicon.ico',
          'icon.svg',
          'school-logo.png',
          'school-logo.jpg',
          'campus-preview-wide.jpg',
          'campus-preview-lab.jpg',
          'screenshot-desktop.jpg',
          'screenshot-mobile.jpg',
          'sw-notifications.js',
          'robots.txt',
          'sitemap.xml',
          '.well-known/assetlinks.json'
        ],
        manifest: PWA_MANIFEST,
        // Disable VitePWA dev SW injection when DISABLE_HMR=true so @vite-plugin-pwa does not call undefined HMR socket .send()
        devOptions: {
          enabled: enableDevSw,
          type: 'module'
        },
        workbox: {
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          importScripts: ['/sw-notifications.js'],
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,ico,png,svg}'],
          navigateFallback: null,
          runtimeCaching: [
            {
              urlPattern: ({ request }) => request.mode === 'navigate',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'pages-cache',
                networkTimeoutSeconds: 3,
                expiration: {
                  maxEntries: 25,
                  maxAgeSeconds: 60 * 60 * 24 * 7
                }
              }
            },
            {
              urlPattern: ({ request }) =>
                request.destination === 'style' ||
                request.destination === 'script' ||
                request.destination === 'image' ||
                request.destination === 'font',
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'assets-cache',
                expiration: {
                  maxEntries: 80,
                  maxAgeSeconds: 60 * 60 * 24 * 30
                }
              }
            }
          ]
        }
      })
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname || '.', '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
