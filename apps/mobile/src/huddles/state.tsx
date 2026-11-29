import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import type { Participant, Room } from 'livekit-client';
import { HUDDLE_REACTION_TOPIC, isLive, parseHuddleReaction, type Huddle, type HuddleCapability, type HuddleRing } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { subscribe } from '../bus';
import { useStore } from '../store';
import { useToast } from '../ui/Toast';
import { huddlesSupported, liveKitClient, liveKitRN } from './native';

/**
 * huddles (mobile): live huddle state for the selected workspace, the huddle you're in (one
 * LiveKit Room), and incoming calls. Hidden entirely when the app runs without the native
 * WebRTC module (Expo Go) — `capability.available` is false then.
 */

export interface MobileCall {
  huddle: Huddle;
  room: Room;
  state: 'connecting' | 'connected' | 'reconnecting';
}

interface HuddleState {
  /** This build can do huddles (not Expo Go). */
  supported: boolean;
  capability: HuddleCapability;
  live: Map<string, Huddle>;
  byId: Map<string, Huddle>;
  loadHuddle: (id: string) => void;
  call: MobileCall | null;
  tick: number;
  speaking: Set<string>;
  speaker: boolean;
  start: (channelId: string) => Promise<void>;
  join: (huddleId: string) => Promise<void>;
  leave: () => Promise<void>;
  toggleMic: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  flipCamera: () => Promise<void>;
  toggleSpeaker: () => Promise<void>;
  sendReaction: (emoji: string) => void;
  reactions: { id: number; userId: string; emoji: string }[];
  ring: HuddleRing | null;
  answer: () => Promise<void>;
  decline: () => Promise<void>;
}

const OFF: HuddleCapability = { available: false, configured: false, enabled: false, maxParticipants: 0 };
const Ctx = createContext<HuddleState | null>(null);
export const useHuddles = () => useContext(Ctx);

