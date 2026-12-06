/* =====================================================================
   FSM auth.js — sign-in, roles, registration with OTP (tracker step 2.6)

   PROTOTYPE ONLY — not real security. Sample accounts share one test
   password (seed.json → meta.demoPassword); new registrations store a
   SHA-256 hash in browser storage. Phase 4 replaces this file with the
   backend's real sign-in (Supabase Auth); pages only use the API below.

   · Sign-in is kept PER BROWSER TAB (sessionStorage), so one tab can be a
     customer and another a dispatcher for the side-by-side demo.
   · Roles → views: customer → customer.html · dispatcher/manager →
     backoffice.html (staff with both companies pick one first) ·
     technician → technician.html (J T 261004).
   · Registration: details → simulated SMS code shown on screen → verify →
     account PENDING VERIFICATION (BR-12.1), queued for both companies' dispatchers.
   · Registration is SWITCHED OFF until go-live (J T 261004): the screens stay as
     they are, but submitting is refused — only demo accounts can sign in.
     Turn on with FSM.auth.config.registrationOpen = true (tracker Phase 4).
   ===================================================================== */
window.FSM = window.FSM || {};
(function () {
  var S = FSM.store, KEY = 'fsm.session';
  // Step 2.29 (end-to-end run page): three panes in one browser tab each keep their own sign-in.
  // Only on test data (?ns=fsm.<x>test.&sess=<name>) — the real app always uses the one per-tab session.
  (function () { var q = new URLSearchParams(location.search), ns = q.get('ns') || '', sess = q.get('sess') || '';
    if (/^fsm\.[a-z]*test\.$/.test(ns) && /^[a-z0-9]{1,12}$/.test(sess)) KEY = 'fsm.session.' + sess; })();
  var VIEW = { customer: 'customer.html', dispatcher: 'backoffice.html', manager: 'backoffice.html', technician: 'technician.html' };
  /** 3.27: the session as the app sees it — effective role (coordinator = Manager/Owner rights in the critique version) + a label. */
  function decorate(s) {
    if (!s) return s;
    var o = Object.assign({}, s), office = s.role === 'dispatcher' || s.role === 'manager';
    o.baseRole = s.role; o.role = S.effectiveRole(s.role);
    o.roleLabel = office && S.critique() ? 'Coordinator' : s.role === 'manager' ? 'Manager / Owner' : s.role === 'dispatcher' ? 'Dispatcher' : s.role.charAt(0).toUpperCase() + s.role.slice(1);
    return o;
  }
  var otp = null;   // pending registration in this tab: { code, details, tries, expires }
  function err(name, msg) { var e = new Error(msg); e.name = name; return e; }
  function norm(email) { return String(email || '').trim().toLowerCase(); }

  function sha256(text) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    });
  }
  function findByEmail(email) {
    var e = norm(email);
    var st = S.list('staff').filter(function (x) { return norm(x.email) === e; })[0];
    if (st) return { kind: 'staff', rec: st };
    var cu = S.list('customerUsers').filter(function (x) { return norm(x.email) === e; })[0];
    return cu ? { kind: 'customer', rec: cu } : null;
  }
  // Step 3.9 (J T 261123): opened as a home-screen app (customer / technician), the app remembers who is signed in,
  // so iOS reloading the app between switches never asks to sign in again. Kept per app (Android apps share storage).
  var APP = (function () {
    try {
      var q = new URLSearchParams(location.search), a = q.get('app');
      if (a && /^(customer|technician)$/.test(a) && !q.get('sess')) sessionStorage.setItem('fsm.appName', a);
      return /^(customer|technician)$/.test(sessionStorage.getItem('fsm.appName') || '') ? sessionStorage.getItem('fsm.appName') : null;
    } catch (e) { return null; }
  })();
  var APP_KEY = APP ? 'fsm.appSession.' + APP : null;
  function read() {
    try {
      var s = JSON.parse(sessionStorage.getItem(KEY));
      if (!s && APP_KEY && KEY === 'fsm.session') { s = JSON.parse(localStorage.getItem(APP_KEY)); if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); }
      return s;
    } catch (e) { return null; }
  }
  function write(s) {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY);
    if (APP_KEY && KEY === 'fsm.session') { try { if (s) localStorage.setItem(APP_KEY, JSON.stringify(s)); else localStorage.removeItem(APP_KEY); } catch (e) { } }
  }

  var A = {
    /** Test pages only: switch which pane's sign-in the next calls read/write (null = this tab's normal session). */
    useSession: function (name) { KEY = 'fsm.session' + (name ? '.' + name : ''); },
    /** J T 261004: no new accounts in the prototype; the display is unchanged. Switch on at go-live. */
    config: { registrationOpen: false },

    /** Current session in this tab: { userId, name, kind, role, companies, company } or null. */
    current: function () { return decorate(read()); },

    /** Sign in → resolves the session. Rejected sign-ups can't sign in; pending ones can (BR-12.1). */
    signIn: function (email, password) {
      var hit = findByEmail(email);
      if (!hit) return Promise.reject(err('AuthError', 'Email or password is incorrect.'));
      var check = hit.rec.passwordHash ? sha256(password).then(function (h) { return h === hit.rec.passwordHash; })
        : Promise.resolve(password === A._demoPassword());
      return check.then(function (good) {
        if (!good) throw err('AuthError', 'Email or password is incorrect.');
        if (hit.kind === 'customer' && hit.rec.status === 'rejected') throw err('AuthError', 'This account was not approved. Please contact your service provider.');
        var r = hit.rec, s = hit.kind === 'staff'
          ? { userId: r.id, name: r.name, kind: 'staff', role: r.role, companies: r.companies.slice(), company: r.companies.length === 1 ? r.companies[0] : null }
          : { userId: r.id, name: r.name, kind: 'customer', role: 'customer', status: r.status, companies: r.links.map(function (l) { return l.companyId; }), company: null };
        s.since = Date.now(); write(s); return s;
      });
    },
    _demoPassword: function () { return S.demoPassword(); },

    /** Staff with both companies (e.g. Jonathan Seah) pick one; data is never mixed (BR-12.5). */
    chooseCompany: function (co) {
      var s = read(); if (!s || s.kind !== 'staff' || s.companies.indexOf(co) < 0) throw err('PermissionError', 'No access to ' + co + '.');
      s.company = co; write(s); return s;
    },
    signOut: function () { write(null); },

    /** Where this session belongs (page name), or 'index.html#company' if a company must be chosen first. */
    home: function (s) { s = s || read(); if (!s) return 'index.html'; if (s.kind === 'staff' && !s.company) return 'index.html#company'; return VIEW[s.role]; },

    /** Page guard: require(['dispatcher','manager']) → session, or redirect to sign-in (opts.redirect === false → null). */
    require: function (roles, opts) {
      var s = decorate(read()), okRole = s && roles.indexOf(s.role) > -1 && (s.kind !== 'staff' || s.company);
      if (okRole) {
        if (s.kind === 'customer') { var cu = S.get('customerUsers', s.userId); if (cu) { var raw = read(); raw.status = cu.status; write(raw); s.status = cu.status; } }   // pick up verification
        return s;
      }
      if (opts && opts.redirect === false) return null;
      location.replace('index.html' + (s ? '#wrong-role' : ''));
      return null;
    },

    /* ---------- registration (BR-12.1) ---------- */
    /** Step 1: validate details and "send" the code. Returns the code so the screen can show the simulated SMS. */
    startRegistration: function (d) {
      if (!A.config.registrationOpen) throw err('RegistrationClosed', 'Account creation is switched off for now — it will be turned on at go-live. Please use a demo account (⏱ Demo → 👤 Demo accounts).');
      var name = (d.name || '').trim(), company = (d.company || '').trim(), email = norm(d.email), phone = (d.phone || '').replace(/\s/g, '');
      if (company.length < 2) throw err('ValidationError', 'Enter your company name.');
      if (name.length < 2) throw err('ValidationError', 'Enter your full name.');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err('ValidationError', 'Enter a valid email address.');
      if (!/^[89]\d{7}$/.test(phone)) throw err('ValidationError', 'Enter an 8-digit Singapore mobile number (starts with 8 or 9).');
      if (!d.password || d.password.length < 8) throw err('ValidationError', 'Password must be at least 8 characters.');
      if (findByEmail(email)) throw err('ValidationError', 'An account with this email already exists — sign in instead.');
      otp = { code: String(Math.floor(1000 + Math.random() * 9000)), details: { name: name, company: company, email: email, phone: '+65 ' + phone.slice(0, 4) + ' ' + phone.slice(4), password: d.password, title: (d.title || '').trim() }, tries: 0, expires: Date.now() + 10 * 60000 };
      return { code: otp.code, phone: otp.details.phone };
    },
    resendCode: function () { if (!otp) throw err('ValidationError', 'Start registration again.'); otp.code = String(Math.floor(1000 + Math.random() * 9000)); otp.tries = 0; otp.expires = Date.now() + 10 * 60000; return { code: otp.code, phone: otp.details.phone }; },
    /** Step 2: check the code → create the PENDING account, notify both companies' dispatchers, sign in. */
    verifyCode: function (code) {
      if (!A.config.registrationOpen) return Promise.reject(err('RegistrationClosed', 'Account creation is switched off for now.'));
      if (!otp) return Promise.reject(err('ValidationError', 'Start registration again.'));
      if (Date.now() > otp.expires) { otp = null; return Promise.reject(err('ValidationError', 'The code expired — start again.')); }
      if (String(code).trim() !== otp.code) {
        otp.tries++; if (otp.tries >= 3) { otp = null; return Promise.reject(err('ValidationError', 'Too many wrong codes — start again.')); }
        return Promise.reject(err('ValidationError', 'Wrong code — ' + (3 - otp.tries) + ' tries left.'));
      }
      var d = otp.details; otp = null;
      return sha256(d.password).then(function (h) {
        var now = FSM.clock.now();
        var u = S.save('customerUsers', { id: S.nextId('customerUsers'), name: d.name, title: d.title, email: d.email, phone: d.phone, status: 'pending',
          companyNameTyped: d.company, registeredAt: now, links: [], passwordHash: h }, { by: 'system' });
        ['THR', 'BTK'].forEach(function (co) {                                                     // BR-11, BR-12.2
          S.save('notifications', { companyId: co, at: now, to: 'role:dispatcher', woId: null, userId: u.id, text: 'New customer sign-up to verify: ' + d.name + ' (' + d.company + ')', type: 'signup', readBy: [] }, { by: 'system', company: co });
        });
        var s = { userId: u.id, name: u.name, kind: 'customer', role: 'customer', status: 'pending', companies: [], company: null, since: Date.now() };
        write(s); return s;
      });
    },

    /** Demo-account list for the demo bar: one per role per company + the two-company manager + customers. */
    demoAccounts: function () {
      if (S.critique()) return A.critiqueAccounts().map(function (x) { return { group: 'Demo logins', label: x.label, email: x.email }; });   // 3.27: 3 logins only
      var st = S.list('staff'), out = [];
      ['THR', 'BTK'].forEach(function (co) {
        ['dispatcher', 'manager'].forEach(function (r) { var x = st.filter(function (s) { return s.role === r && s.companies.length === 1 && s.companies[0] === co; })[0]; if (x) out.push({ group: co === 'THR' ? 'Thrust staff' : 'BTK staff', label: x.name + ' — ' + (r === 'manager' ? 'Manager / Owner' : 'Dispatcher'), email: x.email }); });
        S.list('teams', { company: co }).forEach(function (t) { var x = st.filter(function (s) { return s.id === t.memberIds[0]; })[0]; out.push({ group: co === 'THR' ? 'Thrust staff' : 'BTK staff', label: x.name + ' — technician, ' + t.name, email: x.email }); });
      });
      st.filter(function (s) { return s.companies.length > 1; }).forEach(function (x) { out.push({ group: 'Both companies', label: x.name + ' — Manager / Owner (Thrust + BTK)', email: x.email }); });
      S.list('customerUsers').forEach(function (u) { out.push({ group: 'Customers', label: u.name + ' — ' + (u.status === 'verified' ? (u.links[0] ? S.get('customers', u.links[0].customerId).name : '') : 'pending verification (' + u.companyNameTyped + ')'), email: u.email, custom: !!u.passwordHash }); });
      return out;
    },
    /** 3.27 (J T 261206): the critique version's three demo logins. */
    critiqueAccounts: function () {
      var c = S.get('customerUsers', 'U-001'), d = S.get('staff', 'S-THR-D1'), tch = S.get('staff', 'S-ALPHA-1'), site = c && c.links[0] ? S.get('customers', c.links[0].customerId) : null;
      return [
        c && { role: 'customer', icon: '🏢', title: 'Customer', label: c.name + ' — Customer' + (site ? ' (' + site.name + ')' : ''), name: c.name, sub: site ? site.name : 'Customer', email: c.email },
        d && { role: 'coordinator', icon: '🖥️', title: 'Coordinator', label: d.name + ' — Coordinator', name: d.name, sub: 'Back office · Thrust Enterprise', email: d.email },
        tch && { role: 'technician', icon: '🔧', title: 'Technician', label: tch.name + ' — Technician', name: tch.name, sub: 'Field technician · crew leader', email: tch.email }
      ].filter(Boolean);
    },
    VIEW: VIEW
  };
  FSM.auth = A;
})();
