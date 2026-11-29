import { useCallback, useEffect, useState } from 'react';
import {
  channelRetentionLabel,
  daysFromNow,
  GUEST_EXPIRY_PRESETS,
  isAdmin,
  RETENTION_PRESETS,
  retentionLabel,
  type ChannelRetention,
} from '@huddle/shared';
import { api } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';

/** Pending requests waiting for an admin (or the caller's own, for members). Live via `request.updated`. */
export function useRequestCount(): number {
  const { wid, me } = useWorkspace();
  const [n, setN] = useState(0);
  const load = useCallback(() => {
    api.pendingRequestCount(wid).then((r) => setN(r.pending), () => {});
  }, [wid]);
  useEffect(() => {
    if (isAdmin(me.role)) load();
  }, [load, me.role]);
  useSocketEvent('request.updated', (p) => {
    if (p.workspaceId === wid && isAdmin(me.role)) load();
  });
  return n;
}

type ExpiryChoice = 'none' | `${number}` | 'custom';

const toDateInput = (iso: string) => iso.slice(0, 10);
const endOfDay = (d: string) => new Date(`${d}T23:59:00`).toISOString();

/**
 * Guest access period: none, 7/30/90 days, or a custom date. `value` is an ISO date or null.
 * Starts on the workspace default (guestExpiryDays) when the caller passes it as `value`.
 */
export function GuestExpiryPicker({ value, onChange, label = 'Access ends' }: { value: string | null; onChange: (v: string | null) => void; label?: string }) {
  const [choice, setChoice] = useState<ExpiryChoice>(() => {
    if (!value) return 'none';
    const days = Math.round((new Date(value).getTime() - Date.now()) / 86_400_000);
    return (GUEST_EXPIRY_PRESETS as readonly number[]).includes(days) ? (`${days}` as ExpiryChoice) : 'custom';
  });
  const tomorrow = toDateInput(daysFromNow(1));
  return (
    <div className="guest-expiry">
      <label>
        {label}
        <select
          value={choice}
          onChange={(e) => {
            const c = e.target.value as ExpiryChoice;
            setChoice(c);
            if (c === 'none') onChange(null);
            else if (c === 'custom') onChange(value ?? endOfDay(toDateInput(daysFromNow(14))));
            else onChange(daysFromNow(Number(c)));
          }}
        >
          <option value="none">Never — keep access until removed</option>
          {GUEST_EXPIRY_PRESETS.map((d) => (
            <option key={d} value={String(d)}>
              After {d} days
            </option>
          ))}
          <option value="custom">On a date…</option>
        </select>
      </label>
      {choice === 'custom' && (
        <input
          type="date"
          aria-label="Access end date"
          min={tomorrow}
          value={value ? toDateInput(value) : ''}
          onChange={(e) => e.target.value && onChange(endOfDay(e.target.value))}
        />
      )}
    </div>
  );
}

/** Select for a channel's retention override. */
export function RetentionSelect({
  value,
  workspaceDays,
  onChange,
  disabled,
  label,
}: {
  value: ChannelRetention | undefined;
  workspaceDays: number | null;
  onChange: (v: ChannelRetention) => void;
  disabled?: boolean;
  label: string;
}) {
  const v = value ?? null;
  const key = v === null ? 'inherit' : String(v);
  const custom = typeof v === 'number' && !(RETENTION_PRESETS as readonly number[]).includes(v);
  return (
    <select
      aria-label={label}
      value={key}
      disabled={disabled}
      onChange={(e) => {
        const k = e.target.value;
        onChange(k === 'inherit' ? null : k === 'forever' ? 'forever' : Number(k));
      }}
    >
      <option value="inherit">{channelRetentionLabel(null, workspaceDays)}</option>
      <option value="forever">Keep forever</option>
      {RETENTION_PRESETS.map((d) => (
        <option key={d} value={String(d)}>
          {retentionLabel(d)}
        </option>
      ))}
      {custom && <option value={String(v)}>{retentionLabel(v as number)}</option>}
    </select>
  );
}
