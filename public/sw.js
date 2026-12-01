self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {
    visitId: null,
    title: 'Oasis Gate Visitor',
    body: 'A visitor is at the gate.'
  };
  try {
    if (event.data) data = Object.assign(data, event.data.json());
  } catch {}

  const options = {
    body: data.body,
    vibrate: [800, 300, 800, 300, 800, 300, 800],
    sound: '/ringtone.mp3',
    tag: `oasis-visit-${data.visitId || Date.now()}`,
    renotify: true,
    requireInteraction: true,
    data: { visitId: data.visitId, url: '/resident' },
    actions: [
      { action: 'allowed', title: '✅ APPROVE' },
      { action: 'denied', title: '❌ DENY' }
    ]
  };

  event.waitUntil(self.registration.showNotification(data.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { visitId, url } = event.notification.data || {};
  const action = event.action;

  if (visitId && (action === 'allowed' || action === 'denied')) {
    event.waitUntil(
      fetch(`/api/visits/${visitId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: action })
      })
    );
    return;
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes('/resident') && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(url || '/resident');
    })
  );
});
