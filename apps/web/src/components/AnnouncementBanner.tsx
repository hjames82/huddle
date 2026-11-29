import { useCallback, useEffect, useState } from 'react';
import type { Announcement, AnnouncementLevel } from '@huddle/shared';
import { api } from '../lib/api';
import { useSocketEvent } from '../state/socket';
import { IconButton } from './ui/Button';
import { Icon } from './ui/Icon';

const ICON = { info: 'info', warning: 'warning', critical: 'warning' } as const;

/** The banner itself (also used for the preview in Platform policies). Text only, never HTML. */
export function AnnouncementBar({ text, level, onDismiss }: { text: string; level: AnnouncementLevel; onDismiss?: () => void }) {
  return (
    <div className={`announcement ${level}`} role={level === 'critical' ? 'alert' : 'status'}>
      <Icon name={ICON[level]} size={16} />
      <span className="announcement-text">{text}</span>
      {onDismiss && <IconButton label="Dismiss announcement" icon="close" size="sm" onClick={onDismiss} />}
    </div>
  );
}

/**
 * Platform-wide announcement for every signed-in person. Dismissing it hides it on all your
 * devices until a platform admin changes it.
 */
export function AnnouncementBanner() {
  const [a, setA] = useState<Announcement | null>(null);
  const load = useCallback(() => {
    api
      .announcement()
      .then((r) => setA(r.announcement))
      .catch(() => {});
  }, []);
  useEffect(load, [load]);
  useSocketEvent('platform.announcement', load);
  if (!a) return null;
  return (
    <AnnouncementBar
      text={a.text}
      level={a.level}
      onDismiss={() => {
        setA(null);
        api.dismissAnnouncement(a.id).catch(() => {});
      }}
    />
  );
}
