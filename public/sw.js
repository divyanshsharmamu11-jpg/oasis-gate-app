self.addEventListener('push', (event) => {
  let data = {
    visitId: null,
    title: 'Gate Visitor Alert',
    body: 'Someone is waiting at the gate.',
    flat_number: ''
  };
  try {
    if (event.data) data = Object.assign(data, event.data.json());
  } catch (e) {
    if (event.data) data.body = event.data.text();
  }

  const actions = data.visitId
    ? [
        { action: 'approve', title: '✅ Approve' },
        { action: 'deny', title: '❌ Deny' }
      ]
    : [];

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: 'oasis-gate-' + (data.visitId || Date.now()),
      renotify: true,
      silent: false,
      requireInteraction: true,
      actions,
      data: {
        url: '/resident',
        visitId: data.visitId
      }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const targetUrl = notifData.url || '/resident';
  const visitId = notifData.visitId;

  if ((event.action === 'approve' || event.action === 'deny') && visitId) {
    const decision = event.action === 'approve' ? 'allowed' : 'denied';
    event.waitUntil(
      fetch(`/api/visits/${visitId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision })
      })
        .then(() =>
          self.registration.showNotification(
            decision === 'allowed' ? 'Visitor Approved' : 'Visitor Denied',
            {
              body: `Marked as ${decision.toUpperCase()} for Flat ${notifData.flat_number || ''}`.trim(),
              icon: '/icon-192.png',
              tag: 'oasis-gate-result-' + visitId
            }
          )
        )
        .catch(() => clients.openWindow(targetUrl))
    );
    return;
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes('/resident') && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});
