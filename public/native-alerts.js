(function () {
  const CHANNEL_ID = 'oasis-visitor-ring-v1';
  let latestToken = null;
  let latestFlat = null;

  function getCapacitor() {
    return window.Capacitor || null;
  }

  function isNative() {
    const cap = getCapacitor();
    return Boolean(cap && cap.isNativePlatform && cap.isNativePlatform());
  }

  function getLocalNotifications() {
    const cap = getCapacitor();
    return isNative() && cap.Plugins ? cap.Plugins.LocalNotifications : null;
  }

  function getPushNotifications() {
    const cap = getCapacitor();
    return isNative() && cap.Plugins ? cap.Plugins.PushNotifications : null;
  }

  async function sendTokenToServer() {
    if (!latestToken || !latestFlat) return;
    try {
      await fetch('/api/register-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flat_number: String(latestFlat).trim(),
          fcm_token: latestToken,
        }),
      });
    } catch (err) {
      console.error('Failed to register FCM device token:', err);
    }
  }

  window.registerOasisDevice = function (flatNumber) {
    if (flatNumber) {
      latestFlat = String(flatNumber).trim();
      sendTokenToServer();
    }
  };

  async function initOasisNativeAlerts() {
    if (!isNative()) return;

    const LocalNotifications = getLocalNotifications();
    const PushNotifications = getPushNotifications();

    try {
      if (LocalNotifications) {
        const localPerm = await LocalNotifications.requestPermissions();
        if (!localPerm || localPerm.display === 'granted') {
          await LocalNotifications.createChannel({
            id: CHANNEL_ID,
            name: 'Visitor Gate Alerts',
            description: 'Urgent visitor approval alerts with gate ringtone',
            importance: 5,
            visibility: 1,
            sound: 'gate_ring',
            vibration: true,
          });
        }
      }

      if (PushNotifications) {
        PushNotifications.addListener('registration', (token) => {
          if (token && token.value) {
            latestToken = token.value;
            sendTokenToServer();
          }
        });

        PushNotifications.addListener('registrationError', (err) => {
          console.error('FCM registration error:', err);
        });

        const pushPerm = await PushNotifications.requestPermissions();
        if (!pushPerm || pushPerm.receive === 'granted') {
          await PushNotifications.register();
        }
      }
    } catch (err) {
      console.error('Oasis native notification init error:', err);
    }
  }

  window.triggerOasisVisitorAlert = async function (visitor) {
    const LocalNotifications = getLocalNotifications();
    if (!LocalNotifications) return;

    const name = (visitor && visitor.visitor_name) || 'Visitor';
    const type = (visitor && visitor.visitor_type) || 'Guest';
    const flat = (visitor && visitor.flat_number) || '';

    try {
      await LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Date.now() % 2147483647),
            title: `Gate Approval: ${name}`,
            body: flat ? `${type} waiting at gate for ${flat}` : `${type} waiting at the gate`,
            channelId: CHANNEL_ID,
            sound: 'gate_ring',
            smallIcon: 'ic_launcher',
            autoCancel: true,
          },
        ],
      });
    } catch (err) {
      console.error('Oasis native notification schedule error:', err);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOasisNativeAlerts);
  } else {
    initOasisNativeAlerts();
  }
})();
