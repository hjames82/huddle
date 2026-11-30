import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { canDeleteFile, fileKind, isPreviewableImage, type FileItem } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../lib/api';
import { formatSize, fullLabel, relLabel } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Highlight } from './Highlight';
import { Modal } from './Modal';
import { useConfirm } from './ui/Confirm';
import { useToast } from './ui/Toast';
import { fileBadge } from '../lib/files';
import { useFileKey } from '../lib/useFileKey';


/** Download through fetch so the bearer token isn't needed in the URL and the file is saved, not opened. */
async function download(f: FileItem) {
  const res = await fetch(api.fileUrl(f.attachment), { headers: { Authorization: `Bearer ${tokenStore.get() ?? ''}` } });
  if (!res.ok) throw new Error('Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = f.attachment.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function FileRow({ file: f, terms = [], onDeleted }: { file: FileItem; terms?: string[]; onDeleted: (id: string) => void }) {
  const { wid, me, memberMap, channelLabel, channels } = useWorkspace();
  useFileKey(); // scale
  const { openProfile } = usePeople();
  const nav = useNavigate();
  const [preview, setPreview] = useState(false);
  const ask = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const a = f.attachment;
  const kind = fileKind(a.mimeType, a.filename);
  const token = tokenStore.get();
  const uploader = f.uploaderId ? memberMap.get(f.uploaderId) : undefined;
  const ch = channels.find((c) => c.id === f.channelId);
  const where = f.channelKind === 'public' || f.channelKind === 'private' ? `#${f.channelName}` : ch ? channelLabel(ch) : 'a direct message';
  const canPreview = isPreviewableImage(a.mimeType) || kind === 'pdf';

  async function remove() {
    if (!(await ask({ title: `Delete ${a.filename}?`, body: 'It will be removed from the conversation for everyone.', confirmLabel: 'Delete file', danger: true }))) return;
    setBusy(true);
    try {
      await api.deleteFile(wid, a.id);
      onDeleted(a.id);
    } catch (e) {
      toast(errMsg(e), 'error');
      setBusy(false);
    }
  }

  function openPreview() {
    if (isPreviewableImage(a.mimeType)) setPreview(true);
    else window.open(api.fileUrl(a, token), '_blank', 'noopener');
  }

  return (
    <li className="file-row">
      <button type="button" className="file-thumb" onClick={canPreview ? openPreview : undefined} disabled={!canPreview} aria-label={canPreview ? `Preview ${a.filename}` : a.filename}>
        {isPreviewableImage(a.mimeType) ? (
          <img src={api.fileUrl(a, token)} alt="" loading="lazy" />
        ) : (
          <span className="file-tile" style={{ background: fileBadge(a.filename, a.mimeType).color }} aria-hidden>
            {fileBadge(a.filename, a.mimeType).label}
          </span>
        )}
      </button>
      <div className="file-info">
        <div className="file-name">
          <Highlight text={a.filename} terms={terms} />
        </div>
        {(f as { textMatch?: { snippet: string } | null }).textMatch?.snippet && (
          <span className="file-text-match" title="Found inside the file">
            <Highlight text={(f as { textMatch?: { snippet: string } | null }).textMatch!.snippet} terms={terms} />
          </span>
        )}
        <div className="muted small">
          {uploader ? (
            <button type="button" className="link" onClick={() => openProfile(uploader.userId)}>
              {uploader.userId === me.userId ? 'You' : uploader.displayName}
            </button>
          ) : (
            'Someone'
          )}{' '}
          · {where} · <span title={fullLabel(f.createdAt)}>{relLabel(f.createdAt)}</span> · {formatSize(a.size)}
        </div>
      </div>
      <div className="file-actions">
        {canPreview && (
          <button className="btn ghost sm" onClick={openPreview}>
            Preview
          </button>
        )}
        <button className="btn ghost sm" onClick={() => nav(`/w/${wid}/c/${f.channelId}${f.parentId ? `?thread=${f.parentId}` : ''}`)}>
          Jump to message
        </button>
        <button className="btn ghost sm" onClick={() => download(f).catch((e) => toast(errMsg(e), 'error'))}>
          Download
        </button>
        {canDeleteFile(me.role, me.userId, f) && (
          <button className="btn ghost sm danger-text" onClick={remove} disabled={busy}>
            Delete
          </button>
        )}
      </div>
      {preview && (
        <Modal title={a.filename} onClose={() => setPreview(false)} wide>
          <div className="file-preview">
            <img src={api.fileUrl(a, token)} alt={a.filename} />
          </div>
        </Modal>
      )}
    </li>
  );
}
