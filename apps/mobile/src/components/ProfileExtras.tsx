import React, { useEffect, useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import {
  formatDateValue,
  isAdmin,
  linkHost,
  profileCompleteness,
  tenureLabel,
  visibleFields,
  workingHoursLine,
  workingHoursSummary,
  type Member,
  type MemberProfile,
} from '@huddle/shared';
import { api } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { useGiphy } from '../giphy';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { avatarColor, Avatar, Chip, ListRow, SectionHeader } from '../ui/primitives';
import { MessageBody } from './MessageBody';
import { useNow } from './PeopleUI';
import { useFileKey } from '../useFileKey';

/** Cover strip: uploaded image, chosen colour, or a soft colour derived from the person. */
export function ProfileBannerView({ profile, userId, height = 110 }: { profile?: MemberProfile | null; userId: string; height?: number }) {
  const t = useTheme();
  useFileKey(); // scale
  const src = profile?.bannerUrl ? api.avatarSrc(profile.bannerUrl) : null;
  const color = profile?.bannerColor ?? avatarColor(userId);
  return (
    <View style={{ height, backgroundColor: profile?.bannerColor || src ? color : t.accentSoft, overflow: 'hidden' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {src ? <Image source={{ uri: src }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
    </View>
  );
}

/** "Working hours: 9–6 · 3:42 PM local time · Online" with a working-now dot. */
export function WorkingLineView({ member, profile, online, compact }: { member: Member; profile?: MemberProfile | null; online: boolean; compact?: boolean }) {
  const t = useTheme();
  const now = useNow();
  const w = workingHoursLine(profile?.workingHours, member.timezone, online, now);
  if (!w.hours && !w.localTime) return null;
  const text = [w.hours && `${compact ? '' : 'Working hours: '}${w.hours}`, w.localTime && `${w.localTime} local time`, w.presence].filter(Boolean).join(' · ');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }} accessible accessibilityLabel={`${text}${profile?.workingHours ? (w.working ? ', working now' : ', outside working hours') : ''}`}>
      <View style={[s.dot, { borderColor: w.working ? t.online : t.away, backgroundColor: w.working ? t.online : 'transparent' }]} />
      <Text style={{ color: t.muted, fontSize: 14, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

/** About, contact extras, organization, custom fields, links, expertise and shared channels. */
export function ProfileSections({ member, profile }: { member: Member; profile: MemberProfile | null }) {
  const t = useTheme();
  const { state } = useStore();
  const { fields } = useGiphy();
  const ws = state.workspace;
  if (!ws || !profile) return null;
  const isMe = member.userId === state.user?.id;
  const manager = profile.managerId ? state.members[profile.managerId] : undefined;
  const reports = profile.reportIds.map((id) => state.members[id]).filter((x): x is Member => !!x && !x.deactivated);
  const shownFields = visibleFields(fields, ws.role).filter((f) => profile.fields[f.id]);
  const tenure = tenureLabel(profile.startDate);
  const hours = workingHoursSummary(profile.workingHours);
  const person = (m: Member) => (
    <ListRow
      key={m.userId}
      left={<Avatar name={m.displayName} url={m.avatarUrl} size={32} online={!!state.online[m.userId]} />}
      title={m.displayName}
      subtitle={m.title || undefined}
      onPress={() => router.push(`/profile/${m.userId}`)}
      chevron
    />
  );
  return (
    <>
      {profile.about ? (
        <>
          <SectionHeader>About</SectionHeader>
          <View style={{ paddingHorizontal: 16 }}>
            <MessageBody body={profile.about} members={state.members} meId={state.user?.id ?? ''} workspaceId={ws.id} />
          </View>
        </>
      ) : null}
      {hours || tenure || (!isMe && profile.sharedChannelCount !== undefined) ? <SectionHeader>Work</SectionHeader> : null}
      {hours ? <ListRow icon="clock" title={hours} subtitle={`Working hours${(profile.workingHours?.tz ?? member.timezone) ? ` · ${(profile.workingHours?.tz ?? member.timezone)!.replace(/_/g, ' ')}` : ''}`} /> : null}
      {tenure ? <ListRow icon="calendar" title={tenure} subtitle="Start date" /> : null}
      {!isMe && profile.sharedChannelCount !== undefined ? (
        <ListRow icon="hash" title={profile.sharedChannelCount ? `${profile.sharedChannelCount} channel${profile.sharedChannelCount === 1 ? '' : 's'} in common` : 'No channels in common yet'} subtitle="Shared channels" />
      ) : null}
      {manager || reports.length ? (
        <>
          <SectionHeader>Organization</SectionHeader>
          {manager ? (
            <>
              <Text style={s.caption(t.muted)}>Reports to</Text>
              {person(manager)}
            </>
          ) : null}
          {reports.length ? (
            <>
              <Text style={s.caption(t.muted)}>
                {reports.length} direct report{reports.length === 1 ? '' : 's'}
              </Text>
              {reports.map(person)}
            </>
          ) : null}
        </>
      ) : null}
      {shownFields.length ? (
        <>
          <SectionHeader>Details</SectionHeader>
          {shownFields.map((f) => {
            const v = profile.fields[f.id];
            return (
              <ListRow
                key={f.id}
                title={f.type === 'date' ? formatDateValue(v) : f.type === 'link' ? linkHost(v) : v}
                subtitle={`${f.name}${f.visibility === 'admins' ? ' · Admins only' : ''}`}
                numberOfLines={f.type === 'long_text' ? 6 : 2}
                onPress={f.type === 'link' ? () => Linking.openURL(v) : undefined}
                icon={f.type === 'link' ? 'external-link' : f.visibility === 'admins' ? 'lock' : 'info'}
              />
            );
          })}
        </>
      ) : null}
      {profile.links.length ? (
        <>
          <SectionHeader>Links</SectionHeader>
          {profile.links.map((l) => (
            <ListRow key={l.url} icon="external-link" iconColor={t.link} title={l.label || linkHost(l.url)} subtitle={linkHost(l.url)} onPress={() => Linking.openURL(l.url)} />
          ))}
        </>
      ) : null}
      {profile.expertise.length ? (
        <>
          <SectionHeader>Expertise</SectionHeader>
          <View style={s.chips}>
            {profile.expertise.map((x) => (
              <Chip key={x} label={x} accessibilityLabel={`Find people with ${x}`} onPress={() => router.push({ pathname: '/directory', params: { expertise: x } })} />
            ))}
          </View>
        </>
      ) : null}
    </>
  );
}

/** "Complete your profile (3 of 6)" on the You tab, with direct links to what's missing. */
export function CompletenessCard() {
  const t = useTheme();
  const { state } = useStore();
  const { profiles, fields } = useGiphy();
  const ws = state.workspace;
  const me = state.me;
  const [mine, setMine] = useState<MemberProfile | null>(null);
  useEffect(() => {
    if (!ws || !me) return;
    api.getProfile(ws.id, me.userId).then((r) => setMine(r.profile)).catch(() => {});
  }, [ws?.id, me?.userId, profiles]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ws || !me || !mine || mine.completenessDismissed) return null;
  const c = profileCompleteness({ ...me, avatarUrl: state.user?.avatarUrl ?? me.avatarUrl }, mine, fields);
  if (c.done >= c.total) return null;
  const go = (key: string) => (key === 'photo' || key === 'title' ? router.push('/edit-profile') : router.push({ pathname: '/profile-details', params: { section: key } }));
  return (
    <View style={[s.card, { borderColor: t.line, backgroundColor: t.card }]}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: '800', fontSize: 16 }}>
            Complete your profile ({c.done} of {c.total})
          </Text>
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>Help people know who you are and when to reach you.</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          hitSlop={12}
          onPress={() => {
            setMine({ ...mine, completenessDismissed: true });
            api.dismissProfileCompleteness(ws.id).catch(() => {});
          }}
        >
          <Icon name="x" size={18} color={t.muted} />
        </Pressable>
      </View>
      <View style={[s.bar, { backgroundColor: t.chip }]} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: c.total, now: c.done }}>
        <View style={{ width: `${(c.done / c.total) * 100}%`, height: '100%', backgroundColor: t.accent, borderRadius: 3 }} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {c.items
          .filter((i) => !i.done)
          .map((i) => (
            <Pressable
              key={i.key}
              onPress={() => go(i.key)}
              accessibilityRole="link"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, backgroundColor: t.accentSoft, opacity: pressed ? 0.8 : 1 })}
            >
              <Icon name="plus" size={14} color={t.accentText} />
              <Text style={{ color: t.accentText, fontSize: 13, fontWeight: '700' }}>{i.label}</Text>
            </Pressable>
          ))}
      </View>
    </View>
  );
}

/** Admins can set someone's manager, start date and fields from their profile. */
export function canEditProfileOf(role: Parameters<typeof isAdmin>[0], meId: string | undefined, userId: string) {
  return meId === userId || isAdmin(role);
}

const s = {
  dot: { width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
  chips: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, paddingHorizontal: 16 },
  card: { marginHorizontal: 16, marginTop: 12, borderWidth: 1, borderRadius: 16, padding: 14, gap: 10 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden' as const },
  caption: (c: string) => ({ color: c, fontSize: 13, paddingHorizontal: 16, marginTop: 4 }),
};
