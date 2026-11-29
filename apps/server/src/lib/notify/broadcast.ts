import { broadcastCheck, hasBroadcast, type Channel } from '@huddle/shared';
import { one } from '../../db';
import { forbidden } from '../errors';
import type { Tenant } from '../tenant';

/** @channel / @here in large channels may be limited to admins (workspace setting). Throws 403 if not allowed. */
export async function checkBroadcast(t: Tenant, channel: Pick<Channel, 'id' | 'kind'>, body: string) {
  if (channel.kind === 'dm' || !hasBroadcast(body)) return;
  const r = await one<{ n: string }>(`SELECT count(*) AS n FROM channel_members WHERE channel_id=$1`, [channel.id]);
  const n = Number(r?.n ?? 0);
  const check = broadcastCheck(t.role, n, t.settings);
  if (!check.allowed) {
    throw forbidden(`Only admins can use @channel, @here or @everyone in channels with more than ${t.settings.largeChannelSize} members`);
  }
}
