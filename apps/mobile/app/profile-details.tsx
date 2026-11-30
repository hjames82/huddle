import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import {
  BANNER_COLORS,
  createsManagerCycle,
  defaultWorkingHours,
  isAdmin,
  isValidDate,
  isValidWorkingHours,
  normalizeExpertise,
  PROFILE_LIMITS,
  visibleFields,
  WEEKDAY_SHORT,
  type MemberProfile,
  type ProfileLink,
  type ProfileUpdate,
  type WorkingHours,
} from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { useGiphy } from '../src/giphy';
import { ProfileBannerView } from '../src/components/ProfileExtras';
import { Sheet } from '../src/ui/Sheet';
import { Button, Chip, Field, Icon, IconButton, ListRow, SectionHeader, Switch, Text } from '../src/components/ui';

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Edit the extended profile: banner, About me, working hours, start date, manager, links,
 * expertise and custom fields. `?id=` lets admins set someone's manager, start date and fields.
 */
export default function ProfileDetails() {
  const t = useTheme();
  const params = useLocalSearchParams<{ id?: string; section?: string }>();
  const { state } = useStore();
  const { profiles, fields, putProfile } = useGiphy();
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const userId = params.id || meId;
  const self = userId === meId;
  const person = state.members[userId];
  const [p, setP] = useState<MemberProfile | null>(null);
  const [about, setAbout] = useState('');
  const [bannerColor, setBannerColor] = useState<string | null>(null);
  const [hours, setHours] = useState<WorkingHours | null>(null);
  const [startDate, setStartDate] = useState('');
  const [managerId, setManagerId] = useState('');
  const [links, setLinks] = useState<ProfileLink[]>([]);
  const [expertise, setExpertise] = useState<string[]>([]);
  const [tag, setTag] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<null | 'manager' | { field: string }>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef<Record<string, number>>({});

  useEffect(() => {
    if (!ws) return;
    api
      .getProfile(ws.id, userId)
      .then(({ profile: x }) => {
        setP(x);
        setAbout(x.about);
        setBannerColor(x.bannerColor);
        setHours(x.workingHours);
        setStartDate(x.startDate ?? '');
        setManagerId(x.managerId ?? '');
        setLinks(x.links);
        setExpertise(x.expertise);
        setValues(x.fields);
        // Jump to the section a "Complete your profile" link asked for.
        if (params.section) setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, (offsets.current[params.section!] ?? 0) - 12), animated: true }), 300);
      })
      .catch((e) => Alert.alert('Could not load the profile', errorMessage(e)));
  }, [ws?.id, userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const managerOf = useMemo(() => new Map(Object.values(profiles).map((x) => [x.userId, x.managerId])), [profiles]);
  if (!ws || !person) return null;
  if (!self && !isAdmin(ws.role)) return null;
  const editable = visibleFields(fields, ws.role);
  const candidates = Object.values(state.members)
    .filter((m) => !m.deactivated && !m.isBot && m.userId !== userId)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const mark = (key: string) => ({ onLayout: (e: { nativeEvent: { layout: { y: number } } }) => (offsets.current[key] = e.nativeEvent.layout.y) });
  const setDay = (d: number, v: { start: string; end: string } | null) => setHours((h) => (h ? { ...h, days: h.days.map((x, i) => (i === d ? v : x)) } : h));

  async function pickBanner() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [3, 1], quality: 0.7 });
    if (r.canceled || !r.assets[0]) return;
    const a = r.assets[0];
    if (a.fileSize && a.fileSize > 2 * 1024 * 1024) return Alert.alert('Image too large', 'Banner images must be 2 MB or smaller.');
    setBusy('banner');
    try {
      const form = new FormData();
      if (Platform.OS === 'web') {
        const blob = (a as { file?: File }).file ?? (await (await fetch(a.uri)).blob());
        form.append('file', blob, a.fileName ?? 'banner.jpg');
      } else form.append('file', { uri: a.uri, name: a.fileName ?? 'banner.jpg', type: a.mimeType ?? 'image/jpeg' } as unknown as Blob);
      const { profile } = await api.uploadBanner(ws!.id, form);
      setP(profile);
      putProfile(profile);
    } catch (e) {
      Alert.alert('Could not upload', errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  async function removeBanner() {
    try {
      const { profile } = await api.removeBanner(ws!.id);
      setP(profile);
      putProfile(profile);
    } catch (e) {
      Alert.alert('Could not remove', errorMessage(e));
    }
  }

  async function save() {
    if (startDate && !isValidDate(startDate)) return Alert.alert('Start date', 'Use the format YYYY-MM-DD, e.g. 2025-03-04.');
    if (hours && !isValidWorkingHours(hours)) return Alert.alert('Working hours', 'Use 24-hour times like 09:00 and 17:30, with different start and end.');
    setBusy('save');
    try {
      const changed: Record<string, string> = {};
      for (const f of editable) if ((values[f.id] ?? '') !== (p?.fields[f.id] ?? '')) changed[f.id] = (values[f.id] ?? '').trim();
      const b: ProfileUpdate = { startDate: startDate || null, managerId: managerId || null, fields: changed };
      if (self)
        Object.assign(b, {
          about,
          bannerColor,
          workingHours: hours,
          links: links.filter((l) => l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() })),
          expertise: normalizeExpertise([...expertise, ...tag.split(',')]),
        });
      const { profile } = await api.updateMemberProfile(ws!.id, userId, b);
      putProfile(profile);
      router.back();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const manager = managerId ? state.members[managerId] : undefined;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView ref={scroll} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        {!self ? <Text style={{ color: t.muted, padding: 16, paddingBottom: 0 }}>As an admin you can set {person.displayName}’s manager, start date and profile fields.</Text> : null}
        {self ? (
          <>
            <ProfileBannerView profile={p ? { ...p, bannerColor } : null} userId={userId} height={96} />
            <SectionHeader>Banner</SectionHeader>
            <View style={s.swatches} accessibilityRole="radiogroup" accessibilityLabel="Banner colour">
              {BANNER_COLORS.map((c) => (
                <Pressable key={c} onPress={() => setBannerColor(c)} accessibilityRole="radio" accessibilityState={{ checked: bannerColor === c }} accessibilityLabel={`Colour ${c}`} style={[s.swatch, { backgroundColor: c }, bannerColor === c && { borderWidth: 3, borderColor: t.text }]}>
                  {bannerColor === c ? <Icon name="check" size={16} color="#FFFFFF" /> : null}
                </Pressable>
              ))}
              <Pressable onPress={() => setBannerColor(null)} accessibilityRole="radio" accessibilityState={{ checked: !bannerColor }} accessibilityLabel="No colour" style={[s.swatch, { backgroundColor: t.chip }, !bannerColor && { borderWidth: 3, borderColor: t.text }]}>
                <Icon name="x" size={16} color={t.muted} />
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginTop: 10 }}>
              <Button kind="secondary" size="sm" icon="image" title={p?.bannerUrl ? 'Replace image' : 'Upload image'} onPress={pickBanner} loading={busy === 'banner'} />
              {p?.bannerUrl ? <Button kind="ghost" size="sm" title="Remove image" onPress={removeBanner} /> : null}
            </View>

            <View {...mark('about')} style={{ paddingHorizontal: 16, marginTop: 16 }}>
              <Field label="About me" value={about} onChangeText={setAbout} multiline maxLength={PROFILE_LIMITS.about} placeholder="What you work on, how you like to work…" hint={`**bold**, _italic_ and links work · ${about.length}/${PROFILE_LIMITS.about}`} />
            </View>

            <View {...mark('hours')}>
              <ListRow title="Show my working hours" right={<Switch value={!!hours} onValueChange={(v) => setHours(v ? defaultWorkingHours(state.user?.timezone ?? null) : null)} accessibilityLabel="Show my working hours" />} />
              {hours
                ? DAY_ORDER.map((d) => {
                    const v = hours.days[d];
                    return (
                      <View key={d} style={s.day}>
                        <Switch value={!!v} onValueChange={(on) => setDay(d, on ? { start: '09:00', end: '17:00' } : null)} accessibilityLabel={`Work on ${WEEKDAY_SHORT[d]}`} />
                        <Text style={{ width: 44, fontWeight: '700' }}>{WEEKDAY_SHORT[d]}</Text>
                        {v ? (
                          <>
                            <TimeBox value={v.start} label={`${WEEKDAY_SHORT[d]} start`} onChange={(x) => setDay(d, { ...v, start: x })} />
                            <Text style={{ color: t.muted }}>–</Text>
                            <TimeBox value={v.end} label={`${WEEKDAY_SHORT[d]} end`} onChange={(x) => setDay(d, { ...v, end: x })} />
                          </>
                        ) : (
                          <Text style={{ color: t.muted }}>Off</Text>
                        )}
                      </View>
                    );
                  })
                : null}
              {hours ? (
                <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16, marginTop: 6 }}>
                  24-hour times, in {(hours.tz ?? state.user?.timezone ?? 'your profile’s time zone').replace(/_/g, ' ')}. Change your time zone in Edit profile.
                </Text>
              ) : null}
            </View>
          </>
        ) : null}

        <View {...mark('start')} style={{ paddingHorizontal: 16, marginTop: 16 }}>
          <Field label="Start date" value={startDate} onChangeText={setStartDate} placeholder="YYYY-MM-DD" autoCapitalize="none" keyboardType="numbers-and-punctuation" maxLength={10} hint="Shows as “Joined Mar 2025 · 1 year 8 months”." />
        </View>
        <View {...mark('manager')}>
          <ListRow icon="users" title={manager ? manager.displayName : 'No manager'} subtitle="Manager" onPress={() => setPicking('manager')} chevron />
        </View>

        {self ? (
          <>
            <View {...mark('links')}>
              <SectionHeader>Links</SectionHeader>
              {links.map((l, i) => (
                <View key={i} style={{ paddingHorizontal: 16, flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                  <View style={{ flex: 1 }}>
                    <Field value={l.label} onChangeText={(x) => setLinks((ls) => ls.map((y, j) => (j === i ? { ...y, label: x } : y)))} placeholder="Label (optional)" accessibilityLabel={`Link ${i + 1} label`} maxLength={PROFILE_LIMITS.linkLabel} containerStyle={{ marginBottom: 6 }} />
                    <Field value={l.url} onChangeText={(x) => setLinks((ls) => ls.map((y, j) => (j === i ? { ...y, url: x } : y)))} placeholder="https://" autoCapitalize="none" keyboardType="url" accessibilityLabel={`Link ${i + 1} address`} maxLength={PROFILE_LIMITS.linkUrl} />
                  </View>
                  <IconButton icon="trash-2" accessibilityLabel={`Remove link ${i + 1}`} onPress={() => setLinks((ls) => ls.filter((_, j) => j !== i))} />
                </View>
              ))}
              {links.length < PROFILE_LIMITS.links ? <Button kind="ghost" size="sm" icon="plus" title="Add link" style={{ alignSelf: 'flex-start', marginLeft: 8 }} onPress={() => setLinks((ls) => [...ls, { label: '', url: '' }])} /> : null}
            </View>
            <View {...mark('expertise')}>
              <SectionHeader>Expertise</SectionHeader>
              <View style={s.chips}>
                {expertise.map((x) => (
                  <Chip key={x} label={x} onRemove={() => setExpertise((l) => l.filter((y) => y !== x))} accessibilityLabel={`Remove ${x}`} />
                ))}
              </View>
              <View style={{ paddingHorizontal: 16, flexDirection: 'row', gap: 8, alignItems: 'flex-start', marginTop: 8 }}>
                <View style={{ flex: 1 }}>
                  <Field
                    value={tag}
                    onChangeText={setTag}
                    placeholder="e.g. Postgres, Hiring"
                    accessibilityLabel="Add expertise"
                    editable={expertise.length < PROFILE_LIMITS.expertise}
                    onSubmitEditing={() => (setExpertise(normalizeExpertise([...expertise, ...tag.split(',')])), setTag(''))}
                    returnKeyType="done"
                  />
                </View>
                <Button kind="secondary" title="Add" disabled={!tag.trim()} onPress={() => (setExpertise(normalizeExpertise([...expertise, ...tag.split(',')])), setTag(''))} />
              </View>
            </View>
          </>
        ) : null}

        {editable.length ? <SectionHeader>Details</SectionHeader> : null}
        {editable.map((f) => {
          const v = values[f.id] ?? '';
          const set = (x: string) => setValues((o) => ({ ...o, [f.id]: x }));
          const label = `${f.name}${f.required ? ' *' : ''}${f.visibility === 'admins' ? ' (admins only)' : ''}`;
          return (
            <View key={f.id} {...mark(`field:${f.id}`)} style={f.type === 'select' ? undefined : { paddingHorizontal: 16 }}>
              {f.type === 'select' ? (
                <ListRow title={v || 'Not set'} subtitle={label} onPress={() => setPicking({ field: f.id })} chevron />
              ) : (
                <Field
                  label={label}
                  value={v}
                  onChangeText={set}
                  multiline={f.type === 'long_text'}
                  autoCapitalize={f.type === 'link' || f.type === 'date' ? 'none' : 'sentences'}
                  keyboardType={f.type === 'link' ? 'url' : f.type === 'date' ? 'numbers-and-punctuation' : 'default'}
                  placeholder={f.type === 'date' ? 'YYYY-MM-DD' : f.type === 'link' ? 'https://' : undefined}
                  maxLength={f.type === 'text' ? 200 : PROFILE_LIMITS.fieldValue}
                />
              )}
            </View>
          );
        })}

        <View style={{ padding: 16 }}>
          <Button title="Save" onPress={save} loading={busy === 'save'} disabled={!p} />
        </View>
      </ScrollView>

      <Sheet visible={picking === 'manager'} onClose={() => setPicking(null)} title="Manager">
        <ListRow title="No manager" icon="slash" onPress={() => (setManagerId(''), setPicking(null))} right={!managerId ? <Icon name="check" size={18} color={t.accentInk} /> : undefined} />
        {candidates.map((m) => {
          const loop = createsManagerCycle(userId, m.userId, managerOf);
          return (
            <ListRow
              key={m.userId}
              title={m.displayName}
              subtitle={loop ? 'Reports to you' : m.title || undefined}
              onPress={loop ? undefined : () => (setManagerId(m.userId), setPicking(null))}
              right={managerId === m.userId ? <Icon name="check" size={18} color={t.accentInk} /> : undefined}
              style={loop ? { opacity: 0.45 } : undefined}
            />
          );
        })}
      </Sheet>
      {picking && typeof picking === 'object' ? (
        <Sheet visible onClose={() => setPicking(null)} title={fields.find((f) => f.id === picking.field)?.name}>
          <ListRow title="Not set" onPress={() => (setValues((o) => ({ ...o, [picking.field]: '' })), setPicking(null))} />
          {(fields.find((f) => f.id === picking.field)?.options ?? []).map((o) => (
            <ListRow
              key={o}
              title={o}
              onPress={() => (setValues((x) => ({ ...x, [picking.field]: o })), setPicking(null))}
              right={values[picking.field] === o ? <Icon name="check" size={18} color={t.accentInk} /> : undefined}
            />
          ))}
        </Sheet>
      ) : null}
    </KeyboardAvoidingView>
  );
}

/** HH:MM (24h) entry; keeps the last valid value. */
function TimeBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const t = useTheme();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <TextInput
      value={text}
      onChangeText={(x) => {
        setText(x);
        const v = /^\d:\d\d$/.test(x) ? `0${x}` : x;
        if (HHMM.test(v)) onChange(v);
      }}
      onBlur={() => setText(value)}
      accessibilityLabel={label}
      keyboardType="numbers-and-punctuation"
      maxLength={5}
      style={[s.time, { borderColor: HHMM.test(text.padStart(5, '0')) ? t.borderStrong : t.danger, color: t.text, backgroundColor: t.card }]}
    />
  );
}

const s = StyleSheet.create({
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16 },
  swatch: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  day: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, minHeight: 48 },
  time: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16, width: 76, textAlign: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 },
});
