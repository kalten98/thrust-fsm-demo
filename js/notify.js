/* =====================================================================
   FSM notify.js — who gets each notification, read/unread, simulated email
   (tracker step 2.7). rules.js creates the notifications (BR-11); this file
   turns them into per-person inboxes and emails.

   Decisions (J T 261004):
     · Simulated emails are readable only from the demo controls (📧 Email outbox).
     · Each company sends as itself: "Thrust Enterprise Service Desk" / "BTK Professional Service Desk".
     · Customers get EMAIL only at key moments: received, needs approval, declined,
       team confirmed, technician on site, completed, cancelled. Everything is in-app.
       Staff get every notification in-app and by email.
   Phase 4: emails are really sent by a transactional email service from the server.
   ===================================================================== */
window.FSM = window.FSM || {};
(function () {
  var S = FSM.store;
  var SENDER = {
    THR: { name: 'Thrust Enterprise Service Desk', email: 'servicedesk@thrust.example', colour: '#0b7f7e' },
    BTK: { name: 'BTK Professional Service Desk', email: 'servicedesk@btk.example', colour: '#1d4ed8' }
  };
  var CUSTOMER_EMAIL_TYPES = ['received', 'approvalNeeded', 'declined', 'acknowledged', 'onSite', 'completed', 'cancelled'];
  var SUBJECT = { received: 'Fault received', approvalNeeded: 'Awaiting service approval', declined: 'Service request not accepted', acknowledged: 'Team confirmed',
    onSite: 'Technician on site', completed: 'Job completed — service report', cancelled: 'Job cancelled' };

  function people(co, to) {
    var p = to.split(':'), kind = p[0], id = p[1];
    if (kind === 'user') { var u = S.get('customerUsers', id) || S.get('staff', id); return u ? [{ id: u.id, name: u.name, email: u.email, customer: !!S.get('customerUsers', id) }] : []; }
    if (kind === 'team') { var t = S.get('teams', id, { company: co }); return t ? t.memberIds.map(function (m) { var s = S.get('staff', m); return { id: s.id, name: s.name, email: s.email }; }) : []; }
    if (kind === 'caller') { var cw = S.get('workOrders', id, { company: co }); return cw && cw.caller && cw.caller.email ? [{ id: 'caller:' + cw.id, name: cw.caller.name, email: cw.caller.email, customer: true, caller: true }] : []; }   // step 3.26: phone/WhatsApp caller, email only
    if (kind === 'role') return S.list('staff', { where: function (s) { return s.role === id && s.companies.indexOf(co) > -1; } }).map(function (s) { return { id: s.id, name: s.name, email: s.email }; });
    return [];
  }
  /** Does notification n reach this person (a session or staff/customer record)? */
  function reaches(n, who) {
    if (n.to === 'user:' + who.userId) return true;
    if (who.kind !== 'staff' || who.company !== n.companyId) return false;
    if (n.to === 'role:' + who.role || (who.baseRole && n.to === 'role:' + who.baseRole)) return true;   // 3.27: the coordinator gets dispatcher + Manager/Owner notices
    var me = S.get('staff', who.userId);
    return !!me && n.to === 'team:' + me.teamId;
  }
  function wantsEmail(n, person) { if (person.caller) return n.type === 'received'; return !person.customer || CUSTOMER_EMAIL_TYPES.indexOf(n.type) > -1; }   // a caller only gets 'Fault received' (J T 261125)

  var N = {
    SENDER: SENDER, CUSTOMER_EMAIL_TYPES: CUSTOMER_EMAIL_TYPES,
    /** Recipients of one notification: [{ id, name, email, customer }]. */
    recipients: function (n) { return people(n.companyId, n.to); },

    /** Inbox for the signed-in person (newest first). Customers see their own across both companies; staff only their company (BR-12.5). */
    inbox: function (who) {
      if (!who) return [];
      var list = who.kind === 'customer' ? S.listForCustomer('notifications', who.userId)
        : who.company ? S.list('notifications', { company: who.company, where: function (n) { return reaches(n, who); } }) : [];
      var now = FSM.clock.now();
      return list.filter(function (n) { return n.at <= now; }).sort(function (a, b) { return b.at - a.at; })
        .map(function (n) { n.unread = (n.readBy || []).indexOf(who.userId) < 0; return n; });
    },
    unreadCount: function (who) { return N.inbox(who).filter(function (n) { return n.unread; }).length; },
    /** Mark one (or, with no id, all) of this person's notifications read. Read state is per person (a dispatcher reading doesn't clear it for the other). */
    /* ---- BR-11.9 (J T 261015): back-office list — cleared when acknowledged (read) or when the job has moved on ---- */
    /** Category for the filter chips: action · new · progress · pm · deadline · other. */
    category: function (n) {
      var t = n.text || '';
      if (n.type === 'signup' || /needs your approval|waiting for your approval|needs a team|escalated|over capacity|disputed/i.test(t)) return 'action';
      if (/^New fault/.test(t)) return 'new';
      if (/PM visit|maintenance visit|overdue|reminder/i.test(t)) return 'pm';
      if (/response target/i.test(t)) return 'deadline';
      if (/awaiting parts|completed|update from|customer added an update|note/i.test(t)) return 'progress';
      return 'other';
    },
    /** Has the job moved on so this notification no longer needs attention? */
    jobMovedOn: function (n) {
      var t = n.text || '';
      if (n.type === 'signup') { var u = n.userId && S.get('customerUsers', n.userId); return !u || u.status !== 'pending' || (u.rejections || []).some(function (r) { return r.companyId === n.companyId; }); }
      var w = n.woId && S.get('workOrders', n.woId, { company: n.companyId }); if (!w) return false;
      if (['CLOSED', 'DECLINED', 'CANCELLED', 'DUPLICATE'].indexOf(w.status) > -1) return true;
      var a = w.assignments[w.assignments.length - 1], q = (w.flags || []).some(function (f) { return f.type === 'manualQueue'; });
      if (/needs your approval|waiting for your approval/i.test(t)) return w.status !== 'PENDING_APPROVAL';
      if (/needs a team|escalated|over capacity/i.test(t)) return !q && w.status !== 'ESCALATED' && w.status !== 'PENDING_APPROVAL' && !!a && a.assignedAt >= n.at - 1000;
      if (/^New fault/.test(t)) return ['REPORTED', 'PENDING_APPROVAL', 'ASSIGNED', 'ESCALATED'].indexOf(w.status) < 0;
      if (/awaiting parts/i.test(t)) return w.status !== 'AWAITING_PARTS';
      if (/ completed$/.test(t)) return w.status === 'CLOSED';
      if (/disputed/i.test(t)) return !(w.flags || []).some(function (f) { return f.type === 'disputed'; });
      if (/move the PM visit/i.test(t)) return !(w.flags || []).some(function (f) { return f.type === 'rescheduleRequest'; });
      if (/overdue/i.test(t)) return ['COMPLETED', 'CLOSED', 'CANCELLED'].indexOf(w.status) > -1;
      if (/response target/i.test(t)) return w.events.some(function (e) { return e.to === 'ON_SITE'; });
      return false;
    },
    /** Escalation-type alerts (needs a team · escalated · over capacity) — one job keeps only its newest (J T 261016, BR-11.9). */
    isEscalation: function (n) { return n.type !== 'signup' && !!n.woId && /needs a team|escalated|over capacity/i.test(n.text || ''); },
    /** Staff list: { active: [...], cleared: [...] } — each item carries .cleared = 'you' | 'job' | 'newer'. Cleared list keeps the last 7 days. */
    staffList: function (who) {
      var now = FSM.clock.now(), active = [], cleared = [], newestEsc = {};
      N.inbox(who).forEach(function (n) {                                     // newest first, so the first escalation per job is the newest
        var older = false;
        if (N.isEscalation(n)) { if (newestEsc[n.woId] == null) newestEsc[n.woId] = n.at; else older = n.at < newestEsc[n.woId] - 1000; }   // same moment (escalated + needs a team) = one event
        var by = !n.unread ? 'you' : older ? 'newer' : N.jobMovedOn(n) ? 'job' : null;
        if (!by) active.push(n); else if (n.at >= now - 7 * 86400000) { n.cleared = by; cleared.push(n); }
      });
      return { active: active, cleared: cleared };
    },
    markRead: function (who, id) {
      N.inbox(who).filter(function (n) { return n.unread && (!id || n.id === id); }).forEach(function (n) {
        delete n.unread; n.readBy = (n.readBy || []).concat(who.userId);
        S.save('notifications', n, { by: who.userId, company: n.companyId });
      });
    },

    /** Simulated emails across both companies, newest first: { at, company, from, to, subject, body, woId, type }. */
    emails: function () {
      var out = [], now = FSM.clock.now();
      ['THR', 'BTK'].forEach(function (co) {
        S.list('notifications', { company: co }).forEach(function (n) {
          if (n.at > now) return;
          people(co, n.to).forEach(function (p) { if (wantsEmail(n, p)) out.push(N.renderEmail(n, p)); });
        });
      });
      return out.sort(function (a, b) { return b.at - a.at; });
    },
    renderEmail: function (n, p) {
      var snd = SENDER[n.companyId], w = n.woId ? S.get('workOrders', n.woId, { company: n.companyId }) : null;
      var e = w ? S.get('equipment', w.equipmentId) : null, site = w ? S.get('sites', w.siteId) : null;
      var subject = (n.woId ? n.woId + ' · ' : '') + (p.customer ? (SUBJECT[n.type] || 'Update') : n.text.replace(/^WO-[A-Z]+-\d+:?\s*/, ''));
      var body = 'Dear ' + p.name.split(' ')[0] + ',\n\n' + n.text + '.\n' +
        (w ? '\nJob: ' + w.id + '\nEquipment: ' + e.tag + ' — ' + e.typeName + ' (' + e.brand + ')\nSite: ' + site.name + ' · ' + e.location + '\n' : '') +
        '\n' + (p.caller ? 'Quote this job number when you contact us about it.' : p.customer ? 'Track this job in the FSM app.' : 'Open the FSM ' + (S.get('staff', p.id) && S.get('staff', p.id).role === 'technician' ? 'technician app' : 'back office') + ' for details.') +
        '\n\n' + snd.name + '\n' + snd.email + '\n\n— Simulated email (prototype): nothing is actually sent.';
      return { at: n.at, company: n.companyId, from: snd, to: p, subject: subject, body: body, woId: n.woId, type: n.type, notificationId: n.id };
    }
  };
  FSM.notify = N;
})();
