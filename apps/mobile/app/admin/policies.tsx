import React, { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Switch } from '../../src/ui/primitives';
import { useInbox } from '../../src/inbox';
import { Text } from '../../src/ui/Text';
import {
  aiPerHour,
  GIF_RATINGS,
  gifSettings,
  mergeSettings,
  type ApprovalAudience,
  type Audience,
  type GifRating,
  type NotifyLevel,
  type WorkspaceSettings,
} from '@huddle/shared';
import { router } from 'expo-router';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Button, Field, Icon, SectionTitle, Segmented, useToast } from '../../src/components/ui';
import { SecurityPolicySection } from '../../src/components/SecurityPolicies';
import { AiKeySection } from '../../src/components/AiKeySection';
import { OwnerLocked, OwnerOnlyBanner, OwnerOnlyLabel } from '../../src/components/HardenBits';
import { EMAIL_VISIBILITY_LABELS, type EmailVisibility } from '@huddle/shared';
import { FormScroll } from '../../src/ui/keyboard';

/** Presets keep choices simple; a custom server value still shows up as its own option. */
function withCurrent<T extends number | null>(presets: { label: string; value: T }[], current: T, fmt: (v: T) => string) {
  return presets.some((p) => p.value === current) ? presets : [...presets, { label: fmt(current), value: current }];
}

