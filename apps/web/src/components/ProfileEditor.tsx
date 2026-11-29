import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BANNER_COLORS,
  createsManagerCycle,
  defaultWorkingHours,
  expertiseCounts,
  isAdmin,
  normalizeExpertise,
  PROFILE_LIMITS,
  visibleFields,
  WEEKDAY_SHORT,
  type MemberProfile,
  type ProfileLink,
  type ProfileUpdate,
  type WorkingHours,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { squareAvatar, timeZones } from '../lib/image';
import { useAuth } from '../state/auth';
import { useWorkspace } from '../state/workspace';
import { useGiphy } from '../state/giphy';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { ProfileBanner } from './FullProfile';
import { Icon } from './ui/Icon';
import { Button, IconButton } from './ui/Button';
import { Field } from './ui/Field';

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/**
 * Edit the extended profile. For yourself: photo, title, banner, About me, working hours, start date,
 * manager, links, expertise and custom fields. Admins editing someone else: manager, start date and fields.
 */
export function ProfileEditor({ userId, section, onClose }: { userId: string; section?: string; onClose: () => void }) {
  const { wid, me, members, memberMap, refreshMembers } = useWorkspace();
  const { user, setUser } = useAuth();
  const { profiles, fields, putProfile } = useGiphy();
  const self = userId === me.userId;
  const admin = isAdmin(me.role);
  const person = memberMap.get(userId);
  const [p, setP] = useState<MemberProfile | null>(profiles.get(userId) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState(me.title);
  const [about, setAbout] = useState('');
  const [bannerColor, setBannerColor] = useState<string | null>(null);
  const [hours, setHours] = useState<WorkingHours | null>(null);
  const [startDate, setStartDate] = useState('');
  const [managerId, setManagerId] = useState('');
  const [links, setLinks] = useState<ProfileLink[]>([]);
  const [expertise, setExpertise] = useState<string[]>([]);
  const [tag, setTag] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .getProfile(wid, userId)
      .then((r) => {
        const x = r.profile;
        setP(x);
        setAbout(x.about);
        setBannerColor(x.bannerColor);
        setHours(x.workingHours);
        setStartDate(x.startDate ?? '');
        setManagerId(x.managerId ?? '');
        setLinks(x.links);
        setExpertise(x.expertise);
        setValues(x.fields);
        setLoaded(true);
      })
      .catch((e) => setErr(errMsg(e)));
  }, [wid, userId]);

  // Jump to the section a "Complete your profile" link asked for.
  useEffect(() => {
    if (!loaded || !section) return;
    const el = body.current?.querySelector<HTMLElement>(`[data-section="${CSS.escape(section)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.querySelector<HTMLElement>('input, textarea, select, button')?.focus({ preventScroll: true });
  }, [loaded, section]);

  const editable = visibleFields(fields, me.role);
  const zones = useMemo(() => {
    const l = timeZones();
    const cur = hours?.tz;
    return cur && !l.includes(cur) ? [cur, ...l] : l;
  }, [hours?.tz]);
  const managerOf = useMemo(() => new Map([...profiles.values()].map((x) => [x.userId, x.managerId])), [profiles]);
  const candidates = members.filter((m) => !m.deactivated && !m.isBot && m.userId !== userId).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const suggestions = useMemo(() => expertiseCounts(profiles.values()).map((x) => x.tag), [profiles]);

  if (!person) return null;
  if (!self && !admin) return null;

  const addTag = () => {
    const next = normalizeExpertise([...expertise, ...tag.split(',')]);
    setExpertise(next);
    setTag('');
  };

  async function uploadPhoto(file?: File) {
    if (!file) return;
    setBusy('photo');
    setErr(null);
    try {
      const blob = await squareAvatar(file);
      if (blob.size > 2 * 1024 * 1024) throw new Error('That photo is too large even after resizing (2 MB max)');
      const form = new FormData();
      form.append('file', blob, 'avatar.jpg');
      setUser((await api.uploadAvatar(form)).user);
      await refreshMembers();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }
  async function uploadBanner(file?: File) {
    if (!file) return;
    setErr(null);
    if (file.size > 2 * 1024 * 1024) return setErr('Banner images must be 2 MB or smaller');
    setBusy('banner');
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const r = await api.uploadBanner(wid, form);
      setP(r.profile);
      putProfile(r.profile);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }
  async function removeBanner() {
    setBusy('banner');
    try {
      const r = await api.removeBanner(wid);
      setP(r.profile);
      putProfile(r.profile);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    setErr(null);
    try {
      const fieldPatch: Record<string, string> = {};
      for (const f of editable) if ((values[f.id] ?? '') !== (p?.fields[f.id] ?? '')) fieldPatch[f.id] = values[f.id] ?? '';
      const b: ProfileUpdate = { startDate: startDate || null, managerId: managerId || null, fields: fieldPatch };
      if (self) {
        Object.assign(b, { about, bannerColor, workingHours: hours, links: links.filter((l) => l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() })), expertise: normalizeExpertise([...expertise, ...tag.split(',')]) });
        if (title !== me.title) {
          await api.updateMyMembership(wid, { title });
          await refreshMembers();
        }
      }
      const r = await api.updateMemberProfile(wid, userId, b);
      putProfile(r.profile);
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const setDay = (d: number, v: { start: string; end: string } | null) => setHours((h) => (h ? { ...h, days: h.days.map((x, i) => (i === d ? v : x)) } : h));

  return (
    <Modal
      title={self ? 'Edit your profile' : `Edit ${person.displayName}’s profile`}
      subtitle={self ? undefined : 'As an admin you can set manager, start date and profile fields.'}
      onClose={onClose}
      size="lg"
      footer={
        <>
          {err && <span className="error-text small grow">{err}</span>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!loaded || !!busy}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="form profile-editor" ref={body}>
        {self && (
          <>
            <div className="pe-cover" data-section="banner">
              <ProfileBanner profile={{ ...(p as MemberProfile), bannerColor }} userId={userId} />
              <div className="pe-cover-avatar" data-section="photo">
                <Avatar name={person.displayName} url={user?.avatarUrl} id={userId} size={72} />
                <Button size="sm" onClick={() => photoInput.current?.click()} disabled={!!busy}>
                  {busy === 'photo' ? 'Uploading…' : user?.avatarUrl ? 'Change photo' : 'Add photo'}
                </Button>
                <input ref={photoInput} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => (uploadPhoto(e.target.files?.[0]), (e.target.value = ''))} />
              </div>
            </div>
            <div className="field" role="group" aria-labelledby="pe-banner-label">
              <span className="field-label" id="pe-banner-label">
                Banner
              </span>
              <div className="swatches pe-swatches" role="radiogroup" aria-label="Banner colour">
                {BANNER_COLORS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={bannerColor === c} aria-label={`Colour ${c}`} className="swatch" style={{ background: c }} onClick={() => setBannerColor(c)}>
                    {bannerColor === c && <Icon name="check" size={14} />}
                  </button>
                ))}
                <button type="button" role="radio" aria-checked={!bannerColor} className="swatch none" aria-label="No colour" onClick={() => setBannerColor(null)}>
                  <Icon name="close" size={14} />
                </button>
              </div>
              <span className="row-gap">
                <Button size="sm" icon="upload" onClick={() => bannerInput.current?.click()} disabled={!!busy}>
                  {busy === 'banner' ? 'Uploading…' : p?.bannerUrl ? 'Replace image' : 'Upload image'}
                </Button>
                {p?.bannerUrl && (
                  <Button size="sm" variant="ghost" onClick={removeBanner} disabled={!!busy}>
                    Remove image
                  </Button>
                )}
              </span>
              <span className="hint">Pick a colour, or upload an image (PNG, JPEG, GIF or WebP, 2 MB max). An image is shown instead of the colour.</span>
            </div>
            <input ref={bannerInput} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => (uploadBanner(e.target.files?.[0]), (e.target.value = ''))} />
            <div data-section="title">
              <Field label="Title" hint='e.g. "Product designer"'>
                <input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
              </Field>
            </div>
            <div data-section="about">
              <Field label="About me" hint={`Formatting like **bold**, _italic_ and links works. ${about.length}/${PROFILE_LIMITS.about}`}>
                <textarea className="input" rows={4} value={about} maxLength={PROFILE_LIMITS.about} onChange={(e) => setAbout(e.target.value)} placeholder="What you work on, what you’re into, how you like to work…" />
              </Field>
            </div>
            <fieldset className="pe-hours" data-section="hours">
              <legend>Working hours</legend>
              <label className="check-inline">
                <input type="checkbox" checked={!!hours} onChange={(e) => setHours(e.target.checked ? defaultWorkingHours(user?.timezone ?? person.timezone ?? null) : null)} />
                Show when I usually work
              </label>
              {hours && (
                <>
                  <div className="pe-days">
                    {DAY_ORDER.map((d) => {
                      const v = hours.days[d];
                      return (
                        <div key={d} className={`pe-day ${v ? '' : 'off'}`}>
                          <label className="check-inline">
                            <input type="checkbox" checked={!!v} onChange={(e) => setDay(d, e.target.checked ? { start: '09:00', end: '17:00' } : null)} />
                            {WEEKDAY_SHORT[d]}
                          </label>
                          {v ? (
                            <span className="pe-times">
                              <input className="input" type="time" aria-label={`${WEEKDAY_SHORT[d]} start`} value={v.start} onChange={(e) => e.target.value && setDay(d, { ...v, start: e.target.value })} />
                              <span aria-hidden>–</span>
                              <input className="input" type="time" aria-label={`${WEEKDAY_SHORT[d]} end`} value={v.end} onChange={(e) => e.target.value && setDay(d, { ...v, end: e.target.value })} />
                            </span>
                          ) : (
                            <span className="muted small">Off</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <Field label="Time zone for these hours">
                    <span className="select">
                      <select value={hours.tz ?? ''} onChange={(e) => setHours({ ...hours, tz: e.target.value || null })}>
                        <option value="">My profile’s time zone{user?.timezone ? ` (${user.timezone.replace(/_/g, ' ')})` : ''}</option>
                        {zones.map((z) => (
                          <option key={z} value={z}>
                            {z.replace(/_/g, ' ')}
                          </option>
                        ))}
                      </select>
                    </span>
                  </Field>
                </>
              )}
            </fieldset>
          </>
        )}

        <div className="two-col">
          <div data-section="start">
            <Field label="Start date" hint="Shows as “Joined Mar 2025 · 1 year 8 months”.">
              <input className="input" type="date" value={startDate} max="2200-12-31" onChange={(e) => setStartDate(e.target.value)} />
            </Field>
          </div>
          <div data-section="manager">
            <Field label="Manager">
              <span className="select">
                <select value={managerId} onChange={(e) => setManagerId(e.target.value)}>
                  <option value="">No manager</option>
                  {candidates.map((m) => {
                    const loop = createsManagerCycle(userId, m.userId, managerOf);
                    return (
                      <option key={m.userId} value={m.userId} disabled={loop}>
                        {m.displayName}
                        {m.title ? ` — ${m.title}` : ''}
                        {loop ? ' (reports to you)' : ''}
                      </option>
                    );
                  })}
                </select>
              </span>
            </Field>
          </div>
        </div>

        {self && (
          <>
            <fieldset data-section="links">
              <legend>Links</legend>
              {links.map((l, i) => (
                <div key={i} className="pe-link">
                  <input className="input" placeholder="Label (optional)" aria-label={`Link ${i + 1} label`} maxLength={PROFILE_LIMITS.linkLabel} value={l.label} onChange={(e) => setLinks((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} />
                  <input className="input grow" type="url" placeholder="https://" aria-label={`Link ${i + 1} address`} maxLength={PROFILE_LIMITS.linkUrl} value={l.url} onChange={(e) => setLinks((x) => x.map((y, j) => (j === i ? { ...y, url: e.target.value } : y)))} />
                  <IconButton size="sm" icon="trash" label={`Remove link ${i + 1}`} onClick={() => setLinks((x) => x.filter((_, j) => j !== i))} />
                </div>
              ))}
              {links.length < PROFILE_LIMITS.links && (
                <Button size="sm" icon="plus" variant="ghost" onClick={() => setLinks((x) => [...x, { label: '', url: '' }])}>
                  Add link
                </Button>
              )}
              <span className="hint">Up to {PROFILE_LIMITS.links}, starting with http:// or https://.</span>
            </fieldset>
            <fieldset data-section="expertise">
              <legend>Expertise</legend>
              <div className="chips">
                {expertise.map((t) => (
                  <span key={t} className="chip">
                    {t}
                    <button type="button" className="icon-btn sm" aria-label={`Remove ${t}`} onClick={() => setExpertise((x) => x.filter((y) => y !== t))}>
                      <Icon name="close" size={12} />
                    </button>
                  </span>
                ))}
              </div>
              <span className="row-gap">
                <input
                  className="input grow"
                  list="expertise-suggestions"
                  value={tag}
                  maxLength={PROFILE_LIMITS.expertiseTag * 3}
                  placeholder="e.g. Postgres, Hiring, Design systems"
                  aria-label="Add expertise"
                  disabled={expertise.length >= PROFILE_LIMITS.expertise}
                  onChange={(e) => setTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                />
                <Button size="sm" onClick={addTag} disabled={!tag.trim()}>
                  Add
                </Button>
              </span>
              <datalist id="expertise-suggestions">
                {suggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </fieldset>
          </>
        )}

        {editable.length > 0 && (
          <fieldset>
            <legend>Details</legend>
            {editable.map((f) => {
              const v = values[f.id] ?? '';
              const set = (x: string) => setValues((o) => ({ ...o, [f.id]: x }));
              const label = (
                <>
                  {f.name}
                  {f.required && <span aria-label="required"> *</span>}
                  {f.visibility === 'admins' && <span className="tag">Admins only</span>}
                </>
              );
              return (
                <div key={f.id} data-section={`field:${f.id}`}>
                  <Field label={label}>
                    {f.type === 'long_text' ? (
                      <textarea className="input" rows={3} value={v} maxLength={PROFILE_LIMITS.fieldValue} onChange={(e) => set(e.target.value)} />
                    ) : f.type === 'select' ? (
                      <span className="select">
                        <select value={v} onChange={(e) => set(e.target.value)}>
                          <option value="">—</option>
                          {f.options.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      </span>
                    ) : (
                      <input className="input" type={f.type === 'date' ? 'date' : f.type === 'link' ? 'url' : 'text'} placeholder={f.type === 'link' ? 'https://' : undefined} value={v} maxLength={f.type === 'text' ? 200 : PROFILE_LIMITS.fieldValue} onChange={(e) => set(e.target.value)} />
                    )}
                  </Field>
                </div>
              );
            })}
          </fieldset>
        )}
      </div>
    </Modal>
  );
}
