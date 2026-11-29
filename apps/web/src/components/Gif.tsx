import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { gifAlt, gifFit, type Gif, type GifPreview, type Ephemeral } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useOptionalGiphy, useReducedMotion } from '../state/giphy';
import { useOptionalCommands } from '../state/commands';
import { Popover } from './Popover';
import { Icon } from './ui/Icon';
import { Button } from './ui/Button';
import { SettingRow, Switch } from './ui/Field';

/** "Powered by GIPHY" — required by GIPHY's terms wherever their GIFs are shown. */
export function GiphyAttribution({ small }: { small?: boolean }) {
  return (
    <span className={`giphy-attr ${small ? 'sm' : ''}`} aria-label="Powered by GIPHY">
      Powered by <b>GIPHY</b>
    </span>
  );
}

/**
 * A GIF in a message: animated with alt text. With "Autoplay GIFs" off or reduced motion on,
 * the still frame shows first and a click (or Enter) plays it.
 */
export function GifView({ gif, maxW = 360, maxH = 240 }: { gif: Gif; maxW?: number; maxH?: number }) {
  const g = useOptionalGiphy();
  const reduced = useReducedMotion();
  const auto = (g?.autoplay ?? true) && !reduced;
  const [playing, setPlaying] = useState(auto);
  useEffect(() => setPlaying(auto), [auto]);
  const size = gifFit(gif, maxW, maxH);
  const alt = gifAlt(gif);
  return (
    <figure className="gif-msg">
      <button
        type="button"
        className={`gif-frame ${playing ? 'playing' : 'paused'}`}
        style={{ width: size.width, height: size.height }}
        aria-label={playing ? `Pause ${alt}` : `Play ${alt}`}
        aria-pressed={playing}
        onClick={() => setPlaying((p) => !p)}
      >
        <img src={playing ? gif.url : gif.stillUrl} alt={alt} width={size.width} height={size.height} loading="lazy" referrerPolicy="no-referrer" />
        {!playing && (
          <span className="gif-play" aria-hidden>
            <Icon name="play" size={18} />
            GIF
          </span>
        )}
      </button>
      <figcaption>
        <span className="gif-title">{gif.title.replace(/\s+GIF(\s+by\s+.+)?$/i, '') || 'GIF'}</span>
        <GiphyAttribution small />
      </figcaption>
    </figure>
  );
}

