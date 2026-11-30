import { useEffect, useRef, useState } from 'react';
import { CLIP_MAX_SECONDS, clipFilename, clipTime, mediaKind, type Attachment } from '@huddle/shared';
import { api } from '../lib/api';
import { Modal } from './Modal';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Segmented } from './ui/Tabs';
import { useFileKey } from '../lib/useFileKey';

/**
 * huddles: Clips — record a short audio or video message (up to 5 minutes) right in the composer.
 * The recording is added to the message as an ordinary attachment (clip-video-….webm) and plays
 * inline. Transcripts are out of scope.
 */

const supported = () => typeof window !== 'undefined' && 'MediaRecorder' in window && !!navigator.mediaDevices?.getUserMedia;

function pickMime(kind: 'audio' | 'video'): string {
  const list = kind === 'video' ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return list.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
}

/** Composer button: opens the recorder; hands the finished clip to `onRecorded` (the composer uploads it). */
export function ClipButton({ onRecorded, disabled }: { onRecorded: (file: File) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!supported()) return null;
  return (
    <>
      <button type="button" className="cb-btn" aria-label="Record a clip" data-tooltip="Record an audio or video clip" disabled={disabled} onClick={() => setOpen(true)}>
        <Icon name="video" size={16} />
      </button>
      {open && <ClipRecorder onClose={() => setOpen(false)} onDone={(f) => (onRecorded(f), setOpen(false))} />}
    </>
  );
}

type Phase = 'idle' | 'recording' | 'review';

export function ClipRecorder({ onClose, onDone }: { onClose: () => void; onDone: (f: File) => void }) {
  const [kind, setKind] = useState<'video' | 'audio'>('video');
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<{ blob: Blob; url: string; mime: string } | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const timer = useRef<number | undefined>(undefined);

  const stopStream = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };

  // Live preview of the camera / mic.
  useEffect(() => {
    if (phase !== 'idle') return;
    let live = true;
    setError(null);
    stopStream();
    navigator.mediaDevices
      .getUserMedia(kind === 'video' ? { audio: { noiseSuppression: true, echoCancellation: true }, video: { width: 1280, height: 720 } } : { audio: { noiseSuppression: true, echoCancellation: true } })
      .then((s) => {
        if (!live) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        if (preview.current) preview.current.srcObject = kind === 'video' ? s : null;
      })
      .catch((e) => live && setError(e?.name === 'NotAllowedError' ? `Allow ${kind === 'video' ? 'camera and microphone' : 'microphone'} access in your browser to record a clip.` : `Couldn’t start recording: ${e?.message ?? e}`));
    return () => {
      live = false;
    };
  }, [kind, phase]);

  useEffect(
    () => () => {
      window.clearInterval(timer.current);
      if (rec.current?.state === 'recording') rec.current.stop();
      stopStream();
    },
    [],
  );
  useEffect(() => () => void (result && URL.revokeObjectURL(result.url)), [result]);

  function start() {
    const s = stream.current;
    if (!s) return;
    const mime = pickMime(kind);
    const r = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      window.clearInterval(timer.current);
      const type = (r.mimeType || mime || (kind === 'video' ? 'video/webm' : 'audio/webm')).split(';')[0];
      const blob = new Blob(chunks, { type });
      setResult({ blob, url: URL.createObjectURL(blob), mime: type });
      setPhase('review');
      stopStream();
    };
    rec.current = r;
    r.start(1000);
    setSeconds(0);
    setPhase('recording');
    const t0 = Date.now();
    timer.current = window.setInterval(() => {
      const s2 = Math.floor((Date.now() - t0) / 1000);
      setSeconds(s2);
      if (s2 >= CLIP_MAX_SECONDS && r.state === 'recording') r.stop();
    }, 250);
  }

  const stop = () => rec.current?.state === 'recording' && rec.current.stop();
  const redo = () => {
    setResult(null);
    setPhase('idle');
  };
  const use = () => {
    if (!result) return;
    onDone(new File([result.blob], clipFilename(kind, result.mime), { type: result.mime }));
  };

  return (
    <Modal
      title="Record a clip"
      subtitle={`Up to ${CLIP_MAX_SECONDS / 60} minutes. It’s attached to your message; nothing is sent until you press Send.`}
      onClose={onClose}
      size="md"
      footer={
        phase === 'review' ? (
          <>
            <Button variant="ghost" icon="refresh" onClick={redo}>
              Record again
            </Button>
            <Button variant="primary" icon="paperclip" onClick={use}>
              Attach clip
            </Button>
          </>
        ) : phase === 'recording' ? (
          <Button variant="danger" icon="stop" onClick={stop}>
            Stop · {clipTime(seconds)}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" icon="record" disabled={!!error} onClick={start}>
              Start recording
            </Button>
          </>
        )
      }
    >
      {phase !== 'recording' && phase !== 'review' && (
        <Segmented<'video' | 'audio'>
          label="Clip type"
          value={kind}
          onChange={setKind}
          items={[
            { id: 'video', label: 'Video', icon: 'video' },
            { id: 'audio', label: 'Audio only', icon: 'mic' },
          ]}
        />
      )}
      {error && <div className="error-box">{error}</div>}
      <div className={`clip-stage ${kind}`}>
        {phase === 'review' && result ? (
          kind === 'video' ? (
            <video className="clip-video" src={result.url} controls playsInline />
          ) : (
            <audio className="clip-audio" src={result.url} controls />
          )
        ) : kind === 'video' ? (
          <video ref={preview} className="clip-video mirror" autoPlay muted playsInline />
        ) : (
          <div className="clip-audio-idle">
            <Icon name="mic" size={32} />
          </div>
        )}
        {phase === 'recording' && (
          <span className="clip-rec" role="status">
            <span className="clip-rec-dot" aria-hidden /> {clipTime(seconds)} / {clipTime(CLIP_MAX_SECONDS)}
          </span>
        )}
      </div>
    </Modal>
  );
}

/** Inline player for audio/video attachments (clips and other media files). */
export function MediaAttachment({ a }: { a: Attachment }) {
  const kind = mediaKind(a);
  useFileKey(); // scale
  const src = api.fileUrl(a);
  if (kind === 'video')
    return (
      <figure className="att-media video">
        <video src={src} controls playsInline preload="metadata" aria-label={a.filename} />
      </figure>
    );
  return (
    <figure className="att-media audio">
      <span className="att-media-icon" aria-hidden>
        <Icon name="mic" size={16} />
      </span>
      <audio src={src} controls preload="metadata" aria-label={a.filename} />
    </figure>
  );
}
