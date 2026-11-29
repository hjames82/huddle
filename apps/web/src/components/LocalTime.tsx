import { useEffect, useState } from 'react';
import { detectTimeZone, localTimeLabel, timeZoneCity, timeZoneDiffLabel } from '@huddle/shared';

/** Re-render once a minute so clocks stay current. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** "3:42 PM local time" for someone in another zone; `detail` adds "· 5 hours ahead of you". */
export function LocalTime({ tz, detail, className }: { tz?: string | null; detail?: boolean; className?: string }) {
  const now = useNow();
  if (!tz) return null;
  const mine = detectTimeZone() ?? 'UTC';
  return (
    <span className={className} title={`${timeZoneCity(tz)} (${tz})`}>
      {localTimeLabel(tz, now)} local time
      {detail && <span className="muted"> · {timeZoneDiffLabel(tz, mine, now)}</span>}
    </span>
  );
}
