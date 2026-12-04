self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = data.url || '/';
  const channelId = data.channelId || null;

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    });

    for (const client of windowClients) {
      if ('focus' in client) {
        await client.focus();
        if (channelId) {
          client.postMessage({ type: 'OPEN_CHAT_CHANNEL', channelId });
        }
        return;
      }
    }

    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "Honey's World High School", body: event.data.text() };
  }

  const title = payload.title || "Honey's World High School";
  const options = {
    body: payload.body || 'You have a new update.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    vibrate: [180, 80, 180],
    tag: payload.tag || 'hwhs-update',
    renotify: true,
    data: {
      url: payload.url || '/',
      channelId: payload.channelId || null
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});
