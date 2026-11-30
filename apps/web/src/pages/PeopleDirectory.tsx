import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { expertiseCounts, filterPeople, isWorkingNow, visibleFields, workingHoursToday, type Member, type MemberProfile, type PeopleSort } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { useGiphy } from '../state/giphy';
import { Avatar } from '../components/Avatar';
import { Empty } from '../components/Empty';
import { LocalTime, useNow } from '../components/LocalTime';
import { ProfileCompletenessCard } from '../components/FullProfile';
import { Icon } from '../components/ui/Icon';
import { LoadMore } from '../lib/usePaged';

const PAGE = 60;

const SORTS: [PeopleSort, string][] = [
  ['name', 'Name (A–Z)'],
  ['working', 'Working now first'],
  ['newest', 'Newest first'],
  ['tenure', 'Longest tenure'],
];

/** People directory: search, filter by expertise / manager / custom fields / working now, and sort. */
export function PeopleDirectory() {
  const { members, memberMap, online, me } = useWorkspace();
  const { openProfile } = usePeople();
  const { profiles, fields } = useGiphy();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const now = useNow(60_000);
  const expertise = params.get('expertise') ?? '';
  const managerId = params.get('manager') ?? '';
  const workingNow = params.get('working') === '1';
  const sort = (params.get('sort') as PeopleSort) || 'name';
  const filterable = visibleFields(fields, me.role).filter((f) => f.type === 'select' || f.type === 'text');
  const fieldFilters = Object.fromEntries(filterable.map((f) => [f.id, params.get(`f.${f.id}`) ?? '']).filter(([, v]) => v));

  // Deep link from "Copy link" on a profile: /people?profile=<id>
  useEffect(() => {
    const id = params.get('profile');
    if (!id) return;
    openProfile(id);
    const n = new URLSearchParams(params);
    n.delete('profile');
    setParams(n, { replace: true });
  }, [params, setParams, openProfile]);

  const setParam = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const tags = useMemo(() => expertiseCounts(profiles.values()), [profiles]);
  const managers = useMemo(() => {
    const ids = new Set([...profiles.values()].map((p) => p.managerId).filter((x): x is string => !!x));
    return [...ids].map((id) => memberMap.get(id)).filter((m): m is Member => !!m && !m.deactivated).sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [profiles, memberMap]);
  // scale: render in pages as you scroll (large workspaces have thousands of people)
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [q, expertise, managerId, workingNow, sort]);
  const shown = filterPeople(members, profiles, { q, expertise, managerId, fields: fieldFilters, workingNow, sort }, { online, now });
  const active = !!(expertise || managerId || workingNow || Object.keys(fieldFilters).length);

  return (
    <>
      <div className="search-bar people-filters">
        <label className="input-with-icon grow">
          <Icon name="search" size={16} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, title, email, expertise…" aria-label="Search people" />
        </label>
        <span className="select sm">
          <select aria-label="Expertise" value={expertise} onChange={(e) => setParam('expertise', e.target.value)}>
            <option value="">Any expertise</option>
            {tags.map((t) => (
              <option key={t.tag} value={t.tag}>
                {t.tag} ({t.count})
              </option>
            ))}
            {expertise && !tags.some((t) => t.tag.toLowerCase() === expertise.toLowerCase()) && <option value={expertise}>{expertise}</option>}
          </select>
        </span>
        <span className="select sm">
          <select aria-label="Manager" value={managerId} onChange={(e) => setParam('manager', e.target.value)}>
            <option value="">Any manager</option>
            {managers.map((m) => (
              <option key={m.userId} value={m.userId}>
                Reports to {m.displayName}
              </option>
            ))}
          </select>
        </span>
        {filterable.map((f) =>
          f.type === 'select' ? (
            <span key={f.id} className="select sm">
              <select aria-label={f.name} value={fieldFilters[f.id] ?? ''} onChange={(e) => setParam(`f.${f.id}`, e.target.value)}>
                <option value="">Any {f.name.toLowerCase()}</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </span>
          ) : null,
        )}
        <button type="button" className={`chip ${workingNow ? 'on' : ''}`} aria-pressed={workingNow} onClick={() => setParam('working', workingNow ? '' : '1')}>
          <span className="working-dot on" aria-hidden /> Working now
        </button>
        <span className="select sm">
          <select aria-label="Sort" value={sort} onChange={(e) => setParam('sort', e.target.value === 'name' ? '' : e.target.value)}>
            {SORTS.map(([id, l]) => (
              <option key={id} value={id}>
                {l}
              </option>
            ))}
          </select>
        </span>
        {active && (
          <button type="button" className="btn ghost sm" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
            Clear filters
          </button>
        )}
      </div>
      <div className="page-body">
        <ProfileCompletenessCard />
        <p className="muted small people-count" aria-live="polite">
          {shown.length} {shown.length === 1 ? 'person' : 'people'}
        </p>
        <ul className="people-grid">
          {shown.slice(0, limit).map((m) => (
            <DirectoryTile key={m.userId} m={m} p={profiles.get(m.userId)} online={online.has(m.userId)} now={now} onOpen={() => openProfile(m.userId)} />
          ))}
        </ul>
        <LoadMore hasMore={shown.length > limit} loading={false} onMore={() => setLimit((n) => n + PAGE)} label="Show more people" />
        {shown.length === 0 && <Empty icon="user" title={active || q ? 'No one matches those filters' : 'No one here yet'} />}
      </div>
    </>
  );
}

function DirectoryTile({ m, p, online, now, onOpen }: { m: Member; p?: MemberProfile; online: boolean; now: Date; onOpen: () => void }) {
  const working = isWorkingNow(p?.workingHours, m.timezone, now);
  const hours = workingHoursToday(p?.workingHours, m.timezone, now);
  return (
    <li>
      <button type="button" className="person" onClick={onOpen}>
        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={48} online={online} />
        <span className="grow">
          <b>{m.displayName}</b> {m.pronouns && <span className="muted small">({m.pronouns})</span>}{' '}
          {m.role !== 'member' && <span className="tag">{m.role === 'owner' ? 'Owner' : m.role === 'admin' ? 'Admin' : 'Guest'}</span>}
          <span className="muted small block">{m.title || m.email}</span>
          {(m.statusEmoji || m.statusText) && (
            <span className="small block">
              {m.statusEmoji} {m.statusText}
            </span>
          )}
          {p?.workingHours ? (
            <span className={`small block working-line ${working ? 'working' : ''}`}>
              <span className={`working-dot ${working ? 'on' : ''}`} aria-hidden />
              {working ? 'Working now' : 'Outside working hours'}
              {hours && <span className="muted"> · {hours}</span>}
            </span>
          ) : (
            m.timezone && <LocalTime tz={m.timezone} className="muted small block" />
          )}
          {p && p.expertise.length > 0 && <span className="muted small block person-tags">{p.expertise.slice(0, 3).join(' · ')}</span>}
        </span>
      </button>
    </li>
  );
}
