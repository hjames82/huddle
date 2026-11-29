import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectionState, Participant, Room, Track } from 'livekit-client';
import {
  HUDDLE_REACTION_TOPIC,
  isLive,
  parseHuddleReaction,
  type Huddle,
  type HuddleCapability,
  type HuddleRing,
} from '@huddle/shared';
import { api, API_URL, errMsg, tokenStore } from '../lib/api';
import { useSocket, useSocketEvent } from './socket';
import { useWorkspace } from './workspace';
import { useToast } from '../components/ui/Toast';

/**
 * huddles: everything about live calls for the open workspace.
 *  - which conversations have a live huddle (sidebar dots, headers, huddle cards), kept live by
 *    `huddle.updated` socket events;
 *  - the huddle you're in: one LiveKit Room, your mic/camera/screen state, devices, the floating
 *    bar and the expanded window;
 *  - incoming calls (`huddle.ring`).
 * Components read the LiveKit room directly; `tick` changes whenever it emits something.
 */

export interface Call {
  huddle: Huddle;
  room: Room;
  state: 'connecting' | 'connected' | 'reconnecting';
}

export interface HuddleReactionBurst {
  id: number;
  userId: string;
  emoji: string;
}

export interface DevicePrefs {
  audioinput: string;
  videoinput: string;
  audiooutput: string;
  noiseSuppression: boolean;
}

interface HuddleState {
  capability: HuddleCapability;
  /** channelId → live huddle. */
  live: Map<string, Huddle>;
  /** Huddles seen so far (live or ended), for huddle cards. */
  byId: Map<string, Huddle>;
  loadHuddle: (id: string) => void;
  call: Call | null;
  /** Bumps on every LiveKit room event so call UI re-renders. */
  tick: number;
  expanded: boolean;
  setExpanded: (v: boolean) => void;
  /** Start a huddle in a conversation, or join its live one. */
  start: (channelId: string) => Promise<void>;
  join: (huddleId: string) => Promise<void>;
  leave: () => Promise<void>;
  toggleMic: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  toggleScreen: () => Promise<void>;
  devices: DevicePrefs;
  setDevice: (kind: 'audioinput' | 'videoinput' | 'audiooutput', id: string) => Promise<void>;
  setNoiseSuppression: (on: boolean) => Promise<void>;
  sendReaction: (emoji: string) => void;
  reactions: HuddleReactionBurst[];
  ring: HuddleRing | null;
  answer: () => Promise<void>;
  decline: () => Promise<void>;
  /** The browser blocked audio until a click (autoplay policy). */
  audioBlocked: boolean;
  unblockAudio: () => void;
  /** Speakers currently talking (LiveKit identities = user ids). */
  speaking: Set<string>;
}

const OFF: HuddleCapability = { available: false, configured: false, enabled: false, maxParticipants: 0 };
const Ctx = createContext<HuddleState | null>(null);
const PREFS_KEY = 'huddle.huddleDevices';

export function useHuddles() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useHuddles outside HuddleProvider');
  return c;
}
/** For components that may render outside a workspace. */
export const useOptionalHuddles = () => useContext(Ctx);

