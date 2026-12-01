/**
 * /start: create an account (or use the one you're signed in with), name a workspace, pick starting
 * channels and invite people, all against the real API. With ?plan=pro|business it ends at /checkout.
 */
import { $, API, ApiError, call, currentUser, esc, session } from './api';
import { TRIAL_DAYS, planName, type BillingInterval } from './config';

const emailOk = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

let token: string | null = null;
let workspace: { id: string; name: string } | null = null;
let plan: 'free' | 'pro' | 'business' = 'free';
let interval: BillingInterval = 'year';
let wired = false;

function form() {
  return $<HTMLFormElement>('signupForm');
}
function err(msg: string) {
  $('suError').hidden = !msg;
  $('suError').innerHTML = msg;
}
function busy(btn: HTMLButtonElement | null, on: boolean, label = 'Working…') {
  if (!btn) return;
  if (on) {
    btn.dataset.l = btn.textContent ?? '';
    btn.textContent = label;
    btn.disabled = true;
  } else {
    btn.textContent = btn.dataset.l ?? btn.textContent;
    btn.disabled = false;
  }
}
function showStep(n: number) {
  form()
    .querySelectorAll<HTMLElement>('[data-pane]')
    .forEach((p) => (p.hidden = +p.dataset.pane! !== n));
  document.querySelectorAll<HTMLElement>('#steps li').forEach((li) => {
    const s = +li.dataset.step!;
    li.classList.toggle('on', s === n);
    li.classList.toggle('done', s < n);
    li.querySelector('.n')!.textContent = s < n ? '✓' : String(s);
    if (s === n) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  const first = form().querySelector<HTMLElement>(`[data-pane="${n}"] input:not([disabled]), [data-pane="${n}"] .btn`);
  if (first && n > 1) first.focus();
}
function check(id: string, ok: boolean) {
  $(id + '-err').hidden = ok;
  $(id).setAttribute('aria-invalid', String(!ok));
  return ok;
}
const checkoutUrl = (wid?: string) => `/checkout?plan=${plan}&interval=${interval}${wid ? `&workspace=${encodeURIComponent(wid)}` : ''}`;
const here = () => `/start${plan !== 'free' ? `?plan=${plan}&interval=${interval}` : ''}`;

async function finishSetup() {
  const ws = workspace!;
  const base = `/w/${ws.id}`;
  const jobs: Promise<unknown>[] = [];
  const extra = [
    ['ch-ann', 'announcements'],
    ['ch-help', 'help'],
    ['ch-wins', 'wins'],
  ].filter(([id]) => $<HTMLInputElement>(id).checked);
  // #general and #random come with every new workspace; the extra ones are created and made default here.
  for (const [, name] of extra) {
    jobs.push(
      call<{ channel?: { id: string } }>('POST', `${base}/channels`, { name, kind: 'public' }, token)
        .then((r) => (r.channel?.id ? call('PATCH', `${base}/channels/${r.channel.id}`, { isDefault: true }, token) : null))
        .catch(() => null),
    );
  }
  const settings: Record<string, unknown> = {};
  const welcome = $<HTMLTextAreaElement>('su-welcome').value.trim();
  const domain = $('domainLbl').textContent!.slice(1);
  if (welcome) settings.welcomeMessage = welcome;
  if ($<HTMLInputElement>('su-domain').checked && domain) {
    settings.allowedEmailDomains = [domain];
    settings.autoJoinAllowedDomains = true;
  }
  // Settings first: an allowed-domain list changes which invites the server accepts.
  const ready = Object.keys(settings).length ? call('PATCH', `${base}/`, { settings }, token).catch(() => null) : Promise.resolve();
  const emails = $<HTMLTextAreaElement>('su-invites').value.split(/[\s,;]+/).filter(emailOk);
  const failed: string[] = [];
  let sent = 0;
  // Invites are emailed by the server (Brevo).
  jobs.push(
    ready.then(() =>
      Promise.all(
        emails.map((em) =>
          call('POST', `${base}/invites`, { email: em.toLowerCase() }, token).then(
            () => sent++,
            () => failed.push(em),
          ),
        ),
      ),
    ),
  );
  await Promise.all(jobs);
  return { sent, failed };
}

function wire() {
  const f = form();
  f.addEventListener('click', async (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-next]');
    if (!b) return;
    const to = +b.dataset.next!;
    const cur = +b.closest<HTMLElement>('[data-pane]')!.dataset.pane!;
    err('');
    if (to < cur) return showStep(to === 1 && token ? 2 : to);
    if (cur === 1) {
      const email = $<HTMLInputElement>('su-email').value.trim();
      const pass = $<HTMLInputElement>('su-pass').value;
      const name = $<HTMLInputElement>('su-name').value.trim() || email.split('@')[0];
      const ok1 = check('su-email', emailOk(email));
      const ok2 = check('su-pass', pass.length >= 8);
      if (!ok1 || !ok2) return;
      $('domainLbl').textContent = '@' + email.split('@')[1];
      if (token) return showStep(2);
      busy(b, true, 'Creating your account…');
      try {
        const r = await call<{ token: string }>('POST', '/auth/register', { email, password: pass, displayName: name, device: 'Website' }, null);
        token = r.token;
        session.setToken(r.token);
        busy(b, false);
        showStep(2);
      } catch (e2) {
        busy(b, false);
        const x = e2 as ApiError;
        err(x.status === 409 ? `An account with that email already exists. <a href="/signin?next=${encodeURIComponent(here())}">Sign in</a> instead, then come back here.` : esc(x.message));
      }
      return;
    }
    if (cur === 2) {
      const name = $<HTMLInputElement>('su-ws').value.trim();
      if (!check('su-ws', name.length > 0)) return;
      if (workspace) return showStep(3);
      busy(b, true, `Creating ${name}…`);
      try {
        const r = await call<{ workspace: { id: string; name: string } }>('POST', '/workspaces', { name }, token);
        workspace = r.workspace;
        session.setLastWorkspace(r.workspace.id);
        busy(b, false);
        showStep(3);
      } catch (e2) {
        busy(b, false);
        err(esc((e2 as Error).message));
      }
      return;
    }
    showStep(to);
  });

  f.querySelectorAll<HTMLButtonElement>('[data-provider]').forEach((b) =>
    b.addEventListener('click', () => {
      location.href = `${API}/auth/${b.dataset.provider}/start?platform=web&next=${encodeURIComponent(here())}`;
    }),
  );

  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = ((e as SubmitEvent).submitter as HTMLButtonElement | null) ?? f.querySelector<HTMLButtonElement>('[data-pane="4"] [type=submit]');
    if (submit?.dataset.skip != null || submit?.textContent?.startsWith('Skip')) $<HTMLTextAreaElement>('su-invites').value = '';
    if (!workspace) return showStep(2);
    busy(submit, true, 'Setting up…');
    try {
      const r = await finishSetup();
      busy(submit, false);
      if (plan !== 'free') {
        location.assign(checkoutUrl(workspace.id)); // the website's checkout page (a full load, like any link)
        return;
      }
      $('doneTitle').textContent = `${workspace.name} is ready`;
      let t = r.sent ? `Your channels are set up and ${r.sent} ${r.sent === 1 ? 'invite is' : 'invites are'} on the way.` : 'Your channels are set up. Invite people any time from the sidebar.';
      if (r.failed.length) t += ` We couldn’t invite ${r.failed.join(', ')}. You can try again from the sidebar once you’re in.`;
      $('doneText').textContent = t;
      $<HTMLAnchorElement>('openWs').href = `/w/${workspace.id}`;
      showStep(5);
    } catch (e2) {
      busy(submit, false);
      err(esc((e2 as Error).message));
    }
  });

  // Social sign-in only where the server has it configured.
  call<{ google?: boolean; apple?: boolean }>('GET', '/auth/providers', undefined, null)
    .then((p) => {
      f.querySelectorAll<HTMLButtonElement>('[data-provider]').forEach((b) => (b.hidden = !p[b.dataset.provider as 'google' | 'apple']));
      const any = !!(p.google || p.apple);
      f.querySelector<HTMLElement>('.providers')!.hidden = !any;
      f.querySelector<HTMLElement>('.or')!.hidden = !any;
    })
    .catch(() => {
      f.querySelector<HTMLElement>('.providers')!.hidden = true;
      f.querySelector<HTMLElement>('.or')!.hidden = true;
    });
}

