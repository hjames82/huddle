import { useEffect, useState } from 'react';
import { CUSTOM_EMOJI_MAX_BYTES, CUSTOM_EMOJI_NAME_RE, CUSTOM_EMOJI_TYPES, isStandardEmojiName } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useEmoji } from '../state/emoji';
import { Modal } from './Modal';
import { Icon } from './ui/Icon';

const nameFromFile = (f: string) =>
  f
    .replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);

/** Upload a custom emoji: pick an image (PNG, GIF, JPEG or WebP, ≤ 256 KB) and give it a name. */
export function AddEmojiModal({ onClose }: { onClose: () => void }) {
  const { wid } = useWorkspace();
  const { customByName, refresh } = useEmoji();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!file) return setPreview(null);
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const clean = name.trim().toLowerCase().replace(/^:|:$/g, '');
  let problem: string | null = null;
  if (file && !CUSTOM_EMOJI_TYPES.includes(file.type)) problem = 'Use a PNG, GIF, JPEG or WebP image.';
  else if (file && file.size > CUSTOM_EMOJI_MAX_BYTES) problem = 'Images must be 256 KB or smaller.';
  else if (clean && !CUSTOM_EMOJI_NAME_RE.test(clean)) problem = 'Use lowercase letters, numbers, - and _ (up to 30).';
  else if (clean && (isStandardEmojiName(clean) || customByName.has(clean))) problem = `:${clean}: is already taken.`;

  async function save() {
    if (!file || !clean || problem) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('name', clean);
      form.append('file', file, file.name);
      await api.addCustomEmoji(wid, form);
      await refresh();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add custom emoji" onClose={onClose}>
      <form
        className="form add-emoji"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="hint">Square images work best. PNG, GIF, JPEG or WebP, up to 256 KB. Everyone in the workspace can use it.</p>
        <div className="add-emoji-row">
          <div className="add-emoji-preview" aria-hidden>
            {preview ? <img src={preview} alt="" /> : <Icon name="image" size={26} strokeWidth={1.75} />}
          </div>
          <label className="btn emoji-file-btn">
            {file ? 'Choose another image' : 'Choose image'}
            <input
              type="file"
              accept={CUSTOM_EMOJI_TYPES.join(',')}
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                if (f && !name) setName(nameFromFile(f.name));
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <label>
          Name
          <div className="emoji-name-input">
            <span aria-hidden>:</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="party-parrot" maxLength={32} aria-describedby="emoji-name-hint" />
            <span aria-hidden>:</span>
          </div>
          <span id="emoji-name-hint" className="hint">
            People type :{clean || 'name'}: to use it.
          </span>
        </label>
        {(problem || error) && <div className="error-box" role="alert">{problem ?? error}</div>}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!file || !clean || !!problem || busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
