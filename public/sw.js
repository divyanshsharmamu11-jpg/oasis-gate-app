self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Shreenath Oasis', body: event.data ? event.data.text() : 'Visitor at the gate' };
  }

  const visitId = data.visitId || data.visit_id || '';
  const flatNumber = data.flat_number || '';
  const title = data.title || (flatNumber ? `Gate Visitor • Flat ${flatNumber}` : 'Shreenath Oasis');
  const body = data.body || 'Visitor is waiting at the gate.';

  const options = {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    vibrate: [400, 200, 400, 200, 400],
    requireInteraction: true,
    tag: visitId ? `oasis-visit-${visitId}` : 'oasis-gate-visitor',
    renotify: true,
    data: {
      visitId,
      flat_number: flatNumber,
      url: visitId ? `/resident?visitId=${encodeURIComponent(visitId)}` : '/resident'
    },
    actions: [
      { action: 'allowed', title: '✓ Approve' },
      { action: 'leave_at_gate', title: '📦 Leave at Gate' },
      { action: 'denied', title: '✕ Deny Entry' }
    ]
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const visitId = notifData.visitId;
  const action = event.action;

  if (visitId && (action === 'allowed' || action === 'leave_at_gate' || action === 'denied')) {
    event.waitUntil(
      fetch(`/api/visits/${encodeURIComponent(visitId)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: action })
      }).catch(() => {})
    );
    return;
  }

  const targetUrl = notifData.url || (visitId ? `/resident?visitId=${encodeURIComponent(visitId)}` : '/resident');

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes('/resident') && 'focus' in client) {
          client.postMessage({ type: 'OASIS_OPEN_VISIT', visitId });
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});