function loadPrefs(): DevicePrefs {
  const d: DevicePrefs = { audioinput: 'default', videoinput: 'default', audiooutput: 'default', noiseSuppression: true };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return d;
  }
}
function savePrefs(p: DevicePrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

const audioOptions = (p: DevicePrefs) => ({
  deviceId: p.audioinput === 'default' ? undefined : p.audioinput,
  // Browser-level processing (WebRTC constraints): noise suppression + echo cancellation.
  noiseSuppression: p.noiseSuppression,
  echoCancellation: true,
  autoGainControl: true,
});

/** Leave on tab close: the request must outlive the page, so it's sent with keepalive. */
function leaveOnUnload(wid: string, hid: string) {
  try {
    void fetch(`${API_URL}/api/w/${wid}/huddles/${hid}/leave`, {
      method: 'POST',
      keepalive: true,
      headers: { Authorization: `Bearer ${tokenStore.get() ?? ''}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch {
    /* ignore */
  }
}

export function HuddleProvider({ children }: { children: ReactNode }) {
  const { wid, me, workspace } = useWorkspace();
  const { connected } = useSocket();
  const toast = useToast();
  const [capability, setCapability] = useState<HuddleCapability>(OFF);
  const [byId, setById] = useState<Map<string, Huddle>>(new Map());
  const [call, setCall] = useState<Call | null>(null);
  const callRef = useRef<Call | null>(null);
  callRef.current = call;
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [devices, setDevices] = useState<DevicePrefs>(loadPrefs);
  const devicesRef = useRef(devices);
  devicesRef.current = devices;
  const [reactions, setReactions] = useState<HuddleReactionBurst[]>([]);
  const [ring, setRing] = useState<HuddleRing | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [speaking, setSpeaking] = useState<Set<string>>(new Set());
  const loading = useRef(new Set<string>());

  const put = useCallback((h: Huddle) => setById((m) => new Map(m).set(h.id, h)), []);

  const refreshCapability = useCallback(() => {
    api
      .huddleConfig(wid)
      .then((r) => setCapability(r.capability))
      .catch(() => setCapability(OFF));
  }, [wid]);
  const refreshLive = useCallback(() => {
    api
      .listHuddles(wid)
      .then((r) =>
        setById((m) => {
          const n = new Map(m);
          // Anything we thought was live but isn't in the list has ended meanwhile; refetch lazily.
          for (const [id, h] of n) if (isLive(h) && !r.huddles.some((x) => x.id === id)) n.delete(id);
          for (const h of r.huddles) n.set(h.id, h);
          return n;
        }),
      )
      .catch(() => {});
  }, [wid]);

  useEffect(() => {
    refreshCapability();
    refreshLive();
  }, [refreshCapability, refreshLive, connected, workspace.settings]);

  useSocketEvent('workspace.updated', ({ workspaceId }) => workspaceId === wid && refreshCapability());
  useSocketEvent('huddle.updated', ({ workspaceId, huddle }) => {
    if (workspaceId !== wid) return;
    put(huddle);
    const c = callRef.current;
    if (c && c.huddle.id === huddle.id) {
      setCall({ ...c, huddle });
      if (huddle.endedAt) hangUp(false);
    }
  });
  useSocketEvent('huddle.ring', (r) => {
    if (r.workspaceId !== wid || callRef.current?.huddle.id === r.huddle.id) return;
    put(r.huddle);
    setRing(r);
  });
  useSocketEvent('huddle.ring.ended', ({ workspaceId, huddleId, declinedBy }) => {
    if (workspaceId !== wid) return;
    if (!declinedBy || declinedBy === me.userId) setRing((r) => (r?.huddle.id === huddleId ? null : r));
    // You're calling and they said no.
    const c = callRef.current;
    if (declinedBy && declinedBy !== me.userId && c?.huddle.id === huddleId) declinedRef.current?.(declinedBy);
  });
  const declinedRef = useRef<((uid: string) => void) | null>(null);
  const { memberMap } = useWorkspace();
  declinedRef.current = (uid) => toast(`${memberMap.get(uid)?.displayName ?? 'They'} declined the huddle`);

  // Ringing stops by itself.
  useEffect(() => {
    if (!ring) return;
    const t = window.setTimeout(() => setRing(null), ring.timeoutMs);
    return () => window.clearTimeout(t);
  }, [ring]);

  const loadHuddle = useCallback(
    (id: string) => {
      if (byId.has(id) || loading.current.has(id)) return;
      loading.current.add(id);
      api
        .getHuddle(wid, id)
        .then((r) => put(r.huddle))
        .catch(() => {})
        .finally(() => loading.current.delete(id));
    },
    [wid, byId, put],
  );

  const live = useMemo(() => {
    const m = new Map<string, Huddle>();
    for (const h of byId.values()) if (isLive(h)) m.set(h.channelId, h);
    return m;
  }, [byId]);

  // ---- the call

  const hangUp = useCallback(
    (tellServer: boolean) => {
      const c = callRef.current;
      if (!c) return;
      callRef.current = null;
      setCall(null);
      setExpanded(false);
      setSpeaking(new Set());
      c.room.disconnect().catch(() => {});
      if (tellServer)
        api
          .leaveHuddle(wid, c.huddle.id)
          .then((r) => put(r.huddle))
          .catch(() => {});
    },
    [wid, put],
  );

  // Leave when the tab closes (best effort; the server's reconcile catches the rest).
  useEffect(() => {
    if (!call) return;
    const hid = call.huddle.id;
    const f = () => leaveOnUnload(wid, hid);
    window.addEventListener('pagehide', f);
    return () => window.removeEventListener('pagehide', f);
  }, [wid, call?.huddle.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leave when switching workspace (this provider unmounts).
  useEffect(() => () => hangUp(true), []); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = useCallback(
    async (get: () => ReturnType<typeof api.startHuddle>) => {
      if (callRef.current) {
        hangUp(true);
      }
      setRing(null);
      const j = await get();
      put(j.huddle);
      // livekit-client (~400 kB) only loads when someone actually joins a huddle.
      const { Room, RoomEvent, ConnectionState } = await import('livekit-client');
      const p = devicesRef.current;
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        audioCaptureDefaults: audioOptions(p),
        videoCaptureDefaults: { deviceId: p.videoinput === 'default' ? undefined : p.videoinput, resolution: { width: 1280, height: 720, frameRate: 24 } },
        audioOutput: p.audiooutput === 'default' ? undefined : { deviceId: p.audiooutput },
      });
      const c: Call = { huddle: j.huddle, room, state: 'connecting' };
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
        .on(RoomEvent.MediaDevicesChanged, bump)
        .on(RoomEvent.ActiveSpeakersChanged, (ps: Participant[]) => setSpeaking(new Set(ps.map((x) => x.identity))))
        .on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!room.canPlaybackAudio))
        .on(RoomEvent.ConnectionStateChanged, (s: ConnectionState) => {
          if (callRef.current?.room !== room) return;
          const state = s === ConnectionState.Connected ? 'connected' : s === ConnectionState.Reconnecting || s === ConnectionState.SignalReconnecting ? 'reconnecting' : 'connecting';
          setCall((x) => (x && x.room === room ? { ...x, state } : x));
        })
        .on(RoomEvent.Disconnected, () => {
          if (callRef.current?.room !== room) return;
          toast('You left the huddle (connection closed)');
          hangUp(true);
        })
        .on(RoomEvent.DataReceived, (data: Uint8Array, participant?: Participant, _k?: unknown, topic?: string) => {
          if (topic !== HUDDLE_REACTION_TOPIC || !participant) return;
          const emoji = parseHuddleReaction(data);
          if (emoji) burst(participant.identity, emoji);
        });
      try {
        await room.connect(j.url, j.token);
      } catch (e) {
        if (callRef.current?.room === room) hangUp(true);
        throw new Error(`Couldn’t connect to the huddle: ${errMsg(e)}`);
      }
      if (callRef.current?.room !== room) return;
      setAudioBlocked(!room.canPlaybackAudio);
      try {
        await room.localParticipant.setMicrophoneEnabled(true, audioOptions(devicesRef.current));
      } catch (e) {
        toast(`Joined muted: ${errMsg(e)}`, 'error');
      }
      bump();
    },
    [hangUp, put, toast], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const burstId = useRef(0);
  const burst = (userId: string, emoji: string) => {
    const id = ++burstId.current;
    setReactions((l) => [...l.slice(-12), { id, userId, emoji }]);
    window.setTimeout(() => setReactions((l) => l.filter((r) => r.id !== id)), 3500);
  };

  const run = useCallback(
    async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },
    [toast],
  );

  const start = useCallback((channelId: string) => run(() => connect(() => api.startHuddle(wid, channelId))), [run, connect, wid]);
  const join = useCallback((huddleId: string) => run(() => connect(() => api.joinHuddle(wid, huddleId))), [run, connect, wid]);
  const leave = useCallback(async () => hangUp(true), [hangUp]);

  const lp = () => callRef.current?.room.localParticipant;
  const toggleMic = useCallback(
    () =>
      run(async () => {
        const p = lp();
        if (p) await p.setMicrophoneEnabled(!p.isMicrophoneEnabled, audioOptions(devicesRef.current));
        setTick((n) => n + 1);
      }),
    [run],
  );
  const toggleCamera = useCallback(
    () =>
      run(async () => {
        const p = lp();
        const d = devicesRef.current.videoinput;
        if (p) await p.setCameraEnabled(!p.isCameraEnabled, { deviceId: d === 'default' ? undefined : d });
        setTick((n) => n + 1);
      }),
    [run],
  );
  const toggleScreen = useCallback(
    () =>
      run(async () => {
        const p = lp();
        if (!p) return;
        if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('This browser can’t share its screen');
        await p.setScreenShareEnabled(!p.isScreenShareEnabled, { audio: true, selfBrowserSurface: 'exclude' } as never);
        setTick((n) => n + 1);
        if (p.isScreenShareEnabled) setExpanded(true);
      }).catch(() => {}),
    [run],
  );

  const setDevice = useCallback(
    async (kind: 'audioinput' | 'videoinput' | 'audiooutput', id: string) => {
      const next = { ...devicesRef.current, [kind]: id };
      setDevices(next);
      savePrefs(next);
      const room = callRef.current?.room;
      if (room) await run(async () => void (await room.switchActiveDevice(kind, id)));
    },
    [run],
  );
  const setNoiseSuppression = useCallback(
    async (on: boolean) => {
      const next = { ...devicesRef.current, noiseSuppression: on };
      setDevices(next);
      savePrefs(next);
      const pub = lp()?.getTrackPublication('microphone' as Track.Source);
      const track = pub?.track?.mediaStreamTrack;
      // Applied to the live microphone track where the browser supports it.
      if (track) await track.applyConstraints({ ...track.getConstraints(), noiseSuppression: on }).catch(() => {});
    },
    [],
  );

  const sendReaction = useCallback(
    (emoji: string) => {
      const p = lp();
      if (!p) return;
      burst(me.userId, emoji);
      p.publishData(new TextEncoder().encode(JSON.stringify({ emoji })), { reliable: true, topic: HUDDLE_REACTION_TOPIC }).catch(() => {});
    },
    [me.userId], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const answer = useCallback(async () => {
    const r = ring;
    if (!r) return;
    setRing(null);
    await join(r.huddle.id);
  }, [ring, join]);
  const decline = useCallback(async () => {
    const r = ring;
    setRing(null);
    if (r) await api.declineHuddle(wid, r.huddle.id).catch(() => {});
  }, [ring, wid]);

  const unblockAudio = useCallback(() => {
    callRef.current?.room.startAudio().then(() => setAudioBlocked(false), () => {});
  }, []);

  const value: HuddleState = {
    capability,
    live,
    byId,
    loadHuddle,
    call,
    tick,
    expanded,
    setExpanded,
    start,
    join,
    leave,
    toggleMic,
    toggleCamera,
    toggleScreen,
    devices,
    setDevice,
    setNoiseSuppression,
    sendReaction,
    reactions,
    ring,
    answer,
    decline,
    audioBlocked,
    unblockAudio,
    speaking,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