export function HuddleProvider({ children }: { children: React.ReactNode }) {
  const { state } = useStore();
  const toast = useToast();
  const wid = state.workspace?.id ?? null;
  const meId = state.user?.id ?? '';
  const supported = useMemo(huddlesSupported, []);
  const [serverCap, setServerCap] = useState<HuddleCapability>(OFF);
  const [byId, setById] = useState<Map<string, Huddle>>(new Map());
  const [call, setCall] = useState<MobileCall | null>(null);
  const callRef = useRef<MobileCall | null>(null);
  callRef.current = call;
  const [tick, setTick] = useState(0);
  const [speaking, setSpeaking] = useState<Set<string>>(new Set());
  const [speaker, setSpeaker] = useState(true);
  const [ring, setRing] = useState<HuddleRing | null>(null);
  const [reactions, setReactions] = useState<{ id: number; userId: string; emoji: string }[]>([]);
  const facing = useRef<'user' | 'environment'>('user');
  const capability = supported ? serverCap : { ...serverCap, available: false };

  const put = useCallback((h: Huddle) => setById((m) => new Map(m).set(h.id, h)), []);

  const refresh = useCallback(() => {
    if (!wid) return;
    api.huddleConfig(wid).then((r) => setServerCap(r.capability), () => setServerCap(OFF));
    api.listHuddles(wid).then(
      (r) =>
        setById((m) => {
          const n = new Map(m);
          for (const [id, h] of n) if (isLive(h) && !r.huddles.some((x) => x.id === id)) n.delete(id);
          for (const h of r.huddles) n.set(h.id, h);
          return n;
        }),
      () => {},
    );
  }, [wid]);

  useEffect(() => {
    setById(new Map());
    refresh();
  }, [refresh, state.connected]);

  const hangUp = useCallback(
    (tellServer: boolean) => {
      const c = callRef.current;
      if (!c) return;
      callRef.current = null;
      setCall(null);
      setSpeaking(new Set());
      c.room.disconnect().catch(() => {});
      liveKitRN().AudioSession.stopAudioSession().catch(() => {});
      if (tellServer && wid) api.leaveHuddle(wid, c.huddle.id).then((r) => put(r.huddle), () => {});
    },
    [wid, put],
  );

  // Realtime: huddle state, incoming calls.
  useEffect(() => {
    const offs = [
      subscribe('workspace.updated', (p: { workspaceId: string }) => p.workspaceId === wid && refresh()),
      subscribe('huddle.updated', (p: { workspaceId: string; huddle: Huddle }) => {
        if (p.workspaceId !== wid) return;
        put(p.huddle);
        const c = callRef.current;
        if (c && c.huddle.id === p.huddle.id) {
          setCall({ ...c, huddle: p.huddle });
          if (p.huddle.endedAt) hangUp(false);
        }
      }),
      subscribe('huddle.ring', (r: HuddleRing) => {
        if (r.workspaceId !== wid || !supported || callRef.current?.huddle.id === r.huddle.id) return;
        put(r.huddle);
        setRing(r);
      }),
      subscribe('huddle.ring.ended', (p: { workspaceId: string; huddleId: string; declinedBy?: string }) => {
        if (p.workspaceId !== wid) return;
        if (!p.declinedBy || p.declinedBy === meId) setRing((r) => (r?.huddle.id === p.huddleId ? null : r));
        if (p.declinedBy && p.declinedBy !== meId && callRef.current?.huddle.id === p.huddleId) toast(`${state.members[p.declinedBy]?.displayName ?? 'They'} declined`, 'phone-missed');
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [wid, meId, supported, put, hangUp, refresh, toast, state.members]);

  useEffect(() => {
    if (!ring) return;
    const t = setTimeout(() => setRing(null), ring.timeoutMs);
    return () => clearTimeout(t);
  }, [ring]);

  // Leave when the workspace changes.
  useEffect(() => () => hangUp(true), [wid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back in the foreground: refresh (the huddle may have ended meanwhile).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    return () => sub.remove();
  }, [refresh]);

  const loading = useRef(new Set<string>());
  const loadHuddle = useCallback(
    (id: string) => {
      if (!wid || byId.has(id) || loading.current.has(id)) return;
      loading.current.add(id);
      api
        .getHuddle(wid, id)
        .then((r) => put(r.huddle), () => {})
        .finally(() => loading.current.delete(id));
    },
    [wid, byId, put],
  );

  const live = useMemo(() => {
    const m = new Map<string, Huddle>();
    for (const h of byId.values()) if (isLive(h)) m.set(h.channelId, h);
    return m;
  }, [byId]);

  const burstId = useRef(0);
  const burst = (userId: string, emoji: string) => {
    const id = ++burstId.current;
    setReactions((l) => [...l.slice(-8), { id, userId, emoji }]);
    setTimeout(() => setReactions((l) => l.filter((r) => r.id !== id)), 3500);
  };

  const connect = useCallback(
    async (get: () => ReturnType<typeof api.startHuddle>) => {
      if (!supported) return;
      if (callRef.current) hangUp(true);
      setRing(null);
      const j = await get();
      put(j.huddle);
      const { Room, RoomEvent, ConnectionState } = liveKitClient();
      const { AudioSession } = liveKitRN();
      await AudioSession.startAudioSession();
      const room = new Room({ adaptiveStream: true, dynacast: true, audioCaptureDefaults: { noiseSuppression: true, echoCancellation: true, autoGainControl: true } });
      const c: MobileCall = { huddle: j.huddle, room, state: 'connecting' };
      callRef.current = c;
      setCall(c);
      const bump = () => setTick((n) => n + 1);
      room
        .on(RoomEvent.ParticipantConnected, bump)
        .on(RoomEvent.ParticipantDisconnected, bump)
        .on(RoomEvent.TrackSubscribed, bump)
        .on(RoomEvent.TrackUnsubscribed, bump)
        .on(RoomEvent.TrackMuted, bump)
        .on(RoomEvent.TrackUnmuted, bump)
        .on(RoomEvent.LocalTrackPublished, bump)
        .on(RoomEvent.LocalTrackUnpublished, bump)
        .on(RoomEvent.ActiveSpeakersChanged, (ps: Participant[]) => setSpeaking(new Set(ps.map((p) => p.identity))))
        .on(RoomEvent.ConnectionStateChanged, (s) => {
          const st = s === ConnectionState.Connected ? 'connected' : s === ConnectionState.Reconnecting || s === ConnectionState.SignalReconnecting ? 'reconnecting' : 'connecting';
          setCall((x) => (x && x.room === room ? { ...x, state: st } : x));
        })
        .on(RoomEvent.Disconnected, () => {
          if (callRef.current?.room === room) hangUp(true);
        })
        .on(RoomEvent.DataReceived, (data: Uint8Array, participant?: Participant, _k?: unknown, topic?: string) => {
          if (topic !== HUDDLE_REACTION_TOPIC || !participant) return;
          const e = parseHuddleReaction(data);
          if (e) burst(participant.identity, e);
        });
      try {
        await room.connect(j.url, j.token);
      } catch (e) {
        if (callRef.current?.room === room) hangUp(true);
        throw new Error(`Couldn’t connect to the huddle: ${errorMessage(e)}`);
      }
      try {
        await room.localParticipant.setMicrophoneEnabled(true);
      } catch (e) {
        Alert.alert('Joined muted', `Huddle couldn’t use the microphone: ${errorMessage(e)}`);
      }
      AudioSession.selectAudioOutput(speaker ? 'speaker' : 'earpiece').catch(() => {});
      bump();
    },
    [supported, hangUp, put, speaker], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const run = useCallback(async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      Alert.alert('Huddle', errorMessage(e));
    }
  }, []);

  const lp = () => callRef.current?.room.localParticipant;
  const value: HuddleState = {
    supported,
    capability,
    live,
    byId,
    loadHuddle,
    call,
    tick,
    speaking,
    speaker,
    start: (cid) => run(() => connect(() => api.startHuddle(wid!, cid))),
    join: (hid) => run(() => connect(() => api.joinHuddle(wid!, hid))),
    leave: async () => hangUp(true),
    toggleMic: () =>
      run(async () => {
        const p = lp();
        if (p) await p.setMicrophoneEnabled(!p.isMicrophoneEnabled);
        setTick((n) => n + 1);
      }),
    toggleCamera: () =>
      run(async () => {
        const p = lp();
        if (p) await p.setCameraEnabled(!p.isCameraEnabled, { facingMode: facing.current });
        setTick((n) => n + 1);
      }),
    flipCamera: () =>
      run(async () => {
        const pub = lp()?.getTrackPublication('camera' as never);
        const track = pub?.track as { restartTrack?: (o: { facingMode: string }) => Promise<void> } | undefined;
        if (!track?.restartTrack) return;
        facing.current = facing.current === 'user' ? 'environment' : 'user';
        await track.restartTrack({ facingMode: facing.current });
        setTick((n) => n + 1);
      }),
    toggleSpeaker: () =>
      run(async () => {
        const next = !speaker;
        await liveKitRN().AudioSession.selectAudioOutput(next ? 'speaker' : 'earpiece');
        setSpeaker(next);
      }),
    sendReaction: (emoji) => {
      const p = lp();
      if (!p) return;
      burst(meId, emoji);
      p.publishData(new TextEncoder().encode(JSON.stringify({ emoji })), { reliable: true, topic: HUDDLE_REACTION_TOPIC }).catch(() => {});
    },
    reactions,
    ring,
    answer: async () => {
      const r = ring;
      setRing(null);
      if (r) await run(() => connect(() => api.joinHuddle(wid!, r.huddle.id)));
    },
    decline: async () => {
      const r = ring;
      setRing(null);
      if (r && wid) await api.declineHuddle(wid, r.huddle.id).catch(() => {});
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