/** Search + trending grid, used by the composer's GIF button. */
export function GifPicker({ anchor, onPick, onClose }: { anchor: RefObject<HTMLElement | null>; onPick: (g: Gif) => Promise<void> | void; onClose: () => void }) {
  const { wid } = useWorkspace();
  const reduced = useReducedMotion();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Gif[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);
  const query = q.trim();

  const load = useCallback(
    async (offset: number, reset: boolean) => {
      const my = ++seq.current;
      setLoading(true);
      setErr(null);
      try {
        const r = query ? await api.searchGifs(wid, query, { offset }) : await api.trendingGifs(wid, { offset });
        if (my !== seq.current) return;
        setItems((l) => (reset ? r.gifs : [...l, ...r.gifs.filter((g) => !l.some((x) => x.id === g.id))]));
        setNext(r.next);
      } catch (e) {
        if (my === seq.current) setErr(errMsg(e));
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [wid, query],
  );
  useEffect(() => {
    const t = window.setTimeout(() => load(0, true), query ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [load, query]);

  async function pick(g: Gif) {
    setBusy(g.id);
    try {
      await onPick(g);
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const cols: Gif[][] = [[], []];
  const heights = [0, 0];
  for (const g of items) {
    const c = heights[0] <= heights[1] ? 0 : 1;
    cols[c].push(g);
    heights[c] += g.height / g.width;
  }

  return (
    <Popover anchor={anchor} onClose={onClose} width={360} height={440} label="GIFs" align="start">
      <div className="gif-picker">
        <div className="gif-picker-head">
          <label className="input-with-icon grow">
            <Icon name="search" size={16} />
            <input
              autoFocus
              placeholder="Search GIPHY"
              aria-label="Search GIFs"
              value={q}
              maxLength={50}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && onClose()}
            />
          </label>
        </div>
        <div className="gif-picker-label">{query ? `Results for “${query}”` : 'Trending'}</div>
        <div
          className="gif-grid"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (!loading && next !== null && el.scrollTop + el.clientHeight > el.scrollHeight - 120) load(next, false);
          }}
        >
          {cols.map((col, i) => (
            <div key={i} className="gif-col">
              {col.map((g) => (
                <button key={g.id} type="button" className="gif-cell" disabled={!!busy} onClick={() => pick(g)} aria-label={`Send ${gifAlt(g)}`} title={g.title}>
                  <img src={reduced ? g.stillUrl : g.url} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ aspectRatio: `${g.width} / ${g.height}` }} />
                  {busy === g.id && <span className="gif-sending">Sending…</span>}
                </button>
              ))}
            </div>
          ))}
          {!loading && !err && items.length === 0 && <p className="muted small gif-empty">No GIFs found. Try other words.</p>}
          {loading && <p className="muted small gif-empty">Loading…</p>}
        </div>
        {err && (
          <div className="error-box small" role="alert">
            {err}
          </div>
        )}
        <div className="gif-picker-foot">
          <GiphyAttribution />
        </div>
      </div>
    </Popover>
  );
}

/** Composer button: opens the picker and posts the chosen GIF to the conversation (or thread). */
export function GifButton({ channelId, parentId, className = 'cb-btn' }: { channelId: string; parentId?: string | null; className?: string }) {
  const g = useOptionalGiphy();
  const { wid } = useWorkspace();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  if (!g?.gifs.available) return null;
  return (
    <>
      <button ref={btn} type="button" className={className} aria-label="Send a GIF" data-tooltip="GIF" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <Icon name="gif" size={16} />
      </button>
      {open && <GifPicker anchor={btn} onClose={() => setOpen(false)} onPick={async (gif) => void (await api.postGif(wid, channelId, { gif, parentId }))} />}
    </>
  );
}

/** `/giphy` preview, only visible to you: Send / Shuffle / Cancel. */
export function GiphyEphemeral({ e, preview }: { e: Ephemeral; preview: GifPreview }) {
  const { wid } = useWorkspace();
  const cx = useOptionalCommands();
  const [gif, setGif] = useState(preview.gif);
  const [busy, setBusy] = useState<'send' | 'shuffle' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const seen = useRef(new Set([preview.gif.id]));

  async function send() {
    setBusy('send');
    setErr(null);
    try {
      await api.postGif(wid, e.channelId, { gif, parentId: e.parentId });
      cx?.dismissEphemeral(e.id);
    } catch (x) {
      setErr(errMsg(x));
      setBusy(null);
    }
  }
  async function shuffle() {
    setBusy('shuffle');
    setErr(null);
    try {
      const r = await api.searchGifs(wid, preview.query, { limit: 25 });
      let pool = r.gifs.filter((x) => !seen.current.has(x.id));
      if (!pool.length) {
        seen.current = new Set([gif.id]);
        pool = r.gifs.filter((x) => x.id !== gif.id);
      }
      if (!pool.length) setErr('That’s the only GIF for this search.');
      else {
        const pick = pool[Math.floor(Math.random() * pool.length)];
        seen.current.add(pick.id);
        setGif(pick);
      }
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="giphy-preview">
      <div className="muted small">
        <b>/giphy</b> {preview.query}
      </div>
      <GifView gif={gif} maxW={300} maxH={200} />
      <div className="giphy-preview-actions">
        <Button size="sm" variant="primary" onClick={send} disabled={!!busy} autoFocus>
          {busy === 'send' ? 'Sending…' : 'Send'}
        </Button>
        <Button size="sm" icon="shuffle" onClick={shuffle} disabled={!!busy}>
          Shuffle
        </Button>
        <Button size="sm" variant="ghost" onClick={() => cx?.dismissEphemeral(e.id)} disabled={busy === 'send'}>
          Cancel
        </Button>
      </div>
      {err && (
        <div className="error-text small" role="alert">
          {err}
        </div>
      )}
    </div>
  );
}

/** Preferences → Appearance → GIFs. */
export function GifPrefsSection() {
  const g = useOptionalGiphy();
  const [err, setErr] = useState<string | null>(null);
  if (!g) return null;
  return (
    <section>
      <h3>GIFs</h3>
      <SettingRow title="Autoplay GIFs" description="When off, GIFs show a still frame until you click them. If your device asks for reduced motion, they never play on their own.">
        <Switch
          label="Autoplay GIFs"
          on={g.autoplay}
          onChange={(v) => {
            setErr(null);
            g.setAutoplay(v).catch((x) => setErr(errMsg(x)));
          }}
        />
      </SettingRow>
      {err && <div className="error-text small">{err}</div>}
    </section>
  );
}
