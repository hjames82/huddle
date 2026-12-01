/**
 * "How broken is your team?": five questions (radio groups in index.html, #checkForm) → a score out of
 * 10, a friendly label and the fixes that match the answers. Loaded only when the check comes into view
 * (main.ts). Nothing is sent anywhere: the share link carries the five answers in its query string
 * (/?check=21021#check) and this code reads them back. Named home-* so it is served with the website.
 */

interface Fix {
  was: string;
  fix: string;
  text: string;
  href: string;
  link: string;
}

/** One per question, in order. */
const FIXES: Fix[] = [
  { was: 'Pings at all hours', fix: 'Respectful delivery', text: 'Messages sent after hours wait for the start of the recipient’s day, in their time zone. Quiet hours are on by default.', href: '/features/actions', link: 'How delivery works' },
  { was: 'Unread overload', fix: 'The Today inbox', text: 'One list of the mentions, DMs, thread replies and reminders that need you. Clear it like email: done, snooze, next.', href: '/features/today', link: 'See Today' },
  { was: '“Who’s doing this?”', fix: 'Action messages', text: 'Assign an ask to people with a due date and watch them tick it off. Read receipts only when you ask for them.', href: '/features/actions', link: 'See action messages' },
  { was: 'Meetings that should’ve been a message', fix: 'Huddles and clips', text: 'Talk it through in the channel when that’s faster. Record a clip of up to five minutes when it isn’t.', href: '/features/huddles', link: 'See huddles' },
  { was: 'Clients in the wrong place', fix: 'Client channels', text: 'Each client gets their own channel and sees only your team and their own company. Never another client.', href: '/features/messaging', link: 'See client channels' },
];

const LABELS: { max: number; label: string; text: string }[] = [
  { max: 0, label: 'Not a scratch', text: 'Honestly, your team is in good shape. Broken helps you keep it that way as you grow.' },
  { max: 3, label: 'Hairline crack', text: 'Mostly solid. A habit or two is starting to wear, and those are the easiest ones to fix.' },
  { max: 6, label: 'Visible cracks', text: 'People are working around the tools instead of with them. Nothing a few good defaults can’t mend.' },
  { max: 8, label: 'Coming apart at the seams', text: 'Your team is working hard. The chat is making it harder.' },
  { max: 10, label: 'Held together with tape', text: 'Everyone’s doing their best with tools that fight them. The good news: this is the most fixable kind of broken.' },
];

const N = FIXES.length;
const CODE = new RegExp(`^[0-2]{${N}}$`);

let form: HTMLFormElement;
let out: HTMLElement;
let progress: HTMLElement | null;

function answers(): (number | null)[] {
  return FIXES.map((_, i) => {
    const r = form.querySelector<HTMLInputElement>(`input[name="q${i + 1}"]:checked`);
    return r ? Number(r.value) : null;
  });
}

function updateProgress() {
  if (!progress) return;
  const left = answers().filter((a) => a == null).length;
  progress.textContent = left ? `${N - left} of ${N} answered` : 'All done. Ready when you are.';
}

/** The logo mark, opened up to match the score: closed at 0, the brand's own break at 3, wide apart at 10. */
function mark(score: number) {
  const k = score <= 3 ? score / 3 - 1 : (score - 3) / 7;
  const [x, y, r] = k < 0 ? [5.71 * k, -2.5 * k, 0] : [5 * k, -4 * k, 9 * k];
  return `<svg class="cr-mark" viewBox="-4 -6 72 72" aria-hidden="true"><path d="M36.95 8H21A14 14 0 0 0 7 22V52Q7 57 11 54L19 47.6Q22 46 25 46H26.06Z"/><path class="p2" style="--to:translate(${x.toFixed(2)}px,${y.toFixed(2)}px) rotate(${r.toFixed(1)}deg)" d="M42.66 5.5H43.72A14 14 0 0 1 57.72 19.5V29.5A14 14 0 0 1 43.72 43.5H31.77Z"/></svg>`;
}

