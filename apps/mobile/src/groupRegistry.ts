import type { UserGroup } from '@huddle/shared';

/** Current workspace's groups by id, kept up to date by PeopleProvider (used for plain-text previews). */
export const groupRegistry: Record<string, Pick<UserGroup, 'handle'>> = {};

export function setGroupRegistry(groups: UserGroup[]) {
  for (const k of Object.keys(groupRegistry)) delete groupRegistry[k];
  for (const g of groups) groupRegistry[g.id] = g;
}
