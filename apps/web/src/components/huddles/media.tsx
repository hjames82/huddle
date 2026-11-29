import { useEffect, useRef, useState } from 'react';
import type { Participant, Room, Track, TrackPublication } from 'livekit-client';

// livekit-client is loaded lazily (state/huddles.tsx); these are its Track.Source string values.
export const SOURCE = { camera: 'camera', mic: 'microphone', screen: 'screen_share', screenAudio: 'screen_share_audio' } as const satisfies Record<string, `${Track.Source}`>;
const src = (s: (typeof SOURCE)[keyof typeof SOURCE]) => s as Track.Source;
import type { Member } from '@huddle/shared';
import { Avatar } from '../Avatar';
import { Icon } from '../ui/Icon';

/** Everyone in the room, you first. */
export function roomParticipants(room: Room): Participant[] {
  return [room.localParticipant, ...room.remoteParticipants.values()];
}

/** A participant's camera or screen-share track (if published and not muted). */
export function videoPub(p: Participant, source: 'camera' | 'screen_share'): TrackPublication | undefined {
  const pub = p.getTrackPublication(src(source));
  return pub && pub.track && !pub.isMuted ? pub : undefined;
}

/** Elapsed time "12:05" since an ISO date, updated every second. */
export function useElapsed(since: string | null | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  if (!since) return '';
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Attaches a LiveKit video track to a <video>. */
export function VideoView({ pub, mirror, contain }: { pub: TrackPublication; mirror?: boolean; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const track = pub.track;
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <video ref={ref} className={`huddle-video ${mirror ? 'mirror' : ''} ${contain ? 'contain' : ''}`} autoPlay playsInline muted />;
}

/** Plays every remote microphone and screen-share audio track (hidden). */
export function RoomAudio({ room, tick, outputId }: { room: Room; tick: number; outputId: string }) {
  void tick;
  const pubs: TrackPublication[] = [];
  for (const p of room.remoteParticipants.values())
    for (const pub of p.audioTrackPublications.values()) if (pub.track && (pub.source === src(SOURCE.mic) || pub.source === src(SOURCE.screenAudio))) pubs.push(pub);
  return (
    <div hidden>
      {pubs.map((pub) => (
        <AudioOut key={pub.trackSid} pub={pub} outputId={outputId} />
      ))}
    </div>
  );
}

function AudioOut({ pub, outputId }: { pub: TrackPublication; outputId: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const track = pub.track;
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (el?.setSinkId && outputId && outputId !== 'default') el.setSinkId(outputId).catch(() => {});
  }, [outputId, track]);
  return <audio ref={ref} autoPlay />;
}

/** One person's tile: camera (or screen share) if on, else their avatar; name, mic state, speaking ring. */
export function Tile({
  participant,
  member,
  speaking,
  screen,
  isMe,
  size = 'md',
}: {
  participant: Participant;
  member: Member | undefined;
  speaking: boolean;
  screen?: boolean;
  isMe?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const name = member?.displayName ?? participant.name ?? 'Someone';
  const pub = videoPub(participant, screen ? SOURCE.screen : SOURCE.camera);
  const micOn = participant.isMicrophoneEnabled;
  return (
    <figure className={`huddle-tile ${size} ${speaking && !screen ? 'speaking' : ''} ${screen ? 'screen' : ''}`} aria-label={`${screen ? `${name}’s screen` : name}${!screen && !micOn ? ', muted' : ''}${speaking ? ', speaking' : ''}`}>
      {pub ? (
        <VideoView pub={pub} mirror={isMe && !screen} contain={screen} />
      ) : (
        <div className="huddle-tile-avatar">
          <Avatar name={name} url={member?.avatarUrl} id={participant.identity} size={size === 'sm' ? 40 : 72} />
        </div>
      )}
      <figcaption className="huddle-tile-name">
        {!screen && !micOn && <Icon name="micOff" size={12} strokeWidth={2.4} />}
        {screen && <Icon name="screenShare" size={12} />}
        <span>
          {screen ? `${name}’s screen` : name}
          {isMe && !screen ? ' (you)' : ''}
        </span>
      </figcaption>
    </figure>
  );
}
