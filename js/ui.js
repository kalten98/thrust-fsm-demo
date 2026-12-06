/* =====================================================================
   FSM ui.js — shared screen parts for all three views (tracker step 2.5)
   · FSM.ui.boot()        load data, start the rules timers, add the demo bar
   · formatting           time, date, "in 4 min" / "12 min ago"
   · badge(), timer()     status badges and live countdown pills (ticked every second)
   · toast(), dialog()    messages and confirm dialogs (bottom sheet on phones)
   · demo bar             demo clock, "Jump to the next deadline", Reset demo data,
                          "new sample data" notice — hidden by default, ⏱ button to show
                          (J T 261004). Shown/hidden is remembered per browser only.
   Styles: css/tokens.css + the small block injected below.
   ===================================================================== */
window.FSM = window.FSM || {};
(function () {
  var MIN = 60000, PREF = 'fsm.ui.demoBarOpen';
  var BASE = (document.currentScript && document.currentScript.src || '').replace(/js\/ui\.js.*$/, '');   // prototype root, for links from any page
  var CSS = [
    '.demo-toggle{position:fixed;left:10px;bottom:76px;z-index:90;border:0;border-radius:999px;background:#0f172a;color:#fde68a;font:800 12px var(--font);padding:7px 11px;box-shadow:var(--shadow-2);cursor:pointer;opacity:.75}',
    '.demo-toggle:hover{opacity:1}.demo-toggle .dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--fault);margin-left:5px;vertical-align:middle}',
    '.demo-bar{position:sticky;top:0;z-index:80;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 14px;background:#0b1220;color:#cbd5e1;font-size:12px}',
    '.demo-bar[hidden]{display:none}.demo-bar b{color:#fff}.demo-bar .clk{font:700 12px var(--mono);color:#fde68a}',
    '.demo-bar .nx{color:#94a3b8}.demo-bar .nx b{color:#e2e8f0}.demo-bar .sp{flex:1}',
    '.demo-bar button{border:0;border-radius:8px;padding:6px 10px;font:700 12px var(--font);cursor:pointer;background:#1e293b;color:#e2e8f0}',
    '.demo-bar button.go{background:var(--acc);color:#fff}.demo-bar button:disabled{opacity:.4;cursor:not-allowed}',
    '.demo-bar .new{background:var(--amber-bg);color:var(--amber-ink);border-radius:8px;padding:4px 8px;font-weight:700}',
    '.ui-ov{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:100;padding:16px}',
    '.ui-dlg{width:480px;max-width:100%;max-height:85vh;overflow:auto;background:var(--surface);border-radius:var(--r-xl);padding:20px;box-shadow:var(--shadow-2)}',
    '.ui-dlg h2{margin:0 0 4px;font-size:var(--fs-lg)}.ui-dlg .sub{font-size:12.5px;color:var(--muted);margin-bottom:10px}',
    '.ui-dlg .btns{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}.ui-dlg .msg{color:var(--red-ink);font-size:var(--fs-sm);margin-top:8px}',
    '.rsopt{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line-2);border-radius:12px;padding:10px 12px;margin-bottom:8px;cursor:pointer;font-size:13px}.rsopt small{color:var(--muted)}',
    '@media (max-width:600px){.ui-ov{align-items:flex-end;padding:0}.ui-dlg{border-radius:22px 22px 0 0}.ui-dlg .btns{flex-direction:column-reverse}.ui-dlg .btns .btn{width:100%}}'
  ].join('');

  /* ---------- formatting (demo-clock times) ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function time(ms) { return new Date(ms).toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', hour12: false }); }
  function dateTime(ms) { return new Date(ms).toLocaleString('en-SG', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }); }
  function date(ms) { return new Date(ms).toLocaleDateString('en-SG', { day: '2-digit', month: 'short', year: 'numeric' }); }
  function span(ms) { var a = Math.abs(ms) / MIN; return a < 1 ? Math.round(a * 60) + ' s' : a < 60 ? Math.round(a) + ' min' : a < 1440 ? (a / 60).toFixed(a < 600 ? 1 : 0) + ' h' : (a / 1440).toFixed(1) + ' d'; }
  function rel(ms) { var d = ms - FSM.clock.now(); return Math.abs(d) < 30000 ? 'now' : d > 0 ? 'in ' + span(d) : span(d) + ' ago'; }

  /* ---------- badges + live timers ---------- */
  var LABEL = { SCHEDULED: 'Scheduled', REPORTED: 'Reported', PENDING_APPROVAL: 'Pending approval', ASSIGNED: 'Assigned', ESCALATED: 'Escalated', ACKNOWLEDGED: 'Acknowledged', EN_ROUTE: 'En route', ON_SITE: 'On site', IN_PROGRESS: 'In progress', AWAITING_PARTS: 'Awaiting parts', COMPLETED: 'Completed', CLOSED: 'Closed', DECLINED: 'Declined', CANCELLED: 'Cancelled', DUPLICATE: 'Duplicate' };
  function badge(status, label) { return '<span class="status" data-status="' + esc(status) + '">' + esc(label || LABEL[status] || status) + '</span>'; }
  /** Countdown pill; refreshed every second. due/total in ms. */
  function timer(due, total) { return '<span class="timer" data-due="' + due + '" data-total="' + total + '">--:--</span>'; }
  function tickTimers() {
    var now = FSM.clock.now(), warn = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--timer-warn-at')) || 0.25;
    document.querySelectorAll('.timer[data-due]').forEach(function (el) {
      var rem = +el.dataset.due - now, a = Math.abs(rem) / 1000, h = Math.floor(a / 3600), m = Math.floor(a % 3600 / 60), s = Math.floor(a % 60);
      el.textContent = (rem < 0 ? '+' : '') + (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(s).padStart(2, '0');
      el.dataset.state = rem < 0 ? 'breach' : rem <= +el.dataset.total * warn ? 'warn' : 'ok';
    });
    syncBadge();
    var c = document.getElementById('demoClock'); if (c) c.textContent = '🕘 ' + new Date(now).toLocaleString('en-SG', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  /* ---------- demo sync status (step 3.7): a red bar if this device loses the laptop ---------- */
  function syncBadge() {
    var si = FSM.store.syncInfo && FSM.store.syncInfo(); if (!si || !si.on) return;
    var el = document.getElementById('syncBar');
    if (!el) { el = document.createElement('div'); el.id = 'syncBar'; el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:200;background:#b91c1c;color:#fff;font:700 13px var(--font);text-align:center;padding:8px 12px'; document.body.appendChild(el); }
    el.hidden = si.connected;
    el.textContent = '⚠ Not connected to the laptop — check the hotspot / Wi-Fi. Changes will send when it is back.';
    var w = document.getElementById('demoWho'); if (w && !document.getElementById('syncTag')) w.insertAdjacentHTML('afterbegin', '<span id="syncTag"></span>');
    var t = document.getElementById('syncTag'); if (t) t.innerHTML = (si.connected ? '🔗 <b>Shared</b>' : '⚠ <b>Offline</b>') + (si.laptop ? ' (laptop)' : '') + ' · ';
  }

  /* ---------- toast + dialog ---------- */
  function toast(msg, ms) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, ms || 2200);
  }
  /** dialog({ title, sub, body (html), confirm, danger, onConfirm(rootEl) → return false or throw to keep open }) */
  function dialog(o) {
    var ov = document.createElement('div'); ov.className = 'ui-ov';
    ov.innerHTML = '<div class="ui-dlg" role="dialog" aria-modal="true"><h2>' + esc(o.title) + '</h2>' + (o.sub ? '<div class="sub">' + o.sub + '</div>' : '') + (o.body || '') +
      '<div class="msg" hidden></div><div class="btns"><button class="btn secondary" data-x>' + esc(o.cancel || 'Cancel') + '</button>' + (o.confirm ? '<button class="btn ' + (o.danger ? 'danger' : '') + '" data-ok>' + esc(o.confirm) + '</button>' : '') + '</div></div>';
    function close() { ov.remove(); if (o.onClose) o.onClose(); }
    ov.addEventListener('click', function (e) {
      if (e.target === ov || e.target.closest('[data-x]')) close();
      else if (e.target.closest('[data-ok]')) {
        try { if (o.onConfirm && o.onConfirm(ov) === false) return; close(); }
        catch (er) { var m = ov.querySelector('.msg'); m.hidden = false; m.textContent = o.keepRuleIds ? er.message : er.message.replace(/\s*\(BR-[\d.]+\)\s*$/, ''); }
      }
    });
    document.body.appendChild(ov);
    var f = ov.querySelector('input,textarea,select'); if (f) f.focus();
    return { el: ov, close: close };
  }

  /* ---------- demo bar (J T: hidden by default, button to show; only "jump to the next deadline") ---------- */
  var seedChanged = false;
  /* 3.3 (J T 261016): phones keep their own setting and start closed, so the bar never covers a small screen by default */
  function prefKey() { try { return window.matchMedia('(max-width: 699px)').matches ? PREF + '.phone' : PREF; } catch (e) { return PREF; } }
  function prefOpen() { try { return localStorage.getItem(prefKey()) === '1'; } catch (e) { return false; } }
  function setPref(v) { try { localStorage.setItem(prefKey(), v ? '1' : '0'); } catch (e) { /* private mode: still works this session */ } }
  function mountDemoBar() {
    if (document.getElementById('demoBar')) return;
    var bar = document.createElement('div'); bar.className = 'demo-bar'; bar.id = 'demoBar'; bar.hidden = !prefOpen();
    bar.innerHTML = '<b>Demo</b><span class="clk" id="demoClock"></span><span class="nx" id="demoNext"></span>' +
      '<button class="go" id="demoJump">⏭ Jump to next deadline</button><span id="demoNew"></span><span class="sp"></span><span id="demoWho"></span>' +
      '<button id="demoAccounts">👤 Demo accounts</button><button id="demoMail">📧 Email outbox</button>' + (FSM.store.critique() ? '' : '<button id="demoLinks">🔗 Reference &amp; tests</button>') +
      (FSM.store.critique() ? '' : '<button id="demoReset">↺ Reset demo data</button>') + '<button id="demoHide" title="Hide the demo bar">✕</button>';
    document.body.insertBefore(bar, document.body.firstChild);
    var tg = document.createElement('button'); tg.className = 'demo-toggle'; tg.id = 'demoToggle'; tg.title = 'Show demo controls'; tg.hidden = !bar.hidden;
    tg.innerHTML = '⏱ Demo'; document.body.appendChild(tg);
    tg.onclick = function () { bar.hidden = false; tg.hidden = true; setPref(true); refreshDemoBar(); };
    document.getElementById('demoHide').onclick = function () { bar.hidden = true; tg.hidden = false; setPref(false); };
    document.getElementById('demoJump').onclick = function () {
      var d = FSM.rules.nextDeadline(viewerScope()); if (!d) { toast('No deadlines coming up'); return; }
      FSM.clock.advance((d.at - FSM.clock.now()) / MIN + 1 / 60);    // land 1 s after the deadline so it fires
      FSM.rules.tick(); refreshDemoBar(); tickTimers();
      toast('Jumped to ' + time(d.at) + ' — ' + d.text);
    };
    document.getElementById('demoAccounts').onclick = function () {          // step 2.6 (J T): one-click fill of the sign-in form
      var acc = FSM.auth.demoAccounts(), groups = [], pw = FSM.store.demoPassword();
      acc.forEach(function (a) { if (groups.indexOf(a.group) < 0) groups.push(a.group); });
      var d = dialog({ title: 'Demo accounts', sub: 'Click one to fill the sign-in form (sample accounts share the demo password). Sign-in is per browser tab — use another tab for a second role.',
        body: groups.map(function (g) { return '<div style="font-size:11px;font-weight:800;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin:10px 0 4px">' + esc(g) + '</div>' +
          acc.filter(function (a) { return a.group === g; }).map(function (a) { return '<button class="btn secondary block" style="justify-content:flex-start;margin-bottom:6px;min-height:36px;font-weight:700" data-email="' + esc(a.email) + '"' + (a.custom ? ' data-custom="1"' : '') + '>' + esc(a.label) + '</button>'; }).join(''); }).join('') });
      d.el.querySelectorAll('[data-email]').forEach(function (b) { b.onclick = function () {
        d.close(); var p = b.dataset.custom ? '' : pw;
        if (window.fillSignIn) window.fillSignIn(b.dataset.email, p);
        else { FSM.auth.signOut(); location.href = BASE + 'index.html#as=' + encodeURIComponent(b.dataset.email); }
      }; });
    };
    document.getElementById('demoMail').onclick = function () {               // step 2.7 (J T): simulated emails, demo controls only
      var sc = FSM.auth && FSM.auth.current(), all = FSM.notify.emails().filter(function (m) {   // step 2.30: only the viewer's own emails
        if (!sc) return true;
        if (sc.kind === 'staff') return sc.company && m.company === sc.company;
        return m.to.id === sc.userId;
      });
      var d = dialog({ title: '📧 Email outbox (simulated)', sub: 'Every email the system would send, newest first. Nothing is actually sent. Customers get key moments only; staff get every notification.', cancel: 'Close',
        body: '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px"><select class="inp" id="mxCo" style="width:auto;min-height:34px;margin:0"' + (sc && sc.kind === 'staff' ? ' hidden' : '') + '><option value="">Both companies</option><option value="THR">Thrust</option><option value="BTK">BTK</option></select>' +
          '<select class="inp" id="mxWho" style="width:auto;min-height:34px;margin:0"><option value="">Everyone</option><option value="c">Customers</option><option value="s">Staff</option></select>' +
          '<input class="inp" id="mxQ" placeholder="Search name, job, subject" style="flex:1;min-width:140px;min-height:34px;margin:0"></div><div id="mxN" style="font-size:11.5px;color:var(--muted);margin-bottom:6px"></div><div id="mxList"></div>' });
      d.el.querySelector('.ui-dlg').style.width = '640px';
      function draw() {
        var co = d.el.querySelector('#mxCo').value, wh = d.el.querySelector('#mxWho').value, q = d.el.querySelector('#mxQ').value.toLowerCase();
        var rows = all.filter(function (m) { return (!co || m.company === co) && (!wh || (wh === 'c') === !!m.to.customer) && (!q || (m.to.name + ' ' + m.subject + ' ' + (m.woId || '')).toLowerCase().indexOf(q) > -1); });
        d.el.querySelector('#mxN').textContent = rows.length + ' of ' + all.length + ' emails';
        d.el.querySelector('#mxList').innerHTML = rows.slice(0, 200).map(function (m, i) {
          return '<details style="border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin-bottom:6px"><summary style="cursor:pointer;font-size:12.5px"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + m.from.colour + ';margin-right:6px"></span><b>' + esc(m.subject) + '</b><br><span style="color:var(--muted);font-size:11.5px">' + dateTime(m.at) + ' · To ' + esc(m.to.name) + (m.to.customer ? ' (customer)' : '') + ' · From ' + esc(m.from.name) + '</span></summary>' +
            '<div style="font-size:11.5px;color:var(--muted);margin:8px 0 4px">From: ' + esc(m.from.name) + ' &lt;' + esc(m.from.email) + '&gt;<br>To: ' + esc(m.to.name) + ' &lt;' + esc(m.to.email) + '&gt;</div><pre style="white-space:pre-wrap;font:12.5px var(--font);margin:0;background:var(--surface-2);border-radius:8px;padding:10px">' + esc(m.body) + '</pre></details>';
        }).join('') || '<div style="color:var(--muted);font-size:12.5px;padding:10px 0">' + (all.length ? 'No emails match these filters.' : 'No emails yet — they appear as jobs move (try ⏭ Jump to next deadline).') + '</div>';
      }
      ['#mxCo', '#mxWho'].forEach(function (s) { d.el.querySelector(s).onchange = draw; }); d.el.querySelector('#mxQ').oninput = draw; draw();
    };
    if (document.getElementById('demoLinks')) document.getElementById('demoLinks').onclick = function () {   // 3.27: hidden in the critique version (tests aren't published)
      var L = [['_reference/mock-backoffice.html', '🖥️ Back-office mock-up (1.4)'], ['_reference/mock-technician.html', '🧰 Technician mock-up (1.5)'], ['_reference/data-viewer.html', '🗂 Sample data viewer (1.3)'], ['_reference/tokens-preview.html', '🎨 Design tokens (1.1)'],
        ['tests/store.test.html', '🧪 Data store tests (2.2)'], ['tests/rules.test.html', '🧪 Business rules tests (2.4)'], ['tests/ui.test.html', '🧪 Demo bar tests (2.5)'], ['tests/auth.test.html', '🧪 Sign-in tests (2.6)'], ['tests/notify.test.html', '🧪 Notification tests (2.7)'],
        ['tests/pm.test.html', '🧪 Maintenance tests (2.32)'], ['tests/customer.test.html', '🧪 Customer app tests (2.9–2.16)'], ['tests/backoffice.test.html', '🧪 Back office tests (2.17–2.35)'], ['tests/technician.test.html', '🧪 Technician app tests (2.26–2.28)'], ['tests/separation.test.html', '🧪 Company separation tests (2.30)'], ['tests/e2e.html', '▶️ End-to-end run — 13 scenarios, three views side by side (2.29, 3.1)']];
      dialog({ title: 'Reference & tests', sub: 'Phase 1 design reference and the automated test pages (each test page uses its own storage area).', cancel: 'Close',
        body: L.map(function (l) { return '<a class="btn secondary block" style="justify-content:flex-start;margin-bottom:6px;min-height:36px" href="' + BASE + l[0] + '" target="_blank" rel="noopener">' + l[1] + '</a>'; }).join('') });
    };
    if (document.getElementById('demoReset')) document.getElementById('demoReset').onclick = function () {   // 3.30 (J T 261206): not in the test version
      dialog({ title: 'Reset demo data?', sub: 'All changes made in the prototype are discarded and the demo clock restarts at Thu 01 Oct 2026, 10:00. Every open window (and every phone on demo sync) updates.',
        body: '<label class="rsopt"><input type="radio" name="rsMode" value="clean" checked> <span><b>Clean start — no faults</b><br><small>For a live demo: customers, equipment, contracts, teams and planned maintenance visits are kept; you create the faults live (J T 261123).</small></span></label>' +
          '<label class="rsopt"><input type="radio" name="rsMode" value="full"> <span><b>Full sample data</b><br><small>Everything, including the example faults, reports and history.</small></span></label>',
        confirm: 'Reset', danger: true, onConfirm: function (el) { var clean = el.querySelector('input[name=rsMode]:checked').value === 'clean';
          FSM.store.reset({ clean: clean }).then(function () { seedChanged = false; FSM.rules.tick(); refreshDemoBar(); toast(clean ? 'Clean start — no faults; ready to demo' : 'Demo data reset — full sample data'); }); } });
    };
    refreshDemoBar();
  }
  /** Step 2.30 (company separation): the demo bar only shows what the signed-in person may see.
      Staff → their company's jobs; customer → their own jobs; staff before choosing a company → nothing; signed out (sign-in page) → everything. */
  function viewerScope() {
    var s = FSM.auth && FSM.auth.current(); if (!s) return null;
    if (s.kind === 'staff') return s.company ? function (w) { return w.companyId === s.company; } : function () { return false; };
    var mine = FSM.store.listForCustomer('workOrders', s.userId).map(function (w) { return w.id; });
    return function (w) { return mine.indexOf(w.id) > -1; };
  }
  function refreshDemoBar() {
    var nx = document.getElementById('demoNext'); if (!nx) return;
    var d = FSM.rules.nextDeadline(viewerScope());
    nx.innerHTML = d ? 'Next: <b>' + esc(d.text) + '</b> · ' + time(d.at) + ' (' + rel(d.at) + ')' : 'No deadlines coming up';
    document.getElementById('demoJump').disabled = !d;
    var who = FSM.auth && FSM.auth.current(); document.getElementById('demoWho').innerHTML = who ? 'Signed in: <b>' + esc(who.name) + '</b>' + (who.company ? ' · ' + who.company : '') : 'Not signed in';
    document.getElementById('demoNew').innerHTML = seedChanged ? '<span class="new">New sample data available — reset to load it</span>' : '';
    var tg = document.getElementById('demoToggle'); if (tg) tg.innerHTML = '⏱ Demo' + (seedChanged ? '<span class="dot" title="New sample data available"></span>' : '');
  }

  /* ---------- boot ---------- */
  var booted = null;
  /** Every view calls FSM.ui.boot() first: loads the data, starts the rules timers, adds the demo bar. */
  function boot() {
    if (booted) return booted;
    var ns = new URLSearchParams(location.search).get('ns');                 // test pages open views with ?ns=fsm.<x>test. — never the demo data
    if (ns && /^fsm\.[a-z]*test\.$/.test(ns)) FSM.store.useNamespace(ns);
    if (ns && /^fsm\.[a-z]*test\.$/.test(ns) && new URLSearchParams(location.search).get('seed') === 'two') FSM.store.useSeed('tests/fixtures/seed-two-company.json');   // step 3.14: two-company test data
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    booted = FSM.store.load().then(function (r) {
      seedChanged = r.seedChanged && !FSM.store.critique();   // 3.30: testers can't reset, so don't offer it
      FSM.rules.start(5000);
      mountDemoBar();
      setInterval(function () { tickTimers(); }, 1000);
      setInterval(refreshDemoBar, 15000);
      FSM.store.onChange(function () { refreshDemoBar(); });
      tickTimers();
      startTesting();                                                          // 3.30: feedback button, action log, update check (test version only)
      return r;
    }).catch(function (e) {
      document.body.insertAdjacentHTML('afterbegin', '<div class="card" style="margin:16px;background:var(--red-bg);color:var(--red-ink)"><b>Could not start the prototype.</b> ' + esc(e.message) + '</div>');
      throw e;
    });
    return booted;
  }

  /* ---- 3.29 (J T 261206): version label + Phone / Tablet / Computer view (chosen on the sign-in page) ---- */
  /** The version tag every page loads its scripts with (?v=…). */
  function version() { var s = document.querySelector('script[src*="?v="]'), m = s && s.getAttribute('src').match(/\?v=([\w-]+)/); return m ? m[1] : 'dev'; }
  /** Current view: { d: 'phone' | 'tablet' | 'computer', o: 'landscape' | 'portrait', framed }. Phone / Tablet = the app runs inside device.html's frame. */
  function view() {
    try { var t = window.parent; if (t !== window && /device\.html$/.test(t.location.pathname)) { var q = new URLSearchParams(t.location.search); return { d: q.get('d') === 'tablet' ? 'tablet' : 'phone', o: q.get('o') === 'portrait' ? 'portrait' : 'landscape', framed: true }; } } catch (e) {}
    return { d: 'computer', o: 'landscape', framed: false };
  }
  /** The switch only shows where there is room to show a phone or tablet frame (a computer or big tablet), never on a phone. */
  function canSwitch() { try { return (view().framed ? window.parent : window.top).innerWidth >= 1000; } catch (e) { return false; } }
  function setView(d, o) { (view().framed ? window.parent : window).location.href = d === 'computer' ? 'index.html' : 'device.html?d=' + d + (d === 'tablet' ? '&o=' + (o || 'landscape') : ''); }
  /** HTML for the "View as" switch + version line (sign-in page). Wire with bindView(el). */
  function viewSwitch() {
    var v = view(), b = function (d, label) { return '<button type="button" data-view="' + d + '" aria-pressed="' + (v.d === d) + '">' + label + '</button>'; };
    var h = '';
    if (canSwitch()) {
      h += '<div class="viewas"><div class="viewas-l">View as</div><div class="seg" role="group" aria-label="View as">' + b('phone', '📱 Phone') + b('tablet', '▭ Tablet') + b('computer', '💻 Computer') + '</div>';
      if (v.d === 'tablet') h += '<div class="seg viewas-o" role="group" aria-label="Tablet orientation">' + ['landscape', 'portrait'].map(function (o) { return '<button type="button" data-orient="' + o + '" aria-pressed="' + (v.o === o) + '">' + (o === 'landscape' ? '▭ Landscape' : '▯ Portrait') + '</button>'; }).join('') + '</div>';
      h += '</div>';
    }
    return h + '<div class="ver">Version ' + esc(version()) + '</div>';
  }
  function bindView(el) {
    el.querySelectorAll('[data-view]').forEach(function (x) { x.onclick = function () { if (x.getAttribute('aria-pressed') !== 'true') setView(x.dataset.view, view().o); }; });
    el.querySelectorAll('[data-orient]').forEach(function (x) { x.onclick = function () { if (x.getAttribute('aria-pressed') !== 'true') setView('tablet', x.dataset.orient); }; });
  }
  /** Landscape tablet / computer (≥ 1024 px wide and wider than tall): customer + technician apps split into list | details. */
  var WIDE = window.matchMedia ? window.matchMedia('(min-width: 1024px) and (orientation: landscape)') : { matches: false, addListener: function () {} };
  /** Two-pane render for the phone apps. screens = SCREENS; parent = key → [listKey, listParam] or null; cur/param = current route.
      Fills #scrL (list) and #scr (details) on wide screens; on phones only #scr. Returns true when split. */
  function panes(screens, cur, param, parentOf, emptyText) {
    var app = document.getElementById('app'), L = document.getElementById('scrL'), scr = document.getElementById('scr');
    var p = WIDE.matches ? parentOf(cur, param) : null;
    app.classList.toggle('wide', WIDE.matches); app.classList.toggle('split', !!p); scr.classList.toggle('solo', WIDE.matches && !p);
    if (!p) { L.hidden = true; L.innerHTML = ''; return false; }
    var keepL = L.scrollTop;
    L.hidden = false;
    if (p[0] === cur) { L.innerHTML = screens[cur](param); scr.innerHTML = '<div class="pick-empty"><div class="big">👈</div><b>' + esc(emptyText[cur] || 'Pick an item on the left') + '</b></div>'; }
    else { L.innerHTML = screens[p[0]](p[1]); scr.innerHTML = screens[cur](param); }
    L.scrollTop = keepL;
    scr.querySelectorAll('.back[data-go="' + p[0] + '"]').forEach(function (x) { x.hidden = true; });   // its list is already on the left
    if (param) setTimeout(function () { var v = param.replace(/"/g, ''); L.querySelectorAll('[data-wo="' + v + '"]:not(.fb), [data-eq="' + v + '"]:not(.fb)').forEach(function (x) { x.classList.add('sel'); }); }, 0);   // after the list draws itself
    return true;
  }


  /* ==== 3.30 (J T 261206): test version — feedback, action log, "New version — tap to update" ====
     Testers' data stays in their own browser, so what they do is sent to J T's private Google Sheet
     (Apps Script web app, 90 Tools/feedback-apps-script/Code.gs): tab "Actions" = every action, live
     (batched every 20 s); tab "Feedback" = each comment + the tester's last 30 actions.
     No personal data beyond the name typed in the feedback form; the device code is random. */
  var SHEET_URL = 'https://script.google.com/macros/s/AKfycbyinmYEfW04BL_nPc0P_mo9C6ZZ8BMzLPtnCI88w0CiseJsZXKkgHp8ei0q1mupyTdI/exec';   // J T's private Sheet "FSM test feedback" (deployed 261206)
  var TQ = 'fsm.track.q', TF = 'fsm.track.fq', TR = 'fsm.track.recent', TD = 'fsm.track.device';
  function trackOn() {
    var q = new URLSearchParams(location.search), ns = q.get('ns');
    return FSM.store.critique() || (q.get('track') === '1' && !!ns && /^fsm\.[a-z]*test\.$/.test(ns));   // tests switch it on with ?track=1
  }
  /* Only the published test site sends to the Sheet; J T's own computer (localhost, 8766 demo, test pages) keeps rows on the device, so the Sheet holds testers' rows only. Tests point at a stub with setUrl(). */
  var urlFromTest = null;
  function sheetUrl() {
    if (urlFromTest !== null) return urlFromTest;
    var local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)|\.local$/.test(location.hostname);
    return local || location.protocol === 'file:' ? '' : SHEET_URL;
  }
  function lsGet(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full / private mode */ } }
  function deviceCode() {
    var d = lsGet(TD, ''); if (d) return d;
    var abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; d = 'D-'; for (var i = 0; i < 4; i++) d += abc[Math.floor(Math.random() * abc.length)];
    lsSet(TD, d); return d;
  }
  function appName() { var p = location.pathname.split('/').pop() || 'index.html'; return { 'customer.html': 'Customer app', 'technician.html': 'Technician app', 'backoffice.html': 'Back office', 'index.html': 'Sign-in page' }[p] || p; }
  function who() { var c = FSM.auth && FSM.auth.current(); return c ? c.name + ' · ' + (c.roleLabel || (c.kind === 'customer' ? 'Customer' : c.role === 'technician' ? 'Technician' : c.role)) : 'Not signed in'; }
  var ACT = { reportFault: 'Reported a fault', officeReportFault: 'Logged a phone / WhatsApp fault', addCustomerUpdate: 'Added an update (customer)', approve: 'Approved a job', decline: 'Declined a job',
    acknowledge: 'Acknowledged a job', teamStep: 'Changed job status', complete: 'Issued the report', setBilling: 'Set billing ticks', confirmReport: 'Confirmed the report', dispute: 'Disputed the report',
    resolveDispute: 'Resolved a dispute', reassign: 'Reassigned to another team', changeUrgency: 'Changed urgency', cancel: 'Cancelled a job', markDuplicate: 'Marked as duplicate',
    verifySignup: 'Verified a sign-up', rejectSignup: 'Rejected a sign-up', addNote: 'Added a note', editDetails: 'Edited job details', changeEquipment: 'Changed the equipment',
    requestReschedule: 'Asked to move a visit', decideReschedule: 'Decided a move request', moveVisit: 'Moved a visit', raiseFaultFromPM: 'Raised a fault from a visit',
    setShortName: 'Set an alias', setCrews: 'Saved daily crews', setTeamAvailability: 'Changed team availability' };
  function track(action, wo, result) {
    if (!trackOn()) return;
    var row = { at: new Date().toISOString(), demoTime: dateTime(FSM.clock.now()), device: deviceCode(), person: who(), app: appName(), screen: (location.hash || '#').slice(0, 80),
      action: action, job: wo || '', result: result || 'done', version: version(), view: view().d + (view().d === 'tablet' ? ' ' + view().o : '') + ' · ' + window.innerWidth + '×' + window.innerHeight };
    var q = lsGet(TQ, []); q.push(row); lsSet(TQ, q.slice(-2000));
    var r = lsGet(TR, []); r.push(row); lsSet(TR, r.slice(-30));
  }
  var depth = 0;
  function wrapRules() {
    var R = FSM.rules; if (!R || R.__tracked) return; R.__tracked = true;
    Object.keys(ACT).forEach(function (k) {
      var orig = R[k]; if (typeof orig !== 'function') return;
      R[k] = function () {
        var a = arguments, wo = typeof a[0] === 'string' && /^WO-/.test(a[0]) ? a[0] : '', label = ACT[k] + (k === 'teamStep' && a[3] ? ' → ' + (LABEL[a[3]] || a[3]) : '');
        depth++;
        try { var res = orig.apply(this, a); depth--; if (!depth) track(label, wo || (res && res.id) || '', 'done'); return res; }
        catch (e) { depth--; if (!depth) track(label, wo, 'refused: ' + String(e.message).replace(/\s*\(BR-[\d.]+\)\s*$/, '').slice(0, 160)); throw e; }
      };
    });
    var A = FSM.auth;
    if (A && !A.__tracked) { A.__tracked = true;
      var si = A.signIn, so = A.signOut;
      A.signIn = function () { return si.apply(this, arguments).then(function (s) { track('Signed in as ' + who()); return s; }); };
      A.signOut = function () { if (A.current()) track('Signed out (' + who() + ')'); return so.apply(this, arguments); };
    }
    var C = FSM.clock, adv = C.advance;
    C.advance = function (m) { var r = adv.apply(this, arguments); if (!depth) track('Moved the demo clock +' + Math.round(m) + ' min'); return r; };
  }
  function flush(final) {
    var url = sheetUrl();
    if (!url || !trackOn() || !navigator.sendBeacon) return false;
    var sent = false, q = lsGet(TQ, []);
    while (q.length) { var batch = q.slice(0, 150); if (!navigator.sendBeacon(url, JSON.stringify({ kind: 'actions', rows: batch }))) break; q = q.slice(batch.length); sent = true; }
    lsSet(TQ, q);
    var fq = lsGet(TF, []), keep = [];
    fq.forEach(function (f) { if (!navigator.sendBeacon(url, JSON.stringify(f))) keep.push(f); else sent = true; });
    lsSet(TF, keep);
    return sent;
  }
  var FB_TYPES = ['Bug', 'Change', 'New idea', 'Question'];
  function feedbackDialog() {
    dialog({ title: '💬 Send feedback', sub: 'Tell us what to fix, change or add. Your name and comment, plus what you did in this test app, go to the project’s private review sheet — nothing else about you is collected.',
      body: '<label class="lbl" for="fbName">Your name *</label><input class="inp" id="fbName" autocomplete="off" maxlength="60" placeholder="e.g. Peter Ho, Thrust">' +
        '<label class="lbl">Type *</label><div class="seg" id="fbType" role="group" aria-label="Type" style="margin-bottom:10px">' + FB_TYPES.map(function (t, i) { return '<button type="button" data-fbt="' + t + '" aria-pressed="' + (i === 0) + '">' + t + '</button>'; }).join('') + '</div>' +
        '<label class="lbl" for="fbText">Comment *</label><textarea class="inp" id="fbText" rows="5" maxlength="2000" placeholder="What did you try, what happened, what would you like instead?"></textarea>' +
        '<div class="mini" style="margin-top:6px;color:var(--muted)">Sent with it: this screen (' + esc(appName() + (location.hash ? ' ' + location.hash : '')) + '), the person you are using (' + esc(who()) + '), version ' + esc(version()) + ', device code ' + esc(deviceCode()) + '.</div>',
      confirm: 'Send',
      onConfirm: function (el) {
        var name = el.querySelector('#fbName').value.replace(/\s+/g, ' ').trim(), text = el.querySelector('#fbText').value.trim(), type = el.querySelector('#fbType [aria-pressed="true"]').dataset.fbt;
        if (!name) throw new Error('Please type your name');
        if (!text) throw new Error('Please type your comment');
        var recent = lsGet(TR, []).map(function (r) { return r.at.slice(11, 19) + ' ' + r.app + ' · ' + r.person + ' · ' + r.action + (r.job ? ' ' + r.job : '') + (r.result !== 'done' ? ' (' + r.result + ')' : ''); }).join('\n');
        var f = { kind: 'feedback', at: new Date().toISOString(), name: name, type: type, comment: text, device: deviceCode(), person: who(), app: appName(), screen: location.hash || '#',
          version: version(), view: view().d + (view().d === 'tablet' ? ' ' + view().o : '') + ' · ' + window.innerWidth + '×' + window.innerHeight, recent: recent };
        var fq = lsGet(TF, []); fq.push(f); lsSet(TF, fq.slice(-200));
        track('Sent feedback (' + type + ')');
        toast(flush() || sheetUrl() ? 'Thank you — feedback sent' : 'Thank you — saved on this device; it is sent once the review sheet is switched on');
      } });
    var ovs = document.querySelectorAll('.ui-ov'), d = ovs[ovs.length - 1] || document;
    d.querySelectorAll('[data-fbt]').forEach(function (b) { b.onclick = function () { d.querySelectorAll('[data-fbt]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); }; });
    setTimeout(function () { var n = document.getElementById('fbName'); if (n) n.focus(); }, 50);
  }
  function mountFeedback() {
    if (document.getElementById('fbBtn')) return;
    var b = document.createElement('button'); b.id = 'fbBtn'; b.className = 'fb-btn'; b.type = 'button'; b.innerHTML = '💬 Feedback'; b.setAttribute('aria-label', 'Send feedback');
    b.onclick = feedbackDialog; document.body.appendChild(b);
  }
  /** "New version — tap to update": the published site carries version.json; open pages check it every 2 minutes and when brought back to the front. Tester data is kept (J T). */
  var newer = null;
  function checkVersion() {
    if (!window.fetch || newer) return;
    fetch(BASE + 'version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j || !j.version || j.version === version() || j.version < version()) return;
      newer = j.version;
      var bn = document.createElement('button'); bn.id = 'updBanner'; bn.className = 'upd-banner'; bn.type = 'button';
      bn.innerHTML = '🔄 <b>New version ready</b> — tap to update <span>(your work in the test app is kept)</span>';
      bn.onclick = function () { track('Updated to version ' + newer); flush(true); var q = new URLSearchParams(location.search); q.set('u', newer); location.replace(location.pathname + '?' + q.toString() + location.hash); };
      document.body.appendChild(bn);
    }).catch(function () {});
  }
  var testingStarted = false;
  function startTesting() {
    if (testingStarted || !trackOn()) return;
    testingStarted = true;
    wrapRules(); mountFeedback(); deviceCode();
    track('Opened ' + appName() + (location.hash ? ' ' + location.hash : ''));
    window.addEventListener('hashchange', function () { track('Opened screen ' + location.hash); });
    setInterval(flush, 20000); flush();
    window.addEventListener('pagehide', function () { flush(true); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(true); else checkVersion(); });
    checkVersion(); setInterval(checkVersion, 120000);
  }
  /* wrap the rules as soon as this file loads, so page code calling FSM.rules.* is logged too */
  if (FSM.rules && FSM.store) try { var q0 = new URLSearchParams(location.search); if (FSM.store.critique() || q0.get('track') === '1') wrapRules(); } catch (e) {}

  FSM.ui = { boot: boot, esc: esc, time: time, dateTime: dateTime, date: date, rel: rel, span: span, badge: badge, timer: timer, tickTimers: tickTimers,
    toast: toast, dialog: dialog, refreshDemoBar: refreshDemoBar, LABEL: LABEL,
    version: version, view: view, canSwitch: canSwitch, setView: setView, viewSwitch: viewSwitch, bindView: bindView, WIDE: WIDE, panes: panes,
    testing: { on: trackOn, track: track, flush: flush, feedback: feedbackDialog, checkVersion: checkVersion, device: deviceCode, queue: function () { return lsGet(TQ, []); }, feedbackQueue: function () { return lsGet(TF, []); }, recent: function () { return lsGet(TR, []); }, setUrl: function (u) { urlFromTest = u; }, sheetUrl: sheetUrl, ACT: ACT } };
})();
