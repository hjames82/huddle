import { tx, one, q } from '../../db';

/**
 * harden (P0-9): deleting a message.
 *
 * A thread root with replies becomes a placeholder ("This message was deleted."): its content,
 * files, reactions, pins and link previews go, the replies stay. Anything else is deleted outright
 * (its files go through storage_gc). When the last reply under a placeholder is deleted, the
 * placeholder goes too.
 */
export interface Removal {
  /** The message stays as a placeholder. */
  tombstoned: boolean;
  /** Messages that are gone (the message itself, and maybe its placeholder parent). */
  removedIds: string[];
  /** The thread root whose reply count changed (still exists), if any. */
  parentId: string | null;
}

export async function removeMessage(msg: { id: string; parent_id: string | null; reply_count: number }): Promise<Removal> {
  return tx(async (c) => {
    if (!msg.parent_id && msg.reply_count > 0) {
      await q(
        `UPDATE messages SET body='', mentions='{}', group_mentions='{}', broadcast=false, gif=NULL, shared_message_id=NULL,
           blocks=NULL, deleted_at=now() WHERE id=$1`,
        [msg.id],
        c,
      );
      for (const table of ['attachments', 'reactions', 'pins', 'link_previews', 'saved_items', 'message_intents', 'message_receipt_requests', 'polls']) {
        await q(`DELETE FROM ${table} WHERE message_id=$1`, [msg.id], c);
      }
      return { tombstoned: true, removedIds: [], parentId: null };
    }
    await q(`DELETE FROM messages WHERE id=$1`, [msg.id], c);
    if (!msg.parent_id) return { tombstoned: false, removedIds: [msg.id], parentId: null };
    const parent = await one(
      `UPDATE messages SET reply_count = GREATEST(reply_count - 1, 0),
         last_reply_at = (SELECT max(created_at) FROM messages WHERE parent_id=$1) WHERE id=$1
       RETURNING id, reply_count, deleted_at`,
      [msg.parent_id],
      c,
    );
    if (parent?.deleted_at && parent.reply_count === 0) {
      await q(`DELETE FROM messages WHERE id=$1`, [parent.id], c);
      return { tombstoned: false, removedIds: [msg.id, parent.id], parentId: null };
    }
    return { tombstoned: false, removedIds: [msg.id], parentId: parent ? (parent.id as string) : null };
  });
}
