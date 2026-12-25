(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtDate = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('de-DE', {weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric'}) : '';
  const fmtKm = n => (Math.round(n * 10) / 10).toLocaleString('de-DE') + ' km';
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 2200); }

  /* ---------- data layer: Supabase or local demo ---------- */
  const cfg = window.KM_CONFIG || {};
  const online = !!(cfg.url && cfg.anonKey);
  // direct REST calls to Supabase (no SDK, nothing stored in the browser)
  async function rest(path, opt) {
    opt = opt || {};
    const r = await fetch(cfg.url + '/rest/v1/' + path, Object.assign({}, opt, {headers: {apikey: cfg.anonKey, Authorization: 'Bearer ' + cfg.anonKey, 'Content-Type': 'application/json', Prefer: 'return=representation'}}));
    if (!r.ok) { let m = r.status + ''; try { m = (await r.json()).message || m; } catch (e) {} throw new Error(m); }
    return r.status === 204 ? null : r.json();
  }
  const T = {members: 'jc_members', trips: 'jc_trips', events: 'jc_events'};
  const mem = {}; // demo mode only: data lives in memory until the page is closed
  const local = { get(k) { return (mem[k] || []).slice(); }, set(k, v) { mem[k] = v; } };
  const db = {
    async list(k) {
      if (!online) return local.get(k);
      return rest(T[k] + '?select=*');
    },
    async add(k, row) {
      row = Object.assign({id: uid(), created_at: new Date().toISOString()}, row);
      if (!online) { const a = local.get(k); a.push(row); local.set(k, a); return row; }
      return (await rest(T[k], {method: 'POST', body: JSON.stringify(row)}))[0];
    },
    async update(k, id, patch) {
      if (!online) { local.set(k, local.get(k).map(r => r.id === id ? Object.assign(r, patch) : r)); return; }
      await rest(T[k] + '?id=eq.' + encodeURIComponent(id), {method: 'PATCH', body: JSON.stringify(patch)});
    },
    async remove(k, id) {
      if (!online) { local.set(k, local.get(k).filter(r => r.id !== id)); return; }
      await rest(T[k] + '?id=eq.' + encodeURIComponent(id), {method: 'DELETE'});
    }
  };

  let S = {members: [], trips: [], events: []}, tab = 'home', tripMode = 'self', loadErr = null;
  async function load() {
    try {
      const to = new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung')), 10000));
      const [m, t, e] = await Promise.race([Promise.all([db.list('members'), db.list('trips'), db.list('events')]), to]);
      S.members = m.filter(x => !x.archived).sort((a, b) => a.name.localeCompare(b.name, 'de'));
      S.allMembers = m; S.trips = t; S.events = e; loadErr = null;
    } catch (err) { loadErr = err.message || String(err); }
    render();
  }
  // keep everyone in sync: refresh every 20 s and when the app comes back to the foreground
  const busyForm = () => document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
  if (online) { setInterval(() => { if (!document.hidden && !busyForm()) load(); }, 20000); document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); }); }

  /* ---------- fairness: who should drive next ---------- */
  const name = id => (S.allMembers || []).find(m => m.id === id)?.name || 'Unbekannt';
  function balances() {
    return S.members.map(m => {
      const mine = S.trips.filter(t => t.member_id === m.id);
      const km = mine.reduce((s, t) => s + (+t.km || 0), 0);
      const last = mine.map(t => t.date).sort().pop() || null;
      return {id: m.id, name: m.name, km, trips: mine.length, own: mine.filter(t => !t.external).length, ext: mine.filter(t => t.external).length, last};
    }).sort((a, b) => a.km - b.km || a.trips - b.trips || String(a.last || '').localeCompare(String(b.last || '')) || a.name.localeCompare(b.name, 'de'));
  }
  function suggest(forDate, excludeId) {
    // people already planned for another event that day are skipped
    const busy = new Set(S.events.filter(e => !e.done && e.date === forDate && e.assigned_member_id && e.id !== excludeId).map(e => e.assigned_member_id));
    // planned but not yet driven km count too, so one person is not booked for everything
    const planned = {}; S.events.filter(e => !e.done && e.assigned_member_id && e.id !== excludeId).forEach(e => planned[e.assigned_member_id] = (planned[e.assigned_member_id] || 0) + (+e.km_estimate || 0));
    return balances().filter(b => !busy.has(b.id)).map(b => Object.assign({}, b, {score: b.km + (planned[b.id] || 0), planned: planned[b.id] || 0}))
      .sort((a, b) => a.score - b.score || a.trips - b.trips || String(a.last || '').localeCompare(String(b.last || '')));
  }
  const why = b => `${fmtKm(b.km)} gefahren${b.planned ? `, ${fmtKm(b.planned)} schon eingeplant` : ''}${b.last ? `, zuletzt am ${fmtDate(b.last)}` : ', noch nie gefahren'}`;

  /* ---------- views ---------- */
  function render() {
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    const app = $('#app');
    let h = '';
    if (!online) h += `<div class="banner">Demo-Modus: Einträge sind nur vorübergehend, bis die gemeinsame Datenbank verbunden ist.</div>`;
    if (loadErr) h += `<div class="banner">Keine Verbindung zur Datenbank (${esc(loadErr)}). Prüfe dein Internet und lade neu.</div>`;
    if (!S.members.length && tab !== 'members') h += `<div class="card"><h2>Willkommen</h2><p class="muted">Leg zuerst alle Mitglieder an, dann könnt ihr Fahrten eintragen.</p><button class="full" data-go="members">Mitglieder anlegen</button></div>`;
    else h += ({home: vHome, add: vAdd, events: vEvents, log: vLog, members: vMembers}[tab])();
    app.innerHTML = h; bind();
  }

  function vHome() {
    const b = balances(), max = Math.max(1, ...b.map(x => x.km)), nx = suggest(today())[0];
    const upcoming = S.events.filter(e => !e.done && e.date >= today()).sort((a, c) => a.date.localeCompare(c.date))[0];
    let h = `<div class="hero"><img src="logo.png" alt="Logo Jugendclub Ponnsdorf"></div>`;
    if (nx) h += `<div class="card next"><div class="muted">Als Nächstes wäre dran</div><b>${esc(nx.name)}</b><div class="muted">${esc(why(nx))}</div></div>`;
    if (upcoming) {
      const who = upcoming.assigned_member_id ? `fährt: <b>${esc(name(upcoming.assigned_member_id))}</b>` : `noch kein Fahrer. Vorschlag: <b>${esc((suggest(upcoming.date, upcoming.id)[0] || {}).name || '–')}</b>`;
      h += `<div class="card"><div class="muted">Nächster Termin</div><h2 style="margin:4px 0">${esc(upcoming.title)}</h2><div class="muted">${fmtDate(upcoming.date)}${upcoming.km_estimate ? ' · ca. ' + fmtKm(+upcoming.km_estimate) : ''}</div><div class="sugg">${who}</div><button class="sec small" style="margin-top:10px" data-go="events">Alle Termine</button></div>`;
    }
    h += `<div class="card"><h2>Kilometer-Konto</h2><p class="muted" style="margin-top:-4px">Wer wenig gefahren ist, steht oben und ist als Nächstes dran. Externe Fahrer zählen für den, der sie besorgt hat.</p><ul class="rank">`;
    b.forEach((x, i) => { h += `<li><span class="pos">${i + 1}</span><div class="grow"><div><b>${esc(x.name)}</b></div><div class="muted">${x.own} selbst · ${x.ext} extern besorgt</div><div class="bar"><i style="width:${x.km / max * 100}%"></i></div></div><span class="km">${fmtKm(x.km)}</span></li>`; });
    return h + `</ul></div><button class="full" data-go="add">+ Fahrt eintragen</button>`;
  }

  function memberOpts(sel) { return S.members.map(m => `<option value="${m.id}"${m.id === sel ? ' selected' : ''}>${esc(m.name)}</option>`).join(''); }
  function vAdd(pre) {
    pre = pre || {};
    const nx = suggest(today())[0];
    return `<div class="card"><h2>Fahrt eintragen</h2>
      <div class="seg" id="mode"><button type="button" data-m="self" class="${tripMode === 'self' ? 'on' : ''}">Selbst gefahren</button><button type="button" data-m="ext" class="${tripMode === 'ext' ? 'on' : ''}">Externen Fahrer besorgt</button></div>
      <form id="tripF">
        <label for="tm">${tripMode === 'self' ? 'Wer ist gefahren?' : 'Wer hat den Fahrer besorgt?'}</label>
        <select id="tm" required>${memberOpts(pre.member_id || (nx && nx.id))}</select>
        <div class="${tripMode === 'ext' ? '' : 'hidden'}"><label for="tx">Name des Fahrers (optional)</label><input id="tx" placeholder="z. B. Papa von Max, Taxi"></div>
        <label for="te">Veranstaltung</label><input id="te" required placeholder="z. B. Dorffest Lauchhammer" value="${esc(pre.title || '')}" list="evlist">
        <datalist id="evlist">${[...new Set(S.trips.map(t => t.event_title).concat(S.events.map(e => e.title)))].map(t => `<option value="${esc(t)}">`).join('')}</datalist>
        <div class="row"><div><label for="td">Datum</label><input id="td" type="date" required value="${pre.date || today()}"></div>
        <div><label for="tk">Kilometer (hin + zurück)</label><input id="tk" type="number" inputmode="decimal" min="0.1" step="0.1" required value="${pre.km || ''}" placeholder="z. B. 42"></div></div>
        <label for="tn">Notiz (optional)</label><input id="tn" placeholder="z. B. 4 Leute mitgenommen">
        <button class="full" type="submit">Speichern</button>
      </form></div>`;
  }

  function vEvents() {
    const up = S.events.filter(e => !e.done).sort((a, b) => a.date.localeCompare(b.date));
    let h = `<div class="card"><h2>Termin planen</h2><form id="evF">
      <label for="en">Veranstaltung</label><input id="en" required placeholder="z. B. Silvesterparty Finsterwalde">
      <div class="row"><div><label for="ed">Datum</label><input id="ed" type="date" required value="${today()}"></div>
      <div><label for="ek">Kilometer ca.</label><input id="ek" type="number" inputmode="decimal" min="0" step="0.1" placeholder="optional"></div></div>
      <button class="full" type="submit">Termin speichern</button></form></div>`;
    h += `<div class="card"><h2>Bevorstehende Termine</h2>`;
    if (!up.length) h += `<p class="empty">Noch keine Termine geplant.</p>`;
    up.forEach(e => {
      const sg = suggest(e.date, e.id).slice(0, 3), past = e.date < today();
      h += `<div class="item"><div class="top"><b>${esc(e.title)}</b><button class="danger" data-delev="${e.id}" aria-label="Termin löschen">Löschen</button></div>
        <div class="muted">${fmtDate(e.date)}${e.km_estimate ? ' · ca. ' + fmtKm(+e.km_estimate) : ''}${past ? '<span class="tag">vorbei</span>' : ''}</div>`;
      if (e.assigned_member_id) h += `<div class="sugg">Fahrer: <b>${esc(name(e.assigned_member_id))}</b> <button class="sec small" data-unassign="${e.id}">Ändern</button></div>`;
      else if (sg.length) h += `<div class="sugg">Vorschlag: <b>${esc(sg[0].name)}</b> – ${esc(why(sg[0]))}${sg[1] ? `<br><span class="muted">Danach: ${sg.slice(1).map(x => esc(x.name)).join(', ')}</span>` : ''}
        <div class="row" style="margin-top:8px"><select data-pick="${e.id}">${memberOpts(sg[0].id)}</select><button class="small" data-assign="${e.id}">Fahrer festlegen</button></div></div>`;
      h += `<button class="sec small" style="margin-top:8px" data-done="${e.id}">Gefahren – als Fahrt eintragen</button></div>`;
    });
    return h + `</div>`;
  }

  function vLog() {
    const t = S.trips.slice().sort((a, b) => b.date.localeCompare(a.date) || String(b.created_at).localeCompare(String(a.created_at)));
    const total = t.reduce((s, x) => s + (+x.km || 0), 0);
    let h = `<div class="card"><h2>Alle Fahrten</h2><p class="muted" style="margin-top:-4px">${t.length} Fahrten · ${fmtKm(total)} insgesamt</p>`;
    if (!t.length) h += `<p class="empty">Noch keine Fahrten eingetragen.</p>`;
    t.forEach(x => { h += `<div class="item"><div class="top"><b>${esc(x.event_title)}</b><span class="km">${fmtKm(+x.km)}</span></div>
      <div class="muted">${fmtDate(x.date)} · ${esc(name(x.member_id))}${x.external ? `<span class="tag">extern${x.external_name ? ': ' + esc(x.external_name) : ''}</span>` : ''}</div>
      ${x.note ? `<div class="muted">${esc(x.note)}</div>` : ''}<button class="danger" data-deltrip="${x.id}">Löschen</button></div>`; });
    return h + `</div>`;
  }

  function vMembers() {
    let h = `<div class="card"><h2>Mitglieder</h2><form id="memF" class="row" style="align-items:flex-end"><div><label for="mn">Name</label><input id="mn" required maxlength="40" placeholder="z. B. Robert"></div><button type="submit" style="flex:none">Hinzufügen</button></form>`;
    if (!S.members.length) h += `<p class="empty">Noch niemand angelegt.</p>`;
    S.members.forEach(m => { h += `<div class="item"><div class="top"><b>${esc(m.name)}</b><button class="danger" data-delmem="${m.id}">Entfernen</button></div></div>`; });
    return h + `</div><div class="card"><h2>App aufs Handy holen</h2><p class="muted"><b>iPhone (Safari):</b> Teilen-Symbol → „Zum Home-Bildschirm“.<br><b>Android (Chrome):</b> Menü ⋮ → „App installieren“ oder „Zum Startbildschirm hinzufügen“.</p></div>`;
  }

  /* ---------- actions ---------- */
  async function run(fn, ok) { try { await fn(); if (ok) toast(ok); await load(); } catch (e) { toast('Fehler: ' + (e.message || e)); } }
  let prefill = null;
  // two-tap confirm (native dialogs can be blocked inside app previews)
  function sure(b, fn) { if (b.dataset.armed) return fn(); b.dataset.armed = 1; const t = b.textContent; b.textContent = 'Sicher? Nochmal tippen'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = t; } }, 3000); }
  function bind() {
    document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { tab = b.dataset.go; render(); scrollTo(0, 0); });
    document.querySelectorAll('#mode button').forEach(b => b.onclick = () => { tripMode = b.dataset.m; render(); });
    if (prefill && tab === 'add') { const p = prefill; prefill = null; $('#te').value = p.title; $('#td').value = p.date; if (p.km) $('#tk').value = p.km; if (p.member_id) $('#tm').value = p.member_id; $('#tripF').dataset.event = p.eventId; }
    const tf = $('#tripF'); if (tf) tf.onsubmit = e => { e.preventDefault(); const evId = tf.dataset.event;
      run(async () => {
        await db.add('trips', {member_id: $('#tm').value, external: tripMode === 'ext', external_name: tripMode === 'ext' ? $('#tx').value.trim() || null : null, event_title: $('#te').value.trim(), date: $('#td').value, km: +$('#tk').value, note: $('#tn').value.trim() || null});
        if (evId) await db.update('events', evId, {done: true});
        tab = 'home';
      }, 'Fahrt gespeichert'); };
    const ef = $('#evF'); if (ef) ef.onsubmit = e => { e.preventDefault(); run(() => db.add('events', {title: $('#en').value.trim(), date: $('#ed').value, km_estimate: $('#ek').value ? +$('#ek').value : null, done: false, assigned_member_id: null}), 'Termin gespeichert'); };
    const mf = $('#memF'); if (mf) mf.onsubmit = e => { e.preventDefault(); const n = $('#mn').value.trim(); if (S.members.some(m => m.name.toLowerCase() === n.toLowerCase())) return toast('Den Namen gibt es schon'); run(() => db.add('members', {name: n, archived: false}), n + ' hinzugefügt'); };
    document.querySelectorAll('[data-assign]').forEach(b => b.onclick = () => { const id = b.dataset.assign; run(() => db.update('events', id, {assigned_member_id: document.querySelector(`[data-pick="${id}"]`).value}), 'Fahrer festgelegt'); });
    document.querySelectorAll('[data-unassign]').forEach(b => b.onclick = () => run(() => db.update('events', b.dataset.unassign, {assigned_member_id: null})));
    document.querySelectorAll('[data-done]').forEach(b => b.onclick = () => { const e = S.events.find(x => x.id === b.dataset.done); prefill = {eventId: e.id, title: e.title, date: e.date, km: e.km_estimate, member_id: e.assigned_member_id}; tripMode = 'self'; tab = 'add'; render(); scrollTo(0, 0); });
    document.querySelectorAll('[data-delev]').forEach(b => b.onclick = () => { sure(b, () => run(() => db.remove('events', b.dataset.delev), 'Termin gelöscht')); });
    document.querySelectorAll('[data-deltrip]').forEach(b => b.onclick = () => { sure(b, () => run(() => db.remove('trips', b.dataset.deltrip), 'Fahrt gelöscht')); });
    document.querySelectorAll('[data-delmem]').forEach(b => b.onclick = () => { sure(b, () => run(() => db.update('members', b.dataset.delmem, {archived: true}), 'Entfernt')); });
  }
  document.querySelectorAll('#nav button').forEach(b => b.onclick = () => { tab = b.dataset.t; render(); scrollTo(0, 0); });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  load();
})();
