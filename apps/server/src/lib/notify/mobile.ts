import { q } from '../../db';
import { sendApnsPush, type ApnsEnv } from './apns';
import { sendExpoPush, type ExpoMessage } from './expo';

/** A person's registered phones: Expo push tokens, or (ios) native APNs tokens for direct delivery. */
export async function mobileDevices(userId: string) {
  return q<{ token: string; kind: 'expo' | 'apns'; apns_env: ApnsEnv | null }>(`SELECT token, kind, apns_env FROM push_devices WHERE user_id=$1`, [userId]);
}

/** Send one notification to these devices through Expo or APNs as each registered. Returns how many were accepted. */
export async function sendMobilePush(devices: Awaited<ReturnType<typeof mobileDevices>>, m: Omit<ExpoMessage, 'to'>): Promise<number> {
  const expo = devices.filter((d) => d.kind !== 'apns').map((d) => ({ ...m, to: d.token }));
  const apns = devices.filter((d) => d.kind === 'apns');
  const [a, b] = await Promise.all([sendExpoPush(expo), sendApnsPush(apns, m)]);
  return a + b;
}
