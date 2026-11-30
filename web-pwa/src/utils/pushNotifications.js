import { supabase } from '../supabaseClient';

// Convert Base64URL VAPID Public Key to a validated 65-byte uncompressed P-256 Uint8Array
function urlBase64ToUint8Array(base64String) {
  const cleaned = String(base64String || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\s+/g, '');

  const padding = '='.repeat((4 - (cleaned.length % 4)) % 4);
  const base64 = (cleaned + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }

  // Uncompressed P-256 public keys are always 65 bytes starting with 0x04 (87 Base64URL chars)
  if (outputArray.length !== 65 || outputArray[0] !== 0x04) {
    throw new Error(
      `Invalid VAPID public key (${cleaned.length} chars -> ${outputArray.length} bytes). Generate a fresh 87-char key with: npx web-push generate-vapid-keys`
    );
  }

  return outputArray;
}

export function isIOSDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
}

export function isStandalonePWA() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

async function getActiveServiceWorkerRegistration() {
  const registration = await navigator.serviceWorker.ready;
  await registration.update().catch(() => {});

  if (registration.active && registration.active.state === 'activated') {
    return registration;
  }

  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker) return registration;

  await new Promise((resolve) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated') resolve();
    });
    setTimeout(resolve, 3000);
  });

  return registration;
}

export async function subscribeUserToPush(user) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Push notifications are not supported on this browser.');
  }

  // iOS requires the app to be installed to the Home Screen first
  if (isIOSDevice() && !isStandalonePWA()) {
    throw new Error('IOS_NOT_INSTALLED');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was denied.');
  }

  const registration = await getActiveServiceWorkerRegistration();
  const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;

  if (!vapidPublicKey || !vapidPublicKey.trim()) {
    throw new Error('Missing VITE_VAPID_PUBLIC_KEY in environment variables.');
  }

  const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);

  // Remove any stale subscription created with an older/invalid VAPID key
  const existingSub = await registration.pushManager.getSubscription();
  if (existingSub) {
    await existingSub.unsubscribe().catch(() => {});
  }

  // Retry up to 3 times to handle transient mobile network drops
  let subscription = null;
  let lastError = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
      break;
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1200));
      }
    }
  }

  if (!subscription) {
    throw lastError || new Error('Failed to subscribe to push notifications.');
  }

  const subJSON = subscription.toJSON();

  // Save or update subscription in Supabase
  const { error } = await supabase.from('push_subscriptions').upsert(
    {
      user_id: user.id,
      user_email: user.email,
      endpoint: subJSON.endpoint,
      p256dh: subJSON.keys.p256dh,
      auth: subJSON.keys.auth,
      user_agent: navigator.userAgent,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' }
  );

  if (error) throw error;
  return true;
}

export async function checkPushSubscriptionStatus() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  return Boolean(subscription);
}