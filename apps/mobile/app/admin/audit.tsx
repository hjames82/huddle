import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import type { AuditEntry } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { relative } from '../../src/time';
import { Avatar, Empty, Row } from '../../src/components/ui';

const LABELS: Record<string, string> = {
  'workspace.created': 'created the workspace',
  'workspace.updated': 'changed workspace settings',
  'workspace.exported': 'exported workspace data',
  'member.joined': 'joined',
  'member.left': 'left the workspace',
  'member.role_changed': 'changed a role',
  'member.deactivated': 'deactivated a member',
  'member.reactivated': 'reactivated a member',
  'invite.created': 'created an invite',
  'invite.revoked': 'revoked an invite',
  'channel.created': 'created a channel',
  'channel.updated': 'updated a channel',
  'channel.archived': 'archived a channel',
  'channel.unarchived': 'unarchived a channel',
  'channel.members_added': 'added people to a channel',
  'channel.member_removed': 'removed someone from a channel',
  'message.deleted_by_admin': 'deleted someone’s message',
};

function detail(e: AuditEntry, names: (id: string) => string): string {
  const m = e.metadata as Record<string, any>;
  if (e.action === 'member.role_changed') return `${names(e.targetId ?? '')}: ${m.from} → ${m.to}`;
  if (e.action.startsWith('member.') && e.targetId) return names(e.targetId);
  if (m?.name) return `#${m.name}`;
  if (m?.email) return `${m.email} (${m.role})`;
  if (m?.settings) return Object.keys(m.settings).join(', ');
  return '';
}

function Audit() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (before?: string) => {
      setLoading(true);
      try {
        const r = await api.auditLog(ws.id, before);
        setEntries((e) => (before ? [...(e ?? []), ...r.entries] : r.entries));
        setMore(r.entries.length === 100);
      } finally {
        setLoading(false);
      }
    },
    [ws.id],
  );
  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const name = (id: string) => state.members[id]?.displayName ?? 'someone';
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <FlatList
        data={entries ?? []}
        keyExtractor={(e) => e.id}
        onEndReached={() => more && !loading && entries?.length && load(entries[entries.length - 1].createdAt).catch(() => {})}
        ListEmptyComponent={entries ? <Empty icon="list" title="Nothing logged yet" /> : undefined}
        ListFooterComponent={loading ? <ActivityIndicator style={{ margin: 16 }} color={t.accentInk} /> : undefined}
        renderItem={({ item: e }) => {
          const d = detail(e, name);
          return (
            <Row
              left={<Avatar name={e.actorName ?? 'System'} size={32} />}
              title={`${e.actorName ?? 'System'} ${LABELS[e.action] ?? e.action}`}
              subtitle={`${d ? `${d} · ` : ''}${relative(e.createdAt)}`}
            />
          );
        }}
      />
    </View>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <Audit />
    </AdminOnly>
  );
}
