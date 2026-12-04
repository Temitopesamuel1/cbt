export type DeviceNotificationPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function getNotificationPermissionState(): DeviceNotificationPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestDeviceNotificationPermission(): Promise<DeviceNotificationPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return Notification.permission || 'denied';
  }
}

export interface DeviceNotificationPayload {
  title: string;
  body: string;
  tag?: string;
  channelId?: string | null;
  url?: string;
  onClick?: () => void;
}

/**
 * Displays a notification on the phone lock screen / system notification panel
 * via ServiceWorkerRegistration.showNotification (Android & iOS PWA) with desktop fallback.
 */
export async function showDeviceNotification(payload: DeviceNotificationPayload): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const targetUrl =
    payload.url ||
    (payload.channelId ? `/?openChat=${encodeURIComponent(payload.channelId)}` : '/');

  if ('serviceWorker' in navigator) {
    try {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1200))
      ]);
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(payload.title, {
          body: payload.body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag: payload.tag || payload.channelId || 'hwhs-alert',
          renotify: true,
          vibrate: [180, 70, 180],
          data: {
            channelId: payload.channelId || null,
            url: targetUrl
          }
        } as NotificationOptions);
        return true;
      }
    } catch {
      // Fallback cleanly to window Notification constructor
    }
  }

  try {
    const n = new Notification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      tag: payload.tag || payload.channelId || 'hwhs-alert'
    });
    n.onclick = () => {
      try {
        window.focus();
      } catch {}
      payload.onClick?.();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
