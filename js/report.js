/* =====================================================================
   report.js — printable visit report in Thrust's SR02 layout (step 3.15, J T 261125)
   Shared by the back office (office copy: shows "For internal use only" billing) and the
   customer app (customer copy: no billing). Source: Thrust SR02-11481/11482 (01 Extracted MD/).
   Older reports (no check-list sheets) still render: tasks, findings, readings.
   ===================================================================== */
window.FSM = window.FSM || {};
(function () {
  var S = FSM.store, U = null, esc = function (s) { return FSM.ui.esc(s == null ? '' : String(s)); };   // ui.js may load after this file — look it up when drawing
  var STATE = { done: '☑', na: '—', defect: '⚠' };
  var css = [
    '.sr02{font-size:12.5px;color:#0f172a}.sr02 .lh2{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:3px solid #0b7f7e;padding-bottom:8px;margin-bottom:10px}',
    '.sr02 .lh2 b{font-size:20px;color:#0b2f4e;letter-spacing:.2px}.sr02 .lh2 .a{font-size:11px;color:#475569;line-height:1.5}.sr02 .lh2 .bd{text-align:right;font-size:10.5px;color:#0b7f7e;font-weight:700}',
    '.sr02 h2{text-align:center;font-size:16px;letter-spacing:.5px;text-decoration:underline;margin:8px 0 10px}',
    '.sr02 table{width:100%;border-collapse:collapse;margin:0 0 10px}.sr02 td,.sr02 th{border:1px solid #94a3b8;padding:5px 7px;vertical-align:top;text-align:left}.sr02 th{background:#f1f5f9;width:26%;font-weight:700}',
    '.sr02 .cl td{padding:3px 6px}.sr02 .cl .sec td{background:#e2e8f0;font-weight:700}.sr02 .cl .st{width:28px;text-align:center;font-size:14px}.sr02 .cl .d{color:#b91c1c;font-weight:700}',
    '.sr02 .unitpage{break-before:page;page-break-before:always;margin-top:18px}.sr02 .gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}',
    '.sr02 .gal figure{margin:0}.sr02 .gal img{width:100%;height:130px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1}.sr02 .gal figcaption{font-size:10.5px;color:#475569}',
    '.sr02 .note{color:#b91c1c;font-size:11px}.sr02 .tick{display:inline-block;min-width:150px;margin-right:10px}.sr02 .sigimg img{max-height:70px;display:block}',
    /* 3.28 (J T 261206): Thrust's Maintenance Report layout (MR-2611-0011) */
    '.mr{font-size:12.5px;color:#0f172a}.mr .lh2{display:flex;justify-content:space-between;gap:12px;border-bottom:3px solid #c8102e;padding-bottom:8px;margin-bottom:12px}',
    '.mr .lh2 b{font-size:20px;color:#c8102e}.mr .lh2 .a{font-size:11px;color:#475569;line-height:1.5}.mr .lh2 .bd{text-align:right;font-size:10.5px;color:#0f172a;font-weight:700}',
    '.mr .top{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #c8102e;padding-bottom:6px;margin-bottom:10px}.mr .top h2{margin:0;font-size:16px;letter-spacing:.6px}',
    '.mr .tag{font-size:10.5px;font-weight:800;letter-spacing:.5px;margin-left:8px;padding:2px 6px;border-radius:4px}.mr .tag.fin{color:#15803d;background:#dcfce7}.mr .tag.iss{color:#b45309;background:#fef3c7}',
    '.mr .rn{text-align:right}.mr .rn small{display:block;font-size:10px;color:#475569;letter-spacing:.5px}.mr .rn b{color:#c8102e;font-size:16px}',
    '.mr .grid{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}.mr .f{border-bottom:1px solid #cbd5e1;padding:5px 0}.mr .f.w{grid-column:1/-1}.mr .f small{display:block;font-size:10px;color:#475569;letter-spacing:.5px;text-transform:uppercase}',
    '.mr .box{border:1px solid #cbd5e1;border-radius:8px;padding:10px 12px;margin:12px 0}.mr .box h3{margin:0 0 8px;font-size:12px;color:#c8102e;letter-spacing:.5px}',
    '.mr .sec{font-weight:800;margin:8px 0 2px}.mr .items{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}.mr .it{display:flex;justify-content:space-between;gap:8px;border-bottom:1px solid #f1f5f9;padding:3px 0}',
    '.mr .ok{color:#15803d;font-weight:800}.mr .na{color:#94a3b8;font-weight:700}.mr .df{color:#b91c1c;font-weight:800}.mr .rm{color:#b91c1c;font-size:11px}',
    '.mr .gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}.mr .gal figure{margin:0}.mr .gal img{width:100%;height:130px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1}.mr .gal figcaption{font-size:10.5px;color:#475569;text-align:center}',
    '.mr .sig{display:flex;justify-content:space-between;align-items:flex-end;gap:12px}.mr .sig img{max-height:70px;display:block}.mr .unitbox{break-inside:avoid}'
  ].join('');
  function addCss() { if (document.getElementById('sr02css')) return; var st = document.createElement('style'); st.id = 'sr02css'; st.textContent = css; document.head.appendChild(st); }
  function hm(ms) { if (ms == null) return '—'; var d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function units(w) { return w.equipmentIds && w.equipmentIds.length ? w.equipmentIds : [w.equipmentId]; }

  /** html(w, { office }) → the report article's inner HTML (put it inside #repDoc). Images carry data-fid (stored files) or src (sample photos). */
  function html(w, o) {
    addCss(); o = o || {}; U = FSM.ui;
    if (w.serviceReport.kind === 'maintenance' && /^MR-/.test(w.serviceReport.id)) return mrHtml(w, o);   // 3.28: Thrust's MR layout
    var r = w.serviceReport, m = r.kind === 'maintenance', co = (S.list('companies').filter(function (c) { return c.id === w.companyId; })[0]) || {};
    var site = S.get('sites', w.siteId), cust = S.get('customers', w.customerId), lists = S.ref('checklists') || {};
    var techIds = r.technicianIds && r.technicianIds.length ? r.technicianIds : [r.technicianId];
    var sheets = r.units && r.units.length ? r.units : [];
    var eqIds = units(w).concat(sheets.map(function (u) { return u.equipmentId; })).filter(function (id, k, a) { return a.indexOf(id) === k; });
    var eqs = eqIds.map(function (id) { return S.get('equipment', id); }).filter(Boolean);
    var closed = w.events.filter(function (x) { return x.to === 'CLOSED'; }).pop(), reopened = w.events.filter(function (x) { return x.from === 'COMPLETED' && x.to === 'IN_PROGRESS' && x.at >= r.at; }).pop();
    var h = '<div class="sr02">';
    h += '<div class="lh2"><div><b>' + esc(co.name || '') + '</b><div class="a">' + esc(co.address || '') + (co.regNo ? ' · Reg: ' + esc(co.regNo) : '') + '<br>' +
      (co.email ? 'Email: ' + esc(co.email) + ' · ' : '') + (co.phone ? 'Tel: ' + esc(co.phone) : '') + (co.fax ? ' · Fax: ' + esc(co.fax) : '') + '</div></div>' +
      '<div class="bd">' + (co.badges || []).map(esc).join('<br>') + '</div></div>';
    h += '<h2>' + (m ? 'SERVICE REPORT — MAINTENANCE' : 'SERVICE REPORT') + '</h2>';
    h += '<table><tr><th>Customer</th><td>' + esc(cust && cust.name) + '</td><th style="width:14%">Report</th><td><b>' + esc(r.id) + '</b></td></tr>' +
      '<tr><th>Job location</th><td>' + esc(site && site.name) + '<br><span style="color:#475569">' + esc(site && site.address) + '</span></td><th>Date</th><td>' + U.date(r.at) + '</td></tr>' +
      '<tr><th>Job</th><td>' + esc(w.id) + (m ? ' · Planned visit ' + U.dateTime(w.scheduledFor) : '') + '</td><th>Time in / out</th><td>' + hm(r.timeIn) + ' – ' + hm(r.timeOut) + '</td></tr>' +
      '<tr><th>Quotation ref · P/O ref</th><td colspan="3">' + esc(r.quotationRef || '—') + ' · ' + esc(r.poRef || '—') + '</td></tr>' +
      '<tr><th>Issue reported</th><td colspan="3">' + (m ? 'Maintenance service' : esc(w.problemTags.join(', ')) + ' — ' + esc(w.description) + (w.channel ? ' <span style="color:#475569">(reported by ' + esc(w.channel) + ')</span>' : '')) + '</td></tr>' +
      '<tr><th>Equipment</th><td colspan="3">' + eqs.map(function (e) { return '<div><b>' + esc(e.tag) + '</b> — ' + esc(e.typeName) + (e.label ? ' · ' + esc(e.label) : '') + ' · ' + esc(e.brand) + ' · Model ' + esc(e.model) + ' · S/N ' + esc(e.serial) + ' · ' + esc(e.location) + '</div>'; }).join('') + '</td></tr>' +
      '<tr><th>Work performed</th><td colspan="3">' + (r.tasks && r.tasks.length ? '<ul style="margin:0 0 4px;padding-left:18px">' + r.tasks.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') + 'Findings: ' + esc(r.findings) +
        (r.readings && r.readings.length ? '<br>Readings: ' + esc(r.readings.join(' · ')) : '') + '</td></tr>' +
      '<tr><th>Parts used</th><td colspan="3">' + esc(r.partsUsed && r.partsUsed.length ? r.partsUsed.join(', ') : 'None') + '</td></tr>' +
      '<tr><th>Follow-up recommendations</th><td colspan="3">' + esc(r.followUp || '—') + '</td></tr>';
    if (o.office) h += '<tr><th>For internal use only</th><td colspan="3">' + Object.keys(FSM.rules.BILLING).map(function (k) { return '<span class="tick">' + ((r.billing || []).indexOf(k) > -1 ? '☑' : '☐') + ' ' + esc(FSM.rules.BILLING[k]) + '</span>'; }).join('') + '</td></tr>';
    h += '<tr><th>Service by</th><td>' + techIds.map(function (id) { var t = S.get('staff', id); return '☑ ' + esc(t ? t.name : id); }).join('<br>') + '</td>' +
      '<th>Customer’s acknowledgement · Sign-off</th><td>' + (r.signedBy ? (r.signatureFile ? '<div class="sigimg"><img alt="Signature of ' + esc(r.signedBy) + '" data-fid="' + esc(r.signatureFile.id) + '"></div>' : '') + 'Signed on site by <b>' + esc(r.signedBy) + '</b>'
        : r.presentName ? 'Not signed — work witnessed by <b>' + esc(r.presentName) + '</b>' : '—') +
      '<br><span style="color:#475569;font-size:11px">' + (reopened ? 'Reopened ' + U.dateTime(reopened.at) + ' after the customer’s dispute — work continues; a new report will follow' : closed ? 'Closed ' + U.dateTime(closed.at) + (closed.actor === 'system' ? ' (automatically, BR-8.3 — not confirmed within the working days allowed)' : ' — confirmed by the customer') : (o.office ? 'Waiting for the customer to confirm in the app' : 'Waiting for your confirmation')) + '</span></td></tr></table>';
    // check-list pages, one per unit (Thrust's HOT / COLD sheets; LAUNDRY = draft)
    sheets.forEach(function (u) {
      var e = S.get('equipment', u.equipmentId), cl = u.checklist && lists[u.checklist], st = {}; (u.items || []).forEach(function (x) { st[x.id] = x; });
      h += '<div class="unitpage"><h2 style="font-size:14px">' + esc(cl ? cl.name.toUpperCase() : 'UNIT REMARKS') + '</h2><div style="margin-bottom:6px"><b>' + esc(e ? e.tag + ' — ' + e.typeName : u.equipmentId) + '</b>' + (e && e.label ? ' · ' + esc(e.label) : '') + '</div>';
      if (cl) {
        var sec = null;
        h += '<table class="cl">' + cl.items.map(function (it) {
          var x = st[it.id] || { state: 'na' }, row = '';
          if (it.section !== sec) { sec = it.section; row += '<tr class="sec"><td>' + esc(it.section) + '</td><td colspan="3">' + esc(it.sectionName) + '</td></tr>'; }
          return row + '<tr><td>' + esc(it.action) + '</td><td>' + esc(it.item) + (x.state === 'defect' ? ' <span class="d">— ' + esc(x.remark) + '</span>' : '') + '</td><td class="st' + (x.state === 'defect' ? ' d' : '') + '">' + STATE[x.state] + '</td></tr>';
        }).join('') + '</table><div class="note">☑ done · — not applicable · ⚠ defect (see remark)</div>';
      }
      h += '<table><tr><th>Remarks</th><td>' + esc(u.remarks || '—') + '</td></tr></table>';
      if (u.photos && u.photos.length) h += '<div class="gal">' + u.photos.map(function (p) { return '<figure><img alt="' + esc(p.name || 'photo') + '" ' + (p.id ? 'data-fid="' + esc(p.id) + '"' : 'src="' + esc(p.file) + '"') + '><figcaption>' + esc(p.tag === 'after' ? 'After' : p.tag === 'defect' ? 'Defect' : 'Before') + '</figcaption></figure>'; }).join('') + '</div>';
      h += '</div>';
    });
    var pics = (w.photos || []).concat(r.files || []);
    if (pics.length) h += '<div class="unitpage"><h2 style="font-size:14px">EQUIPMENT PHOTO GALLERY</h2><div class="gal">' + pics.map(function (p) { return '<figure><img alt="' + esc(p.name) + '" data-fid="' + esc(p.id) + '"><figcaption>' + esc(p.name || '') + '</figcaption></figure>'; }).join('') + '</div></div>';
    h += '<p style="margin-top:14px;font-size:10.5px;color:#64748b">Generated by the FSM Service Portal (prototype, sample data).</p></div>';
    return h;
  }
  /** 3.28 (J T 261206): Thrust's Maintenance Report (as MR-2611-0011) with the fixes: a check list per unit,
      the signer in the signature box, photos labelled by unit and before/after. FINALISED once the customer confirms. */
  function mrHtml(w, o) {
    var r = w.serviceReport, co = (S.list('companies').filter(function (c) { return c.id === w.companyId; })[0]) || {};
    var site = S.get('sites', w.siteId), cust = S.get('customers', w.customerId), lists = S.ref('checklists') || {};
    var techIds = r.technicianIds && r.technicianIds.length ? r.technicianIds : [r.technicianId];
    var sheets = r.units && r.units.length ? r.units : [];
    var eqIds = units(w).concat(sheets.map(function (u) { return u.equipmentId; })).filter(function (id, k, a) { return a.indexOf(id) === k; });
    var eqs = eqIds.map(function (id) { return S.get('equipment', id); }).filter(Boolean);
    var closed = w.events.filter(function (x) { return x.to === 'CLOSED'; }).pop(), fin = w.status === 'CLOSED';
    var contact = (w.siteContact && w.siteContact.name) || ((S.list('customerUsers').filter(function (u) { return u.status === 'verified' && (u.links || []).some(function (l) { return (l.siteIds || []).indexOf(w.siteId) > -1; }); })[0]) || {}).name || '—';
    var dmy = function (ms) { var d = new Date(ms); return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + d.getFullYear(); };
    var types = sheets.map(function (u) { var cl = u.checklist && lists[u.checklist]; return cl ? cl.name.replace(/^Maintenance Checklist \((.+)\)$/, '$1').replace(/ Maintenance Check List.*$/, '') : null; }).filter(function (x, k, a) { return x && a.indexOf(x) === k; });
    var checked = sheets.reduce(function (n, u) { return n + (u.items || []).filter(function (x) { return x.state !== 'na'; }).length; }, 0);
    var RES = { done: ['OK', 'ok'], na: ['N/A', 'na'], defect: ['DEFECT', 'df'] };
    var h = '<div class="mr">';
    h += '<div class="lh2"><div><b>' + esc(co.name || '') + '</b><div class="a">' + esc(co.address || '') + (co.regNo ? ' · Reg: ' + esc(co.regNo) : '') + '<br>' +
      (co.email ? 'Email: ' + esc(co.email) + ' · ' : '') + (co.phone ? 'Tel: ' + esc(co.phone) : '') + (co.fax ? ' · Fax: ' + esc(co.fax) : '') + '</div></div><div class="bd">' + (co.badges || []).map(esc).join('<br>') + '</div></div>';
    h += '<div class="top"><h2>MAINTENANCE REPORT' + (fin ? '<span class="tag fin">FINALISED</span>' : '<span class="tag iss">ISSUED — AWAITING CUSTOMER CONFIRMATION</span>') + '</h2><div class="rn"><small>REPORT NUMBER</small><b>' + esc(r.id) + '</b></div></div>';
    var f = function (label, val, wide) { return '<div class="f' + (wide ? ' w' : '') + '"><small>' + label + '</small>' + val + '</div>'; };
    h += '<div class="grid">' + f('Customer', esc(cust && cust.name)) + f('Date', dmy(r.at)) +
      f('Equipment / asset', eqs.map(function (e) { return esc(e.brand + ' ' + e.typeName) + ' (' + esc(e.serial) + ')'; }).join(', '), true) +
      f('Site location', esc(site && site.address), true) + f('Contact person', esc(contact)) + f('Technicians', techIds.map(function (id) { var x = S.get('staff', id); return esc(x ? x.name : id); }).join(', ')) +
      f('Checklist type', esc(types.join(', ') || '—')) + f('Visit', esc(w.id) + ' · planned ' + U.dateTime(w.scheduledFor) + ' · time in / out ' + hm(r.timeIn) + ' – ' + hm(r.timeOut)) +
      eqs.map(function (e) { return f(esc(e.brand + ' ' + e.typeName) + ' (' + esc(e.tag) + ') — model / serial no.', esc(e.model) + ' · ' + esc(e.serial)); }).join('') +
      f('Items checked', String(checked)) + '</div>';
    sheets.forEach(function (u) {
      var e = S.get('equipment', u.equipmentId), cl = u.checklist && lists[u.checklist], st = {}; (u.items || []).forEach(function (x) { st[x.id] = x; });
      h += '<div class="box unitbox"><h3>' + esc(cl ? cl.name.toUpperCase() : 'UNIT REMARKS') + ' — ' + esc(e ? e.tag + ' · ' + e.typeName + (e.label ? ' · ' + e.label : '') : u.equipmentId) + '</h3>';
      if (cl) {
        var secs = [], by = {};
        cl.items.forEach(function (it) { if (!by[it.section]) { by[it.section] = []; secs.push(it); } by[it.section].push(it); });
        h += secs.map(function (s0) {
          return '<div class="sec">' + esc(s0.section) + ' ' + esc(s0.sectionName) + '</div><div class="items">' + by[s0.section].map(function (it) {
            var x = st[it.id] || { state: 'na' }, res = RES[x.state] || RES.na;
            return '<div class="it"><span>' + esc(it.action + ' ' + it.item) + (x.state === 'defect' && x.remark ? '<br><span class="rm">' + esc(x.remark) + '</span>' : '') + '</span><span class="' + res[1] + '">' + res[0] + '</span></div>';
          }).join('') + '</div>';
        }).join('');
      }
      if (u.remarks) h += '<div style="margin-top:6px"><b>Remarks:</b> ' + esc(u.remarks) + '</div>';
      if (u.photos && u.photos.length) h += '<div class="gal" style="margin-top:8px">' + u.photos.map(function (p) { return '<figure><img alt="' + esc((e ? e.tag : '') + ' ' + (p.tag || 'photo')) + '" ' + (p.id ? 'data-fid="' + esc(p.id) + '"' : 'src="' + esc(p.file) + '"') + '><figcaption>' + esc(e ? e.tag : '') + ' · ' + esc(p.tag === 'after' ? 'After' : p.tag === 'defect' ? 'Defect' : 'Before') + '</figcaption></figure>'; }).join('') + '</div>';
      h += '</div>';
    });
    h += '<div class="box"><h3>REMARKS</h3>' + esc(r.findings || '—') + (r.readings && r.readings.length ? '<br>Readings: ' + esc(r.readings.join(' · ')) : '') + (r.partsUsed && r.partsUsed.length ? '<br>Parts used: ' + esc(r.partsUsed.join(', ')) : '') + '</div>';
    h += '<div class="box"><h3>RECOMMENDATIONS</h3>' + esc(r.followUp || '—') + '</div>';
    var pics = (w.photos || []).concat(r.files || []);
    if (pics.length) h += '<div class="box"><h3>OTHER PHOTOS</h3><div class="gal">' + pics.map(function (p) { return '<figure><img alt="' + esc(p.name) + '" data-fid="' + esc(p.id) + '"><figcaption>' + esc(p.name || '') + '</figcaption></figure>'; }).join('') + '</div></div>';
    if (o.office) h += '<div class="box"><h3>FOR INTERNAL USE ONLY</h3>' + Object.keys(FSM.rules.BILLING).map(function (k) { return '<span style="display:inline-block;min-width:150px;margin-right:10px">' + ((r.billing || []).indexOf(k) > -1 ? '☑' : '☐') + ' ' + esc(FSM.rules.BILLING[k]) + '</span>'; }).join('') + '</div>';
    h += '<div class="box"><h3>CUSTOMER SIGNATURE</h3><div class="sig"><div>' +
      (r.signedBy ? (r.signatureFile ? '<img alt="Signature of ' + esc(r.signedBy) + '" data-fid="' + esc(r.signatureFile.id) + '">' : '') + 'Signed by <b>' + esc(r.signedBy) + '</b>' : r.presentName ? 'Customer not on site — work witnessed by <b>' + esc(r.presentName) + '</b>' : '—') +
      '<div style="color:#475569;font-size:11px;margin-top:4px">' + (fin && closed ? 'Finalised ' + U.dateTime(closed.at) + (closed.actor === 'system' ? ' (automatically after 3 working days, BR-8.3)' : ' — confirmed by the customer') : 'Waiting for the customer’s confirmation in the app') + '</div></div>' +
      '<div style="text-align:right">Date: ' + dmy(r.at) + '</div></div></div>';
    h += '<p style="margin-top:14px;font-size:10.5px;color:#64748b">Generated by the FSM Service Portal (prototype, sample data).</p></div>';
    return h;
  }
  /** Load stored photos / signature into the report's images. */
  function loadImages(root) { (root || document).querySelectorAll('.sr02 img[data-fid], .mr img[data-fid]').forEach(function (img) { S.files.url(img.dataset.fid).then(function (u) { if (u) img.src = u; }); }); }
  FSM.report = { html: html, loadImages: loadImages };
})();
