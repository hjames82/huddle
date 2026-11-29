import { useEffect, useState } from 'react';
import type { DndSchedule } from '@huddle/shared';
import { api } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { ScheduleModal } from '../Availability';
import { Icon } from '../ui/Icon';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describe(s: DndSchedule) {
  const days = s.days.length === 5 && [1, 2, 3, 4, 5].every((d) => s.days.includes(d)) ? 'weekdays' : s.days.map((d) => DAYS[d]).join(', ');
  return `${days}, ${s.start}–${s.end}`;
}

/** First run: one line saying quiet hours were set up for you, with a link to change them. */
export function QuietHoursNotice() {
  const { wid, me } = useWorkspace();
  const [schedule, setSchedule] = useState<DndSchedule | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    api.quietHours(wid).then((r) => setSchedule(r.notice ? r.schedule : null), () => {});
    // Re-check once the time zone is known (the default waits for it).
  }, [wid, me.dndSchedule?.tz]);
  const dismiss = () => {
    setSchedule(null);
    api.dismissQuietHoursNotice(wid).catch(() => {});
  };
  if (!schedule && !editing) return null;
  return (
    <>
      {schedule && (
        <div className="verify-banner quiet-banner" role="status">
          <Icon name="moon" size={15} />
          <span>
            You'll get notifications {describe(schedule)} ({schedule.tz.replace(/_/g, ' ')}) — quiet the rest of the time.{' '}
            <button type="button" className="link-btn" onClick={() => setEditing(true)}>
              Change
            </button>
          </span>
          <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={dismiss}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {editing && <ScheduleModal onClose={() => (setEditing(false), dismiss())} />}
    </>
  );
}
