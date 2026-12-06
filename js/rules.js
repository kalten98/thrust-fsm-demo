/* =====================================================================
   FSM rules.js — ALL business rules live here (tracker step 2.4)
   Implements 04 Specs/business-rules.md v1.4. Rule IDs (BR-x.y) are cited
   next to the code that enforces them. Screens call these functions; they
   never change a work order themselves.

   Time: all times are demo-clock milliseconds (FSM.clock.now()).
   Timers run in the browser in the prototype (tick every few seconds);
   in Phase 4 the same logic moves to a server-side scheduled job.
   Must agree with the validator in 90 Tools/generate_seed.py — checkSeed()
   re-runs those checks in the browser.
   ===================================================================== */
window.FSM = window.FSM || {};
(function () {
  var S = FSM.store, C = FSM.clock, MIN = 60000;
  var LIVE = ['ASSIGNED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS', 'AWAITING_PARTS'];   // BR-3.1 team load
  var PM_LOAD = ['ON_SITE', 'IN_PROGRESS', 'AWAITING_PARTS'];                                                    // BR-18.3 / P2: PM counts once started
  var PM_OPEN = ['SCHEDULED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS', 'AWAITING_PARTS'];
  function countsForLoad(w, status) { return (w.source === 'scheduled' ? PM_LOAD : LIVE).indexOf(status) > -1; }
  var FINAL = ['CLOSED', 'DECLINED', 'CANCELLED', 'DUPLICATE'];                                     // BR-9.4
  var NOT_OPEN = ['COMPLETED'].concat(FINAL);                                                       // BR-1.8 "open" = before COMPLETED
  var URGENCY = ['Minor', 'Normal', 'Urgent'];
  var CUSTOMER_LABEL = {                                                                           // BR-13
    SCHEDULED: 'Visit scheduled', REPORTED: 'Fault received', PENDING_APPROVAL: 'Awaiting service approval', ASSIGNED: 'Team assigned — awaiting confirmation',
    ESCALATED: 'Finding an available team', ACKNOWLEDGED: 'Team confirmed', EN_ROUTE: 'Technician on the way', ON_SITE: 'Technician on site',
    IN_PROGRESS: 'Repair in progress', AWAITING_PARTS: 'Waiting for parts', COMPLETED: 'Completed — please confirm the report',
    CLOSED: 'Closed', DECLINED: 'Not accepted — see reason', CANCELLED: 'Cancelled', DUPLICATE: 'Merged into another job'
  };
  function err(name, msg, extra) { var e = new Error(msg); e.name = name; for (var k in extra || {}) e[k] = extra[k]; return e; }
  function rule(id, msg) { return err('RuleError', msg + ' (' + id + ')', { rule: id }); }

  /* =============== time helpers =============== */
  var _hol = null;
  function holidays() { return _hol || (_hol = S.ref('publicHolidays')); }
  function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function hm(s) { return [+s.slice(0, 2), +s.slice(3, 5)]; }
  function isOfficeDay(d, st) { var dow = d.getDay() === 0 ? 7 : d.getDay(); return st.officeHours.days.indexOf(dow) > -1 && holidays().indexOf(ymd(d)) < 0; }
  function isOffice(ms, st) {                                                                      // BR-4.4
    var d = new Date(ms), a = hm(st.officeHours.start), b = hm(st.officeHours.end), m = d.getHours() * 60 + d.getMinutes();
    return isOfficeDay(d, st) && m >= a[0] * 60 + a[1] && m < b[0] * 60 + b[1];
  }
  function dayAt(ms, s) { var d = new Date(ms), x = hm(s); d.setHours(x[0], x[1], 0, 0); return d.getTime(); }
  function nextOfficeStart(ms, st) {
    var t = dayAt(ms, st.officeHours.start);
    if (t <= ms || !isOfficeDay(new Date(t), st)) {
      var d = new Date(t); do { d.setDate(d.getDate() + 1); } while (!isOfficeDay(d, st)); t = d.getTime();
    }
    return t;
  }
  /** BR-4.3/4.4: add office-hours minutes (Normal/Minor timers, approval reminders). */
  function addOfficeMinutes(start, minutes, st) {
    var t = start, left = minutes;
    for (var guard = 0; left > 0 && guard < 400; guard++) {
      if (isOffice(t, st)) {
        var end = dayAt(t, st.officeHours.end), avail = (end - t) / MIN;
        if (avail >= left) return t + left * MIN;
        left -= avail; t = end;
      } else t = nextOfficeStart(t, st);
    }
    return t;
  }
  /** BR-8.3: same time of day, n working days later (Mon–Sat, excluding public holidays). */
  function addWorkingDays(ms, n, st) {
    var d = new Date(ms);
    while (n > 0) { d.setDate(d.getDate() + 1); if (isOfficeDay(d, st)) n--; }
    return d.getTime();
  }

  /* =============== lookups =============== */
  function settings(co) { return S.settings(co); }
  function equipment(id) { var e = S.get('equipment', id); if (!e) throw err('NotFound', 'Unknown equipment ' + id); return e; }
  function staff(id) { return S.get('staff', id); }
  function nameOf(id) { if (id === 'system') return 'System'; var s = staff(id) || S.get('customerUsers', id); return s ? s.name : id; }
  function teamName(id) { var t = S.list('teams', { company: id.indexOf('T-') === 0 ? teamCo(id) : 'THR' }).filter(function (x) { return x.id === id; })[0]; return t ? t.name : id; }
  function teamCo(id) { return S.list('teams', { company: 'THR' }).some(function (t) { return t.id === id; }) ? 'THR' : 'BTK'; }
  function getWO(id, co) { var w = S.get('workOrders', id, { company: co }); if (!w) throw err('NotFound', 'Unknown work order ' + id); return w; }
  /** Active service contract for the unit at a moment (BR-2.1: a warranty alone is not a contract). */
  function contractFor(e, at) {
    if (!e.contractId) return null;
    var c = S.get('contracts', e.contractId, { company: e.servicingCompanyId });
    return c && c.startDay <= at && at <= c.endDay ? c : null;
  }
  function cur(w) { return w.assignments[w.assignments.length - 1] || null; }
  function curTeam(w) { var a = cur(w); return a ? a.teamId : null; }
  function hasFlag(w, type) { return w.flags.some(function (f) { return f.type === type; }); }
  function dropFlag(w, type) { w.flags = w.flags.filter(function (f) { return f.type !== type; }); }
  function role(userId, co) { var s = staff(userId); return s && s.companies.indexOf(co) > -1 ? S.effectiveRole(s.role) : null; }   // 3.27: coordinator = Manager/Owner rights in the critique version
  function isOffice_(userId, co) { var r = role(userId, co); return r === 'dispatcher' || r === 'manager'; }
  function isCustomerOf(userId, w) {
    var u = S.get('customerUsers', userId);
    return !!u && u.status === 'verified' && u.links.some(function (l) { return l.companyId === w.companyId && l.siteIds.indexOf(w.siteId) > -1; });
  }

  /* =============== deadlines (derived, never stored — data-model §3) =============== */
  function ackDueFor(w, a) {                                                                        // BR-4.1–4.4, BR-10.3
    var st = settings(w.companyId), lim = st.ackLimitMin[w.urgency];
    var due = w.urgency === 'Urgent' ? a.assignedAt + lim * MIN : addOfficeMinutes(a.assignedAt, lim, st);
    return a.graceUntil ? Math.max(due, a.graceUntil) : due;
  }
  function ackDue(w) { var a = cur(w); return w.source === 'fault' && a && a.outcome === 'pending' && w.status === 'ASSIGNED' ? ackDueFor(w, a) : null; }
  function responseStart(w) {                                                                       // BR-6.1
    var ap = w.events.filter(function (e) { return e.from === 'PENDING_APPROVAL' && e.to === 'ASSIGNED'; })[0];
    return ap ? ap.at : w.reportedAt;
  }
  function responseTargetHours(w) {                                                                 // BR-6.2
    var st = settings(w.companyId), c = contractFor(equipment(w.equipmentId), w.reportedAt);
    var base = c ? c.slaHours : st.noContractResponseHours;
    return w.urgency === 'Urgent' ? Math.min(base, st.urgentResponseHours) : base;
  }
  function onSiteAt(w) { var e = w.events.filter(function (x) { return x.to === 'ON_SITE'; })[0]; return e ? e.at : null; }
  function responseDue(w) { return responseStart(w) + responseTargetHours(w) * 3600000; }
  function completedAt(w) { var e = w.events.filter(function (x) { return x.to === 'COMPLETED'; }).pop(); return e ? e.at : null; }
  function autoCloseAt(w) { var c = completedAt(w); return c == null ? null : addWorkingDays(c, settings(w.companyId).autoCloseWorkingDays, settings(w.companyId)); }
  function timerState(remainingMs, totalMs, co) {                                                   // BR-4.5
    if (remainingMs < 0) return 'breach';
    return remainingMs <= totalMs * settings(co).timerWarnAt ? 'warn' : 'ok';
  }

  /* =============== team choice (BR-3) =============== */
  /** BR-3.7: team.unavailable = { until, reason, by, at } — unavailable while at < until. */
  function teamAvailableAt(co, tid, at) { var t = S.get('teams', tid, { company: co, day: at }); return !(t && t.unavailable && at < t.unavailable.until) && !(t && !t.memberIds.length); }   // 3.25: no crew that day = unavailable
  function statusAt(w, t) { var s = null; w.events.forEach(function (e) { if (e.at <= t && e.kind == null) s = e.to; }); return s; }
  function teamAt(w, t) { var a = w.assignments.filter(function (x) { return x.assignedAt <= t; }); return a.length ? a[a.length - 1].teamId : null; }
  /** opts: { at, historical: true } — historical = loads as they were at `at` (used by checkSeed). */
  function pickTeam(w, opts) {
    opts = opts || {};
    var co = w.companyId, at = opts.at != null ? opts.at : C.now(), st = settings(co);
    var wos = S.list('workOrders', { company: co }), teams = S.list('teams', { company: co, where: function (t) { return t.active; } });
    var missed = (opts.missed || w.assignments.filter(function (a) { return a.outcome === 'missed'; }).map(function (a) { return a.teamId; }));
    function load(tid) {
      return wos.filter(function (x) {
        if (x.id === w.id) return false;
        return opts.historical ? countsForLoad(x, statusAt(x, at)) && teamAt(x, at) === tid : countsForLoad(x, x.status) && curTeam(x) === tid;
      }).length;
    }
    function lastAssigned(tid) {
      var t = -Infinity; wos.forEach(function (x) { x.assignments.forEach(function (a) { if (a.teamId === tid && a.assignedAt < at && a.assignedAt > t) t = a.assignedAt; }); }); return t;
    }
    var c = contractFor(equipment(w.equipmentId), at), off = function (tid) { return !teamAvailableAt(co, tid, at); };   // BR-3.7
    if (c && missed.indexOf(c.teamId) < 0 && !off(c.teamId) && load(c.teamId) < st.teamCapacity) return { teamId: c.teamId, reason: 'contract', loads: {} };   // BR-3.2
    var eligible = teams.filter(function (t) { return missed.indexOf(t.id) < 0 && !off(t.id); });
    if (!eligible.length) return { teamId: null, reason: 'noEligible' };                                                                     // BR-3.5
    eligible.sort(function (a, b) { return (load(a.id) - load(b.id)) || (lastAssigned(a.id) - lastAssigned(b.id)) || (a.id < b.id ? -1 : 1); }); // BR-3.3
    var p = eligible[0];
    return { teamId: p.id, reason: c ? (missed.indexOf(c.teamId) > -1 ? 'reassign' : off(c.teamId) ? 'contractUnavailable' : 'contractFull') : 'noContract', allFull: load(p.id) >= st.teamCapacity, contractTeam: c ? c.teamId : null }; // BR-3.4
  }

  /* =============== mutation helpers =============== */
  var outbox = [];
  /** BR-11. `type` tags customer notifications so notify.js can decide which ones also go by email (J T 261004: key moments only). */
  function notify(w, to, text, at, type) { outbox.push({ companyId: w.companyId, at: at || C.now(), to: to, woId: w.id, text: text, type: type || null, readBy: [] }); }
  function siteContacts(w) {
    return S.list('customerUsers', { where: function (u) { return u.status === 'verified' && u.links.some(function (l) { return l.companyId === w.companyId && l.siteIds.indexOf(w.siteId) > -1; }); } }).map(function (u) { return u.id; });
  }
  function notifyCustomer(w, text, at, type) { (/^U-/.test(w.reportedBy || '') ? [w.reportedBy] : siteContacts(w)).forEach(function (id) { notify(w, 'user:' + id, text, at, type); }); }
  function flush() { var q = outbox; outbox = []; q.forEach(function (n) { S.save('notifications', n, { by: 'system', company: n.companyId }); }); }
  function ev(w, at, to, actor, note, kind) { var e = { at: at, from: w.status, to: to, actor: actor, note: note || '' }; if (kind) e.kind = kind; w.events.push(e); if (!kind) w.status = to; }
  function note(w, at, actor, text, kind) { w.events.push({ at: at, from: w.status, to: w.status, actor: actor, note: text, kind: kind || 'note' }); }
  function save(w, ctx) { var r = S.save('workOrders', w, ctx); flush(); return r; }
  function systemReassignments(w) { return w.assignments.filter(function (a, i) { return i > 0 && a.assignedBy === 'system'; }).length; }

  function assignTo(w, teamId, at, by, text) {                                                       // BR-3.6
    w.assignments.push({ teamId: teamId, assignedAt: at, assignedBy: by, ackAt: null, outcome: 'pending' });
    ev(w, at, 'ASSIGNED', by, text || 'Assigned to ' + teamName(teamId));
    notify(w, 'team:' + teamId, 'New job ' + w.id + ' — acknowledge within ' + settings(w.companyId).ackLimitMin[w.urgency] + ' min', at);
    notifyCustomer(w, w.id + ': ' + teamName(teamId) + ' assigned — awaiting confirmation', at, 'assigned');
  }
  function toManualQueue(w, at, why) {                                                              // BR-3.5, BR-5.3
    if (!hasFlag(w, 'manualQueue')) w.flags.push({ type: 'manualQueue', at: at });
    if (w.status !== 'ESCALATED') ev(w, at, 'ESCALATED', 'system', why);
    notify(w, 'role:dispatcher', w.id + ' needs a team — ' + why, at);
    notify(w, 'role:manager', w.id + ' needs a team — ' + why, at);
  }
  function autoAssign(w, at, prefix) {
    var p = pickTeam(w, { at: at });
    if (!p.teamId) { toManualQueue(w, at, 'No eligible team left'); return; }
    var n = systemReassignments(w) + (w.assignments.length ? 1 : 0);
    var why = p.reason === 'contract' ? 'Contract team ' + teamName(p.teamId)
      : p.reason === 'contractFull' ? 'Contract team ' + teamName(p.contractTeam) + ' at capacity → least-busy ' + teamName(p.teamId)
      : p.reason === 'contractUnavailable' ? 'Contract team ' + teamName(p.contractTeam) + ' unavailable → least-busy ' + teamName(p.teamId)
      : p.reason === 'reassign' ? 'Reassignment ' + n + ' of ' + settings(w.companyId).maxAutoReassign + ' → least-busy ' + teamName(p.teamId)
      : 'No contract team → least-busy ' + teamName(p.teamId);
    assignTo(w, p.teamId, at, 'system', (prefix ? prefix + ' · ' : '') + why);
    if (p.allFull) { notify(w, 'role:dispatcher', 'All teams over capacity — ' + w.id + ' given to ' + teamName(p.teamId), at); notify(w, 'role:manager', 'All teams over capacity', at); }
  }
  function mustOffice(userId, co, what) { if (!isOffice_(userId, co)) throw err('PermissionError', 'Only a dispatcher or Manager/Owner can ' + what + '.'); }
  /** BR-18.12 (J T 261016): only the Manager/Owner amends a maintenance visit (team, date, new-date requests, cancel); dispatchers view + add notes. */
  function mustPMAmend(userId, co, what) { if (role(userId, co) !== 'manager') throw err('PermissionError', 'Only the Manager/Owner can ' + what + ' (BR-18.12).'); }

  /* =============== public actions =============== */
  var R = {};
  /** 3.15: units a job covers — a visit can cover several (w.equipmentIds); older jobs have one (w.equipmentId). */
  function unitsOf(w) { return w.equipmentIds && w.equipmentIds.length ? w.equipmentIds.slice() : [w.equipmentId]; }
  R.unitsOf = unitsOf;
  R.covers = function (w, eqId) { return unitsOf(w).indexOf(eqId) > -1; };

  /** BR-1: customer reports a fault. If the unit already has an open job and confirmDifferentFault is not set,
      returns { needsConfirm: true, openWorkOrders } so the app can show the reminder (BR-1.8/1.9). */
  R.reportFault = function (i) {
    R.tick();
    var u = S.get('customerUsers', i.userId);
    if (!u || u.status !== 'verified') throw rule('BR-1.1', 'Only a verified customer can report a fault');
    var e = equipment(i.equipmentId), co = e.servicingCompanyId, st = settings(co);
    if (!u.links.some(function (l) { return l.companyId === co && l.siteIds.indexOf(e.siteId) > -1; })) throw rule('BR-12.4', 'This unit is not on your sites');
    var tags = (S.ref('equipmentTypes').filter(function (t) { return t.code === e.typeCode; })[0] || { problemTags: [] }).problemTags;
    var urgency = i.urgency || 'Normal';
    if (!i.problemTags || !i.problemTags.length || i.problemTags.some(function (t) { return tags.indexOf(t) < 0; })) throw rule('BR-1.3', 'Pick at least one problem from the list for this equipment');
    if (!i.description || i.description.trim().length < 10) throw rule('BR-1.3', 'Describe the fault (at least 10 characters)');
    if (URGENCY.indexOf(urgency) < 0) throw rule('BR-1.3', 'Unknown urgency');
    if (urgency === 'Urgent' && (!i.urgentReason || i.urgentReason.trim().length < 5)) throw rule('BR-1.13', 'Say why it is urgent');
    if ((i.photos || []).length > st.maxPhotos) throw rule('BR-1.4', 'Up to ' + st.maxPhotos + ' photos');
    var open = S.list('workOrders', { company: co, where: function (w) { return w.equipmentId === e.id && w.source === 'fault' && NOT_OPEN.indexOf(w.status) < 0; } });   // BR-1.8: open FAULT jobs only (PM visits don't count)
    if (open.length && !i.confirmDifferentFault) return { needsConfirm: true, openWorkOrders: open };     // BR-1.8
    var now = C.now();
    var w = { id: S.nextId('workOrders', co), companyId: co, source: 'fault', equipmentId: e.id, siteId: e.siteId, customerId: e.customerId,
      reportedBy: u.id, reportedAt: now, urgency: urgency, problemTags: i.problemTags.slice(), description: i.description.trim(),
      preferredVisit: i.preferredVisit || 'ASAP', photos: (i.photos || []).slice(), status: null, assignments: [], events: [], flags: [], serviceReport: null };
    if (urgency === 'Urgent') w.urgentReason = i.urgentReason.trim();
    ev(w, now, 'REPORTED', u.id, 'Fault reported via app' + (w.urgentReason ? ' — URGENT: ' + w.urgentReason : ''));                                                 // BR-1.6
    if (open.length) w.flags.push({ type: 'sameEquipmentOpenWO', woId: open[0].id });                       // BR-1.11
    notify(w, 'user:' + u.id, 'Fault received — your job number is ' + w.id, now, 'received');
    notify(w, 'role:dispatcher', 'New fault ' + w.id + (open.length ? ' (same unit as ' + open[0].id + ')' : ''), now);
    if (!contractFor(e, now)) {                                                                              // BR-2.1
      ev(w, now, 'PENDING_APPROVAL', 'system', 'No active service contract' + (e.lastContractId ? ' (' + e.lastContractId + ' expired)' : ''));
      w.lastReminderAt = now;
      notify(w, 'role:manager', w.id + ' needs your approval — ' + e.tag + ' has no service contract', now);
      notify(w, 'user:' + u.id, w.id + ': awaiting service approval', now, 'approvalNeeded');
    } else autoAssign(w, now);                                                                               // BR-3
    return save(w, { by: u.id });
  };

  /** Step 3.26 (J T 261125): BR-1.14–1.16 — a fault the office keys in from a phone call, WhatsApp, email or walk-in.
      i = { userId (dispatcher/manager), company, channel, caller: { name, phone, email? }, calledAt (ms), equipmentId | unlisted: { siteId, areaId, description },
            urgency, urgentReason, problemTags, description, photos, confirmDifferentFault }
      Reported time = the call time (response target counts from it, BR-6.1); the acknowledgement timer starts at assignment (BR-4.2).
      Unit not listed → a stand-in unit at the chosen area; routed to the site's active contract team, else Manager/Owner approval. */
  R.CHANNELS = ['Phone', 'WhatsApp', 'Email', 'Walk-in'];
  R.unlistedTags = function () { return (S.ref('equipmentTypes').filter(function (t) { return t.code === 'UNL'; })[0] || { problemTags: ['Other'] }).problemTags; };
  R.officeReportFault = function (i) {
    R.tick();
    var co = i.company; mustOffice(i.userId, co, 'key in a fault');
    var now = C.now(), st = settings(co), e = null, site, area, ud, ct;
    if (R.CHANNELS.indexOf(i.channel) < 0) throw rule('BR-1.14', 'Pick how the customer reported it');
    var cl = i.caller || {}, nm = (cl.name || '').trim(), ph = (cl.phone || '').replace(/\s/g, ''), em = (cl.email || '').trim();
    if (nm.length < 2) throw rule('BR-1.14', 'Enter the caller’s name');
    if (!/^[689]\d{7}$/.test(ph)) throw rule('BR-1.14', 'Caller’s phone must be an 8-digit Singapore number');
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) throw rule('BR-1.14', 'The email address doesn’t look right');
    var at = Number(i.calledAt);
    if (!at) throw rule('BR-1.15', 'Enter when the customer called');
    if (at > now + 60000) throw rule('BR-1.15', 'The call time can’t be in the future');
    // BR-1.15 (J T 261206): no limit on how far back — only not in the future
    if (i.unlisted) {
      site = S.get('sites', i.unlisted.siteId); if (!site) throw rule('BR-1.16', 'Pick the site');
      area = S.get('areas', i.unlisted.areaId); if (!area || area.siteId !== site.id) throw rule('BR-1.16', 'Pick the area at this site');
      ud = (i.unlisted.description || '').trim(); if (ud.length < 3) throw rule('BR-1.16', 'Describe the unit (e.g. “small chiller by the back door”)');
      if (!S.list('equipment', { withRetired: true, where: function (x) { return x.siteId === site.id && x.servicingCompanyId === co; } }).length &&
          !S.list('contracts', { company: co, where: function (c) { return c.siteIds.indexOf(site.id) > -1; } }).length) throw rule('BR-1.16', 'This site isn’t serviced by your company');
      ct = S.list('contracts', { company: co, where: function (c) { return c.siteIds.indexOf(site.id) > -1 && c.startDay <= now && now <= c.endDay; } })[0] || null;
    } else {
      e = equipment(i.equipmentId);
      if (e.servicingCompanyId !== co) throw rule('BR-19.3', 'That unit is serviced by the other company');
      site = S.get('sites', e.siteId);
    }
    var tags = e ? tagsFor(e) : R.unlistedTags(), urgency = i.urgency || 'Normal';
    if (!i.problemTags || !i.problemTags.length || i.problemTags.some(function (t) { return tags.indexOf(t) < 0; })) throw rule('BR-1.3', 'Pick at least one problem from the list for this equipment');
    if (!i.description || i.description.trim().length < 10) throw rule('BR-1.3', 'Describe the fault (at least 10 characters)');
    if (URGENCY.indexOf(urgency) < 0) throw rule('BR-1.3', 'Unknown urgency');
    if (urgency === 'Urgent' && (!i.urgentReason || i.urgentReason.trim().length < 5)) throw rule('BR-1.13', 'Say why it is urgent');
    if ((i.photos || []).length > st.maxPhotos) throw rule('BR-1.4', 'Up to ' + st.maxPhotos + ' photos');
    var open = e ? S.list('workOrders', { company: co, where: function (w) { return w.equipmentId === e.id && w.source === 'fault' && NOT_OPEN.indexOf(w.status) < 0; } }) : [];
    if (open.length && !i.confirmDifferentFault) return { needsConfirm: true, openWorkOrders: open };     // BR-1.8
    if (!e) {                                                                                                // stand-in unit (BR-1.16)
      var n = S.list('equipment', { withRetired: true, where: function (x) { return x.siteId === site.id && x.typeCode === 'UNL'; } }).length + 1, tag = site.code + '-UNL-' + String(n).padStart(2, '0');
      e = S.save('equipment', { id: 'EQ-' + tag, tag: tag, siteId: site.id, areaId: area.id, customerId: site.customerId, typeCode: 'UNL', typeName: 'Unit not listed', category: 'OTHER', checklist: null,
        brand: '—', servicingCompanyId: co, model: '—', serial: '—', label: ud, capacity: '—', fuel: '—', power: '—', refrigerant: null, location: area.name + ' · ' + ud + ' (' + area.level + ')',
        installedDay: null, warrantyEndDay: null, contractId: ct ? ct.id : null, lastContractId: null, profilePhoto: null, photos: [], unlisted: true }, { by: i.userId });
    }
    var who = S.get('staff', i.userId);
    var w = { id: S.nextId('workOrders', co), companyId: co, source: 'fault', equipmentId: e.id, siteId: site.id, customerId: site.customerId,
      reportedBy: i.userId, reportedAt: at, channel: i.channel, caller: { name: nm, phone: ph, email: em || null }, enteredAt: now, enteredBy: i.userId,
      urgency: urgency, problemTags: i.problemTags.slice(), description: i.description.trim(), preferredVisit: i.preferredVisit || 'ASAP', photos: (i.photos || []).slice(),
      status: null, assignments: [], events: [], flags: [], serviceReport: null };
    if (urgency === 'Urgent') w.urgentReason = i.urgentReason.trim();
    var hm = function (ms) { var d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    ev(w, at, 'REPORTED', i.userId, 'Reported by ' + i.channel + ' — ' + nm + ' ' + ph + ' · keyed in by ' + (who ? who.name : i.userId) + ' at ' + hm(now) + (w.urgentReason ? ' — URGENT: ' + w.urgentReason : ''));
    if (open.length) w.flags.push({ type: 'sameEquipmentOpenWO', woId: open[0].id });                       // BR-1.11
    if (e.unlisted) w.flags.push({ type: 'unitToIdentify', at: now });
    notifyCustomer(w, 'Fault received (by ' + i.channel + ') — your job number is ' + w.id, now, 'received');   // app users on this site
    if (em) notify(w, 'caller:' + w.id, 'Fault received — your job number is ' + w.id, now, 'received');     // optional email to the caller
    notify(w, 'role:dispatcher', 'New fault ' + w.id + ' (by ' + i.channel + ')' + (open.length ? ' (same unit as ' + open[0].id + ')' : ''), now);
    if (!contractFor(e, now)) {                                                                              // BR-2.1
      ev(w, now, 'PENDING_APPROVAL', 'system', 'No active service contract' + (e.lastContractId ? ' (' + e.lastContractId + ' expired)' : '') + (e.unlisted ? ' at this site — unit not listed' : ''));
      w.lastReminderAt = now;
      notify(w, 'role:manager', w.id + ' needs your approval — ' + e.tag + ' has no service contract', now);
      notifyCustomer(w, w.id + ': awaiting service approval', now, 'approvalNeeded');
    } else autoAssign(w, now, e.unlisted ? 'Unit not listed — site contract team' : '');               // BR-3
    return save(w, { by: i.userId });
  };

  /** BR-1.9 "Same problem — add an update": note + photos on the open job, no new WO. */
  R.addCustomerUpdate = function (woId, co, userId, text, photos) {
    var w = getWO(woId, co); if (!isCustomerOf(userId, w)) throw err('PermissionError', 'Not your job.');
    note(w, C.now(), userId, text, 'customerUpdate'); w.photos = w.photos.concat(photos || []);
    notify(w, 'role:dispatcher', woId + ': customer added an update'); if (curTeam(w)) notify(w, 'team:' + curTeam(w), woId + ': customer added an update');
    return save(w, { by: userId });
  };

  /** BR-2.3 approve → auto-assign least-busy team; ack timer starts now. */
  R.approve = function (woId, co, userId, text) {
    R.tick();
    if (role(userId, co) !== 'manager') throw err('PermissionError', 'Only the Manager/Owner can approve (BR-2.2).');
    var w = getWO(woId, co); if (w.status !== 'PENDING_APPROVAL') throw rule('BR-2.3', 'Not waiting for approval');
    var now = C.now(); autoAssign(w, now, 'Approved by ' + nameOf(userId) + (text ? ' (' + text + ')' : ''));
    return save(w, { by: userId });
  };
  /** BR-2.4 decline with a reason. */
  R.decline = function (woId, co, userId, reason) {
    if (role(userId, co) !== 'manager') throw err('PermissionError', 'Only the Manager/Owner can decline (BR-2.2).');
    if (!reason || !reason.trim()) throw rule('BR-2.4', 'A reason is required');
    var w = getWO(woId, co); if (w.status !== 'PENDING_APPROVAL') throw rule('BR-2.4', 'Not waiting for approval');
    var now = C.now(); ev(w, now, 'DECLINED', userId, reason.trim());
    notifyCustomer(w, w.id + ' not accepted: ' + reason.trim(), now, 'declined');
    return save(w, { by: userId });
  };

  /** BR-4.6 acknowledge: any member of the assigned team (exempt from locks, BR-17.5) or a dispatcher on their behalf (note required). */
  R.acknowledge = function (woId, co, userId, text) {
    R.tick();
    var w = getWO(woId, co), a = cur(w), s = staff(userId);
    if (w.status !== 'ASSIGNED' || !a || a.outcome !== 'pending') throw rule('BR-4.6', 'This job is no longer waiting for acknowledgement (status ' + w.status + ')');
    var isTeam = s && s.role === 'technician' && s.teamId === a.teamId, onBehalf = isOffice_(userId, co);
    if (!isTeam && !onBehalf) throw err('PermissionError', 'Only the assigned team or a dispatcher can acknowledge.');
    var tm = S.get('teams', a.teamId, { company: co });
    if (isTeam && tm && tm.leaderId && tm.leaderId !== userId) throw err('PermissionError', 'Only today’s team leader (' + nameOf(tm.leaderId) + ') can acknowledge (BR-4.6, J T 261125).');
    if (onBehalf && !isTeam && (!text || !text.trim())) throw rule('BR-4.6', 'Add a note when acknowledging for the team');
    var now = C.now(); a.ackAt = now; a.outcome = 'acknowledged';
    ev(w, now, 'ACKNOWLEDGED', userId, onBehalf && !isTeam ? 'Acknowledged on behalf of ' + teamName(a.teamId) + ': ' + text.trim() : 'Job acknowledged');
    notifyCustomer(w, w.id + ': ' + teamName(a.teamId) + ' confirmed', now, 'acknowledged');
    return save(w, { by: userId, exempt: isTeam });
  };

  /** BR-7.1/7.2 team steps. */
  var STEPS = { SCHEDULED: ['EN_ROUTE'], ACKNOWLEDGED: ['EN_ROUTE'],                                  // BR-7.1 (J T 261015): EN ROUTE can't be skipped
                 EN_ROUTE: ['ON_SITE'], ON_SITE: ['IN_PROGRESS'], IN_PROGRESS: ['AWAITING_PARTS'], AWAITING_PARTS: ['IN_PROGRESS'] };
  R.nextSteps = function (w) { return (STEPS[w.status] || []).concat(w.status === 'IN_PROGRESS' ? ['COMPLETED'] : []); };
  R.teamStep = function (woId, co, userId, to, text) {
    R.tick();
    var w = getWO(woId, co), s = staff(userId);
    if (!(s && s.role === 'technician' && s.teamId === curTeam(w)) && !isOffice_(userId, co)) throw err('PermissionError', 'Only the assigned team or a dispatcher can update this job (BR-7.3).');
    if ((STEPS[w.status] || []).indexOf(to) < 0) throw rule('BR-7.1', 'Cannot go from ' + w.status + ' to ' + to);
    if (to === 'AWAITING_PARTS' && (!text || !text.trim())) throw rule('BR-7.2', 'Say which part(s) are needed');
    var now = C.now(), pm = w.source === 'scheduled'; ev(w, now, to, userId, text || '');
    if (to === 'EN_ROUTE') notifyCustomer(w, w.id + ': technician on the way', now, pm ? 'pmUpdate' : 'enRoute');                 // PM: in-app only (P6)
    if (to === 'ON_SITE') notifyCustomer(w, w.id + ': technician on site' + (pm ? ' for the maintenance visit' : ''), now, pm ? 'pmUpdate' : 'onSite');
    if (to === 'AWAITING_PARTS') { notifyCustomer(w, w.id + ': waiting for parts', now, pm ? 'pmUpdate' : 'awaitingParts'); notify(w, 'role:dispatcher', w.id + ' awaiting parts: ' + text.trim(), now); }
    return save(w, { by: userId });
  };

  /** BR-7.4 complete with service report; BR-8.1 signature recorded (job stays COMPLETED until the customer confirms); BR-8.2 person present instead. */
  R.complete = function (woId, co, userId, rep) {
    R.tick();
    var w = getWO(woId, co), s = staff(userId);
    if (!(s && s.role === 'technician' && s.teamId === curTeam(w)) && !isOffice_(userId, co)) throw err('PermissionError', 'Only the assigned team can complete this job.');
    var tmC = S.get('teams', curTeam(w), { company: co });
    if (s && s.role === 'technician' && tmC && tmC.leaderId && tmC.leaderId !== userId) throw err('PermissionError', 'Only today’s team leader (' + nameOf(tmC.leaderId) + ') can complete and sign the report (BR-7.4, J T 261125).');
    var pm = w.source === 'scheduled'; rep = rep || {};
    if (w.status !== 'IN_PROGRESS') throw rule('BR-7.4', 'Start work before completing');
    var now = C.now(), lists = S.ref('checklists') || {};
    // 3.15 (J T 261125): one SR02 report per visit — a check-list sheet per unit (✓ done · N/A · ⚠ defect + remark), before/after photos
    var units = (rep.units || []).map(function (u) {
      var e = equipment(u.equipmentId);
      if (e.siteId !== w.siteId || e.servicingCompanyId !== co) throw rule('BR-7.8', e.tag + ' is not at this site');
      var cl = e.checklist && lists[e.checklist], items = (u.items || []).map(function (x) { return { id: x.id, state: x.state || 'na', remark: (x.remark || '').trim() }; });
      items.forEach(function (x) {
        if (['done', 'na', 'defect'].indexOf(x.state) < 0) throw rule('BR-7.8', 'Unknown check-list state');
        if (cl && !cl.items.some(function (t) { return t.id === x.id; })) throw rule('BR-7.8', 'Unknown check-list item ' + x.id + ' for ' + e.tag);
        if (x.state === 'defect' && x.remark.length < 3) throw rule('BR-7.8', e.tag + ': describe each defect found');
      });
      if (pm && cl && !items.some(function (x) { return x.state === 'done'; })) throw rule('BR-18.6', e.tag + ': tick the check-list items done');
      if (pm && !cl && !(u.remarks || '').trim()) throw rule('BR-18.6', e.tag + ': add remarks (no check list for this unit)');
      return { equipmentId: e.id, checklist: cl ? e.checklist : null, items: items, remarks: (u.remarks || '').trim(), photos: (u.photos || []).slice() };
    });
    if (pm) { var missing = unitsOf(w).filter(function (id) { return !units.some(function (u) { return u.equipmentId === id; }); });
      if (missing.length) throw rule('BR-18.6', 'Fill in the check list for every unit of the visit (' + missing.map(function (id) { return equipment(id).tag; }).join(', ') + ')'); }
    var findings = (rep.findings || rep.workPerformed || '').trim();
    if (!pm && (!rep.tasks || !rep.tasks.length) && !findings) throw rule('BR-7.4', 'List at least one task performed');
    if (!pm && (!rep.tasks || !rep.tasks.length) && !units.length) throw rule('BR-7.4', 'List at least one task performed');
    if (!findings) throw rule(pm ? 'BR-18.6' : 'BR-7.4', pm ? 'Record the work done and findings' : 'Add the findings');
    if (!(rep.signedBy && rep.signatureFile) && !(rep.presentName && rep.presentName.trim())) throw rule('BR-8.2', 'Get the customer’s signature and name, or name the person present');
    var techIds = (rep.technicianIds && rep.technicianIds.length ? rep.technicianIds : [userId]).filter(function (id, k, a) { return a.indexOf(id) === k; });
    techIds.forEach(function (id) { var t = staff(id); if (!t || t.role !== 'technician' || t.companies.indexOf(co) < 0) throw rule('BR-7.8', 'Service by: ' + nameOf(id) + ' is not a ' + co + ' technician'); });
    var tIn = rep.timeIn != null ? +rep.timeIn : (onSiteAt(w) || null), tOut = rep.timeOut != null ? +rep.timeOut : now;
    if (tIn != null && (tIn > tOut || tOut > now + 60000)) throw rule('BR-7.8', 'Time in must be before time out, and not in the future');
    // BR-8.5 v2 (J T 261206): no NRIC/FIN — Thrust's current report has none; sign-off = name + signature (or person present)
    var id = S.nextId(pm ? 'maintenanceReports' : 'serviceReports', co);
    w.serviceReport = { id: id, kind: pm ? 'maintenance' : 'service', at: now, technicianId: userId, technicianIds: techIds, tasks: (rep.tasks || []).slice(), partsUsed: (rep.partsUsed || []).slice(), findings: findings,
      followUp: (rep.followUp || '').trim(), readings: (rep.readings || []).slice(), files: (rep.files || rep.photos || []).slice(), units: units, timeIn: tIn, timeOut: tOut,
      quotationRef: (rep.quotationRef || '').trim(), poRef: (rep.poRef || '').trim(), signedBy: rep.signedBy ? rep.signedBy.trim() : null,
      signatureFile: rep.signatureFile || null, presentName: rep.signedBy ? null : (rep.presentName || '').trim(), billing: [] };
    units.forEach(function (u) { if (unitsOf(w).indexOf(u.equipmentId) < 0) { w.equipmentIds = unitsOf(w).concat(u.equipmentId); } });   // fault: units added on site
    ev(w, now, 'COMPLETED', userId, (pm ? 'Maintenance report ' : 'Service report ') + id + ' issued');
    // BR-8.1 (J T 261015): signing no longer closes the job — the customer always confirms in the app (or BR-8.3 auto-close)
    notifyCustomer(w, w.id + ' completed — please confirm report ' + id + ' within ' + settings(co).autoCloseWorkingDays + ' working days', now, 'completed');
    notify(w, 'role:dispatcher', w.id + ' completed', now);
    units.forEach(function (u) { var d = u.items.filter(function (x) { return x.state === 'defect'; }); if (d.length) notify(w, 'role:dispatcher', w.id + ': ' + d.length + ' defect(s) found on ' + equipment(u.equipmentId).tag + ' — consider a follow-up', now); });
    return save(w, { by: userId });
  };
  /** 3.15: "For internal use only" — the office ticks Warranty / Free of charge / Follow-up quotation / Bill on a completed report. */
  R.BILLING = { warranty: 'Warranty coverage', foc: 'Free of charges', quotation: 'Follow-up quotation', bill: 'Bill' };
  R.setBilling = function (woId, co, userId, codes) {
    mustOffice(userId, co, 'set the billing');
    var w = getWO(woId, co); if (!w.serviceReport) throw rule('BR-8.6', 'No report yet');
    codes = (codes || []).filter(function (c, k, a) { return R.BILLING[c] && a.indexOf(c) === k; });
    var was = (w.serviceReport.billing || []).map(function (c) { return R.BILLING[c]; }).join(', ') || 'none', now_ = codes.map(function (c) { return R.BILLING[c]; }).join(', ') || 'none';
    if (was === now_) throw rule('BR-8.6', 'Nothing was changed');
    w.serviceReport.billing = codes;
    note(w, C.now(), userId, 'Billing (internal): ' + was + ' → ' + now_, 'billing');
    return save(w, { by: userId });
  };


  /** BR-8.1 customer confirms the report in the app → CLOSED. */
  R.confirmReport = function (woId, co, userId) {
    R.tick();
    var w = getWO(woId, co); if (!isCustomerOf(userId, w)) throw err('PermissionError', 'Not your job.');
    if (w.status !== 'COMPLETED' || hasFlag(w, 'disputed')) throw rule('BR-8.1', 'Nothing to confirm');
    ev(w, C.now(), 'CLOSED', userId, 'Report confirmed by customer');
    return save(w, { by: userId });
  };
  /** BR-8.4 dispute within the window; the dispatcher then reopens or rejects. */
  R.dispute = function (woId, co, userId, reason) {
    R.tick();
    var w = getWO(woId, co); if (!isCustomerOf(userId, w)) throw err('PermissionError', 'Not your job.');
    if (w.status !== 'COMPLETED') throw rule('BR-8.4', 'Only a completed job can be disputed');
    if (!reason || !reason.trim()) throw rule('BR-8.4', 'Say what is wrong');
    var now = C.now(); w.flags.push({ type: 'disputed', at: now, by: userId, reason: reason.trim() });
    note(w, now, userId, 'Customer dispute: ' + reason.trim(), 'dispute');
    ['role:dispatcher', 'role:manager', 'team:' + curTeam(w)].forEach(function (to) { notify(w, to, w.id + ' disputed: ' + reason.trim(), now); });
    return save(w, { by: userId });
  };
  R.resolveDispute = function (woId, co, userId, reopen, reason) {
    mustOffice(userId, co, 'resolve a dispute');
    var w = getWO(woId, co); if (!hasFlag(w, 'disputed')) throw rule('BR-8.4', 'No open dispute');
    if (!reason || !reason.trim()) throw rule('BR-8.4', 'A reason is required');
    var now = C.now(); dropFlag(w, 'disputed');
    if (reopen) { ev(w, now, 'IN_PROGRESS', userId, 'Dispute accepted — reopened: ' + reason.trim()); notify(w, 'team:' + curTeam(w), w.id + ' reopened after dispute', now); }
    else ev(w, now, 'CLOSED', userId, 'Dispute rejected: ' + reason.trim());
    notifyCustomer(w, w.id + (reopen ? ' reopened' : ' closed') + ': ' + reason.trim(), now, 'disputeResolved');
    return save(w, { by: userId });
  };

  /** Dispatcher override (plan §3 rule 6, BR-5.4, BR-7.7): reassign / assign from the manual queue. Fresh timer. */
  R.reassign = function (woId, co, userId, teamId, reason) {
    R.tick(); mustOffice(userId, co, 'reassign a job');
    var w = getWO(woId, co), fromQueue = hasFlag(w, 'manualQueue');
    if (w.source === 'scheduled') {                                                                          // PM: change team, keep SCHEDULED (no ack timer)
      mustPMAmend(userId, co, 'change the team of a maintenance visit');
      if (PM_OPEN.indexOf(w.status) < 0) throw rule('BR-18.5', 'This visit cannot be moved to another team (status ' + w.status + ')');
      if (!S.get('teams', teamId, { company: co })) throw err('IsolationError', 'Team ' + teamId + ' is not in ' + co + '.');
      if (!teamAvailableAt(co, teamId, C.now())) throw rule('BR-3.7', teamName(teamId) + ' is marked unavailable — pick another team');
      if (!reason || !reason.trim()) throw rule('BR-9', 'A reason is required');
      var pa = cur(w); if (pa && pa.outcome === 'scheduled') pa.outcome = 'reassigned';
      w.assignments.push({ teamId: teamId, assignedAt: C.now(), assignedBy: userId, ackAt: null, outcome: 'scheduled' });
      note(w, C.now(), userId, 'PM visit moved to ' + teamName(teamId) + ' by ' + nameOf(userId) + ': ' + reason.trim(), 'reassigned');
      notify(w, 'team:' + teamId, 'PM visit ' + w.id + ' added to your schedule', C.now());
      return save(w, { by: userId });
    }
    if (['ASSIGNED', 'ESCALATED'].concat(LIVE).indexOf(w.status) < 0) throw rule('BR-9', 'This job cannot be reassigned (status ' + w.status + ')');
    if (!S.get('teams', teamId, { company: co })) throw err('IsolationError', 'Team ' + teamId + ' is not in ' + co + '.');
    if (!teamAvailableAt(co, teamId, C.now())) throw rule('BR-3.7', teamName(teamId) + ' is marked unavailable — pick another team');
    if (!fromQueue && (!reason || !reason.trim())) throw rule('BR-9', 'A reason is required');
    var a = cur(w); if (a && a.outcome === 'pending') a.outcome = 'reassigned';
    if (fromQueue) { dropFlag(w, 'manualQueue'); if (!hasFlag(w, 'wasManual')) w.flags.push({ type: 'wasManual' }); }
    assignTo(w, teamId, C.now(), userId, (fromQueue ? 'Assigned from manual queue by ' : 'Reassigned by ') + nameOf(userId) + (reason ? ': ' + reason.trim() : ''));
    return save(w, { by: userId });
  };

  /** BR-10 urgency change: dispatcher only, deadline recalculated, 5-min grace if already overdue. */
  R.changeUrgency = function (woId, co, userId, urgency, reason) {
    R.tick(); mustOffice(userId, co, 'change urgency');
    var w = getWO(woId, co);
    if (URGENCY.indexOf(urgency) < 0) throw rule('BR-10.1', 'Unknown urgency');
    if (NOT_OPEN.indexOf(w.status) > -1) throw rule('BR-10.1', 'Job is no longer open');
    if (!reason || !reason.trim()) throw rule('BR-10.1', 'A reason is required');
    var now = C.now(), was = w.urgency; w.urgency = urgency;
    var a = cur(w);
    if (w.status === 'ASSIGNED' && a && a.outcome === 'pending') {
      delete a.graceUntil;
      if (ackDueFor(w, a) <= now) a.graceUntil = now + 5 * MIN;                                             // BR-10.3
    }
    note(w, now, userId, 'Urgency ' + was + ' → ' + urgency + ': ' + reason.trim(), 'urgency');
    notifyCustomer(w, w.id + ': urgency changed to ' + urgency, now, 'urgency');
    if (curTeam(w)) notify(w, 'team:' + curTeam(w), w.id + ': urgency changed to ' + urgency, now);
    return save(w, { by: userId });
  };

  /** BR-9.1/9.2 cancel. Customer: before acknowledgement, not while ESCALATED (J T). Office: before COMPLETED, reason required. */
  R.cancel = function (woId, co, userId, reason) {
    R.tick();
    var w = getWO(woId, co), office = isOffice_(userId, co);
    if (office) {
      if (w.source === 'scheduled') mustPMAmend(userId, co, 'cancel a maintenance visit');
      if (NOT_OPEN.indexOf(w.status) > -1) throw rule('BR-9.2', 'Job is no longer open');
      if (!reason || !reason.trim()) throw rule('BR-9.2', 'A reason is required');
    } else {
      if (!isCustomerOf(userId, w)) throw err('PermissionError', 'Not your job.');
      if (['REPORTED', 'PENDING_APPROVAL', 'ASSIGNED'].indexOf(w.status) < 0) throw rule('BR-9.1', w.status === 'ESCALATED' ? 'Please contact us — the job is being escalated' : 'Too late to cancel in the app');
    }
    var now = C.now(), a = cur(w); if (a && a.outcome === 'pending') a.outcome = 'cancelled';
    dropFlag(w, 'manualQueue');
    ev(w, now, 'CANCELLED', userId, (reason || '').trim() || 'Cancelled by customer');
    notifyCustomer(w, w.id + ' cancelled', now, 'cancelled'); if (a) notify(w, 'team:' + a.teamId, w.id + ' cancelled', now);
    return save(w, { by: userId });
  };

  /** BR-9.3 duplicate: merge into another open job of the same company. */
  R.markDuplicate = function (woId, co, userId, targetId, reason) {
    mustOffice(userId, co, 'mark a duplicate');
    var w = getWO(woId, co), t = getWO(targetId, co), now = C.now();
    if (woId === targetId) throw rule('BR-9.3', 'Pick a different job');
    if (NOT_OPEN.indexOf(w.status) > -1 || NOT_OPEN.indexOf(t.status) > -1) throw rule('BR-9.3', 'Both jobs must be open');
    note(t, now, userId, 'Merged from ' + w.id + ': ' + w.description, 'merged'); t.photos = t.photos.concat(w.photos);
    S.save('workOrders', t, { by: userId });
    var a = cur(w); if (a && a.outcome === 'pending') a.outcome = 'cancelled';
    dropFlag(w, 'manualQueue'); w.duplicateOf = targetId;
    ev(w, now, 'DUPLICATE', userId, 'Duplicate of ' + targetId + (reason ? ': ' + reason.trim() : ''));
    notifyCustomer(w, w.id + ' merged into ' + targetId, now, 'merged');
    return save(w, { by: userId });
  };

  /* =============== verifying customer sign-ups (BR-12.7–12.8, J T 261008) =============== */
  function cuser(id) { var u = S.get('customerUsers', id); if (!u) throw err('NotFound', 'Unknown customer user ' + id); return u; }
  function rejectedBy(u, co) { return (u.rejections || []).some(function (r) { return r.companyId === co; }); }
  /** Sites of a customer where this company services at least one unit (the ones a link may cover). */
  R.linkableSites = function (co, customerId) {
    var withUnits = {}; S.list('equipment', { where: function (e) { return e.customerId === customerId && e.servicingCompanyId === co; } }).forEach(function (e) { withUnits[e.siteId] = 1; });
    return S.list('sites', { where: function (s) { return s.customerId === customerId && withUnits[s.id]; } });
  };
  /** This company's verification queue: pending sign-ups it has not rejected (BR-12.2, 12.8). */
  R.signupQueue = function (co) { return S.list('customerUsers', { where: function (u) { return u.status === 'pending' && !rejectedBy(u, co); } }); };
  R.verifySignup = function (co, userId, cuId, customerId, siteIds) {
    mustOffice(userId, co, 'verify a customer');
    var u = cuser(cuId), now = C.now();
    if (u.status !== 'pending' || rejectedBy(u, co)) throw rule('BR-12.7', 'This sign-up is not waiting for ' + co);
    if (!S.get('customers', customerId)) throw rule('BR-12.7', 'Pick the customer');
    var ok = R.linkableSites(co, customerId).map(function (s) { return s.id; });
    if (!siteIds || !siteIds.length) throw rule('BR-12.7', 'Tick at least one site');
    if (siteIds.some(function (id) { return ok.indexOf(id) < 0; })) throw rule('BR-12.7', 'Only this customer’s sites that you service can be linked');
    u.links = (u.links || []).concat([{ companyId: co, customerId: customerId, siteIds: siteIds.slice(), linkedAt: now, linkedBy: userId }]);
    u.status = 'verified'; u.verifiedAt = now;
    S.save('customerUsers', u, { by: userId });
    S.save('notifications', { companyId: co, at: now, to: 'user:' + u.id, woId: null, text: 'Your account is verified — you can now see your equipment and report faults', type: 'verified', readBy: [] }, { by: userId, company: co });
    return S.get('customerUsers', u.id);
  };
  R.rejectSignup = function (co, userId, cuId, reason) {
    mustOffice(userId, co, 'reject a sign-up');
    var u = cuser(cuId), now = C.now();
    if (u.status !== 'pending' || rejectedBy(u, co)) throw rule('BR-12.8', 'This sign-up is not waiting for ' + co);
    if (!reason || !reason.trim()) throw rule('BR-12.8', 'A reason is required');
    u.rejections = (u.rejections || []).concat([{ companyId: co, at: now, by: userId, reason: reason.trim() }]);
    var all = S.list('companies').map(function (c) { return c.id; });
    if (all.every(function (c) { return rejectedBy(u, c); })) u.status = 'rejected';
    S.save('customerUsers', u, { by: userId });
    return S.get('customerUsers', u.id);
  };

  /* =============== office edits (BR-19, J T 261008) =============== */
  function tagsFor(e) { return (S.ref('equipmentTypes').filter(function (t) { return t.code === e.typeCode; })[0] || { problemTags: [] }).problemTags; }
  /** BR-19.1 internal note — staff only, never shown to the customer. */
  /** BR-19.5: a technician of the assigned team may add an update (note + optional photos) to an open job — staff only, lock-exempt. */
  R.addNote = function (woId, co, userId, text, photos) {
    var w = getWO(woId, co), s = staff(userId), tech = s && s.role === 'technician' && s.teamId === curTeam(w);
    if (!tech) mustOffice(userId, co, 'add a note');
    if (!text || text.trim().length < 3) throw rule(tech ? 'BR-19.5' : 'BR-19.1', 'Write the note (at least 3 characters)');
    if (tech && NOT_OPEN.indexOf(w.status) > -1) throw rule('BR-19.5', 'This job is closed — call the dispatcher');
    if ((photos || []).length > settings(co).maxPhotos) throw rule('BR-19.5', 'Up to ' + settings(co).maxPhotos + ' photos');
    var now = C.now();
    note(w, now, userId, text.trim(), tech ? 'techUpdate' : 'note');
    if (photos && photos.length) w.events[w.events.length - 1].photos = photos.slice();              // staff-only photos stay with the update
    if (tech) notify(w, 'role:dispatcher', w.id + ': update from ' + nameOf(userId), now);
    else if (NOT_OPEN.indexOf(w.status) < 0 && curTeam(w)) notify(w, 'team:' + curTeam(w), w.id + ': note from the office', now);
    return save(w, { by: userId, exempt: tech });
  };
  /** BR-19.2 edit details: { problemTags, description, preferredVisit, siteContact: { name, phone } | null }. Only the keys given are changed. */
  R.editDetails = function (woId, co, userId, ch) {
    mustOffice(userId, co, 'edit job details');
    var w = getWO(woId, co), now = C.now(), log = []; ch = ch || {};
    if (NOT_OPEN.indexOf(w.status) > -1) throw rule('BR-19.2', 'Job is no longer open');
    if ('problemTags' in ch) {
      var tags = tagsFor(equipment(w.equipmentId));
      if (!ch.problemTags || !ch.problemTags.length || ch.problemTags.some(function (t) { return tags.indexOf(t) < 0; })) throw rule('BR-19.2', 'Pick at least one problem from the list for this equipment');
      if (ch.problemTags.join('|') !== w.problemTags.join('|')) { log.push('Problems: ' + w.problemTags.join(', ') + ' → ' + ch.problemTags.join(', ')); w.problemTags = ch.problemTags.slice(); }
    }
    if ('description' in ch) {
      var d = (ch.description || '').trim(); if (d.length < 10) throw rule('BR-19.2', 'Describe the fault (at least 10 characters)');
      if (d !== w.description) { log.push('Description: "' + w.description + '" → "' + d + '"'); w.description = d; }
    }
    if ('preferredVisit' in ch) {
      var pv = (ch.preferredVisit || '').trim() || 'ASAP';
      if (pv !== (w.preferredVisit || 'ASAP')) { log.push('Preferred visit: ' + (w.preferredVisit || 'ASAP') + ' → ' + pv); w.preferredVisit = pv; }
    }
    if ('siteContact' in ch) {
      var sc = ch.siteContact, nm = sc ? (sc.name || '').trim() : '', ph = sc ? (sc.phone || '').replace(/\s/g, '') : '';
      if ((nm && !ph) || (!nm && ph)) throw rule('BR-19.2', 'Give both the contact name and phone, or neither');
      if (ph && !/^[689]\d{7}$/.test(ph)) throw rule('BR-19.2', 'Phone must be an 8-digit Singapore number');
      var was = w.siteContact ? w.siteContact.name + ' ' + w.siteContact.phone : 'none', now_ = nm ? nm + ' ' + ph : 'none';
      if (was !== now_) { log.push('Site contact: ' + was + ' → ' + now_); if (nm) w.siteContact = { name: nm, phone: ph }; else delete w.siteContact; }
    }
    if (!log.length) throw rule('BR-19.2', 'Nothing was changed');
    note(w, now, userId, log.join(' · '), 'edit');
    if (curTeam(w)) notify(w, 'team:' + curTeam(w), w.id + ': job details updated by the office', now);
    return save(w, { by: userId });
  };
  /** BR-19.3 wrong unit: before acknowledgement, same site + same company; intake runs again for the new unit. */
  R.changeEquipment = function (woId, co, userId, equipmentId, problemTags, reason) {
    R.tick(); mustOffice(userId, co, 'change the unit');
    var w = getWO(woId, co), e = equipment(equipmentId), old = equipment(w.equipmentId), now = C.now(), a = cur(w);
    if (w.source !== 'fault') throw rule('BR-19.3', 'Only a fault job can be moved to another unit');
    var before = w.status === 'PENDING_APPROVAL' || w.status === 'ESCALATED' || (w.status === 'ASSIGNED' && a && a.outcome === 'pending');
    if (!before && !old.unlisted) throw rule('BR-19.3', 'Too late — the team has already acknowledged this job');
    if (FINAL.indexOf(w.status) > -1 || w.status === 'COMPLETED') throw rule('BR-19.3', 'This job is finished');
    if (e.id === old.id) throw rule('BR-19.3', 'Pick a different unit');
    if (e.siteId !== w.siteId) throw rule('BR-19.3', 'Pick a unit at the same site');
    if (e.servicingCompanyId !== co) throw rule('BR-19.3', 'That unit is serviced by the other company — the customer needs to report it on that unit');
    if (!reason || !reason.trim()) throw rule('BR-19.3', 'A reason is required');
    var tags = tagsFor(e), pt = problemTags && problemTags.length ? problemTags : w.problemTags;
    if (old.unlisted && !(problemTags && problemTags.length)) { pt = pt.filter(function (t) { return tags.indexOf(t) > -1; }); if (!pt.length) pt = ['Other']; }   // step 3.26: keep what fits the identified unit
    if (pt.some(function (t) { return tags.indexOf(t) < 0; })) throw rule('BR-19.3', 'Pick the problems again for the new unit');
    if (old.unlisted) S.save('equipment', Object.assign({}, old, { retired: true, retiredAt: now, replacedBy: e.id }), { by: userId });   // stand-in no longer listed
    if (old.unlisted && !before) {                                                                    // identified after the team acknowledged: same team carries on
      dropFlag(w, 'unitToIdentify'); dropFlag(w, 'sameEquipmentOpenWO');
      w.equipmentId = e.id; w.problemTags = pt.slice();
      note(w, now, userId, 'Unit identified ' + old.tag + ' → ' + e.tag + ': ' + reason.trim(), 'unitChanged');
      if (curTeam(w)) notify(w, 'team:' + curTeam(w), w.id + ': unit identified as ' + e.tag, now);
      return save(w, { by: userId });
    }
    dropFlag(w, 'unitToIdentify');
    if (a && a.outcome === 'pending') a.outcome = 'reassigned';
    dropFlag(w, 'manualQueue'); dropFlag(w, 'sameEquipmentOpenWO');
    w.equipmentId = e.id; w.problemTags = pt.slice();                                       // response flags kept: the customer's wait still counts
    note(w, now, userId, 'Unit changed ' + old.tag + ' → ' + e.tag + ': ' + reason.trim(), 'unitChanged');
    var open = S.list('workOrders', { company: co, where: function (x) { return x.id !== w.id && x.equipmentId === e.id && x.source === 'fault' && NOT_OPEN.indexOf(x.status) < 0; } });
    if (open.length) w.flags.push({ type: 'sameEquipmentOpenWO', woId: open[0].id });
    if (!contractFor(e, now)) {                                                                              // BR-2.1 again for the new unit
      if (w.status !== 'PENDING_APPROVAL') { ev(w, now, 'PENDING_APPROVAL', 'system', 'No active service contract for ' + e.tag); notify(w, 'role:manager', w.id + ' needs your approval — ' + e.tag + ' has no service contract', now); }
      w.lastReminderAt = now;
    } else autoAssign(w, now, 'Unit changed to ' + e.tag);
    return save(w, { by: userId });
  };

  /* =============== preventive maintenance (BR-18) =============== */
  function endOfDay(ms) { var d = new Date(ms); d.setHours(24, 0, 0, 0); return d.getTime(); }
  function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function pmReminderAt(visit, st) { var d = new Date(visit); do { d.setDate(d.getDate() - 1); } while (!isOfficeDay(d, st)); d.setHours(10, 0, 0, 0); return d.getTime(); }
  function contractRecord(w) { var e = equipment(w.equipmentId); return e.contractId ? S.get('contracts', e.contractId, { company: e.servicingCompanyId }) : null; }
  function visitTime(ms, st) { var d = new Date(ms), vt = hm(st.pmVisitTime || '09:00'); d.setHours(vt[0], vt[1], 0, 0); return d; }

  /** BR-18.1/18.2 (v2, J T 261125 — Thrust writes one report per visit): one PM visit per SITE per contract, covering all that contract's
      units at the site (w.equipmentIds; w.equipmentId = the first), every pmIntervalMonths from the contract start, pmWindowMonths ahead,
      on the next working day at pmVisitTime. Skips a site/contract that already has a visit that month. Idempotent. */
  R.generatePM = function (co) {
    var st = settings(co), now = C.now(), months = st.pmIntervalMonths || 3, win = st.pmWindowMonths || 3;
    var today = startOfDay(now), until = new Date(now); until.setMonth(until.getMonth() + win);
    var have = {};
    S.list('workOrders', { company: co, where: function (w) { return w.source === 'scheduled' && w.status !== 'CANCELLED' && w.scheduledFor != null; } })
      .forEach(function (w) { var d = new Date(w.scheduledFor), e0 = S.get('equipment', w.equipmentId); have[(e0 && e0.contractId) + '|' + w.siteId + '|' + d.getFullYear() + '-' + d.getMonth()] = true; });
    var created = [];
    S.list('contracts', { company: co }).forEach(function (c) {
      if (c.endDay < today) return;
      var bySite = {};
      S.list('equipment', { where: function (e) { return e.contractId === c.id; } }).forEach(function (e) { (bySite[e.siteId] = bySite[e.siteId] || []).push(e); });
      Object.keys(bySite).forEach(function (sid) {
        var units = bySite[sid].sort(function (x, y) { return x.tag < y.tag ? -1 : 1; });
        for (var k = 0; k < 400; k++) {
          var d = new Date(c.startDay); d.setMonth(d.getMonth() + k * months); d = visitTime(d.getTime(), st);
          while (!isOfficeDay(d, st)) d.setDate(d.getDate() + 1);
          var t = d.getTime(); if (t > until.getTime() || t > c.endDay) break;
          if (t < today || t < c.startDay) continue;
          var key = c.id + '|' + sid + '|' + d.getFullYear() + '-' + d.getMonth(); if (have[key]) continue; have[key] = true;
          created.push({ id: S.nextId('workOrders', co), companyId: co, source: 'scheduled', equipmentId: units[0].id, equipmentIds: units.map(function (e) { return e.id; }), siteId: sid, customerId: units[0].customerId,
            reportedBy: 'system', reportedAt: now, urgency: 'Minor', problemTags: [], description: 'Preventive maintenance visit (every ' + months + ' months) — ' + units.length + ' unit' + (units.length === 1 ? '' : 's'), preferredVisit: '', photos: [],
            scheduledFor: t, status: 'SCHEDULED', assignments: [{ teamId: c.teamId, assignedAt: now, assignedBy: 'system', ackAt: null, outcome: 'scheduled' }],
            events: [{ at: now, from: null, to: 'SCHEDULED', actor: 'system', note: 'Planned from ' + c.id + ' — every ' + months + ' months, ' + units.length + ' unit(s)' }], flags: [], serviceReport: null });
        }
      });
    });
    if (created.length) S.saveMany('workOrders', created, { by: 'system', company: co });
    return created.length;
  };
  function checkVisitDate(w, dateMs, st) {
    var d = visitTime(dateMs, st);
    if (d.getTime() < startOfDay(C.now())) throw rule('BR-18.9', 'Pick a date from today onwards');
    if (!isOfficeDay(d, st)) throw rule('BR-18.9', 'Pick a working day (Mon–Sat, not a public holiday)');
    var c = contractRecord(w); if (c && d.getTime() > c.endDay) throw rule('BR-18.9', 'That date is after the service contract ends');
    return d.getTime();
  }
  function fmtDay(ms) { return new Date(ms).toLocaleDateString('en-SG', { weekday: 'short', day: '2-digit', month: 'short' }); }
  /** BR-18.9: customer asks for a new date; the dispatcher decides. */
  R.requestReschedule = function (woId, co, userId, dateMs, reason) {
    R.tick(); var w = getWO(woId, co), st = settings(co);
    if (!isCustomerOf(userId, w)) throw err('PermissionError', 'Not your site.');
    if (w.source !== 'scheduled' || w.status !== 'SCHEDULED') throw rule('BR-18.9', 'Only a scheduled visit can be moved');
    if (!reason || !reason.trim()) throw rule('BR-18.9', 'Say why the visit needs to move');
    var now = C.now(), win = (st.pmRescheduleWindowDays || 7);
    if (Math.abs(startOfDay(dateMs) - startOfDay(w.scheduledFor)) > win * 86400000 + 3600000)                // J T: within 7 days of the planned date — checked first so the customer sees the allowed range
      throw rule('BR-18.9', 'Pick a date within ' + win + ' days of the planned visit (' + fmtDay(R.rescheduleWindow(w).from) + ' – ' + fmtDay(R.rescheduleWindow(w).to) + ')');
    var t = checkVisitDate(w, dateMs, st);
    dropFlag(w, 'rescheduleRequest'); w.flags.push({ type: 'rescheduleRequest', at: now, by: userId, date: t, reason: reason.trim() });
    note(w, now, userId, 'Customer asked to move the visit to ' + fmtDay(t) + ': ' + reason.trim(), 'rescheduleRequest');
    notify(w, 'role:manager', w.id + ': customer asks to move the PM visit to ' + fmtDay(t), now);                  // BR-18.12: the Manager/Owner decides
    return save(w, { by: userId });
  };
  R.decideReschedule = function (woId, co, userId, approve, reason) {
    R.tick(); mustOffice(userId, co, 'decide a reschedule request'); mustPMAmend(userId, co, 'decide a new-date request');
    var w = getWO(woId, co), req = w.flags.filter(function (f) { return f.type === 'rescheduleRequest'; })[0], now = C.now();
    if (!req) throw rule('BR-18.9', 'No reschedule request');
    if (!approve && (!reason || !reason.trim())) throw rule('BR-18.9', 'A reason is required to reject');
    dropFlag(w, 'rescheduleRequest');
    if (approve) { checkVisitDate(w, req.date, settings(co)); var old = w.scheduledFor; w.scheduledFor = req.date; w.pmReminded = false; dropFlag(w, 'overdue'); note(w, now, userId, 'Visit moved from ' + fmtDay(old) + ' to ' + fmtDay(req.date) + ' (approved by ' + nameOf(userId) + ')', 'rescheduled'); }
    else note(w, now, userId, 'Reschedule request rejected: ' + reason.trim(), 'rescheduleRejected');
    notify(w, 'user:' + req.by, w.id + ': ' + (approve ? 'visit moved to ' + fmtDay(req.date) : 'visit stays on ' + fmtDay(w.scheduledFor) + ' — ' + reason.trim()), now, 'pmReschedule');
    return save(w, { by: userId });
  };
  /** Manager/Owner changes a visit's date directly (reason required) — also a started visit, which goes back to SCHEDULED (BR-18.12). */
  R.moveVisit = function (woId, co, userId, dateMs, reason) {
    R.tick(); mustOffice(userId, co, 'move a visit'); mustPMAmend(userId, co, 'change the date of a maintenance visit');
    var w = getWO(woId, co);
    if (w.source !== 'scheduled' || PM_OPEN.indexOf(w.status) < 0) throw rule('BR-18.12', 'Only an open maintenance visit can change date');
    if (!reason || !reason.trim()) throw rule('BR-18.9', 'A reason is required');
    var t = checkVisitDate(w, dateMs, settings(co)), now = C.now(), old = w.scheduledFor;
    w.scheduledFor = t; w.pmReminded = false; dropFlag(w, 'rescheduleRequest'); dropFlag(w, 'overdue');
    if (w.status !== 'SCHEDULED') { var was = w.status; ev(w, now, 'SCHEDULED', userId, 'Visit not finished (' + was.replace('_', ' ').toLowerCase() + ') — back to scheduled for ' + fmtDay(t)); notify(w, 'team:' + curTeam(w), w.id + ': maintenance visit moved to ' + fmtDay(t), now); }   // BR-18.12: started visit continues another day
    note(w, now, userId, 'Visit moved from ' + fmtDay(old) + ' to ' + fmtDay(t) + ': ' + reason.trim(), 'rescheduled');
    notifyCustomer(w, w.id + ': maintenance visit moved to ' + fmtDay(t), now, 'pmReschedule');
    return save(w, { by: userId });
  };
  /** BR-18.8: defect found during a PM visit → linked fault job that follows all fault rules. */
  R.raiseFaultFromPM = function (pmId, co, userId, i) {
    R.tick(); i = i || {};
    var pm = getWO(pmId, co), s = staff(userId);
    if (pm.source !== 'scheduled') throw rule('BR-18.8', 'Not a PM visit');
    if (!(s && s.role === 'technician' && s.teamId === curTeam(pm)) && !isOffice_(userId, co)) throw err('PermissionError', 'Only the visiting team or a dispatcher can raise a fault.');
    if (['EN_ROUTE', 'ON_SITE', 'IN_PROGRESS', 'AWAITING_PARTS'].indexOf(pm.status) < 0) throw rule('BR-18.8', 'Start the visit before raising a fault');
    var e = equipment(pm.equipmentId), now = C.now(), urgency = i.urgency || 'Normal';
    var tags = (S.ref('equipmentTypes').filter(function (t) { return t.code === e.typeCode; })[0] || { problemTags: [] }).problemTags;
    if (!i.problemTags || !i.problemTags.length || i.problemTags.some(function (t) { return tags.indexOf(t) < 0; })) throw rule('BR-1.3', 'Pick at least one problem from the list for this equipment');
    if (!i.description || i.description.trim().length < 10) throw rule('BR-1.3', 'Describe the defect (at least 10 characters)');
    if (URGENCY.indexOf(urgency) < 0) throw rule('BR-1.3', 'Unknown urgency');
    if (urgency === 'Urgent' && (!i.urgentReason || i.urgentReason.trim().length < 5)) throw rule('BR-1.13', 'Say why it is urgent');
    var w = { id: S.nextId('workOrders', co), companyId: co, source: 'fault', equipmentId: e.id, siteId: e.siteId, customerId: e.customerId, reportedBy: userId, reportedAt: now, urgentReason: urgency === 'Urgent' ? i.urgentReason.trim() : undefined,
      urgency: urgency, problemTags: i.problemTags.slice(), description: i.description.trim(), preferredVisit: 'ASAP', photos: (i.photos || []).slice(), status: null,
      assignments: [], events: [], flags: [{ type: 'fromPM', woId: pm.id }], serviceReport: null };
    ev(w, now, 'REPORTED', userId, 'Defect found during PM visit ' + pm.id);
    notifyCustomer(w, 'Defect found during the maintenance visit — job ' + w.id + ' raised for ' + e.tag, now, 'received');
    notify(w, 'role:dispatcher', 'New fault ' + w.id + ' raised during PM visit ' + pm.id, now);
    if (!contractFor(e, now)) {
      ev(w, now, 'PENDING_APPROVAL', 'system', 'No active service contract'); w.lastReminderAt = now;
      notify(w, 'role:manager', w.id + ' needs your approval — ' + e.tag + ' has no service contract', now);
    } else autoAssign(w, now);
    var saved = save(w, { by: userId });
    pm.flags.push({ type: 'linkedFault', woId: saved.id }); note(pm, now, userId, 'Fault raised: ' + saved.id, 'linkedFault');
    save(pm, { by: userId });
    return saved;
  };
  /** Earliest upcoming PM visit for a unit (customer "Next maintenance", BR-18.10). */
  R.nextPM = function (equipmentId) {
    var e = equipment(equipmentId);
    return S.list('workOrders', { company: e.servicingCompanyId, where: function (w) { return unitsOf(w).indexOf(e.id) > -1 && w.source === 'scheduled' && w.status === 'SCHEDULED'; } })
      .sort(function (a, b) { return a.scheduledFor - b.scheduledFor; })[0] || null;
  };
  /** PM compliance (manager dashboard, BR-18.10): visits due in [from, to) → done on time / overdue / still open. */
  R.pmCompliance = function (co, from, to) {
    var due = S.list('workOrders', { company: co, where: function (w) { return w.source === 'scheduled' && w.status !== 'CANCELLED' && w.scheduledFor >= from && w.scheduledFor < to && endOfDay(w.scheduledFor) <= C.now(); } });
    var onTime = due.filter(function (w) { return !hasFlag(w, 'overdue') && (w.status === 'COMPLETED' || w.status === 'CLOSED'); }).length;
    var overdue = due.filter(function (w) { return hasFlag(w, 'overdue'); }).length;
    return { due: due.length, onTime: onTime, overdue: overdue, rate: due.length ? onTime / due.length : null };
  };
  R.isOverdue = function (w) { return hasFlag(w, 'overdue'); };
  R.rescheduleWindow = function (w) { var st = settings(w.companyId), win = (st.pmRescheduleWindowDays || 7) * 86400000, c = contractRecord(w);
    return { from: Math.max(startOfDay(w.scheduledFor) - win, startOfDay(C.now())), to: Math.min(startOfDay(w.scheduledFor) + win, c ? c.endDay : Infinity) }; };

  /* =============== timers: tick (BR-4, 5, 2.2, 6.3, 8.3) with catch-up at due times (BR-5.6) =============== */
  function nextDue(w) { return dueList(w)[0] || null; }
  function dueList(w) {
    var st = settings(w.companyId), list = [];
    if (w.source === 'fault' && w.status === 'ASSIGNED') {
      var a = cur(w), due = ackDueFor(w, a), total = due - a.assignedAt;
      if (a.outcome === 'pending') {
        list.push({ at: due, kind: 'breach' });
        if (!a.warned) list.push({ at: due - total * st.timerWarnAt, kind: 'ackWarn' });
      }
    }
    if (w.status === 'PENDING_APPROVAL') list.push({ at: addOfficeMinutes(w.lastReminderAt || w.reportedAt, st.approvalReminderMin, st), kind: 'remind' });   // BR-2.2
    if (w.source === 'fault' && ['ASSIGNED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ESCALATED'].indexOf(w.status) > -1 && onSiteAt(w) == null && w.events.some(function (e) { return e.to === 'ASSIGNED'; })) {
      var rd = responseDue(w), rt = responseTargetHours(w) * 3600000;
      if (!w.respWarned) list.push({ at: rd - rt * st.timerWarnAt, kind: 'respWarn' });
      if (!w.respBreached) list.push({ at: rd, kind: 'respBreach' });                                         // BR-6.3
    }
    if (w.status === 'COMPLETED' && !hasFlag(w, 'disputed')) list.push({ at: autoCloseAt(w), kind: 'autoClose' });
    if (w.source === 'scheduled' && w.scheduledFor != null) {                                                  // BR-18.7, 18.10, 18.11
      if (PM_OPEN.indexOf(w.status) > -1 && !hasFlag(w, 'overdue')) list.push({ at: endOfDay(w.scheduledFor), kind: 'pmOverdue' });
      if (w.status === 'SCHEDULED' && !w.pmReminded) { var ra = pmReminderAt(w.scheduledFor, st); if (ra >= (w.reportedAt || 0)) list.push({ at: ra, kind: 'pmReminder' }); }
      var pc = contractRecord(w); if (w.status === 'SCHEDULED' && pc && pc.endDay < w.scheduledFor) list.push({ at: pc.endDay, kind: 'pmContractEnd' });
    }
    return list.sort(function (x, y) { return x.at - y.at; });
  }
  var DEADLINE_TEXT = { breach: 'acknowledgement due', remind: 'approval reminder', respBreach: 'response target', autoClose: 'auto-close', pmOverdue: 'PM visit overdue', pmContractEnd: 'PM visit cancelled (contract ended)' };
  /** Step 2.5: the next real deadline across both companies (warnings excluded) → { at, kind, woId, companyId, text } or null. */
  /** only(w) (optional, step 2.30): limit to the jobs the viewer may see — staff: own company; customer: own jobs. */
  R.nextDeadline = function (only) {
    var now = C.now(), best = null;
    ['THR', 'BTK'].forEach(function (co) {
      S.list('workOrders', { company: co }).forEach(function (w) {
        if (only && !only(w)) return;
        dueList(w).forEach(function (d) {
          if (DEADLINE_TEXT[d.kind] && d.at > now && (!best || d.at < best.at)) best = { at: d.at, kind: d.kind, woId: w.id, companyId: co, text: w.id + ' ' + DEADLINE_TEXT[d.kind] };
        });
      });
    });
    return best;
  };
  function apply(w, d) {
    var st = settings(w.companyId);
    if (d.kind === 'breach') {                                                                               // BR-5.1–5.4
      var a = cur(w); a.outcome = 'missed';
      ev(w, d.at, 'ESCALATED', 'system', 'Not acknowledged in time by ' + teamName(a.teamId));
      notify(w, 'team:' + a.teamId, w.id + ': acknowledgement missed — job moved', d.at);
      notify(w, 'role:dispatcher', w.id + ' escalated — ' + teamName(a.teamId) + ' missed the deadline', d.at);
      notify(w, 'role:manager', w.id + ' escalated', d.at);
      notifyCustomer(w, w.id + ': finding an available team', d.at, 'escalated');
      if (hasFlag(w, 'wasManual') || systemReassignments(w) >= st.maxAutoReassign) toManualQueue(w, d.at, 'Automatic reassignments used up');
      else autoAssign(w, d.at);
    } else if (d.kind === 'ackWarn') { cur(w).warned = true; notify(w, 'team:' + curTeam(w), w.id + ': acknowledge soon — 25% of the time left', d.at); }
    else if (d.kind === 'remind') { w.lastReminderAt = d.at; notify(w, 'role:manager', 'Reminder: ' + w.id + ' is waiting for your approval', d.at); }
    else if (d.kind === 'respWarn') { w.respWarned = true; notify(w, 'team:' + curTeam(w), w.id + ': response target close', d.at); notify(w, 'role:dispatcher', w.id + ': response target close', d.at); }
    else if (d.kind === 'respBreach') { w.respBreached = true; ['team:' + curTeam(w), 'role:dispatcher', 'role:manager'].forEach(function (to) { notify(w, to, w.id + ': response target missed', d.at); }); }
    else if (d.kind === 'autoClose') ev(w, d.at, 'CLOSED', 'system', 'Auto-closed after ' + st.autoCloseWorkingDays + ' working days');
    else if (d.kind === 'pmOverdue') {                                                                       // BR-18.7: flag, alert, same team
      w.flags.push({ type: 'overdue', at: d.at });
      var tag = equipment(w.equipmentId).tag;
      ['role:dispatcher', 'role:manager', 'team:' + curTeam(w)].forEach(function (to) { notify(w, to, w.id + ': PM visit for ' + tag + ' not completed on ' + new Date(w.scheduledFor).toLocaleDateString('en-SG', { day: '2-digit', month: 'short' }) + ' — overdue', d.at); });
    } else if (d.kind === 'pmReminder') {
      w.pmReminded = true;
      notifyCustomer(w, w.id + ': maintenance visit for ' + equipment(w.equipmentId).tag + ' on ' + new Date(w.scheduledFor).toLocaleString('en-SG', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }), d.at, 'pmReminder');
    } else if (d.kind === 'pmContractEnd') {                                                                 // BR-18.11
      var ca = cur(w); if (ca) ca.outcome = 'cancelled';
      ev(w, d.at, 'CANCELLED', 'system', 'Service contract ended — PM visit cancelled');
    }
  }
  /** Apply everything that has fallen due up to now, earliest first across all jobs. Safe to call from every tab. */
  R.tick = function (co) {
    var si = S.syncInfo && S.syncInfo(); if (si && si.on && !si.laptop) return 0;          // demo sync (3.7): deadlines fire on the laptop only, never twice
    var cos = co ? [co] : ['THR', 'BTK'], now = C.now(), done = 0;
    cos.forEach(function (c) {
      R.generatePM(c);                                                                                       // BR-18.1 rolling window
      for (var guard = 0; guard < 500; guard++) {
        var wos = S.list('workOrders', { company: c }), best = null;
        wos.forEach(function (w) { var d = nextDue(w); if (d && d.at <= now && (!best || d.at < best.d.at)) best = { w: w, d: d }; });
        if (!best) break;
        var w = best.w, rev = w.rev;
        apply(w, best.d);
        try { save(w, { by: 'system', expectRev: rev }); done++; }
        catch (e) { outbox = []; if (e.name !== 'StaleError') throw e; }
      }
    });
    return done;
  };
  var timerId = null;
  /** Run the timers every few seconds and whenever the demo clock jumps (fast-forward). */
  R.start = function (everyMs) {
    if (timerId) return;
    R.tick(); timerId = setInterval(function () { R.tick(); }, everyMs || 5000);
    S.onChange(function (c) { if (c.scope === 'clock' || c.scope === 'all') R.tick(); });
  };

  /* =============== derived views =============== */
  R.equipmentStatus = function (equipmentId) {                                                              // BR-7.5
    var e = equipment(equipmentId), open = S.list('workOrders', { company: e.servicingCompanyId, where: function (w) { return w.equipmentId === e.id && w.source === 'fault' && NOT_OPEN.indexOf(w.status) < 0; } });
    if (!open.length) return 'Operational';
    return open.some(function (w) { return ['ON_SITE', 'IN_PROGRESS', 'AWAITING_PARTS'].indexOf(w.status) > -1; }) ? 'Under repair' : 'Fault reported';
  };
  R.customerLabel = function (w) {
    if (w.status === 'SCHEDULED' && w.scheduledFor) return 'Visit scheduled · ' + new Date(w.scheduledFor).toLocaleDateString('en-SG', { day: '2-digit', month: 'short' });
    return w.status === 'DUPLICATE' && w.duplicateOf ? 'Merged into ' + w.duplicateOf : CUSTOMER_LABEL[w.status] || w.status;
  };
  R.teamLoad = function (co, teamId) { return S.list('workOrders', { company: co, where: function (w) { return countsForLoad(w, w.status) && curTeam(w) === teamId; } }).length; };
  R.isManualQueue = function (w) { return hasFlag(w, 'manualQueue'); };
  /** 3.25 (J T 261125): daily crews. crews = [{ teamId, memberIds: [1..3 technicians], leaderId }] for the day of dayMs (today or up to 31 days ahead — J T 261206).
      A technician works in one team a day; technicians not listed are off; a team left out keeps its base crew. Dispatcher / Manager/Owner only. */
  /** 3.25 review (J T 261206): the office sets each technician's short name — the day's team is shown as "Team <leader's short name>".
      1–15 characters, unique among the company's technicians. Dispatcher / Manager/Owner only. */
  R.setShortName = function (co, userId, staffId, name) {
    mustOffice(userId, co, 'change a technician\'s short name');
    var s = S.list('staff', { raw: true, where: function (x) { return x.id === staffId && x.role === 'technician' && x.companies.indexOf(co) > -1; } })[0];
    if (!s) throw err('IsolationError', 'Technician ' + staffId + ' is not in ' + co + '.');
    var v = (name || '').replace(/\s+/g, ' ').trim();
    if (!v || v.length > 15) throw rule('BR-3.8', 'A short name needs 1–15 characters');
    var clash = S.list('staff', { raw: true, where: function (x) { return x.id !== staffId && x.role === 'technician' && x.companies.indexOf(co) > -1 && ((x.shortName || '').trim().toLowerCase() === v.toLowerCase()); } })[0];
    if (clash) throw rule('BR-3.8', '“' + v + '” is already ' + clash.name + '’s short name');
    return S.save('staff', Object.assign({}, s, { shortName: v }), { by: userId });
  };
  R.setCrews = function (co, userId, dayMs, crews) {
    mustOffice(userId, co, 'set the daily crews');
    var key = S.dayKey(dayMs), today = S.dayKey(C.now());
    if (key < today) throw rule('BR-3.8', 'Crews can only be set for today or a later day');
    if (dayMs > C.now() + 32 * 86400000) throw rule('BR-3.8', 'Crews can be planned up to 31 days ahead');   // J T 261206 (was 14)
    var techs = S.list('staff', { raw: true, where: function (x) { return x.role === 'technician' && x.companies.indexOf(co) > -1; } }).map(function (x) { return x.id; });
    var used = {}, teams = S.list('teams', { company: co, raw: true });
    (crews || []).forEach(function (c) {
      var t = teams.filter(function (x) { return x.id === c.teamId; })[0];
      if (!t) throw err('IsolationError', 'Team ' + c.teamId + ' is not in ' + co + '.');
      var m = (c.memberIds || []).filter(Boolean);
      if (!m.length || m.length > 3) throw rule('BR-3.8', t.name + ': pick 1 to 3 technicians (normally 2)');
      m.forEach(function (id) {
        if (techs.indexOf(id) < 0) throw rule('BR-3.8', nameOf(id) + ' is not a ' + co + ' technician');
        if (used[id]) throw rule('BR-3.8', nameOf(id) + ' is in two teams on the same day');
        used[id] = true;
      });
      if (m.indexOf(c.leaderId) < 0) throw rule('BR-3.8', t.name + ': the leader must be one of its technicians');
    });
    teams.forEach(function (t) {                                   // a team not in the list keeps its base crew — but nobody may be in two teams that day
      if ((crews || []).some(function (c) { return c.teamId === t.id; })) return;
      var base = ((t.rosters || {})[key] || { memberIds: t.memberIds }).memberIds;
      if (base.some(function (id) { return used[id]; })) throw rule('BR-3.8', 'Also set ' + t.name + ' for this day — one of its technicians is now in another team');
    });
    var saved = [];
    (crews || []).forEach(function (c) {
      var t = teams.filter(function (x) { return x.id === c.teamId; })[0];
      t.rosters = t.rosters || {}; t.rosters[key] = { memberIds: c.memberIds.filter(Boolean), leaderId: c.leaderId, by: userId, at: C.now() };
      saved.push(S.save('teams', t, { by: userId, company: co }));
    });
    return saved;
  };
  /** Crew of a team on a day: { memberIds, leaderId, name, set } */
  R.crewOn = function (co, teamId, dayMs) { var t = S.get('teams', teamId, { company: co, day: dayMs }); return t ? { memberIds: t.memberIds, leaderId: t.leaderId, name: t.name, slotName: t.slotName, set: t.crewSet } : null; };
  R.teamAvailable = function (co, teamId, at) { return teamAvailableAt(co, teamId, at == null ? C.now() : at); };
  /** BR-3.7: mark a team unavailable until the end of dayMs (default today), or available again (unavailable = false). */
  R.setTeamAvailability = function (co, teamId, userId, unavailable, reason, dayMs) {
    mustOffice(userId, co, 'change team availability');
    var t = S.get('teams', teamId, { company: co }); if (!t) throw err('IsolationError', 'Team ' + teamId + ' is not in ' + co + '.');
    var now = C.now(); t.availabilityLog = (t.availabilityLog || []).slice();
    if (unavailable) {
      if (!reason || !reason.trim()) throw rule('BR-3.7', 'A reason is required');
      var until = endOfDay(dayMs == null ? now : dayMs); if (until <= now) throw rule('BR-3.7', 'Pick today or a later day');
      t.unavailable = { until: until, reason: reason.trim(), by: userId, at: now };
      t.availabilityLog.push({ at: now, by: userId, unavailable: true, until: until, reason: reason.trim() });
    } else {
      if (!t.unavailable || t.unavailable.until <= now) throw rule('BR-3.7', 'Team is already available');
      delete t.unavailable; t.availabilityLog.push({ at: now, by: userId, unavailable: false, reason: (reason || '').trim() });
    }
    return S.save('teams', t, { by: userId, company: co });
  };

  /** Re-run the generator's validator checks on the stored sample data (should be 0 problems right after a reset). */
  R.checkSeed = function () {
    var problems = [], t0 = C.t0();
    ['THR', 'BTK'].forEach(function (co) {
      var st = settings(co), cap = st.teamCapacity;
      S.list('workOrders', { company: co }).forEach(function (w) {
        if (w.source !== 'fault') return;
        var missed = [];
        w.assignments.forEach(function (a) {
          if (a.assignedBy === 'system') {
            var p = pickTeam(w, { at: a.assignedAt, historical: true, missed: missed });
            if (p.teamId !== a.teamId) problems.push(w.id + ': assigned ' + a.teamId + ', rules pick ' + p.teamId);
          }
          var due = ackDueFor(w, a);
          if (a.outcome === 'missed') {
            var m = w.events.filter(function (e) { return e.to === 'ESCALATED' && e.at > a.assignedAt; })[0];
            if (!m || m.at !== due) problems.push(w.id + ': miss logged ' + (m && new Date(m.at).toTimeString().slice(0, 5)) + ', timer due ' + new Date(due).toTimeString().slice(0, 5));
            missed.push(a.teamId);
          }
          if (a.outcome === 'acknowledged' && a.ackAt > due) problems.push(w.id + ': acknowledged after the deadline');
          if (a.outcome === 'pending' && w.status === 'ASSIGNED' && due <= t0) problems.push(w.id + ': overdue at T0');
        });
        var auto = w.events.filter(function (e) { return e.to === 'CLOSED' && e.actor === 'system'; })[0];
        if (auto && auto.at !== autoCloseAt(w)) problems.push(w.id + ': auto-close time differs from BR-8.3');
      });
      S.list('teams', { company: co }).forEach(function (t) { if (R.teamLoad(co, t.id) > cap) problems.push(t.id + ' over capacity at T0'); });
    });
    return problems;
  };

  /* internals exposed for tests and screens */
  R.ackDue = ackDue; R.ackDueFor = ackDueFor; R.responseDue = responseDue; R.responseTargetHours = responseTargetHours; R.onSiteAt = onSiteAt;
  R.autoCloseAt = autoCloseAt; R.timerState = timerState; R.pickTeam = pickTeam; R.addOfficeMinutes = addOfficeMinutes; R.addWorkingDays = addWorkingDays;
  R.isOffice = isOffice; R.CUSTOMER_LABEL = CUSTOMER_LABEL; R.LIVE = LIVE; R.FINAL = FINAL; R.PM_OPEN = PM_OPEN; R.endOfDay = endOfDay; R.pmReminderAt = pmReminderAt;
  FSM.rules = R;
})();
