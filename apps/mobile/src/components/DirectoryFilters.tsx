import React, { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { expertiseCounts, filterPeople, isWorkingNow, visibleFields, type Member, type PeopleFilter, type PeopleSort } from '@huddle/shared';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { useOptionalGiphy } from '../giphy';
import { ActionSheet } from '../ui/Sheet';
import { Chip } from '../ui/primitives';
import { Text } from '../ui/Text';
import { useNow } from './PeopleUI';

const SORTS: [PeopleSort, string][] = [
  ['name', 'Name (A–Z)'],
  ['working', 'Working now first'],
  ['newest', 'Newest first'],
  ['tenure', 'Longest tenure'],
];

/**
 * Directory filters (expertise, manager, select-type custom fields, working now) and sort.
 * Returns the filter bar and a function that applies them to a member list.
 */
export function useDirectoryFilters(initial: { expertise?: string; manager?: string } = {}) {
  const t = useTheme();
  const { state } = useStore();
  const g = useOptionalGiphy();
  const now = useNow(60_000);
  const [f, setF] = useState<PeopleFilter>({ expertise: initial.expertise ?? '', managerId: initial.manager ?? '', fields: {}, workingNow: false, sort: 'name' });
  const [open, setOpen] = useState<null | 'expertise' | 'manager' | 'sort' | { field: string }>(null);
  const profiles = g?.profiles ?? {};
  const profileMap = useMemo(() => new Map(Object.entries(profiles)), [profiles]);
  const tags = useMemo(() => expertiseCounts(Object.values(profiles)), [profiles]);
  const managers = useMemo(() => {
    const ids = new Set(Object.values(profiles).map((p) => p.managerId).filter((x): x is string => !!x));
    return [...ids].map((id) => state.members[id]).filter((m): m is Member => !!m && !m.deactivated);
  }, [profiles, state.members]);
  const selectFields = g && state.workspace ? visibleFields(g.fields, state.workspace.role).filter((x) => x.type === 'select') : [];
  const online = useMemo(() => new Set(Object.keys(state.online).filter((k) => state.online[k])), [state.online]);

  const apply = (members: Member[], q: string) => filterPeople(members, profileMap, { ...f, q }, { online, now });
  const workingNow = (m: Member) => isWorkingNow(profiles[m.userId]?.workingHours, m.timezone, now);
  const set = (p: Partial<PeopleFilter>) => setF((x) => ({ ...x, ...p }));
  const fieldName = open && typeof open === 'object' ? selectFields.find((x) => x.id === open.field) : undefined;

  const bar = (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }} keyboardShouldPersistTaps="handled">
        <Chip label="Working now" icon="sun" selected={!!f.workingNow} onPress={() => set({ workingNow: !f.workingNow })} />
        <Chip label={f.expertise ? f.expertise : 'Expertise'} icon="award" selected={!!f.expertise} onPress={() => setOpen('expertise')} />
        <Chip label={f.managerId ? `Reports to ${state.members[f.managerId]?.displayName ?? '…'}` : 'Manager'} icon="users" selected={!!f.managerId} onPress={() => setOpen('manager')} />
        {selectFields.map((x) => (
          <Chip key={x.id} label={f.fields?.[x.id] || x.name} selected={!!f.fields?.[x.id]} onPress={() => setOpen({ field: x.id })} />
        ))}
        <Chip label={SORTS.find(([id]) => id === f.sort)?.[1] ?? 'Sort'} icon="bar-chart-2" onPress={() => setOpen('sort')} />
      </ScrollView>
      <ActionSheet
        visible={open === 'expertise'}
        onClose={() => setOpen(null)}
        title="Expertise"
        actions={[{ label: 'Any expertise', checked: !f.expertise, onPress: () => set({ expertise: '' }) }, ...tags.map((x) => ({ label: `${x.tag} (${x.count})`, checked: f.expertise === x.tag, onPress: () => set({ expertise: x.tag }) }))]}
      />
      <ActionSheet
        visible={open === 'manager'}
        onClose={() => setOpen(null)}
        title="Manager"
        actions={[{ label: 'Any manager', checked: !f.managerId, onPress: () => set({ managerId: '' }) }, ...managers.map((m) => ({ label: `Reports to ${m.displayName}`, checked: f.managerId === m.userId, onPress: () => set({ managerId: m.userId }) }))]}
      />
      <ActionSheet visible={open === 'sort'} onClose={() => setOpen(null)} title="Sort" actions={SORTS.map(([id, label]) => ({ label, checked: f.sort === id, onPress: () => set({ sort: id }) }))} />
      <ActionSheet
        visible={!!fieldName}
        onClose={() => setOpen(null)}
        title={fieldName?.name}
        actions={[
          { label: `Any ${fieldName?.name.toLowerCase() ?? ''}`, checked: !f.fields?.[fieldName?.id ?? ''], onPress: () => fieldName && set({ fields: { ...f.fields, [fieldName.id]: '' } }) },
          ...(fieldName?.options ?? []).map((o) => ({ label: o, checked: f.fields?.[fieldName!.id] === o, onPress: () => set({ fields: { ...f.fields, [fieldName!.id]: o } }) })),
        ]}
      />
    </>
  );
  /** Small "Working now" note under a person's name. */
  const workingLabel = (m: Member) =>
    profiles[m.userId]?.workingHours ? (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, borderWidth: 1.5, borderColor: workingNow(m) ? t.online : t.away, backgroundColor: workingNow(m) ? t.online : 'transparent' }} />
        <Text style={{ color: t.muted, fontSize: 12 }}>{workingNow(m) ? 'Working' : 'Off hours'}</Text>
      </View>
    ) : null;
  return { bar, apply, workingLabel };
}
