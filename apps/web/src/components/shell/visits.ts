import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/** Pages you've visited recently in this tab (most recent first). */
export const visits: string[] = [];
export function useTrackVisits() {
  const loc = useLocation();
  useEffect(() => {
    const m = /^\/w\/[^/]+\/(?:[a-z]+\/)?c\/([^/?]+)/.exec(loc.pathname);
    if (!m) return;
    const i = visits.indexOf(m[1]);
    if (i >= 0) visits.splice(i, 1);
    visits.unshift(m[1]);
    visits.length = Math.min(visits.length, 20);
  }, [loc.pathname]);
}

