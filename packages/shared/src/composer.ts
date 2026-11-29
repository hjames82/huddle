import type { Audience, Role } from './types';
import { isAdmin } from './permissions';

export * from './composer-markdown';
export * from './composer-emoji';
export * from './composer-edit';

declare module './types' {
  interface WorkspaceSettings {
    /** Who may add custom emoji. Admins can always remove any; people can remove their own. */
    whoCanAddEmoji: Audience;
  }
  interface Message {
    /** Link previews (unfurls), filled in by the server in the background after posting. */
    previews?: LinkPreview[];
  }
}

export interface CustomEmoji {
  id: string;
  workspaceId: string;
  /** Used as `:name:` in messages and reactions. */
  name: string;
  /** Relative API path; use ApiClient.customEmojiUrl() for an <img> src. */
  url: string;
  createdBy: string | null;
  createdAt: string;
}

export interface LinkPreview {
  url: string;
  title: string;
  description: string;
  imageUrl: string | null;
  siteName: string;
}

export const CUSTOM_EMOJI_MAX_BYTES = 256 * 1024;
export const CUSTOM_EMOJI_TYPES = ['image/png', 'image/gif', 'image/jpeg', 'image/webp'];
/** Link previews per message. */
export const MAX_LINK_PREVIEWS = 3;

export function canAddCustomEmoji(role: Role, s: { whoCanAddEmoji: Audience }): boolean {
  if (role === 'guest') return false;
  return s.whoCanAddEmoji === 'everyone' || isAdmin(role);
}

export function canDeleteCustomEmoji(role: Role, userId: string, e: Pick<CustomEmoji, 'createdBy'>): boolean {
  return isAdmin(role) || (role !== 'guest' && e.createdBy === userId);
}

/** Only the author can remove a link preview from their message. */
export function canRemoveLinkPreview(userId: string, msg: { userId: string }): boolean {
  return msg.userId === userId;
}
