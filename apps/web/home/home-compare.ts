/**
 * /compare (the hub's matrix and cards) and /compare/<slug> (Broken vs one app), drawn from compare-data.ts.
 * Loaded only when one of those pages opens (main.ts), so the rest of the website doesn't carry it.
 */
import './home-compare.css';
import { COMPARE_CHECKED } from './compare-core';
import { FREE_MEMBER_LIMIT, PLAN_PRICES } from '../../../packages/shared/src/billing';
import { APPS, BROKEN, COMPARE_SOURCES, EXAMPLE, ROWS, appBySlug, exampleCost, type AppCompare, type Fact } from './compare-data';

const money = (n: number) => '$' + n.toLocaleString('en-US');

function cellText(f: Fact | null, long: boolean) {
  if (!f) return '<span class="cmp-na" title="Not verified">—<span class="sr-only"> not verified</span></span>';
  const text = long ? (f.long ?? f.short) : f.short;
  // Marks colour the matrix's short cells; the full sentences on an app's page stay plain.
  return f.mark && !long ? `<span class="cmp-${f.mark}">${text}</span>` : text;
}

/** Numbered source links for one page, in the order the page cites them. */
class Citer {
  keys: string[] = [];
  cite(src: string[]) {
    return src
      .map((k) => {
        let i = this.keys.indexOf(k);
        if (i < 0) i = this.keys.push(k) - 1;
        const s = COMPARE_SOURCES[k];
        return `<a class="cmp-cite" href="#src-${k}" aria-label="Source ${i + 1}: ${s.label.replace(/"/g, '&quot;')}">${i + 1}</a>`;
      })
      .join('');
  }
  list() {
    return `<ol class="cmp-sources">${this.keys.map((k) => sourceItem(k)).join('')}</ol>`;
  }
}

function sourceItem(k: string, id = true) {
  const s = COMPARE_SOURCES[k];
  const ext = s.url.startsWith('http');
  return `<li${id ? ` id="src-${k}"` : ''}><a href="${s.url}"${ext ? ' target="_blank" rel="noopener"' : ''}>${s.label}</a>${s.third ? ' <span class="cmp-third">third-party report</span>' : ''}${ext ? ` <span class="cmp-host">${new URL(s.url).hostname.replace(/^www\./, '')}</span>` : ''}</li>`;
}

const checkedLine = (to = 'sources') => `<p class="cmp-checked">Last checked ${COMPARE_CHECKED} · <a href="#${to}">Sources</a> · “—” means we couldn’t verify it</p>`;
const disclaimer = () =>
  `<p class="small cmp-disclaimer">Facts about other products come from their own published pages (or, where marked, a third-party report) and can change. Spot something out of date? <a href="/contact">Tell us</a> and we’ll fix it. Broken’s prices are proposed and may change. All product names are trademarks of their respective owners.</p>`;

// ---------------------------------------------------------------- hub