export async function startEntered(params: URLSearchParams) {
  if (!wired) {
    wired = true;
    wire();
  }
  const p = params.get('plan');
  plan = p === 'pro' || p === 'business' ? p : 'free';
  interval = params.get('interval') === 'month' ? 'month' : 'year';
  const note = $('suPlan');
  note.hidden = plan === 'free';
  if (plan !== 'free') {
    note.textContent = `${planName(plan)} plan, billed ${interval === 'year' ? 'yearly' : 'monthly'}. After setup you’ll add a card through Stripe; the first ${TRIAL_DAYS} days are free.`;
  }
  $<HTMLAnchorElement>('suSignin').href = `/signin?next=${encodeURIComponent(here())}`;
  if (workspace) return; // finishing an earlier visit
  const me = await currentUser();
  if (me) {
    token = session.token();
    $('suWho').hidden = false;
    $('suWho').innerHTML = `Signed in as <b>${esc(me.displayName)}</b> (${esc(me.email)}). Your new workspace will be yours. <a href="#" id="suSignOut">Use another account</a>`;
    $('domainLbl').textContent = '@' + me.email.split('@')[1];
    $('suSignOut').addEventListener('click', (e) => {
      e.preventDefault();
      call('POST', '/auth/logout').catch(() => {});
      session.setToken(null);
      token = null;
      $('suWho').hidden = true;
      showStep(1);
    });
    showStep(2);
  } else {
    token = null;
    showStep(1);
  }
}