function render(a: number[], focus: boolean) {
  const score = a.reduce((s, v) => s + v, 0);
  const band = LABELS.find((l) => score <= l.max)!;
  const picked = a
    .map((v, i) => ({ v, i }))
    .filter((x) => x.v > 0)
    .sort((p, q) => q.v - p.v || p.i - q.i);
  const list = picked.length ? picked : [{ v: 0, i: 1 }, { v: 0, i: 0 }];
  const fixes = list
    .map(({ v, i }) => {
      const f = FIXES[i];
      const tag = v === 2 ? '<span class="cr-tag hot">Fix first</span>' : v === 1 ? '<span class="cr-tag">Worth fixing</span>' : '';
      return `<li><p class="cr-was"><span class="sr-only">Broken: </span><s>${f.was}</s>${tag}</p><h4>${f.fix}</h4><p>${f.text}</p><a class="textlink" href="${f.href}">${f.link} <span aria-hidden="true">→</span></a></li>`;
    })
    .join('');
  const cells = Array.from({ length: 10 }, (_, i) => `<i${i < score ? ' class="on"' : ''}></i>`).join('');

  out.innerHTML = `
    <div class="cr-head">
      ${mark(score)}
      <div>
        <p class="cr-score">Your team: <b>${score} / 10</b> broken</p>
        <h3 id="crTitle" tabindex="-1">${band.label}</h3>
        <p class="cr-text">${band.text}</p>
      </div>
    </div>
    <div class="cr-meter" role="img" aria-label="${score} out of 10">${cells}</div>
    <h4 class="cr-h">${picked.length ? 'Your fixes, most broken first' : 'What keeps it that way'}</h4>
    <ol class="cr-fixes">${fixes}</ol>
    <div class="cr-acts">
      <a class="btn btn-primary btn-mend" href="/start">Fix it free</a>
      <button type="button" class="btn btn-ghost" data-share>Share your result</button>
      <button type="button" class="btn btn-ghost" data-redo>Change answers</button>
    </div>
    <p class="cr-status" role="status" aria-live="polite"></p>
    <p class="cr-note">The link holds only your five answers (<code>?check=${a.join('')}</code>). Nobody records them.</p>`;

  form.hidden = true;
  out.hidden = false;
  // Open the mark up from whole to the score (a CSS transition on --to).
  requestAnimationFrame(() => requestAnimationFrame(() => out.classList.add('shown')));
  if (focus) out.querySelector<HTMLElement>('#crTitle')?.focus({ preventScroll: true });
  if (focus) out.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

  out.querySelector('[data-redo]')!.addEventListener('click', () => {
    out.hidden = true;
    out.classList.remove('shown');
    form.hidden = false;
    history.replaceState(null, '', location.pathname + '#check');
    form.querySelector<HTMLInputElement>('input:checked, input')?.focus();
  });
  out.querySelector('[data-share]')!.addEventListener('click', () => void share(a, score, band.label));
}

async function share(a: number[], score: number, label: string) {
  const url = `${location.origin}/?check=${a.join('')}#check`;
  const status = out.querySelector<HTMLElement>('.cr-status')!;
  const data = { title: 'How broken is your team?', text: `My team scored ${score}/10 on the Broken check: “${label}”.`, url };
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share(data);
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    status.textContent = 'Link copied. Paste it anywhere.';
  } catch {
    status.innerHTML = `<label>Copy this link: <input readonly value="${url}" aria-label="Link to your result"></label>`;
    status.querySelector('input')?.select();
  }
}

/** Show the result for the answers in the form (or ask for the missing ones). */
export function show() {
  const a = answers();
  const missing = a.findIndex((v) => v == null);
  if (missing >= 0) {
    if (progress) progress.textContent = `Answer all ${N} to see your score (${a.filter((v) => v == null).length} to go).`;
    form.querySelector<HTMLInputElement>(`input[name="q${missing + 1}"]`)?.focus();
    return;
  }
  const done = a as number[];
  history.replaceState(null, '', `${location.pathname}?check=${done.join('')}#check`);
  render(done, true);
}

export function initCheck(f: HTMLFormElement) {
  form = f;
  out = document.getElementById('checkResult')!;
  progress = document.getElementById('checkProgress');
  form.addEventListener('change', updateProgress);
  updateProgress();

  // A shared link (?check=21021): fill in the answers and show the result.
  const code = new URLSearchParams(location.search).get('check');
  if (code && CODE.test(code)) {
    const a = code.split('').map(Number);
    a.forEach((v, i) => {
      const r = form.querySelector<HTMLInputElement>(`input[name="q${i + 1}"][value="${v}"]`);
      if (r) r.checked = true;
    });
    render(a, false);
  }
}
