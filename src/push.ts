import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Phone push notifications. Only does anything inside the Android app, where the native bridge adds
 * window.Capacitor; on the website it returns straight away.
 */
interface PushPlugin {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  addListener(event: string, cb: (e: any) => void): Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function plugin(): PushPlugin | null {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> } }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return (cap.Plugins?.PushNotifications as PushPlugin | undefined) ?? null;
}

let listening = false;

/** Asks permission, registers the phone with Firebase and stores its address for the signed-in user. */
export async function registerPush(client: SupabaseClient, userId: string, openLink: (hashPath: string) => void): Promise<void> {
  const push = plugin();
  if (!push) return;
  try {
    if (!listening) {
      listening = true;
      await push.addListener('registration', async (t: { value: string }) => {
        await client.from('device_tokens').upsert({ token: t.value, user_id: userId, platform: 'android', updated_at: new Date().toISOString() });
      });
      await push.addListener('pushNotificationActionPerformed', (a) => {
        const link = a?.notification?.data?.link as string | undefined;
        if (link) openLink(link);
      });
    }
    let perm = await push.checkPermissions();
    if (perm.receive !== 'granted') perm = await push.requestPermissions();
    if (perm.receive === 'granted') await push.register();
  } catch {
    // Push is a convenience; never break the app because of it.
  }
}

/** Removes this phone's address so a signed-out account stops receiving alerts. Best effort. */
export async function unregisterPush(client: SupabaseClient, userId: string): Promise<void> {
  if (!plugin()) return;
  try {
    await client.from('device_tokens').delete().eq('user_id', userId);
  } catch {
    // ignore
  }
}
