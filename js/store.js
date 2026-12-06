/* =====================================================================
   FSM store.js — ALL data access goes through here (tracker step 2.2)

   Prototype storage: browser localStorage, split as in data-model.md §1:
     <ns>meta        demo clock + id counters + seed fingerprint
     <ns>shared      reference data both companies use (D1): companies & settings,
                     staff, customers, sites, equipment, customer logins
     <ns>co.THR      Thrust-only data: teams, contracts, workOrders, notifications, locks
     <ns>co.BTK      BTK-only data (same shape)
   Phase 4 replaces this file with backend calls; screens must never touch
   localStorage directly.

   Decisions built in (J T 261004):
     · Demo clock starts at Thu 01 Oct 2026 10:00 on load/reset.
     · Edit locks instead of check-before-save (BR-17): one editor per WO,
       auto-release after settings.lockIdleMin (10 min) without activity,
       servicing company's Manager/Owner can break a lock, system actions and
       technician Acknowledge are exempt.
     · Photos / files (decided J T 261004): kept in a separate browser database (IndexedDB),
       images compressed to max 1600 px; records hold only references {id, name, type, size}.
   ===================================================================== */
window.FSM = window.FSM || {};
(function () {
  var NS = 'fsm.v1.';
  var SEED_URL = (document.currentScript && document.currentScript.src || '').replace(/js\/store\.js.*$/, '') + 'data/seed.json';
  var DEMO_START = new Date(2026, 9, 1, 10, 0).getTime();   // Thu 01 Oct 2026, 10:00 local time
  var MIN = 60000, DAY = 1440 * MIN;
  var SHARED = ['companies', 'staff', 'customers', 'sites', 'areas', 'equipment', 'customerUsers'];   // areas: step 3.14
  var SHARED_REF = ['brandMap', 'equipmentTypes', 'checklists', 'publicHolidays'];   // checklists: step 3.14 (HOT · COLD · LAUNDRY)
  var PER_CO = ['teams', 'contracts', 'workOrders', 'notifications', 'locks'];
  var COMPANIES = ['THR', 'BTK'];
  var listeners = [];

  /* ---------- errors ---------- */
  function err(name, msg, extra) { var e = new Error(msg); e.name = name; for (var k in extra || {}) e[k] = extra[k]; return e; }

  /* ---------- raw storage ---------- */
  function read(key) { try { return JSON.parse(localStorage.getItem(NS + key)); } catch (e) { return null; } }
  function write(key, val) {
    var before = SYNC.on && !SYNC.applying ? read(key) : null;
    try { localStorage.setItem(NS + key, JSON.stringify(val)); }
    catch (e) { throw err('StorageFullError', 'Browser storage is full — reset the demo data.', { cause: e }); }
    if (SYNC.on && !SYNC.applying) push(key, before, val);
  }

  /* ---------- demo sync (step 3.7, J T 261123) ----------
     Only when the prototype is opened through start-demo-sync.command (demo-sync-server.py):
     every write is also sent to the laptop, which merges it into one shared copy; every device
     pulls others' changes about once a second. With the normal start.command nothing changes. */
  var ROOT = SEED_URL.replace(/data\/seed\.json$/, '');
  var SYNC = { on: false, laptop: true, room: '', version: 0, pending: 0, applying: false, q: Promise.resolve(), lastOk: 0, lastError: '', timer: null };
  function push(key, base, mine) {
    SYNC.pending++;
    SYNC.q = SYNC.q.then(function () {
      return fetch(ROOT + 'api/sync/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: SYNC.room + key, base: base, mine: mine }) })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); SYNC.lastOk = Date.now(); SYNC.lastError = ''; })
        .catch(function (e) { SYNC.lastError = 'Could not send a change to the laptop (' + e.message + ')'; });
    }).then(function () { SYNC.pending--; });
  }
  function applyRemote(keys) {
    var changed = [];
    Object.keys(keys).forEach(function (full) {
      if (full.indexOf(SYNC.room) !== 0) return;
      var k = full.slice(SYNC.room.length), raw = JSON.stringify(keys[full]);
      if (localStorage.getItem(NS + k) === raw) return;
      SYNC.applying = true; try { localStorage.setItem(NS + k, raw); } finally { SYNC.applying = false; }
      changed.push(k);
    });
    return changed;
  }
  function poll() {
    if (SYNC.pending) return Promise.resolve();
    var sent = SYNC.version;
    return fetch(ROOT + 'api/sync/changes?room=' + encodeURIComponent(SYNC.room) + '&since=' + sent, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        SYNC.lastOk = Date.now(); SYNC.lastError = '';
        if (SYNC.pending || SYNC.version !== sent) return;              // a local change is on its way — take the next round
        SYNC.version = d.version;
        applyRemote(d.keys).forEach(function (k) { emit({ scope: k === 'meta' ? 'clock' : k === 'shared' ? 'shared' : k.replace('co.', ''), remote: true }); });
      })
      .catch(function (e) { SYNC.lastError = 'Not connected to the laptop (' + e.message + ')'; });
  }
  function startSync() {
    var q = new URLSearchParams(location.search);
    var wanted = NS === 'fsm.v1.' || q.get('sync') === '1';
    var local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)|\.local$/.test(location.hostname);   // 3.30: the demo sync server only ever runs on J T's Mac / LAN — never probe from the published link
    if (!wanted || !local || !window.fetch) return Promise.resolve();
    var ctl = window.AbortController ? new AbortController() : null, t = setTimeout(function () { if (ctl) ctl.abort(); }, 1500);
    return fetch(ROOT + 'api/sync/hello', { cache: 'no-store', signal: ctl && ctl.signal })
      .then(function (r) { clearTimeout(t); return r.ok ? r.json() : null; })
      .then(function (h) {
        if (!h || !h.ok) return;
        SYNC.on = true; SYNC.room = NS; SYNC.laptop = q.get('host') === '0' ? false : q.get('host') === '1' ? true : !!h.laptop;
        var sim = q.get('sim');                                           // tests only: a separate local copy that still shares the room
        if (sim && /^[a-z0-9]{1,8}$/.test(sim) && /test\.$/.test(NS)) NS = NS + 'sim' + sim + '.';
        return fetch(ROOT + 'api/sync/changes?room=' + encodeURIComponent(SYNC.room) + '&since=0', { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (d) { SYNC.version = d.version; SYNC.serverEmpty = !Object.keys(d.keys).length; applyRemote(d.keys); SYNC.lastOk = Date.now(); });
      })
      .catch(function () { clearTimeout(t); });
  }
  function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  function emit(change) { listeners.forEach(function (fn) { try { fn(change); } catch (e) { console.error(e); } }); }

  /* ---------- demo clock (fast-forward UI comes in step 2.5) ---------- */
  var clock = {
    now: function () { var m = read('meta'); return m ? m.t0Demo + (Date.now() - m.t0Real) + m.offsetMs : DEMO_START; },
    t0: function () { var m = read('meta'); return m ? m.t0Demo : DEMO_START; },
    advance: function (minutes) {             // fast-forward, shared by every open tab
      var m = read('meta'); if (!m) return;
      m.offsetMs += minutes * MIN; write('meta', m); emit({ scope: 'clock' });
    }
  };

  /* ---------- seed → stored form: offsets become real timestamps (ms) ---------- */
  function toAbsolute(node, t0) {
    if (Array.isArray(node)) return node.map(function (x) { return toAbsolute(x, t0); });
    if (!node || typeof node !== 'object') return node;
    var out = {};
    Object.keys(node).forEach(function (k) {
      var v = node[k];
      if (k === 'settings') { out[k] = v; return; }        // settings are durations/ratios, never times (e.g. timerWarnAt = 0.25)
      if (typeof v === 'number' && (/At$/.test(k) || k === 'at' || k === 'scheduledFor' || k === 'timeIn' || k === 'timeOut')) out[k] = t0 + v * MIN;   // timeIn/Out: 3.15 review fix 261206
      else if (typeof v === 'number' && /Day$/.test(k)) out[k] = t0 + v * DAY;
      else out[k] = toAbsolute(v, t0);
    });
    return out;
  }
  function fingerprint(text) { var h = 0; for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0; return text.length + ':' + h; }
  function maxSeq(list, re) { return list.reduce(function (m, x) { var r = re.exec(x.id || ''); return r ? Math.max(m, +r[1]) : m; }, 0); }

  /** 3.27 (J T 261206): a tester's first open of the critique version — no open fault jobs (they create their own),
      but planned maintenance and finished jobs with their reports stay, so Records and unit history have examples. */
  function critiqueStart() {
    COMPANIES.forEach(function (co) {
      var st = read('co.' + co);
      st.workOrders = st.workOrders.filter(function (w) { return w.source === 'scheduled' ? ['SCHEDULED', 'COMPLETED', 'CLOSED'].indexOf(w.status) > -1 : w.status === 'CLOSED'; });
      st.notifications = []; st.locks = [];
      write('co.' + co, st);
    });
    var m = read('meta'); m.cleanStart = true; m.critiqueStart = true; write('meta', m);
  }
  function install(seed, fp) {
    var t0 = DEMO_START, s = toAbsolute(seed, t0);
    var shared = {};
    SHARED.forEach(function (k) { shared[k] = s[k]; });
    SHARED_REF.forEach(function (k) { shared[k] = seed[k]; });     // reference lists keep their original form
    shared.demoPassword = seed.meta.demoPassword;                    // prototype only: shared test password for sample accounts (auth.js)
    var counters = {};
    COMPANIES.forEach(function (co) {
      var mine = function (x) { return x.companyId === co; };
      var wos = s.workOrders.filter(mine);
      wos.forEach(function (w) { w.rev = 1; });
      write('co.' + co, { teams: s.teams.filter(mine), contracts: s.contracts.filter(mine), workOrders: wos, notifications: [], locks: [] });
      var reps = wos.map(function (w) { return w.serviceReport || {}; });
      counters[co] = { WO: maxSeq(wos, /-(\d+)$/), SR02: Math.max(20450, maxSeq(reps, /^SR02-(\d+)$/)) };
    });
    write('shared', shared);
    write('meta', { schema: 1, seedFingerprint: fp, t0Demo: t0, t0Real: Date.now(), offsetMs: 0, counters: counters, resetAt: Date.now() });
  }

  function fetchSeed() {
    return fetch(SEED_URL, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw err('SeedError', 'Could not load ' + SEED_URL + ' (' + r.status + '). Open the prototype through start.command.');
      return r.text();
    }).then(function (text) { return { seed: JSON.parse(text), fp: fingerprint(text) }; });
  }

  /* ---------- scoping guards (D1, BR-12.4/12.5) ---------- */
  function coStore(co) {
    if (COMPANIES.indexOf(co) < 0) throw err('IsolationError', 'A company (THR or BTK) is required for company data — data is never mixed.');
    return read('co.' + co);
  }
  function kindInfo(kind) {
    if (SHARED.indexOf(kind) > -1) return 'shared';
    if (PER_CO.indexOf(kind) > -1) return 'company';
    throw err('KindError', 'Unknown data kind: ' + kind);
  }

  /* ---------- locks (BR-17) ---------- */
  function lockIdleMs(co) {
    var c = read('shared').companies.filter(function (x) { return x.id === co; })[0];
    return (c && c.settings.lockIdleMin || 10) * MIN;
  }
  function activeLock(store, woId, co) {
    var now = clock.now(), idle = lockIdleMs(co);
    return store.locks.filter(function (l) { return l.woId === woId && now - l.lastActivity < idle; })[0] || null;
  }
  function pruneLocks(store, co) {
    var now = clock.now(), idle = lockIdleMs(co);
    store.locks = store.locks.filter(function (l) { return now - l.lastActivity < idle; });
  }
  function staffName(id) { var s = read('shared').staff.filter(function (x) { return x.id === id; })[0]; return s ? s.name : id; }

  /* ---------- daily crews (step 3.25, J T 261125): team slots stay fixed; each day has its own crew + leader ----------
     team.rosters = { 'YYYY-MM-DD': { memberIds, leaderId } }. Without an entry the slot's base crew applies (memberIds, leader = first).
     Lists return the crew of the demo-clock day: name = "Team <leader's short name>", memberIds/leaderId = that day's;
     slotName / baseMemberIds keep the fixed slot. Staff lists get teamId = the team the technician works in that day (null = off). */
  function dayKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function firstName(n) { var p = (n || '').trim().split(/\s+/); return p.length > 1 ? p.slice(0, -1).join(' ') : p[0] || ''; }
  function crewOf(t, key) {
    var r = (t.rosters || {})[key], m = r ? r.memberIds : t.memberIds;
    return { memberIds: (m || []).slice(), leaderId: r ? r.leaderId : (t.leaderId && (m || []).indexOf(t.leaderId) > -1 ? t.leaderId : (m || [])[0] || null), set: !!r };
  }
  function staffNameRaw(id) { var s = read('shared').staff.filter(function (x) { return x.id === id; })[0]; return s ? s.name : ''; }
  /** 3.25 review (J T 261206): the team is named by the leader's short name, set by the office; default = name minus last word. */
  function shortNameRaw(id) { var s = read('shared').staff.filter(function (x) { return x.id === id; })[0]; return s ? ((s.shortName || '').trim() || firstName(s.name)) : ''; }
  function decorateTeam(t, key) {
    var c = crewOf(t, key), out = Object.assign({}, t, { slotName: t.name, baseMemberIds: (t.memberIds || []).slice(), memberIds: c.memberIds, leaderId: c.leaderId, crewDay: key, crewSet: c.set });
    if (c.leaderId) out.name = 'Team ' + shortNameRaw(c.leaderId);
    return out;
  }
  function dayTeamOf(key) {                                   // technician id → team id that day, across companies
    var map = {};
    COMPANIES.forEach(function (co) { var st = read('co.' + co); (st ? st.teams : []).forEach(function (t) { crewOf(t, key).memberIds.forEach(function (m) { map[m] = t.id; }); }); });
    return map;
  }
  /* ===================================================================== */
  FSM.clock = clock;
  FSM.store = {
    /** Use a separate storage area (tests use this so they never touch the demo). Call before load(). */
    useNamespace: function (ns) { NS = ns; },
    /** 3.27 (J T 261206): critique version — 3 demo logins; the coordinator also holds the Manager/Owner rights.
        On for the app pages (default storage); test pages use their own storage, so they keep the full role rules.
        ?critique=0 turns it off for this tab (?critique=1 back on). */
    critique: function () {
      try { var q = new URLSearchParams(location.search).get('critique'); if (q === '0' || q === '1') sessionStorage.setItem('fsm.critique', q); } catch (e) { }
      var off = false; try { off = sessionStorage.getItem('fsm.critique') === '0'; } catch (e) { }
      return NS === 'fsm.v1.' && !off;
    },
    /** Role as the rules see it: in the critique version a dispatcher (coordinator) also has Manager/Owner rights. */
    effectiveRole: function (role) { return role === 'dispatcher' && this.critique() ? 'manager' : role; },
    /** 3.25: 'YYYY-MM-DD' of a time (demo clock day by default). */
    dayKey: function (ms) { return dayKey(ms == null ? clock.now() : ms); },
    /** Tests only (step 3.14): load another seed file, e.g. 'tests/fixtures/seed-two-company.json'. Call before load(). */
    useSeed: function (path) { SEED_URL = SEED_URL.replace(/data\/seed\.json$/, '') + path; },

    /** First run: install the sample data. Later runs: keep the saved state.
        Resolves { fresh, seedChanged } — seedChanged = seed.json was regenerated since the last reset. */
    load: function () {
      var meta;
      return startSync().then(function () { meta = read('meta'); return fetchSeed(); }).then(function (r) {
        if (!meta || !read('shared') || !read('co.THR') || !read('co.BTK')) { install(r.seed, r.fp); if (FSM.store.critique()) critiqueStart(); return { fresh: true, seedChanged: false }; }
        var sh = read('shared');                                         // upgrade data saved before step 2.6
        if (sh.demoPassword == null) { sh.demoPassword = r.seed.meta.demoPassword; write('shared', sh); }
        return { fresh: false, seedChanged: meta.seedFingerprint !== r.fp };
      }).then(function (res) {
        if (SYNC.on) {
          if (SYNC.serverEmpty) ['meta', 'shared', 'co.THR', 'co.BTK'].forEach(function (k) { var v = read(k); if (v) push(k, null, v); });   // first device fills the laptop
          if (!SYNC.timer) SYNC.timer = setInterval(poll, 700);
        }
        return res;
      });
    },

    /** Demo sync status (step 3.7): { on, laptop (runs the timers), connected, error, version }. */
    syncInfo: function () { return { on: SYNC.on, laptop: SYNC.laptop, connected: SYNC.on && Date.now() - SYNC.lastOk < 5000, error: SYNC.lastError, version: SYNC.version, pending: SYNC.pending }; },
    /** Tests: wait until every local change has reached the laptop. */
    syncFlush: function () { return SYNC.q.then(poll); },

    /** "Reset demo data": reinstall the sample data and restart the demo clock at 01 Oct 10:00.
        opts.clean (step 3.8, J T 261123): a clean demo start — no fault jobs, reports, history or notifications;
        customers, sites, equipment, contracts, teams, staff and the *planned* maintenance visits are kept. */
    reset: function (opts) {
      return fetchSeed().then(function (r) {
        install(r.seed, r.fp);
        if (opts && opts.clean) {
          COMPANIES.forEach(function (co) {
            var st = read('co.' + co);
            st.workOrders = st.workOrders.filter(function (w) { return w.source === 'scheduled' && w.status === 'SCHEDULED'; });
            st.notifications = []; st.locks = [];
            write('co.' + co, st);
          });
          var m = read('meta'); m.cleanStart = true; write('meta', m);
        }
        return FSM.store.files.clear();
      }).then(function () { emit({ scope: 'all' }); return true; });
    },

    /** Reference lists that aren't records: brandMap, equipmentTypes, checklists, publicHolidays. */
    ref: function (name) {
      if (SHARED_REF.indexOf(name) < 0) throw err('KindError', 'Unknown reference list: ' + name);
      return clone(read('shared')[name]);
    },

    /** Prototype only: the shared test password of the sample accounts (used by auth.js). */
    demoPassword: function () { return read('shared').demoPassword; },

    settings: function (co) { return clone(read('shared').companies.filter(function (c) { return c.id === co; })[0].settings); },

    /** list('equipment') · list('workOrders', { company: 'THR', where: fn }) */
    list: function (kind, opts) {
      opts = opts || {};
      var rows = kindInfo(kind) === 'shared' ? read('shared')[kind] : coStore(opts.company)[kind];
      if (kind === 'locks') { var st = coStore(opts.company); pruneLocks(st, opts.company); rows = st.locks; }
      rows = clone(rows);
      if (kind === 'equipment' && !opts.withRetired) rows = rows.filter(function (e) { return !e.retired; });   // step 3.26: a stand-in 'unit not listed' is retired once the real unit is identified
      if (kind === 'teams' && !opts.raw) { var key = dayKey(opts.day != null ? opts.day : clock.now()); rows = rows.map(function (t) { return decorateTeam(t, key); }); }   // 3.25
      if (kind === 'staff' && !opts.raw) { var dm = dayTeamOf(dayKey(opts.day != null ? opts.day : clock.now())); rows = rows.map(function (x) { return x.role === 'technician' ? Object.assign({}, x, { baseTeamId: x.teamId, teamId: dm[x.id] || null }) : x; }); }
      return opts.where ? rows.filter(opts.where) : rows;
    },

    get: function (kind, id, opts) { return this.list(kind, Object.assign({}, opts, { withRetired: true })).filter(function (x) { return x.id === id; })[0] || null; },

    /** What a customer login may see (BR-12.4): only its linked sites, labelled by company. Pending/rejected → nothing. */
    listForCustomer: function (kind, userId) {
      var u = read('shared').customerUsers.filter(function (x) { return x.id === userId; })[0];
      if (!u || u.status !== 'verified') return [];
      var out = [];
      u.links.forEach(function (l) {
        var inSite = function (x) { return l.siteIds.indexOf(x.siteId) > -1; };
        if (kind === 'equipment') out = out.concat(read('shared').equipment.filter(function (e) { return e.servicingCompanyId === l.companyId && inSite(e) && !e.retired; }));
        else if (kind === 'areas') out = out.concat((read('shared').areas || []).filter(function (a) { return inSite(a) && !out.some(function (o) { return o.id === a.id; }); }));   // step 3.14
        else if (kind === 'sites') out = out.concat(read('shared').sites.filter(function (s) { return l.siteIds.indexOf(s.id) > -1 && !out.some(function (o) { return o.id === s.id; }); }));
        else if (kind === 'workOrders') out = out.concat(coStore(l.companyId).workOrders.filter(inSite));
        else if (kind === 'notifications') out = out.concat(coStore(l.companyId).notifications.filter(function (n) { return n.to === 'user:' + userId; }));
        else if (kind === 'contracts') out = out.concat(coStore(l.companyId).contracts.filter(function (c) { return c.customerId === l.customerId && c.siteIds.some(function (s) { return l.siteIds.indexOf(s) > -1; }); }));
        else throw err('KindError', 'Customers cannot list ' + kind);
      });
      return clone(out);
    },

    /** Save (create or update) one record.
        ctx = { by: userId | 'system', exempt: true (technician Acknowledge, BR-17.5), company: 'THR',
                expectRev: n (skip with StaleError if the record changed since it was read) }
        Work orders: blocked if someone else holds the edit lock (BR-17), unless by 'system' or exempt.
        Returns the saved record (with rev / updatedAt). */
    save: function (kind, record, ctx) {
      ctx = ctx || {};
      if (!ctx.by) throw err('ContextError', 'save() needs ctx.by — who is making the change (user id or "system").');
      var now = clock.now();
      if (kind === 'teams' && record.slotName) { record = Object.assign({}, record, { name: record.slotName, memberIds: record.baseMemberIds }); ['slotName', 'baseMemberIds', 'leaderId', 'crewDay', 'crewSet'].forEach(function (k) { delete record[k]; }); }   // 3.25: never save a day's crew over the slot
      if (kind === 'staff' && 'baseTeamId' in record) { record = Object.assign({}, record, { teamId: record.baseTeamId }); delete record.baseTeamId; }
      if (kindInfo(kind) === 'shared') {
        var sh = read('shared'), i = sh[kind].findIndex(function (x) { return x.id === record.id; });
        var rec = Object.assign({}, record, { updatedAt: now, updatedBy: ctx.by, rev: ((i > -1 && sh[kind][i].rev) || 0) + 1 });
        if (i > -1) sh[kind][i] = rec; else sh[kind].push(rec);
        write('shared', sh); emit({ scope: 'shared', kind: kind, id: rec.id });
        return clone(rec);
      }
      var co = record.companyId || ctx.company, st = coStore(co);
      if (record.companyId && ctx.company && record.companyId !== ctx.company) throw err('IsolationError', 'Record belongs to ' + record.companyId + ', not ' + ctx.company + '.');
      if (!record.id) record = Object.assign({}, record, { id: this.nextId(kind, co) });
      var j = st[kind].findIndex(function (x) { return x.id === record.id; });
      // Optimistic check for background (system) work: two open tabs must not apply the same timer twice.
      if (ctx.expectRev != null && j > -1 && st[kind][j].rev !== ctx.expectRev)
        throw err('StaleError', record.id + ' changed in another tab — skipped.', { current: st[kind][j].rev });
      if (kind === 'workOrders' && j > -1) {
        var lk = activeLock(st, record.id, co);
        if (lk && lk.holderId !== ctx.by && ctx.by !== 'system' && !ctx.exempt)
          throw err('LockedError', 'Being edited by ' + staffName(lk.holderId) + ' — try again shortly.', { holderId: lk.holderId, since: lk.since });
      }
      var saved = Object.assign({}, record, { companyId: co, updatedAt: now, updatedBy: ctx.by, rev: ((j > -1 && st[kind][j].rev) || 0) + 1 });
      if (j > -1) st[kind][j] = saved; else st[kind].push(saved);
      if (kind === 'workOrders') st.locks.forEach(function (l) { if (l.woId === saved.id && l.holderId === ctx.by) l.lastActivity = now; });
      write('co.' + co, st); emit({ scope: co, kind: kind, id: saved.id });
      return clone(saved);
    },

    /** Save many new/updated records of one company in a single write (used by PM generation, import). ctx as save(). */
    saveMany: function (kind, records, ctx) {
      ctx = ctx || {};
      if (!ctx.by) throw err('ContextError', 'saveMany() needs ctx.by.');
      if (kindInfo(kind) !== 'company') throw err('KindError', 'saveMany is for company data.');
      var co = ctx.company, st = coStore(co), now = clock.now();
      records.forEach(function (r) {
        if (r.companyId && r.companyId !== co) throw err('IsolationError', 'Record belongs to ' + r.companyId + ', not ' + co + '.');
        var j = st[kind].findIndex(function (x) { return x.id === r.id; });
        var saved = Object.assign({}, r, { companyId: co, updatedAt: now, updatedBy: ctx.by, rev: ((j > -1 && st[kind][j].rev) || 0) + 1 });
        if (j > -1) st[kind][j] = saved; else st[kind].push(saved);
      });
      write('co.' + co, st); emit({ scope: co, kind: kind, many: records.length });
      return records.length;
    },

    /** Next id: WO-THR-1023, SR02-20466 (service), MR-2612-0001 (maintenance, restarts monthly) … (counters kept in meta so ids never repeat). */
    nextId: function (kind, co) {
      var m = read('meta');
      if (kind === 'workOrders') { m.counters[co].WO += 1; write('meta', m); return 'WO-' + co + '-' + m.counters[co].WO; }
      if (kind === 'maintenanceReports') {                                            // 3.28 (J T 261206): Thrust's MR-yymm-nnnn, restarting each month
        var dd = new Date(clock.now()), yymm = String(dd.getFullYear()).slice(2) + String(dd.getMonth() + 1).padStart(2, '0');
        var allMr = read('co.THR').workOrders.concat(read('co.BTK').workOrders).map(function (w) { return w.serviceReport || {}; });
        var used = maxSeq(allMr, new RegExp('^MR-' + yymm + '-(\\d+)$'));
        m.counters.MR = m.counters.MR || {}; var nm = Math.max(m.counters.MR[yymm] || 0, used) + 1; m.counters.MR[yymm] = nm; write('meta', m);
        return 'MR-' + yymm + '-' + String(nm).padStart(4, '0');
      }
      if (kind === 'serviceReports') {                                                // 3.15: Thrust's SR02 series for service (fault) reports: SR02-20451, …
        var all = read('co.THR').workOrders.concat(read('co.BTK').workOrders).map(function (w) { return w.serviceReport || {}; });
        if (m.counters.THR.SR02 == null) { var mx = Math.max(20450, maxSeq(all, /^SR02-(\d+)$/)); COMPANIES.forEach(function (c) { m.counters[c].SR02 = mx; }); }
        var n = Math.max.apply(null, COMPANIES.map(function (c) { return m.counters[c].SR02; })) + 1;
        COMPANIES.forEach(function (c) { m.counters[c].SR02 = n; }); write('meta', m);
        return 'SR02-' + n;
      }
      if (kind === 'customerUsers') { var u = read('shared').customerUsers; return 'U-' + String(maxSeq(u, /^U-(\d+)$/) + 1).padStart(3, '0'); }
      if (kind === 'notifications') return 'N-' + co + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      throw err('KindError', 'No id scheme for ' + kind);
    },

    /* ---------- edit locks (BR-17) ---------- */
    /** Take the lock before opening an edit form. → { ok: true } or { ok: false, holderId, holderName, since } */
    lock: function (woId, co, userId) {
      var st = coStore(co); pruneLocks(st, co);
      var lk = activeLock(st, woId, co), now = clock.now();
      if (lk && lk.holderId !== userId) return { ok: false, holderId: lk.holderId, holderName: staffName(lk.holderId), since: lk.since };
      if (lk) lk.lastActivity = now; else st.locks.push({ woId: woId, holderId: userId, since: now, lastActivity: now });
      write('co.' + co, st); emit({ scope: co, kind: 'locks', id: woId });
      return { ok: true };
    },
    /** Call on typing/clicking inside the form so the 10-minute idle release doesn't trigger. */
    touch: function (woId, co, userId) {
      var st = coStore(co), lk = activeLock(st, woId, co);
      if (lk && lk.holderId === userId) { lk.lastActivity = clock.now(); write('co.' + co, st); }
    },
    unlock: function (woId, co, userId) {
      var st = coStore(co), before = st.locks.length;
      st.locks = st.locks.filter(function (l) { return !(l.woId === woId && l.holderId === userId); });
      if (st.locks.length !== before) { write('co.' + co, st); emit({ scope: co, kind: 'locks', id: woId }); }
    },
    lockInfo: function (woId, co) {
      var lk = activeLock(coStore(co), woId, co);
      return lk ? Object.assign(clone(lk), { holderName: staffName(lk.holderId) }) : null;
    },
    /** BR-17.4: only the Manager/Owner of the servicing company may break a lock; logged in the WO history. */
    breakLock: function (woId, co, userId) {
      var me = read('shared').staff.filter(function (s) { return s.id === userId; })[0];
      if (!me || this.effectiveRole(me.role) !== 'manager' || me.companies.indexOf(co) < 0)
        throw err('PermissionError', 'Only the Manager/Owner of the servicing company can break an edit lock.');
      var st = coStore(co), lk = activeLock(st, woId, co);
      if (!lk) return false;
      st.locks = st.locks.filter(function (l) { return l.woId !== woId; });
      var w = st.workOrders.filter(function (x) { return x.id === woId; })[0];
      if (w) {
        w.events.push({ at: clock.now(), from: w.status, to: w.status, actor: userId, kind: 'lockBroken', note: 'Edit lock held by ' + staffName(lk.holderId) + ' broken by ' + me.name });
        w.rev = (w.rev || 0) + 1; w.updatedAt = clock.now(); w.updatedBy = userId;
      }
      write('co.' + co, st); emit({ scope: co, kind: 'workOrders', id: woId });
      return true;
    },

    /* ---------- photos / files: separate browser database (IndexedDB) — decided J T 261004 ---------- */
    files: {
      /** Store a File/Blob; images are compressed to max 1600 px (JPEG 0.8). → Promise<{ id, name, type, size }> */
      put: function (blob, name) {
        return shrink(blob).then(function (b) {
          var ref = { id: 'F-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name: name || blob.name || 'file', type: b.type, size: b.size };
          return idb('readwrite', function (os) { os.put({ id: ref.id, ref: ref, blob: b }); }).then(function () {
            if (!SYNC.on) return ref;                                         // demo sync: the photo also goes to the laptop
            return fetch(ROOT + 'api/sync/file/' + ref.id, { method: 'PUT', headers: { 'Content-Type': b.type || 'application/octet-stream', 'X-Name': encodeURIComponent(ref.name) }, body: b })
              .then(function () { return ref; }, function () { return ref; });
          });
        });
      },
      get: function (id) {
        return idb('readonly', function (os) { return os.get(id); }).then(function (row) {
          if (row || !SYNC.on) return row ? row.blob : null;
          return fetch(ROOT + 'api/sync/file/' + encodeURIComponent(id)).then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {   // taken on another device
            if (!b) return null;
            return idb('readwrite', function (os) { os.put({ id: id, ref: { id: id }, blob: b }); }).then(function () { return b; });
          }, function () { return null; });
        });
      },
      url: function (id) { return this.get(id).then(function (b) { return b ? URL.createObjectURL(b) : null; }); },
      count: function () { return idb('readonly', function (os) { return os.count(); }); },
      clear: function () { return idb('readwrite', function (os) { os.clear(); }).then(function () { if (SYNC.on) return fetch(ROOT + 'api/sync/files/clear', { method: 'POST' }).catch(function () { }); }); }
    },

    /** Live updates: fires for changes in this tab and in every other open tab of the prototype. */
    onChange: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },

    /** Browser storage used, in KB per area (localStorage is ~5 MB per site). */
    usage: function () {
      var out = {}, total = 0;
      ['meta', 'shared', 'co.THR', 'co.BTK'].forEach(function (k) { var n = (localStorage.getItem(NS + k) || '').length * 2 / 1024; out[k] = Math.round(n); total += n; });
      out.totalKB = Math.round(total); return out;
    }
  };

  /* ---------- IndexedDB helpers for files ---------- */
  var dbs = {};
  function db() {
    var name = NS + 'files';
    if (!dbs[name]) dbs[name] = new Promise(function (ok, no) {
      var rq = indexedDB.open(name, 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('files', { keyPath: 'id' }); };
      rq.onsuccess = function () { ok(rq.result); }; rq.onerror = function () { no(rq.error); };
    });
    return dbs[name];
  }
  function idb(mode, fn) {
    return db().then(function (d) { return new Promise(function (ok, no) {
      var tx = d.transaction('files', mode), os = tx.objectStore('files'), rq = fn(os), out;
      if (rq && 'onsuccess' in rq) rq.onsuccess = function () { out = rq.result; };
      tx.oncomplete = function () { ok(out); }; tx.onerror = function () { no(tx.error); };
    }); });
  }
  function shrink(blob) {
    if (!/^image\//.test(blob.type) || !window.createImageBitmap) return Promise.resolve(blob);
    return createImageBitmap(blob).then(function (img) {
      var k = Math.min(1, 1600 / Math.max(img.width, img.height));
      if (k === 1 && blob.size < 600000) return blob;
      var c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return new Promise(function (ok) { c.toBlob(function (b) { ok(b || blob); }, 'image/jpeg', 0.8); });
    });
  }

  /* other tabs: the browser fires 'storage' when another tab writes */
  window.addEventListener('storage', function (e) {
    if (!e.key || e.key.indexOf(NS) !== 0) return;
    var k = e.key.slice(NS.length);
    emit({ scope: k === 'meta' ? 'clock' : k === 'shared' ? 'shared' : k.replace('co.', ''), remote: true });
  });
})();
