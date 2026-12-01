/*
 * The website's interactive product previews (hero Today list, delivery, action items, huddle, tour tabs,
 * app directory, developer portal). Plain DOM code, no framework, so the page stays small. None of it
 * talks to the server.
 */
// @ts-nocheck
export function initDemos() {
  'use strict';
  var LIVE = true;
  var $ = function (id) { return document.getElementById(id); };
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* ================= scroll reveal (content stays readable if this never runs) ================= */
  var rio = 'IntersectionObserver' in window && !reduced ? new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.remove('pre'); rio.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -8% 0px' }) : null;
  function armReveal() {
    if (!rio) return;
    document.querySelectorAll('.view.active .reveal').forEach(function (el) {
      if (el.dataset.seen) return; el.dataset.seen = '1';
      if (el.getBoundingClientRect().top > innerHeight) { el.classList.add('pre'); rio.observe(el); }
    });
  }

  /* feature nav highlight */
  var fLinks = document.querySelectorAll('.f-nav a');
  if ('IntersectionObserver' in window) {
    var fio = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) fLinks.forEach(function (a) { a.classList.toggle('on', a.dataset.target === e.target.id); }); }); }, { rootMargin: '-30% 0px -60% 0px' });
    document.querySelectorAll('.f-group').forEach(function (g) { fio.observe(g); });
  }

  /* ================= hero: Today ================= */
  var SEED = [
    { av: 'AO', c: '#0f766e', who: 'Ada Okafor', where: '# launch-q1', kind: 'Mention', t: '9:12 AM', html: '<span class="mention">@you</span> can you confirm the pricing page copy before noon?' },
    { av: 'LB', c: '#4338ca', who: 'Linus Berg', where: 'Direct message', kind: 'DM', t: '8:47 AM', html: 'Pushed the fix for the Safari export button. Want to pair on the release notes?' },
    { av: 'PN', c: '#c2410c', who: 'Priya Nair', where: '# design', kind: 'Thread reply', t: '8:30 AM', html: 'Replied in a thread you follow: "New onboarding screens are in the canvas."' },
    { av: 'BB', c: '#6b7280', who: 'Brokenbot', where: 'Reminder', kind: 'Due now', t: '8:00 AM', html: 'Send the weekly update to <b>#general</b>.' }
  ];
  var INCOMING = { av: 'MR', c: '#be185d', who: 'Maya Ruiz', where: '# support', kind: 'Mention', t: 'Just now', html: '<span class="mention">@you</span> a customer is asking about SSO on the Pro plan. Can you take this one?', fresh: true };
  var items = SEED.slice(), sel = 0, last = null, toastTimer, arrived = false;
  var list = $('todayList'), caught = $('caught'), count = $('todayCount'), toast = $('toast'), toastText = $('toastText');
  function renderToday() {
    list.innerHTML = items.map(function (it, i) {
      return '<li class="' + (i === sel ? 'sel ' : '') + (it.fresh ? 'new' : '') + '" data-i="' + i + '"><span class="av" style="background:' + it.c + '">' + it.av + '</span>' +
        '<div style="min-width:0"><div class="meta">' + (it.fresh ? '<span class="newtag">NEW</span>' : '') + '<span class="kind">' + it.kind + '</span><span>' + it.where + ' · ' + it.t + '</span></div>' +
        '<div><b>' + it.who + '</b></div><div class="txt">' + it.html + '</div></div>' +
        '<div class="acts"><button data-act="done" data-i="' + i + '">Done</button><button data-act="snooze" data-i="' + i + '">Snooze</button></div></li>';
    }).join('');
    items.forEach(function (it) { it.fresh = false; });
    caught.hidden = items.length > 0; list.hidden = items.length === 0;
    count.textContent = items.length; count.hidden = items.length === 0;
  }
  function flash(msg) { toastText.textContent = msg; toast.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { toast.hidden = true; }, 4000); }
  function act(kind, i) {
    if (i == null || !items[i]) return;
    var li = list.querySelector('li[data-i="' + i + '"]'); if (li) li.classList.add('leaving');
    setTimeout(function () {
      last = { item: items[i], index: i }; items.splice(i, 1);
      if (sel >= items.length) sel = Math.max(0, items.length - 1);
      renderToday(); flash(kind === 'done' ? 'Marked done' : 'Snoozed until tomorrow, 9:00 AM');
    }, 220);
  }
  list.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-act]'); if (b) { act(b.dataset.act, +b.dataset.i); return; }
    var li = e.target.closest('li'); if (li) { sel = +li.dataset.i; renderToday(); }
  });
  $('demo').addEventListener('keydown', function (e) {
    if (e.key === 'j' || e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); renderToday(); e.preventDefault(); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); renderToday(); e.preventDefault(); }
    else if (e.key === 'e') act('done', sel); else if (e.key === 's') act('snooze', sel);
  });
  $('undo').addEventListener('click', function () { if (!last) return; items.splice(last.index, 0, last.item); sel = last.index; last = null; toast.hidden = true; renderToday(); });
  $('resetDemo').addEventListener('click', function () { items = SEED.slice(); sel = 0; renderToday(); });
  renderToday();
  setTimeout(function () {
    if (arrived) return; arrived = true;
    $('typing').innerHTML = '<i></i><i></i><i></i> Maya Ruiz is typing in #support';
    setTimeout(function () {
      $('typing').innerHTML = ''; var n = Object.assign({}, INCOMING); items.unshift(n); sel = 0; renderToday();
    }, 2200);
  }, 4500);


  /* ================= respectful delivery ================= */
  var box = $('deliverBox'), boxHTML = box.innerHTML;
  function tzRender() {
    var v = $('tzPick').value.split('|'), tz = v[0], name = v[1].split(' ')[0], city = v[2];
    var now = new Date(), parts = {};
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', weekday: 'short', hour12: true }).formatToParts(now).forEach(function (p) { parts[p.type] = p.value; }); } catch (e) {}
    var hour24 = +new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(now);
    var weekend = parts.weekday === 'Sat' || parts.weekday === 'Sun';
    var time = parts.hour + ':' + parts.minute + ' ' + parts.dayPeriod;
    box.innerHTML = boxHTML;
    if (hour24 >= 9 && hour24 < 18 && !weekend) {
      box.innerHTML = '<span><b>' + name + ' is working</b> <span class="soft">(' + time + ' in ' + city + ').</span> It’ll be delivered now.</span><span class="btns"><button class="go" id="sendNow">Send</button></span>';
    } else {
      $('tzWho').textContent = name + ' is offline'; $('tzTime').textContent = '(' + time + ' in ' + city + ').';
    }
    var s = $('schedule'), n = $('sendNow');
    if (s) s.addEventListener('click', function () { box.innerHTML = '<span><b>Scheduled</b> <span class="soft">for 9:00 AM in ' + city + ', their next working day.</span></span>'; });
    if (n) n.addEventListener('click', function () { box.innerHTML = '<span><b>Sent.</b> <span class="soft">' + name + ' gets it now, without a ping if they’re in Do Not Disturb.</span></span>'; });
  }
  $('tzPick').addEventListener('change', tzRender); tzRender();

  /* ================= action items ================= */
  var seen = 18;
  function renderAssign() {
    var boxes = document.querySelectorAll('#assignees input'), done = 0, waiting = [];
    boxes.forEach(function (b) { if (b.checked) done++; else waiting.push(b.dataset.who); });
    $('aiCount').textContent = done + ' of ' + boxes.length + ' done';
    $('aiBar').style.width = (done / boxes.length * 100) + '%';
    $('aiWait').textContent = waiting.length ? 'Waiting on ' + waiting.join(', ') : 'Everyone is done ✓';
  }
  document.querySelectorAll('#assignees input').forEach(function (b) { b.addEventListener('change', renderAssign); });
  setInterval(function () { if (seen < 24 && document.visibilityState === 'visible') { seen++; $('seenBy').textContent = 'Seen by ' + seen + ' of 24'; } }, 3500);

  /* ================= huddle ================= */
  var hSec = 12 * 60 + 41, hLive = true, spk = 0;
  setInterval(function () {
    if (!hLive) return; hSec++;
    $('hTime').textContent = Math.floor(hSec / 60) + ':' + String(hSec % 60).padStart(2, '0');
    if (hSec % 3 === 0) { spk = (spk + 1) % 2; [0, 1].forEach(function (i) { $('spk' + i).classList.toggle('speaking', i === spk); }); }
  }, 1000);
  function hToggle(id, fn) { $(id).addEventListener('click', function () { var on = $(id).getAttribute('aria-pressed') !== 'true'; $(id).setAttribute('aria-pressed', String(on)); fn(on); }); }
  hToggle('hMic', function (on) { $('hMic').classList.toggle('muted-on', on); $('hMic').setAttribute('aria-label', on ? 'Unmute' : 'Mute'); $('spk2').classList.toggle('speaking', false); });
  hToggle('hCam', function (on) { $('tileMe').classList.toggle('cam', on); $('tileMe').querySelector('small').textContent = on ? 'You · camera on' : 'You'; });
  hToggle('hScr', function (on) {
    var ex = $('tileScreen');
    if (on && !ex) { var d = document.createElement('div'); d.className = 'tilev screen'; d.id = 'tileScreen'; d.innerHTML = '<span>Your screen: onboarding-v3.fig</span><small style="color:var(--p-muted)">Shared by you</small>'; $('hStage').prepend(d); }
    if (!on && ex) ex.remove();
  });
  $('hLeave').addEventListener('click', function () {
    if (!hLive) return; hLive = false;
    $('hStage').innerHTML = '<div class="tilev screen" style="grid-column:1/-1"><span>You left the huddle. Ada and Priya are still talking.</span></div>';
    $('hCount').textContent = '2 in the huddle';
    $('hSummary').innerHTML = '<b>A huddle happened</b> <span class="soft">· 3 participants · ' + Math.round(hSec / 60) + ' min</span>';
  });

  /* ================= admin edit window ================= */
  var hints = { forever: 'Members can edit their messages any time.', '15': 'Members can edit their messages for 15 minutes.', never: 'Messages can’t be edited once sent.' };
  document.querySelectorAll('[data-edit]').forEach(function (b) {
    b.addEventListener('click', function () { document.querySelectorAll('[data-edit]').forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); }); $('editHint').textContent = hints[b.dataset.edit]; });
  });

  /* ================= product tour ================= */
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tour-tabs [role=tab]'));
  function selectTab(t, focus) {
    tabs.forEach(function (o) { var on = o === t; o.setAttribute('aria-selected', String(on)); o.tabIndex = on ? 0 : -1; $(o.getAttribute('aria-controls')).hidden = !on; });
    if (focus) t.focus();
    var k = t.id.replace('tab-', ''); if (k === 'canvas') startCanvas(); if (k === 'search') runSearch();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { selectTab(t); });
    t.addEventListener('keydown', function (e) {
      var d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); selectTab(tabs[(i + d + tabs.length) % tabs.length], true); }
    });
  });

  // canvas: two people typing
  var cvTimer = null;
  function typeInto(el, text, color, name, done) {
    var i = 0; el.innerHTML = '';
    var caret = '<span class="caret" style="background:' + color + '" data-name="' + name + '"></span>';
    (function step() {
      el.innerHTML = text.slice(0, i) + caret; i++;
      if (i <= text.length) cvTimer = setTimeout(step, reduced ? 0 : 45 + Math.random() * 60);
      else { cvTimer = setTimeout(function () { el.innerHTML = text; done && done(); }, 900); }
    })();
  }
  function startCanvas() {
    clearTimeout(cvTimer);
    var l1 = 'Ship the new pricing page and the Slack import guide before the January 15 announcement.';
    var l2 = 'Record a 2-minute demo clip for the launch post';
    typeInto($('cvLine1'), l1, '#0f766e', 'Ada', function () { typeInto($('cvLine2'), l2, '#c2410c', 'Priya'); });
  }
  if ('IntersectionObserver' in window) {
    var cio = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { startCanvas(); cio.disconnect(); } }, { threshold: .4 });
    cio.observe($('panel-canvas'));
  } else startCanvas();

  // lists board
  var cards = [
    { id: 1, t: 'Pricing page copy', who: 'AO', c: '#0f766e', col: 'done', d: 'Jan 8' },
    { id: 2, t: 'Slack import guide', who: 'LB', c: '#4338ca', col: 'doing', d: 'Jan 10' },
    { id: 3, t: 'Launch demo clip', who: 'PN', c: '#c2410c', col: 'todo', d: 'Jan 12' },
    { id: 4, t: 'Email the beta list', who: 'MR', c: '#be185d', col: 'todo', d: 'Jan 14' }
  ];
  var ORDER = ['todo', 'doing', 'done'];
  function renderBoard() {
    ORDER.forEach(function (c) {
      var col = document.querySelector('.col[data-col="' + c + '"]'), mine = cards.filter(function (x) { return x.col === c; });
      col.querySelectorAll('.lcard').forEach(function (n) { n.remove(); });
      col.querySelector('h5 span').textContent = mine.length;
      mine.forEach(function (x) {
        var d = document.createElement('div'); d.className = 'lcard'; d.draggable = true; d.dataset.id = x.id;
        d.innerHTML = '<b>' + x.t + '</b><div class="row2"><span class="av mini" style="background:' + x.c + '">' + x.who + '</span><span>Due ' + x.d + '</span>' +
          (c !== 'done' ? '<button aria-label="Move ' + x.t + ' to the next column">→</button>' : '<span style="color:#1f7a5c;font-weight:900">✓</span>') + '</div>';
        d.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/plain', x.id); });
        var btn = d.querySelector('button'); if (btn) btn.addEventListener('click', function () { x.col = ORDER[ORDER.indexOf(x.col) + 1]; renderBoard(); });
        col.appendChild(d);
      });
    });
  }
  document.querySelectorAll('.col').forEach(function (col) {
    col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('over'); });
    col.addEventListener('dragleave', function () { col.classList.remove('over'); });
    col.addEventListener('drop', function (e) { e.preventDefault(); col.classList.remove('over'); var id = +e.dataTransfer.getData('text/plain'); cards.forEach(function (x) { if (x.id === id) x.col = col.dataset.col; }); renderBoard(); });
  });
  renderBoard();

  // workflows
  var TRIG = {
    join: ['Someone joins #general', 'Trigger'], emoji: ['Someone reacts with :eyes:', 'Trigger'],
    schedule: ['Every Monday at 9:00 AM', 'Workspace time zone'], webhook: ['Zapier sends a webhook', 'Secret URL']
  };
  var STEPS = [['✉', 'Send a DM', 'Welcome {{person}}! Here’s what to read first.'], ['☑', 'Open a form', 'Ask for their team and start date'], ['#', 'Post in #people', '{{person}} joined the {{team}} team 🎉'], ['⏰', 'Wait 3 days, then remind', 'Check in with {{person}}']];
  var trig = 'join';
  function renderWf() {
    var t = TRIG[trig];
    $('wf').innerHTML = '<div class="wf-step trigger"><span class="ic">⚡</span><div><b>' + t[0] + '</b><small>' + t[1] + '</small></div><span class="st"></span></div>' +
      STEPS.map(function (s, i) { return '<div class="wf-line"></div><div class="wf-step" data-s="' + i + '"><span class="ic">' + s[0] + '</span><div><b>' + s[1] + '</b><small>' + s[2] + '</small></div><span class="st">Ready</span></div>'; }).join('');
  }
  document.querySelectorAll('[data-trig]').forEach(function (b) {
    b.addEventListener('click', function () { trig = b.dataset.trig; document.querySelectorAll('[data-trig]').forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); }); renderWf(); $('wfStatus').textContent = 'Runs as you, in a test channel only you can see.'; });
  });
  $('wfRun').addEventListener('click', function () {
    renderWf(); var steps = document.querySelectorAll('#wf .wf-step[data-s]'), i = 0;
    $('wfStatus').textContent = 'Running test…'; $('wfRun').disabled = true;
    (function next() {
      if (i > 0) { steps[i - 1].classList.remove('running'); steps[i - 1].classList.add('ok'); steps[i - 1].querySelector('.st').textContent = i - 1 === 3 ? 'Scheduled' : 'Done ✓'; }
      if (i < steps.length) { steps[i].classList.add('running'); steps[i].querySelector('.st').textContent = 'Running'; i++; setTimeout(next, 700); }
      else { $('wfStatus').textContent = 'Test passed in 2.8 s. Publish when you’re ready.'; $('wfRun').disabled = false; }
    })();
  });
  renderWf();

  // poll
  var POLL = [['Lisbon', 6], ['Mexico City', 4], ['Lake Tahoe', 3], ['Stay home, bigger budget', 2]], myVote = -1;
  function renderPoll() {
    var total = POLL.reduce(function (a, p) { return a + p[1]; }, 0);
    $('poll').innerHTML = POLL.map(function (p, i) {
      var pct = Math.round(p[1] / total * 100);
      return '<button class="popt' + (i === myVote ? ' mine' : '') + '" data-v="' + i + '"><i style="width:' + pct + '%"></i><span>' + p[0] + '</span><b>' + p[1] + ' · ' + pct + '%</b></button>';
    }).join('');
    $('pollNote').textContent = myVote < 0 ? 'Click an option to vote. Click another to change your vote.' : total + ' votes. You voted for ' + POLL[myVote][0] + '. Click another option to change it.';
  }
  $('poll').addEventListener('click', function (e) {
    var b = e.target.closest('[data-v]'); if (!b) return; var v = +b.dataset.v;
    if (myVote >= 0) POLL[myVote][1]--; if (myVote === v) { myVote = -1; } else { POLL[v][1]++; myVote = v; } renderPoll();
  });
  renderPoll();

  // search
  var MSGS = [
    { who: 'Ada Okafor', av: 'AO', c: '#0f766e', ch: '#launch-q1', day: 'Mon', link: false, text: 'Draft of the launch post is in the canvas. Comments welcome.' },
    { who: 'Priya Nair', av: 'PN', c: '#c2410c', ch: '#design', day: 'Tue', link: true, text: 'Launch screenshots: figma link in the thread.' },
    { who: 'Ada Okafor', av: 'AO', c: '#0f766e', ch: '#design', day: 'Wed', link: true, text: 'Updated launch checklist: see the lists tab and this link.' },
    { who: 'Linus Berg', av: 'LB', c: '#4338ca', ch: '#launch-q1', day: 'Thu', link: false, text: 'Release notes for launch day are ready for review.' },
    { who: 'Maya Ruiz', av: 'MR', c: '#be185d', ch: '#support', day: 'Fri', link: false, text: 'Customers keep asking about the launch date.' }
  ];
  function esc(s) { return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function runSearch() {
    var q = $('sq').value, words = [], f = {};
    q.split(/\s+/).forEach(function (w) { var m = w.match(/^(from|in|has|before):(.+)$/i); if (m) f[m[1].toLowerCase()] = m[2].toLowerCase(); else if (w) words.push(w.toLowerCase()); });
    var days = ['mon', 'tue', 'wed', 'thu', 'fri'];
    var res = MSGS.filter(function (m) {
      if (f.from && m.who.toLowerCase().indexOf(f.from.replace('@', '')) !== 0) return false;
      if (f['in'] && m.ch !== (f['in'].charAt(0) === '#' ? f['in'] : '#' + f['in'])) return false;
      if (f.has === 'link' && !m.link) return false;
      if (f.before && days.indexOf(m.day.toLowerCase()) >= days.indexOf(f.before.slice(0, 3))) return false;
      return words.every(function (w) { return m.text.toLowerCase().indexOf(w) !== -1; });
    });
    $('sres').innerHTML = res.length ? res.map(function (m) {
      var t = esc(m.text); words.forEach(function (w) { t = t.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark>$1</mark>'); });
      return '<div class="msg"><div class="av" style="background:' + m.c + '">' + m.av + '</div><div><span class="who">' + m.who + '</span><span class="time">' + m.ch + ' · ' + m.day + '</span><p>' + t + '</p></div></div>';
    }).join('') : '<p class="soft" style="padding:12px 2px">No messages match. Remove a filter to see more.</p>';
  }
  $('sq').addEventListener('input', runSearch);
  document.querySelectorAll('[data-f]').forEach(function (b) {
    b.addEventListener('click', function () {
      var key = b.dataset.f.split(':')[0] + ':', v = $('sq').value.split(/\s+/).filter(function (w) { return w && w.indexOf(key) !== 0; });
      v.push(b.dataset.f); $('sq').value = v.join(' '); runSearch();
    });
  });

  // AI catch-up (streams a canned example)
  $('aiGo').addEventListener('click', function () {
    var html = '<h6>Summary</h6><p>Most of the weekend traffic was about SSO set-up and one billing bug.</p><ul><li>12 customers asked how to verify their domain for SSO. Maya posted the DNS steps and pinned them.</li><li>A double-charge on yearly plans was found Saturday and fixed Sunday by Linus. Affected customers were refunded.</li><li>Response time averaged 14 minutes, down from 22 last week.</li></ul><h6>Action items for you</h6><ul><li>Reply to Northwind about SAML on the Pro plan (Maya asked you).</li><li>Review the refund list before Tuesday.</li></ul>';
    var out = $('aiOut'), plain = html.replace(/<[^>]+>/g, ''), i = 0;
    $('aiGo').disabled = true; out.textContent = '';
    (function step() {
      i += 6; out.textContent = plain.slice(0, i);
      if (i < plain.length && !reduced) setTimeout(step, 16); else { out.innerHTML = html; $('aiGo').disabled = false; $('aiGo').textContent = 'Summarize again'; }
    })();
  });

  /* ================= app directory ================= */
  var APPS = [
    { n: 'Standup Buddy', by: 'Lumen Labs', cat: 'Productivity', col: '#4f46e5', d: 'Async standups that post a tidy summary to your channel each morning.', price: '$1 / member', paid: true, r: 4.8, inst: '2.1k', scopes: ['chat:write', 'channels:read', 'users:read'] },
    { n: 'Deploy Watch', by: 'Shipyard Tools', cat: 'Developer tools', col: '#0f766e', d: 'Posts builds, deploys and rollbacks to a channel, with buttons to retry.', price: 'Free', paid: false, r: 4.7, inst: '5.4k', scopes: ['chat:write', 'channels:read'] },
    { n: 'Kudos', by: 'Warm Office', cat: 'HR and culture', col: '#be185d', d: 'Thank teammates with /kudos and see a monthly leaderboard.', price: '$29 / workspace', paid: true, r: 4.9, inst: '1.3k', scopes: ['chat:write', 'users:read', 'reactions:read'] },
    { n: 'On-call Relay', by: 'Nightshift', cat: 'Developer tools', col: '#c2410c', d: 'Routes alerts to whoever is on call and opens a huddle for incidents.', price: '$2 / member', paid: true, r: 4.6, inst: '890', scopes: ['chat:write', 'channels:write', 'users:read', 'im:write'] },
    { n: 'Ticket Desk', by: 'Helpful Co.', cat: 'Support', col: '#1d7fc4', d: 'Turn a message into a support ticket with one click and track it in a list.', price: '$1.50 / member', paid: true, r: 4.5, inst: '1.7k', scopes: ['chat:write', 'channels:history', 'users:read.email'] },
    { n: 'Lunch Roulette', by: 'Indie developer', cat: 'HR and culture', col: '#2e8b6e', d: 'Pairs people across teams for a lunch or coffee every week.', price: 'Free', paid: false, r: 4.8, inst: '3.2k', scopes: ['chat:write', 'users:read', 'im:write'] },
    { n: 'Expense Snap', by: 'Ledgerly', cat: 'Finance', col: '#6d28d9', d: 'Snap a receipt in a DM and it files the expense for approval.', price: '$3 / member', paid: true, r: 4.4, inst: '640', scopes: ['files:read', 'chat:write', 'users:read.email'] },
    { n: 'Focus Time', by: 'Calmware', cat: 'Productivity', col: '#3b4cc0', d: 'Blocks focus hours, sets your status and holds non-urgent pings.', price: 'Free', paid: false, r: 4.7, inst: '4.0k', scopes: ['users:read', 'reminders:write'] },
    { n: 'Retro Board', by: 'Sprintly', cat: 'Productivity', col: '#a16207', d: 'Run sprint retros with anonymous cards that land in a canvas.', price: '$19 / workspace', paid: true, r: 4.6, inst: '1.1k', scopes: ['chat:write', 'channels:read'] }
  ];
  var SCOPE_TXT = { 'chat:write': 'Send messages as itself', 'channels:read': 'See public channel names', 'channels:history': 'Read messages in channels it’s added to', 'channels:write': 'Create channels', 'users:read': 'See people’s names and profiles', 'users:read.email': 'See people’s email addresses', 'reactions:read': 'See emoji reactions', 'im:write': 'Start direct messages', 'files:read': 'Read files shared with it', 'reminders:write': 'Create reminders' };
  var cat = 'All';
  function appCard(a, tag) {
    return '<' + tag + ' class="card appc" data-app="' + esc(a.n) + '"><span class="appic" style="background:' + a.col + '">' + esc(a.n.charAt(0)) + '</span><div style="min-width:0"><h3>' + esc(a.n) + ' <span class="badge2' + (a.paid ? ' paid' : '') + '">' + esc(a.price) + '</span></h3>' +
      '<p>' + esc(a.d) + '</p><div class="meta2"><span>by ' + esc(a.by) + '</span><span>★ ' + a.r + '</span><span>' + a.inst + ' workspaces</span></div></div></' + tag + '>';
  }
  function renderApps() {
    var q = ($('appSearch').value || '').toLowerCase();
    var res = APPS.filter(function (a) { return (cat === 'All' || a.cat === cat) && (!q || (a.n + a.d + a.cat + a.by).toLowerCase().indexOf(q) !== -1); });
    $('appsGrid').innerHTML = res.map(function (a) { return appCard(a, 'button'); }).join('');
    $('appsEmpty').hidden = res.length > 0;
  }
  $('cats').innerHTML = ['All', 'Productivity', 'Developer tools', 'HR and culture', 'Support', 'Finance'].map(function (c) { return '<button aria-pressed="' + (c === 'All') + '" data-cat="' + c + '">' + c + '</button>'; }).join('');
  $('cats').addEventListener('click', function (e) { var b = e.target.closest('[data-cat]'); if (!b) return; cat = b.dataset.cat; $('cats').querySelectorAll('button').forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); }); renderApps(); });
  $('appSearch').addEventListener('input', renderApps);
  renderApps();
  if ($('appsTeaser')) $('appsTeaser').innerHTML = [APPS[0], APPS[1], APPS[2]].map(function (a) { return appCard(a, 'button'); }).join('');

  var lastFocus = null;
  function openApp(name) {
    var a = APPS.filter(function (x) { return x.n === name; })[0]; if (!a) return;
    lastFocus = document.activeElement;
    $('modalRoot').innerHTML = '<div class="modal-back" id="mBack"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">' +
      '<div class="mh"><span class="appic" style="background:' + a.col + ';width:56px;height:56px">' + esc(a.n.charAt(0)) + '</span><div><h3 id="mTitle" style="font-size:var(--step-2)">' + esc(a.n) + '</h3><span class="small">by ' + esc(a.by) + ' · ' + esc(a.cat) + '</span></div><button class="x" id="mClose" aria-label="Close">×</button></div>' +
      '<div class="mb"><p>' + esc(a.d) + '</p><div style="display:flex;gap:8px;flex-wrap:wrap"><span class="badge2' + (a.paid ? ' paid' : '') + '">' + esc(a.price) + '</span><span class="small">★ ' + a.r + ' · ' + a.inst + ' workspaces</span></div>' +
      '<b>If you add it, ' + esc(a.n) + ' can:</b><ul class="scopes">' + a.scopes.map(function (s) { return '<li><span>' + (SCOPE_TXT[s] || s) + '</span><code>' + s + '</code></li>'; }).join('') + '</ul>' +
      (a.paid ? '<p class="small">Billed monthly on your Broken invoice through Stripe. Cancel any time from Admin → Apps. 14-day free trial.</p>' : '') +
      '<div class="field"><label for="mWs">Add to workspace</label><select id="mWs"><option>Northwind</option><option>Book club</option></select></div>' +
      '<button class="btn btn-primary btn-block" id="mAdd">' + (a.paid ? 'Start free trial' : 'Add to workspace') + '</button><p class="small" id="mNote">Admins may need to approve new apps first.</p></div></div></div>';
    $('mClose').focus();
    $('mClose').addEventListener('click', closeApp);
    $('mBack').addEventListener('click', function (e) { if (e.target.id === 'mBack') closeApp(); });
    $('mAdd').addEventListener('click', function () {
      $('mAdd').disabled = true;
      if (LIVE) { $('mAdd').textContent = 'Coming soon'; $('mNote').textContent = 'The App Directory opens soon. Until then, admins add apps from Admin \u2192 Apps in their workspace.'; return; }
      $('mAdd').textContent = 'Added to ' + $('mWs').value + ' \u2713'; $('mNote').textContent = 'Website preview: nothing was installed.';
    });
  }
  function closeApp() { $('modalRoot').innerHTML = ''; if (lastFocus) lastFocus.focus(); }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('modalRoot').innerHTML) closeApp(); });
  document.addEventListener('click', function (e) { var c = e.target.closest('button[data-app]'); if (c) openApp(c.dataset.app); });

  /* ================= developer portal ================= */
  var model = 'member';
  function renderBuilder() {
    var name = $('ab-name').value.trim() || 'Your app', desc = $('ab-desc').value.trim() || 'What your app does, in one line.', p = parseFloat($('ab-price').value) || 0;
    var price = model === 'free' ? 'Free' : model === 'member' ? '$' + p.toFixed(2).replace(/\.00$/, '') + ' / member' : '$' + p.toFixed(2).replace(/\.00$/, '') + ' / workspace';
    $('abPreview').innerHTML = '<span class="appic" style="background:var(--p-accent)">' + esc(name.charAt(0).toUpperCase()) + '</span><div style="min-width:0"><h3>' + esc(name) + ' <span class="badge2' + (model === 'free' ? '' : ' paid') + '">' + price + '</span></h3><p>' + esc(desc) + '</p><div class="meta2"><span>by you</span><span>' + esc($('ab-cat').value) + '</span><span>New</span></div></div>';
    $('abConsentTitle').textContent = name + ' wants to:';
    var sc = Array.prototype.slice.call(document.querySelectorAll('#abScopes input:checked')).map(function (i) { return i.value; });
    $('abConsent').innerHTML = sc.length ? sc.map(function (s) { return '<li><span>' + SCOPE_TXT[s] + '</span><code>' + s + '</code></li>'; }).join('') : '<li><span class="muted">Nothing yet. Pick at least one scope.</span></li>';
    $('ab-price-wrap').hidden = model === 'free';
    $('ab-price-hint').textContent = model === 'member' ? 'You get $' + (p * .85).toFixed(2) + ' per member each month.' : 'You get $' + (p * .85).toFixed(2) + ' per workspace each month.';
  }
  ['ab-name', 'ab-desc', 'ab-cat', 'ab-price'].forEach(function (id) { $(id).addEventListener('input', renderBuilder); });
  $('abScopes').addEventListener('change', renderBuilder);
  document.querySelectorAll('[data-model]').forEach(function (b) {
    b.addEventListener('click', function () { model = b.dataset.model; document.querySelectorAll('[data-model]').forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); }); renderBuilder(); });
  });
  $('builder').addEventListener('submit', function (e) {
    e.preventDefault();
    var rv = $('abReview'), checks = ['Listing complete', 'Scopes match what the app does', 'Security scan passed', model === 'free' ? 'Free app: no payout account needed' : 'Stripe payout account connected'];
    rv.hidden = false; rv.innerHTML = '<b style="color:var(--text)">Review checklist</b>' + checks.map(function (c) { return '<div><i></i>' + c + '</div>'; }).join('');
    var rows = rv.querySelectorAll('div'), i = 0;
    (function tick() { if (i < rows.length) { rows[i].classList.add('ok'); rows[i].querySelector('i').textContent = '✓'; i++; setTimeout(tick, 500); } else { rv.insertAdjacentHTML('beforeend', '<p class="small" style="margin-top:6px">' + (LIVE ? 'Paid listings open soon. Build and test your app today from the Apps page in your workspace.' : 'Ready to submit. Website preview: nothing was sent.') + '</p>'); } })();
  });
  renderBuilder();

  function renderEarn() {
    var ws = +$('eWs').value, mem = +$('eMem').value, pr = +$('ePrice').value, sales = ws * mem * pr;
    $('eWsOut').textContent = ws.toLocaleString(); $('eMemOut').textContent = mem; $('ePriceOut').textContent = '$' + pr.toFixed(2);
    $('eOut').textContent = '$' + Math.round(sales * .85).toLocaleString();
    $('eSplit').textContent = '$' + Math.round(sales).toLocaleString() + ' in sales · you keep 85% · Broken keeps 15%';
  }
  ['eWs', 'eMem', 'ePrice'].forEach(function (id) { $(id).addEventListener('input', renderEarn); }); renderEarn();

  (function payChart() {
    var data = [['Jun', 640], ['Jul', 910], ['Aug', 1180], ['Sep', 1520], ['Oct', 1890], ['Nov', 2312]];
    var y = function (v) { return 170 - v / 2500 * 150; }, bw = 56, gap = (550 - bw * data.length) / data.length;
    $('payBars').innerHTML = data.map(function (d, i) { var x = 40 + gap / 2 + i * (bw + gap); return '<rect x="' + x + '" y="' + y(d[1]) + '" width="' + bw + '" height="' + (170 - y(d[1])) + '" rx="4" opacity="' + (i === data.length - 1 ? 1 : .55) + '"><title>' + d[0] + ': $' + d[1].toLocaleString() + '</title></rect>'; }).join('');
    $('payLabels').innerHTML = data.map(function (d, i) { var x = 40 + gap / 2 + i * (bw + gap) + bw / 2; return '<text x="' + x + '" y="188">' + d[0] + '</text>' + (i === data.length - 1 ? '<text x="' + x + '" y="' + (y(d[1]) - 6) + '" fill="currentColor" font-weight="700">$2,312</text>' : ''); }).join('');
  })();

  return { armReveal: armReveal };
}