function matrixTable(): string {
  const cols = [BROKEN, ...APPS];
  const head = cols.map((a) => `<th scope="col"${a === BROKEN ? ' class="cmp-us"' : ''}>${a === BROKEN ? a.name : `<a href="/compare/${a.slug}">${a.name}</a>`}</th>`).join('');
  const body = ROWS.filter((r) => r.matrix)
    .map((r) => `<tr><th scope="row">${r.label}</th>${cols.map((a) => `<td${a === BROKEN ? ' class="cmp-us"' : ''}>${cellText(a.facts[r.key], false)}</td>`).join('')}</tr>`)
    .join('');
  return `<div class="table-wrap cmp-matrix" role="region" aria-label="Broken compared with eight other team chat apps" tabindex="0"><table><thead><tr><th scope="col"><span class="sr-only">Category</span></th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Phones: Broken vs one app at a time, picked from a menu. */
function pickerTable(app: AppCompare): string {
  const rows = ROWS.filter((r) => r.matrix)
    .map((r) => `<tr><th scope="row">${r.label}</th><td class="cmp-us">${cellText(BROKEN.facts[r.key], false)}</td><td>${cellText(app.facts[r.key], false)}</td></tr>`)
    .join('');
  return `<table><thead><tr><th scope="col"><span class="sr-only">Category</span></th><th scope="col" class="cmp-us">Broken</th><th scope="col">${app.name}</th></tr></thead><tbody>${rows}</tbody></table>
    <p style="margin-top:12px"><a class="textlink" href="/compare/${app.slug}">Broken vs ${app.name}, in full →</a></p>`;
}

export function renderCompareHub() {
  const host = document.getElementById('compareHub');
  if (!host || host.dataset.done) return;
  host.dataset.done = '1';
  const all = new Set<string>();
  for (const a of [BROKEN, ...APPS]) {
    for (const r of ROWS) a.facts[r.key]?.src.forEach((k) => all.add(k));
    a.cost.src.forEach((k) => all.add(k));
  }
  const groups = [BROKEN, ...APPS].map((a) => {
    const keys = new Set<string>();
    for (const r of ROWS) a.facts[r.key]?.src.forEach((k) => keys.add(k));
    a.cost.src.forEach((k) => keys.add(k));
    return `<div><h3>${a.name}</h3><ul class="cmp-sources">${[...keys].map((k) => sourceItem(k, false)).join('')}</ul></div>`;
  });
  host.innerHTML = `
    <section class="cmp-section" aria-labelledby="cmpGlance">
      <div class="section-head"><h2 id="cmpGlance">At a glance</h2>${checkedLine('hub-sources')}</div>
      ${matrixTable()}
      <p class="small cmp-scrollhint">Scroll sideways for every app; names link to the full comparison.</p>
      <div class="cmp-picker">
        <label for="cmpPick">Compare Broken with</label>
        <select id="cmpPick">${APPS.map((a) => `<option value="${a.slug}">${a.name}</option>`).join('')}</select>
        <div class="table-wrap" id="cmpPickTable" aria-live="polite">${pickerTable(APPS[0])}</div>
      </div>
    </section>
    <section class="cmp-section" aria-labelledby="cmpOne">
      <div class="section-head"><h2 id="cmpOne">One app at a time</h2><p class="muted">Who each is best for, where they’re stronger, and what a 25-person team with 10 guests pays.</p></div>
      <div class="cmp-cards">${APPS.map(
        (a) => `<a class="card cmp-card" href="/compare/${a.slug}"><span class="cmp-card-k">Broken vs</span><h3>${a.name}</h3><p>${a.bestFor}</p><span class="textlink">Read the comparison →</span></a>`,
      ).join('')}</div>
    </section>
    <section class="cmp-section" id="hub-sources" aria-labelledby="cmpSrc">
      <details class="cmp-srcbox"><summary><h2 id="cmpSrc">Sources</h2><span class="muted">${all.size} pages, checked ${COMPARE_CHECKED}</span></summary><div class="cmp-srcgrid">${groups.join('')}</div></details>
      ${disclaimer()}
    </section>`;
  const pick = host.querySelector<HTMLSelectElement>('#cmpPick')!;
  pick.addEventListener('change', () => {
    host.querySelector('#cmpPickTable')!.innerHTML = pickerTable(appBySlug(pick.value)!);
  });
  host.querySelector<HTMLAnchorElement>('.cmp-checked a')?.addEventListener('click', () => host.querySelector('details')?.setAttribute('open', ''));
}

// ---------------------------------------------------------------- one app

export function renderCompareApp(slug: string) {
  const host = document.getElementById('compareApp');
  const app = appBySlug(slug);
  if (!host || !app) return;
  if (host.dataset.slug === slug) return;
  host.dataset.slug = slug;
  const c = new Citer();
  const n = app.name;

  const rows = ROWS.map((r) => {
    const ours = BROKEN.facts[r.key];
    const theirs = app.facts[r.key];
    return `<tr><th scope="row">${r.label}</th><td class="cmp-us" data-label="Broken">${cellText(ours, true)}${ours ? c.cite(ours.src) : ''}</td><td data-label="${n}">${cellText(theirs, true)}${theirs ? c.cite(theirs.src) : ''}</td></tr>`;
  }).join('');

  const ours = exampleCost(BROKEN.cost)!;
  const theirs = exampleCost(app.cost);
  const range = (r: [number, number] | null) => (!r ? '—' : r[0] === r[1] ? money(r[0]) : `${money(r[0])}–${money(r[1])}`);
  const business = EXAMPLE.members * PLAN_PRICES.business.year * 12;

  host.innerHTML = `
    <div class="wrap page-hero">
      <p class="eyebrow"><a href="/compare">Compare</a></p>
      <h1>Broken vs ${n}</h1>
      <p class="lede">An honest side-by-side: who each is for, where ${n} is stronger, where Broken is different, and what it costs.</p>
      ${checkedLine()}
    </div>
    <div class="wrap cmp-body">
      <section aria-labelledby="cmpFor">
        <h2 id="cmpFor" class="cmp-h">Who each is best for</h2>
        <div class="cmp-two">
          <div class="card cmp-for"><h3>${n}</h3><p>${app.bestFor}</p><p class="small">Made by ${app.maker}.</p></div>
          <div class="card cmp-for cmp-for-us"><h3>Broken</h3><p>${app.brokenFor ?? BROKEN.bestFor}</p></div>
        </div>
      </section>

      <section aria-labelledby="cmpSide">
        <h2 id="cmpSide" class="cmp-h">Side by side</h2>
        <div class="table-wrap cmp-side" role="region" aria-labelledby="cmpSide" tabindex="0"><table>
          <thead><tr><th scope="col"><span class="sr-only">Category</span></th><th scope="col" class="cmp-us">Broken</th><th scope="col">${n}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </section>

      <section class="cmp-two" aria-label="Strengths">
        <div><h2 class="cmp-h">Where ${n} is stronger</h2><ul class="cmp-list">${(app.stronger ?? []).map((s) => `<li>${s}</li>`).join('')}</ul></div>
        <div><h2 class="cmp-h">Where Broken is different</h2><ul class="cmp-list cmp-list-us">${(app.different ?? []).map((s) => `<li>${s}</li>`).join('')}</ul></div>
      </section>

      <section aria-labelledby="cmpCost">
        <h2 id="cmpCost" class="cmp-h">What a ${EXAMPLE.members}-person team with ${EXAMPLE.guests} guests pays in a year</h2>
        <div class="cmp-cost">
          <div class="card"><p class="cmp-cost-k">Broken · ${BROKEN.cost.plan}</p><p class="cmp-cost-n">${range(ours)}</p><p class="small">${EXAMPLE.members} members × ${money(BROKEN.cost.perUser!)} × 12. ${BROKEN.cost.note} With SSO and SCIM on Business: ${money(business)}.${c.cite(BROKEN.cost.src)}</p></div>
          <div class="card"><p class="cmp-cost-k">${n} · ${app.cost.plan}</p><p class="cmp-cost-n">${range(theirs)}</p><p class="small">${app.cost.perUser != null ? `${money(app.cost.perUser)} per user a month. ` : ''}${app.cost.note}${c.cite(app.cost.src)}</p></div>
        </div>
        <p class="small" style="margin-top:12px">List prices in US dollars before tax, billed yearly. Broken’s prices are proposed. Hosting Broken yourself costs $0 in licences.</p>
      </section>

      <section aria-labelledby="cmpMove">
        <h2 id="cmpMove" class="cmp-h">Moving from ${n}</h2>
        <p class="cmp-prose">${app.migration ?? ''}</p>
      </section>

      <section class="card cmp-cta" aria-label="Try Broken">
        <div><h2>Every team is a little broken.</h2><p class="muted">Try the fix free for up to ${FREE_MEMBER_LIMIT} people, or tell us what you’re moving from.</p></div>
        <div class="cmp-cta-btns"><a class="btn btn-primary" href="/start">Fix it free</a><a class="btn btn-ghost" href="/contact?topic=sales">Talk to us</a></div>
      </section>

      <nav class="cmp-more" aria-label="Other comparisons"><span class="muted">Also compare:</span> ${APPS.filter((a) => a !== app)
        .map((a) => `<a href="/compare/${a.slug}">${a.name}</a>`)
        .join(' · ')} · <a href="/compare">All apps</a></nav>

      <section id="sources" aria-labelledby="cmpSrcs">
        <h2 id="cmpSrcs" class="cmp-h">Sources</h2>
        <p class="small">Checked ${COMPARE_CHECKED}.</p>
        ${c.list()}
        ${disclaimer()}
      </section>
    </div>`;
}
