import React, { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus, useAudioRecorder } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { CLIP_MAX_SECONDS, clipFilename, clipTime, mediaKind, type Attachment } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { Button, SegmentedControl } from '../ui/primitives';
import { useFileKey } from '../useFileKey';

/**
 * huddles: Clips on mobile — record a short video (expo-camera) or audio message (expo-audio),
 * up to 5 minutes, and attach it to the message like any file. These Expo modules are in Expo Go
 * too, so clips work there (only live huddles need a development build).
 */

export interface PickedClip {
  uri: string;
  name: string;
  type: string;
  file: null;
}

export function ClipRecorderSheet({ visible, onClose, onRecorded }: { visible: boolean; onClose: () => void; onRecorded: (p: PickedClip) => void }) {
  const t = useTheme();
  const [kind, setKind] = useState<'video' | 'audio'>('video');
  const [camPerm, askCam] = useCameraPermissions();
  const [micPerm, askMic] = useMicrophonePermissions();
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const cam = useRef<CameraView>(null);
  const audio = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!visible) return;
    if (kind === 'video') {
      if (!camPerm?.granted) askCam();
      if (!micPerm?.granted) askMic();
    } else requestRecordingPermissionsAsync().catch(() => {});
  }, [visible, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  const tickFrom = (t0: number) => {
    setSeconds(0);
    timer.current = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      setSeconds(s);
      if (s >= CLIP_MAX_SECONDS) void stop();
    }, 250);
  };
  const done = (uri: string | null | undefined, type: string) => {
    if (timer.current) clearInterval(timer.current);
    setRecording(false);
    if (!uri) return;
    onRecorded({ uri, name: clipFilename(kind, type), type, file: null });
    onClose();
  };

  async function start() {
    try {
      if (kind === 'video') {
        if (!cam.current) return;
        setRecording(true);
        tickFrom(Date.now());
        const r = await cam.current.recordAsync({ maxDuration: CLIP_MAX_SECONDS });
        done(r?.uri, r?.uri?.endsWith('.mov') ? 'video/quicktime' : 'video/mp4');
      } else {
        const p = await requestRecordingPermissionsAsync();
        if (!p.granted) return Alert.alert('Microphone', 'Allow microphone access in Settings to record a clip.');
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await audio.prepareToRecordAsync();
        audio.record();
        setRecording(true);
        tickFrom(Date.now());
      }
    } catch (e) {
      setRecording(false);
      if (timer.current) clearInterval(timer.current);
      Alert.alert('Couldn’t record', errorMessage(e));
    }
  }

  async function stop() {
    if (kind === 'video') cam.current?.stopRecording();
    else {
      await audio.stop();
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      done(audio.uri, 'audio/mp4');
    }
  }

  const ready = kind === 'video' ? !!camPerm?.granted && !!micPerm?.granted : true;
  return (
    <Sheet visible={visible} onClose={recording ? () => {} : onClose} title="Record a clip" scroll={false}>
      <View style={{ gap: 12, paddingBottom: 8 }}>
        {!recording ? (
          <SegmentedControl<'video' | 'audio'>
            value={kind}
            onChange={setKind}
            options={[
              { value: 'video', label: 'Video', icon: 'video' },
              { value: 'audio', label: 'Audio only', icon: 'mic' },
            ]}
          />
        ) : null}
        <View style={[s.stage, { backgroundColor: '#16181C' }, kind === 'audio' && { aspectRatio: undefined, height: 140 }]}>
          {kind === 'video' && visible && ready ? (
            <CameraView ref={cam} style={StyleSheet.absoluteFill} facing="front" mode="video" mute={false} />
          ) : kind === 'video' ? (
            <Text style={{ color: '#FFFFFF', textAlign: 'center', padding: 16 }}>Allow camera and microphone access to record a video clip.</Text>
          ) : (
            <Icon name="mic" size={34} color={recording ? t.danger : '#FFFFFF'} />
          )}
          {recording ? (
            <View style={s.rec} accessibilityLiveRegion="polite">
              <View style={[s.dot, { backgroundColor: t.danger }]} />
              <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>
                {clipTime(seconds)} / {clipTime(CLIP_MAX_SECONDS)}
              </Text>
            </View>
          ) : null}
        </View>
        <Text style={{ color: t.muted, fontSize: 13 }}>Up to {CLIP_MAX_SECONDS / 60} minutes. It’s added to your message; nothing is sent until you tap Send.</Text>
        {recording ? <Button title={`Stop · ${clipTime(seconds)}`} kind="danger" icon="square" onPress={() => void stop()} /> : <Button title="Start recording" icon="circle" disabled={!ready} onPress={() => void start()} />}
      </View>
    </Sheet>
  );
}

/** Inline player for audio/video attachments (clips and other media files). */
export function MediaAttachment({ a }: { a: Attachment }) {
  const kind = mediaKind(a);
  useFileKey(); // scale
  const uri = api.fileUrl(a);
  return kind === 'video' ? <VideoClip uri={uri} /> : <AudioClip uri={uri} name={a.filename} />;
}

function VideoClip({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return <VideoView player={player} style={s.video} nativeControls contentFit="contain" />;
}

function AudioClip({ uri, name }: { uri: string; name: string }) {
  const t = useTheme();
  const player = useAudioPlayer(uri);
  const st = useAudioPlayerStatus(player);
  return (
    <View style={[s.audio, { borderColor: t.border, backgroundColor: t.card }]}>
      <Pressable
        onPress={() => {
          if (st.playing) player.pause();
          else {
            if (st.didJustFinish || (st.duration && st.currentTime >= st.duration)) player.seekTo(0);
            player.play();
          }
        }}
        accessibilityRole="button"
        accessibilityLabel={`${st.playing ? 'Pause' : 'Play'} ${name}`}
        style={[s.play, { backgroundColor: t.accent }]}
      >
        <Icon name={st.playing ? 'pause' : 'play'} size={16} color={t.onAccent} />
      </Pressable>
      <View style={[s.track, { backgroundColor: t.chip }]}>
        <View style={{ width: `${st.duration ? Math.min(100, (st.currentTime / st.duration) * 100) : 0}%`, height: '100%', backgroundColor: t.accent, borderRadius: 2 }} />
      </View>
      <Text style={{ color: t.muted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{clipTime(st.playing || st.currentTime ? st.currentTime : st.duration || 0)}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  stage: { borderRadius: 14, overflow: 'hidden', aspectRatio: 3 / 4, alignItems: 'center', justifyContent: 'center' },
  rec: { position: 'absolute', top: 10, left: 10, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  video: { width: 260, height: 200, borderRadius: 12, marginTop: 6, backgroundColor: '#000' },
  audio: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, borderRadius: 12, borderWidth: 1, marginTop: 6, maxWidth: 300 },
  play: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  track: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
});