function Policies() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const [s, setS] = useState<WorkspaceSettings>(ws.settings);
  const [name, setName] = useState(ws.name);
  const [domains, setDomains] = useState(ws.settings.allowedEmailDomains.join(', '));
  const [maxMb, setMaxMb] = useState(String(ws.settings.maxFileSizeMb));
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const set = (patch: Partial<WorkspaceSettings>) => setS((x) => mergeSettings(x, patch));
  const locked = ws.role !== 'owner'; // harden: owner-only policies are read-only for admins
  const aiConfigured = useInbox().ai.configured;

  async function save() {
    setBusy(true);
    try {
      const settings: WorkspaceSettings = {
        ...s,
        allowedEmailDomains: domains
          .split(/[\s,]+/)
          .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
          .filter(Boolean),
        maxFileSizeMb: Math.max(1, Math.min(1024, parseInt(maxMb, 10) || s.maxFileSizeMb)),
      };
      await api.updateWorkspace(ws.id, { name: name.trim() || ws.name, settings });
      await actions.reloadWorkspace();
      toast('Policies saved');
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const who = (v: Audience, on: (v: Audience) => void) => (
    <Segmented<Audience>
      value={v}
      onChange={on}
      options={[
        { label: 'Everyone', value: 'everyone' },
        { label: 'Admins only', value: 'admins' },
      ]}
    />
  );

  // control: channel creation and invites can also be "members ask, an admin approves".
  const whoApproval = (v: ApprovalAudience, on: (v: ApprovalAudience) => void) => (
    <Segmented<ApprovalAudience>
      value={v}
      onChange={on}
      options={[
        { label: 'Everyone', value: 'everyone' },
        { label: 'With approval', value: 'everyone_with_approval' },
        { label: 'Admins', value: 'admins' },
      ]}
    />
  );

  function Item({ title, help, children, ownerOnly }: { title: string; help: string; children: React.ReactNode; ownerOnly?: boolean }) {
    return (
      <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
        <Text style={{ fontSize: 16, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 2, marginBottom: ownerOnly && locked ? 0 : 10 }}>{help}</Text>
        {ownerOnly && locked ? <View style={{ marginBottom: 10 }}><OwnerOnlyLabel /></View> : null}
        <OwnerLocked locked={!!ownerOnly && locked}>{children}</OwnerLocked>
      </View>
    );
  }
  function Toggle({ title, help, value, onChange, ownerOnly }: { title: string; help: string; value: boolean; onChange: (v: boolean) => void; ownerOnly?: boolean }) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{title}</Text>
          <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 2 }}>{help}</Text>
          {ownerOnly && locked ? <OwnerOnlyLabel /> : null}
        </View>
        <Switch value={value} disabled={!!ownerOnly && locked} onValueChange={onChange} />
      </View>
    );
  }

  const editOpts = withCurrent<number | null>(
    [
      { label: 'Always', value: null },
      { label: '15 min', value: 15 },
      { label: '1 hour', value: 60 },
      { label: '1 day', value: 1440 },
      { label: 'Never', value: 0 },
    ],
    s.messageEditWindowMinutes,
    (v) => `${v} min`,
  );
  const retentionOpts = withCurrent<number | null>(
    [
      { label: 'Forever', value: null },
      { label: '30 days', value: 30 },
      { label: '90 days', value: 90 },
      { label: '1 year', value: 365 },
    ],
    s.messageRetentionDays,
    (v) => `${v} days`,
  );

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      {locked ? <OwnerOnlyBanner /> : null}
      <Pressable
        onPress={() => router.push('/admin/presets')}
        accessibilityRole="button"
        style={{ margin: 16, marginBottom: 0, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: t.border, flexDirection: 'row', alignItems: 'center', gap: 12 }}
      >
        <Icon name="layers" size={20} color={t.accentInk} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>Start from a preset</Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>Simple team, Company or Client-facing — preview before applying</Text>
        </View>
        <Icon name="chevron-right" size={18} color={t.faint} />
      </Pressable>
      <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
        <Field label="Workspace name" value={name} onChangeText={setName} />
        <Field label="Welcome message" value={s.welcomeMessage} onChangeText={(welcomeMessage) => set({ welcomeMessage })} multiline hint="Shown at the top of everyone’s home screen. Leave blank to hide." />
      </View>

      <SectionTitle>Who can…</SectionTitle>
      <Item title="Create public channels" help="Public channels can be found and joined by any member.">
        {whoApproval(s.whoCanCreatePublicChannels, (v) => set({ whoCanCreatePublicChannels: v }))}
      </Item>
      <Item title="Create private channels" help="Private channels are invite-only.">
        {whoApproval(s.whoCanCreatePrivateChannels, (v) => set({ whoCanCreatePrivateChannels: v }))}
      </Item>
      <Item title="Invite people" help="Admins can always invite. Guests never can. “With approval” lets members ask; admins approve in Requests.">
        {whoApproval(s.whoCanInvite, (v) => set({ whoCanInvite: v }))}
      </Item>
      <Item title="Manage user groups" help="Create, edit and delete groups like @design. Guests never can.">
        {who(s.whoCanManageUserGroups, (v) => set({ whoCanManageUserGroups: v }))}
      </Item>
      <Item title="Delete messages" help="Admins can always remove messages; it’s recorded in the audit log.">
        <Segmented
          value={s.whoCanDeleteMessages}
          onChange={(whoCanDeleteMessages) => set({ whoCanDeleteMessages })}
          options={[
            { label: 'Authors & admins', value: 'author_and_admins' },
            { label: 'Admins only', value: 'admins_only' },
          ]}
        />
      </Item>
      <Item title="Edit their messages" help="How long after posting people can still edit.">
        <Segmented value={s.messageEditWindowMinutes} onChange={(messageEditWindowMinutes) => set({ messageEditWindowMinutes })} options={editOpts} />
      </Item>
      <Item title="See edit history" help="Earlier versions of edited messages are kept and follow retention. Admins can always see them.">
        <Segmented
          value={s.whoCanViewEditHistory}
          onChange={(whoCanViewEditHistory) => set({ whoCanViewEditHistory })}
          options={[
            { label: 'Author & admins', value: 'author_and_admins' },
            { label: 'Everyone', value: 'everyone' },
            { label: 'Admins', value: 'admins' },
          ]}
        />
      </Item>
      <Toggle
        title="Read receipts"
        help="People can ask who has read an important message (automatic for announcement channels and @channel by admins). Never on ordinary messages; only the sender and admins see who read it."
        value={s.allowReadReceipts}
        onChange={(allowReadReceipts) => set({ allowReadReceipts })}
      />

      <SectionTitle>Access</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Field
          label="Allowed email domains"
          value={domains}
          onChangeText={setDomains}
          placeholder="acme.com, acme.co.uk"
          autoCapitalize="none"
          editable={!locked}
          hint={locked ? 'Owners only. If set, only these domains can be invited.' : 'If set, only these domains can be invited. Leave blank to allow anyone.'}
        />
      </View>
      <Toggle
        ownerOnly
        title="Let my domain join without an invite"
        help="People with an allowed domain can find and join this workspace once they’ve confirmed their email."
        value={s.autoJoinAllowedDomains}
        onChange={(autoJoinAllowedDomains) => set({ autoJoinAllowedDomains })}
      />
      <Toggle title="Allow guests" help="Guests only see the channels you pick for them." value={s.allowGuests} onChange={(allowGuests) => set({ allowGuests })} />
      <Item title="Add guests to channels" help="Who can add existing guests to more channels.">
        <Segmented
          value={s.whoCanAddGuestsToChannels}
          onChange={(whoCanAddGuestsToChannels) => set({ whoCanAddGuestsToChannels })}
          options={[
            { label: 'Admins', value: 'admins' },
            { label: 'Admins & channel managers', value: 'admins_and_managers' },
          ]}
        />
      </Item>
      <Item title="Guest access ends" help="Default for new guest invites. The inviter is reminded 3 days before.">
        <Segmented<number | null>
          value={s.guestExpiryDays}
          onChange={(guestExpiryDays) => set({ guestExpiryDays })}
          options={withCurrent<number | null>(
            [
              { label: 'Never', value: null },
              { label: '7 days', value: 7 },
              { label: '30 days', value: 30 },
              { label: '90 days', value: 90 },
            ],
            s.guestExpiryDays,
            (v) => `${v} days`,
          )}
        />
      </Item>
      <Toggle title="Allow direct messages" help="Turn off to keep all conversation in channels." value={s.allowDirectMessages} onChange={(allowDirectMessages) => set({ allowDirectMessages })} />
      {/* harden: guest isolation and contact details */}
      <Toggle
        ownerOnly
        title="Guests can message anyone"
        help="Off: guests can only message, and only see, people who share a channel with them."
        value={s.guestsCanMessageAnyone}
        onChange={(guestsCanMessageAnyone) => set({ guestsCanMessageAnyone })}
      />
      <Item ownerOnly title="Who can see email addresses and phone numbers" help="In member lists, profiles and search. Everyone always sees their own.">
        <Segmented<EmailVisibility>
          value={s.showEmailTo}
          onChange={(showEmailTo) => set({ showEmailTo })}
          options={(Object.keys(EMAIL_VISIBILITY_LABELS) as EmailVisibility[]).map((v) => ({ label: v === 'everyone' ? 'Everyone' : v === 'members' ? 'Members' : 'Admins', value: v }))}
        />
      </Item>

      <SecurityPolicySection value={s} onChange={set} readOnly={locked} />
      <Toggle
        title="Recommend two-factor authentication"
        help="Members without it show up in Admin → Health, without being locked out."
        value={s.recommend2fa}
        onChange={(recommend2fa) => set({ recommend2fa })}
      />

      <SectionTitle>Features</SectionTitle>
      <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16 }}>Turn off what your team doesn’t need — the app gets simpler for everyone.</Text>
      <Toggle title="Threads" help="Reply to a message without cluttering the channel." value={s.features.threads} onChange={(threads) => set({ features: { ...s.features, threads } })} />
      <Toggle title="Reactions" help="Emoji responses on messages." value={s.features.reactions} onChange={(reactions) => set({ features: { ...s.features, reactions } })} />
      <Toggle title="File uploads" help="Share photos and files in messages." value={s.features.fileUploads} onChange={(fileUploads) => set({ features: { ...s.features, fileUploads } })} />
      <Toggle title="Pins" help="Pin important messages to a channel." value={s.features.pins} onChange={(pins) => set({ features: { ...s.features, pins } })} />
      {/* giphy */}
      <Toggle title="GIFs" help="Search GIPHY from the composer and use /giphy (needs a GIPHY key on the server)." value={gifSettings(s).enabled} onChange={(enabled) => set({ gifs: { ...gifSettings(s), enabled } })} />
      <Item title="GIF content rating" help="The most mature GIPHY rating search results may include.">
        <Segmented<GifRating> value={gifSettings(s).rating} onChange={(rating) => set({ gifs: { ...gifSettings(s), rating } })} options={GIF_RATINGS.map((r) => ({ label: r.label, value: r.id }))} />
      </Item>
      <View style={{ paddingHorizontal: 16 }}>
        <Field label="Max file size (MB)" value={maxMb} onChangeText={setMaxMb} keyboardType="number-pad" />
      </View>

      {/* platform: the workspace's own Anthropic key (write-only), plus the AI switch and hourly limit */}
      <SectionTitle>AI</SectionTitle>
      <AiKeySection workspaceId={ws.id} readOnly={locked} />
      {aiConfigured ? (
        <>
          <Toggle title="AI summaries" help="“Summarize” and “Catch me up” with Claude. Only messages a person can already see are sent." value={s.aiSummaries} onChange={(aiSummaries) => set({ aiSummaries })} />
          <Item title="Summaries per person per hour" help="Keeps costs predictable. Asking again for the same messages within a few minutes is free.">
            <Segmented<number>
              value={aiPerHour(s)}
              onChange={(aiSummariesPerHour) => set({ aiSummariesPerHour })}
              options={withCurrent<number>([5, 10, 20, 50].map((n) => ({ label: String(n), value: n })), aiPerHour(s), (v) => String(v))}
            />
          </Item>
        </>
      ) : null}

      <SectionTitle>Notifications</SectionTitle>
      <Item title="Default for new members" help="What people are notified about when they join. Everyone can change their own.">
        <Segmented<NotifyLevel>
          value={s.defaultNotifyLevel}
          onChange={(defaultNotifyLevel) => set({ defaultNotifyLevel })}
          options={[
            { label: 'Everything', value: 'all' },
            { label: 'Mentions & DMs', value: 'mentions' },
            { label: 'Nothing', value: 'none' },
          ]}
        />
      </Item>
      <Item title="Large channels" help="Posting @channel or @here in a channel with more members than this asks for confirmation first.">
        <Segmented<number>
          value={s.largeChannelSize}
          onChange={(largeChannelSize) => set({ largeChannelSize })}
          options={withCurrent<number>([10, 25, 50, 100].map((n) => ({ label: `${n}+`, value: n })), s.largeChannelSize, (v) => `${v}+`)}
        />
      </Item>
      <Toggle
        title="Quiet hours for new members"
        help="New members get notifications on weekdays, 9:00–18:00 in their time zone, until they change it. Existing members aren't affected."
        value={s.defaultQuietHours}
        onChange={(defaultQuietHours) => set({ defaultQuietHours })}
      />
      <Item title="@channel and @here in large channels" help="Who can notify everyone at once in large channels.">
        {who(s.whoCanBroadcastInLargeChannels, (v) => set({ whoCanBroadcastInLargeChannels: v }))}
      </Item>

      <SectionTitle>Data</SectionTitle>
      <Item ownerOnly title="Keep messages" help="Older messages are deleted automatically, every hour.">
        <Segmented value={s.messageRetentionDays} onChange={(messageRetentionDays) => set({ messageRetentionDays })} options={retentionOpts} />
      </Item>

      <View style={{ padding: 16 }}>
        <Button title="Save policies" onPress={save} loading={busy} />
      </View>
    </FormScroll>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <Policies />
    </AdminOnly>
  );
}
