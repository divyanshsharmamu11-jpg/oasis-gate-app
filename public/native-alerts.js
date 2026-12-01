(async function initNativeGateAlerts() {
  const cap = window.Capacitor;
  if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return;

  const platform = cap.getPlatform();
  const plugins = cap.Plugins || {};

  if (platform === 'android' && plugins.LocalNotifications && plugins.LocalNotifications.createChannel) {
    await plugins.LocalNotifications.createChannel({
      id: 'oasis_gate_ring_v1',
      name: 'Gate Visitor Ringtone',
      description: 'Urgent ringtone for visitors waiting at the gate',
      importance: 5,
      sound: 'gate_ring.wav',
      visibility: 1,
      vibration: true
    });
  }

  if (plugins.LocalNotifications && plugins.LocalNotifications.requestPermissions) {
    await plugins.LocalNotifications.requestPermissions();
  }

  if (plugins.PushNotifications && plugins.PushNotifications.requestPermissions) {
    const perm = await plugins.PushNotifications.requestPermissions();
    if (perm.receive === 'granted' && plugins.PushNotifications.register) {
      await plugins.PushNotifications.register();
    }
  }
})();
