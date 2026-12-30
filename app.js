'use strict';
const C = self.CONFIG, ALL = '*', COMMON = 'Common';
const $ = s => document.querySelector(s);
const main = $('#main'), sheet = $('#sheet'), viewer = $('#viewer');
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private: the sheet still has it */ } }
};
let me = store.get('me');                      // { code, name }
let data = store.get('data') || { expenses: [], people: [] };
data.events ||= [];
let loaded = !!store.get('data');
let tab = 'home', ev = ALL, filter = 'all', query = '';
let sync = 'idle', saves = 0;
let draftPhotos = [], removedPhotos = [];
const photoCache = new Map();

/* ---------- Small helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const round = n => Math.round(n * 100) / 100;
const cash = n => new Intl.NumberFormat(C.locale, { style: 'currency', currency: C.currency, minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n);
const plain = n => new Intl.NumberFormat(C.locale, { maximumFractionDigits: 2 }).format(n);
const num = s => { const t = String(s).replace(/[,\s]/g, ''); return /^\d*\.?\d+$|^\d+\.$/.test(t) ? round(Number(t)) : 0; };
const uid = () => 'x' + [...crypto.getRandomValues(new Uint8Array(10))].map(b => b.toString(16).padStart(2, '0')).join('');
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const asDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const nice = s => { const d = asDate(s); return isNaN(d) ? s : d.toLocaleDateString(C.locale, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }); };
const daysTo = s => Math.round((asDate(s) - asDate(today())) / 864e5);
const paidOf = x => round(x.payments.reduce((t, p) => t + p.amount, 0));
const leftOf = x => round(x.amount - paidOf(x));
const sum = (list, f) => round(list.reduce((t, x) => t + f(x), 0));
const byDue = (a, b) => (a.due || '9').localeCompare(b.due || '9');
const dayOf = x => x.created.slice(0, 10) && iso(new Date(x.created));
const opt = (v, sel, label = v) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(label)}</option>`;
function dueText(x) {
  const n = daysTo(x.due);
  return n < -1 ? `${-n} days late` : n === -1 ? '1 day late' : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due ${nice(x.due)}`;
}
let toastTimer, shownStrip;
function toast(t) { $('#toast').textContent = t; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, Math.max(3000, t.length * 80)); }

/* ---------- Talking to the backend ---------- */
async function api(action, extra = {}, who = me) {
  let res;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 60000);
  try {
    // A plain-text body avoids a CORS preflight, which Apps Script cannot answer.
    res = await fetch(C.apiUrl, { method: 'POST', body: JSON.stringify({ code: who.code, name: who.name, action, ...extra }), signal: ctl.signal });
    res = await res.json();
  } catch {
    throw new Error('Could not reach the family sheet. Check your internet and try again.');
  } finally { clearTimeout(timer); }
  if (res.auth && me) { me = null; store.set('me', null); shareSession(); sheet.close(); render(); toast('Enter the family code again'); }
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
function accept(d) { data = { expenses: d.expenses, people: d.people, events: d.events || [] };
  if (ev !== ALL && ev !== COMMON && !data.events.some(e => e.name === ev)) ev = ALL; loaded = true; store.set('data', data); }
async function refresh() {
  if (!me || !C.apiUrl || sync === 'busy' || saves) return;
  const before = saveCount;
  sync = 'busy'; status();
  try {
    const d = await api('list');
    if (before === saveCount) accept(d);        // ignore answers older than our own save
    sync = 'idle';
  } catch { sync = 'off'; }
  render();
}
let saveCount = 0;
async function change(action, extra) {
  saves++; saveCount++;
  try { accept(await api(action, extra)); sync = 'idle'; render(); } finally { saves--; saveCount++; }
}
function status() { $('#sync').textContent = !me ? '' : sync === 'busy' ? 'Updating…' : sync === 'off' ? 'Offline. Retry' : 'Refresh'; }

/* ---------- Screens ---------- */
function render() {
  $('#nav').hidden = $('#events').hidden = !me; status();
  if (!me) { if (!$('#join')) renderJoin(); return; }
  const late = data.expenses.filter(x => leftOf(x) > 0 && x.due && daysTo(x.due) < 0).length;
  $('#late').hidden = !late; $('#late').textContent = late;
  document.querySelectorAll('[data-tab]').forEach(b => b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#title').textContent = { home: 'Wedding expenses', due: 'To pay', all: 'All expenses' }[tab];
  const strip = [[ALL, 'All'], [COMMON, COMMON], ...eventList().map(e => [e.name, e.name])].map(([v, t]) => `<button type="button" data-ev="${esc(v)}" aria-pressed="${v === ev}">${esc(t)}</button>`).join('') + '<button type="button" class="new" data-act="newEvent">+ Event</button>';
  if (strip !== shownStrip) { // leave it alone otherwise, to keep its scroll and focus
    $('#events').innerHTML = shownStrip = strip;
    $('#events').scrollLeft = $('#events [aria-pressed=true]').offsetLeft - 120;
  }
  if (!loaded) main.innerHTML = `<div class="empty"><b>${sync === 'off' ? 'Could not load' : 'Loading expenses…'}</b>${sync === 'off' ? 'Check your internet, then tap Retry above.' : ''}</div>`;
  else ({ home: renderHome, due: renderDue, all: renderAll })[tab]();
}

function renderJoin() {
  $('#title').textContent = 'Wedding expenses';
  if (!C.apiUrl) { main.innerHTML = '<div class="empty"><b>Almost ready</b>Add the Apps Script link to config.js. SETUP.md shows how.</div>'; return; }
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const phone = /iPhone|iPad/.test(navigator.userAgent);
  main.innerHTML = `${phone && !installed ? `<div class="hint"><b>Put this on your home screen first</b><ol><li>Tap the menu next to the address at the bottom, then Share. On older iPhones, Share is its own button.</li><li>Tap View More if you see it, then Add to Home Screen</li><li>Open Wedding from your home screen and join there</li></ol></div>` : ''}
    <form id="join" class="join"><label>Your name<input name="name" autocomplete="given-name" autocorrect="off" maxlength="40" required></label>
    <label>Family code<input name="code" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX" required></label>
    <p class="error" role="alert"></p><button class="primary">Join</button></form>`;
}

function rowHtml(x) {
  const left = leftOf(x), late = left > 0 && x.due && daysTo(x.due) < 0;
  const tag = left <= 0 ? '<small class="paid">Paid</small>' : `<small class="${late ? 'late' : 'due'}">${left < x.amount ? cash(left) + ' left' : 'To be paid'}</small>`;
  const info = [inEvent(x), x.vendor || x.category, left > 0 && x.due ? dueText(x) : 'by ' + (x.payments[0]?.by || x.addedBy), x.photos.length ? 'invoice' : ''].filter(Boolean).join(' · ');
  return `<button type="button" class="row" data-act="open" data-id="${esc(x.id)}"><span><b>${esc(x.item)}</b><small>${esc(info)}</small></span><span><span class="num">${cash(x.amount)}</span>${tag}</span></button>`;
}
function dueHtml(x) {
  return `<div class="duerow"><button type="button" class="row" data-act="open" data-id="${esc(x.id)}"><span><b>${esc(x.item)}</b><small class="${daysTo(x.due) < 0 ? 'late' : ''}">${esc(dueText(x))}${inEvent(x) || x.vendor ? ' · ' + esc(inEvent(x) || x.vendor) : ''}</small></span><span class="num">${cash(leftOf(x))}</span></button><button type="button" class="pill" data-act="pay" data-id="${esc(x.id)}" aria-label="Pay ${esc(x.item)}">Pay</button></div>`;
}
const eventList = () => [...data.events].sort((a, b) => (a.date || '9').localeCompare(b.date || '9') || a.name.localeCompare(b.name));
const scope = () => ev === ALL ? data.expenses : data.expenses.filter(x => x.event === ev);
const inEvent = x => ev === ALL && x.event !== COMMON ? x.event : '';
const newest = () => [...scope()].sort((a, b) => b.created.localeCompare(a.created));
const unpaid = () => scope().filter(x => leftOf(x) > 0).sort(byDue);

function breakdown(title, entries) {
  const top = entries[0]?.[1];
  return `<h2>${title}</h2><div class="list">${entries.map(([c, v]) => `<div class="row cat"><span><b>${esc(c)}</b></span><span class="num">${cash(v)}</span><div class="meter"><i style="width:${v / top * 100}%"></i></div></div>`).join('')}</div>`;
}
const totals = (xs, key) => Object.entries(xs.reduce((m, x) => { m[x[key]] = round((m[x[key]] || 0) + x.amount); return m; }, {})).sort((a, b) => b[1] - a[1]);

function renderHome() {
  const xs = scope(), total = sum(xs, x => x.amount), paid = sum(xs, paidOf), left = round(total - paid);
  const next = unpaid().slice(0, 3), event = data.events.find(e => e.name === ev);
  main.innerHTML = `<section class="hero"><p>${ev === ALL ? 'Total expenses' : esc(ev)}${event?.date ? `, ${nice(event.date)}` : ''}</p><p class="num total">${cash(total)}</p>
    <div class="split" aria-hidden="true">${paid ? `<i style="flex:${paid}"></i>` : ''}${left ? `<i class="rest" style="flex:${left}"></i>` : ''}</div>
    <div class="pair"><div><span>Cash spent</span><span class="num">${cash(paid)}</span></div><div><span>To be paid</span><span class="num">${cash(left)}</span></div></div>
    ${event ? '<button type="button" class="link" data-act="editEvent">Edit event</button>' : ''}</section>
    ${xs.length ? '' : `<div class="empty"><b>No expenses yet</b>${ev === ALL ? 'Tap Add to record the first one. Everyone in the family will see it.' : ev === COMMON ? 'Use Common for costs that belong to no single event.' : `Tap Add to record one for ${esc(ev)}.`}</div>`}
    ${next.length ? `<h2>Next payments</h2><div class="list">${next.map(dueHtml).join('')}</div>` : ''}
    ${next.length && pushState() === 'off' ? remindHtml() : ''}
    ${xs.length ? `<h2>Latest</h2><div class="list">${newest().slice(0, 5).map(rowHtml).join('')}</div>` : ''}
    ${ev === ALL && data.events.length && xs.length ? breakdown('By event', totals(xs, 'event')) : ''}
    ${xs.length ? breakdown('By category', totals(xs, 'category')) : ''}`;
}

function renderDue() {
  const groups = [['Late', [], 'late-title'], ['Next 7 days', []], ['Next 30 days', []], ['Later', []]];
  unpaid().forEach(x => { const n = x.due ? daysTo(x.due) : 999; groups[n < 0 ? 0 : n <= 7 ? 1 : n <= 30 ? 2 : 3][1].push(x); });
  main.innerHTML = groups.filter(g => g[1].length).map(([t, xs, cls]) => `<h2 class="${cls || ''}">${t}<span class="num">${cash(sum(xs, leftOf))}</span></h2><div class="list">${xs.map(dueHtml).join('')}</div>`).join('')
    || '<div class="empty"><b>Nothing to pay</b>Expenses marked “To be paid” show up here by date.</div>';
  main.insertAdjacentHTML('beforeend', remindHtml());
}

function renderAll() {
  if (!$('#search')) main.innerHTML = `<input id="search" type="search" placeholder="Search item, vendor or person" aria-label="Search expenses" value="${esc(query)}">
    <div class="chips"><button type="button" data-filter="all">All</button><button type="button" data-filter="paid">Paid</button><button type="button" data-filter="due">To be paid</button></div><div id="results"></div>`;
  document.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', b.dataset.filter === filter));
  const q = query.trim().toLowerCase();
  const xs = newest().filter(x => (filter === 'all' || (filter === 'due') === leftOf(x) > 0) &&
    [x.item, x.event, x.vendor, x.category, x.note, x.addedBy, ...x.payments.map(p => p.by)].join(' ').toLowerCase().includes(q));
  const days = new Map();
  xs.forEach(x => { const d = dayOf(x); days.set(d, [...(days.get(d) || []), x]); });
  $('#results').innerHTML = [...days].map(([d, list]) => `<h2>${d === today() ? 'Today' : nice(d)}<span class="num">${cash(sum(list, x => x.amount))}</span></h2><div class="list">${list.map(rowHtml).join('')}</div>`).join('')
    || `<div class="empty"><b>${scope().length ? 'No matches' : 'No expenses yet'}</b></div>`;
}

/* ---------- Sheets that slide up ---------- */
const markDate = el => el.toggleAttribute('data-empty', !el.value);
function open(html) { sheet.innerHTML = html; sheet.querySelectorAll('[type=date]').forEach(markDate); if (!sheet.open) sheet.showModal(); sheet.scrollTop = 0; }
const head = t => `<div class="head"><h2 tabindex="-1" autofocus>${esc(t)}</h2><button type="button" class="close" data-act="close">Close</button></div>`;
function whoField(sel) {
  const names = [...new Set([...data.people, me.name, sel])].filter(Boolean);
  return `<label>Paid by<select name="by">${names.map(n => opt(n, sel)).join('')}${opt('+', '', 'Someone else…')}</select></label>`;
}
const otherField = '<label id="other" hidden>Their name<input name="otherName" maxlength="40" autocorrect="off"></label>';

function showExpense(x) {
  const paid = paidOf(x), left = leftOf(x);
  const fact = (k, v) => v ? `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>` : '';
  open(`${head(x.item)}
    <div class="figures"><div><span class="soft">Total</span><span class="num">${cash(x.amount)}</span></div><div><span class="soft">Paid</span><span class="num">${cash(paid)}</span></div><div><span class="soft">To be paid</span><span class="num">${cash(left)}</span></div></div>
    <dl class="facts">${left > 0 && x.due ? fact('Due date', `${nice(x.due)}${daysTo(x.due) <= 1 ? ` (${dueText(x).toLowerCase()})` : ''}`) : ''}${fact('Event', x.event)}${fact('Vendor', x.vendor)}${fact('Category', x.category)}${fact('Note', x.note)}${fact('Added by', `${x.addedBy}, ${nice(dayOf(x))}`)}</dl>
    ${x.payments.length ? `<h2 class="sub">Payments</h2><dl class="facts">${x.payments.map(p => `<div><dt>${nice(p.date)}, ${esc(p.by)}</dt><dd><span class="num">${cash(p.amount)}</span>${x.type === 'due' ? `<button type="button" class="rm" data-act="unpay" data-id="${esc(p.id)}" data-x="${esc(x.id)}">Remove</button>` : ''}</dd></div>`).join('')}</dl>` : ''}
    ${x.photos.length ? `<h2 class="sub">Invoice</h2><div class="photos">${x.photos.map(p => `<button type="button" class="thumb" data-act="view" data-photo="${esc(p)}">Loading…</button>`).join('')}</div>` : ''}
    <p class="error" role="alert"></p>
    ${left > 0 ? `<button type="button" class="primary" data-act="pay" data-id="${esc(x.id)}">Record a payment</button>` : ''}
    <button type="button" class="plain" data-act="edit" data-id="${esc(x.id)}">Edit</button>
    <button type="button" class="plain danger" data-act="delete" data-id="${esc(x.id)}">Delete</button>`);
  fillThumbs();
}

function showForm(x) {
  draftPhotos = []; removedPhotos = [];
  const first = x?.payments.find(p => p.id === x.id + '-0');
  const type = x?.type || 'cash';
  open(`${head(x ? 'Edit expense' : 'Add expense')}
  <form id="expense" data-id="${esc(x?.id || uid())}" data-new="${x ? '' : 1}" novalidate>
    <label>Amount (${esc(C.currency)})<input class="big num" name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${x ? plain(x.amount) : ''}"></label>
    <div class="seg" role="radiogroup" aria-label="Payment"><label><input type="radio" name="type" value="cash"${type === 'cash' ? ' checked' : ''}><span>Cash</span></label><label><input type="radio" name="type" value="due"${type === 'due' ? ' checked' : ''}><span>To be paid</span></label></div>
    <label>What is it for?<input name="what" maxlength="120" autocomplete="off" autocorrect="off" value="${esc(x?.item)}"></label>
    <label>Event<select name="event">${[COMMON, ...eventList().map(e => e.name)].map(n => opt(n, x?.event || (ev === ALL ? COMMON : ev))).join('')}</select></label>
    <div data-for="due"><div class="two"><label>Pay by date<input type="date" name="due" value="${esc(x?.due)}"></label><label>Advance paid <em>(if any)</em><input name="advance" inputmode="decimal" autocomplete="off" placeholder="0" value="${x?.type === 'due' && first ? plain(first.amount) : ''}"></label></div></div>
    <div data-for="paid"><div class="two">${whoField(first?.by || me.name)}<label>Paid on<input type="date" name="date" value="${esc(first?.date || today())}"></label></div>${otherField}</div>
    <div class="two"><label>Category<select name="category">${opt('', x ? null : '', 'Choose')}${[...new Set([...C.categories, x?.category].filter(Boolean))].map(c => opt(c, x?.category)).join('')}</select></label><label>Vendor <em>(optional)</em><input name="vendor" maxlength="80" autocomplete="off" autocorrect="off" value="${esc(x?.vendor)}"></label></div>
    <span class="label">Invoice</span><div class="photos" id="photos">${(x?.photos || []).map(p => `<div class="thumb" data-photo="${esc(p)}"><span>Loading…</span><button type="button" class="x" data-act="dropSaved" data-id="${esc(p)}">Remove</button></div>`).join('')}</div>
    <div class="two"><label class="plain pick">Take photo<input type="file" name="camera" accept="image/*" capture="environment"></label><label class="plain pick">From Photos<input type="file" name="library" accept="image/*" multiple></label></div>
    <label>Note <em>(optional)</em><textarea name="note" rows="2" maxlength="500">${esc(x?.note)}</textarea></label>
    <p class="error" role="alert"></p><button class="primary">${x ? 'Save changes' : 'Add expense'}</button>
  </form>`);
  formState(); fillThumbs();
}
function formState() {
  const f = $('#expense'); if (!f) return;
  const due = f.type.value === 'due';
  f.querySelector('[data-for=due]').hidden = !due;
  f.querySelector('[data-for=paid]').hidden = due && !num(f.advance.value);
}

function showPay(x) {
  open(`${head('Record a payment')}<p class="soft">${esc(x.item)}: ${cash(leftOf(x))} left to pay</p>
  <form id="payment" data-x="${esc(x.id)}" data-id="${uid()}" novalidate>
    <label>Amount (${esc(C.currency)})<input class="big num" name="amount" inputmode="decimal" autocomplete="off" value="${plain(leftOf(x))}"></label>
    <div class="two">${whoField(me.name)}<label>Paid on<input type="date" name="date" value="${today()}"></label></div>${otherField}
    <p class="error" role="alert"></p><button class="primary">Save payment</button></form>`);
}

function showEvent(e) {
  open(`${head(e ? 'Edit event' : 'Add event')}
  <form id="event" data-was="${esc(e?.name)}" novalidate>
    <label>Name<input name="title" maxlength="40" autocomplete="off" autocorrect="off" placeholder="Engagement" value="${esc(e?.name)}"></label>
    <label>Date <em>(optional)</em><input type="date" name="date" value="${esc(e?.date)}"></label>
    <p class="error" role="alert"></p><button class="primary">${e ? 'Save changes' : 'Add event'}</button>
    ${e ? '<button type="button" class="plain danger" data-act="deleteEvent">Remove event</button><p class="soft note">Its expenses are kept and move to Common.</p>' : ''}
  </form>`);
}

/* ---------- Payment reminders ---------- */
// The service worker cannot read localStorage, so leave it what it needs here.
async function shareSession() {
  try {
    const box = await caches.open('session');
    me ? await box.put('session', new Response(JSON.stringify({ ...me, apiUrl: new URL(C.apiUrl, location.href).href }))) : await box.delete('session');
  } catch { /* no secure storage: reminders are not offered here */ }
}
function pushState() {
  if (!('PushManager' in window) || !('Notification' in window) || !navigator.serviceWorker) return 'none';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && store.get('push') ? 'on' : 'off';
}
function remindHtml() {
  const s = pushState();
  const say = { none: 'Open Wedding from your home screen to turn these on.', blocked: 'Blocked. Allow them in Settings > Notifications > Wedding.', off: 'Get a notification on this phone before a payment is due.', on: 'On for this phone.' }[s];
  const btn = { off: '<button type="button" class="pill" data-act="pushOn">Turn on</button>', on: '<button type="button" class="pill" data-act="pushTest">Send test</button>' }[s] || '';
  return `<section class="remind"><div><b>Payment reminders</b><span class="soft">${say}</span>${s === 'on' ? '<button type="button" class="link" data-act="pushOff">Turn off</button>' : ''}</div>${btn}</section>`;
}
async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const key = await api('pushKey');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) });
  }
  if (store.get('push') !== sub.endpoint) {
    await api('pushOn', { endpoint: sub.endpoint, site: location.origin });
    store.set('push', sub.endpoint);
  }
}
async function busy(el, label, fn) {
  const was = el.textContent; el.disabled = true; el.textContent = label;
  try { await fn(); } catch (e) { toast(e.message); }
  el.disabled = false; el.textContent = was; render();
}

/* ---------- Photos ---------- */
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .78);
  } finally { URL.revokeObjectURL(url); }
}
async function addPhotos(input) {
  const f = input.form, files = [...input.files]; input.value = '';
  for (const file of files) {
    if (draftPhotos.length >= 6) { f.querySelector('.error').textContent = 'You can add up to 6 photos at a time.'; break; }
    try {
      const p = { id: uid(), data: await shrink(file) };
      if (!f.isConnected) return;
      draftPhotos.push(p); photoCache.set(p.id, p.data);
      $('#photos').insertAdjacentHTML('beforeend', `<div class="thumb"><img src="${p.data}" alt="New invoice photo"><button type="button" class="x" data-act="dropNew" data-id="${p.id}">Remove</button></div>`);
    } catch { f.querySelector('.error').textContent = 'That file could not be opened as a photo.'; }
  }
}
async function photo(id) {
  if (photoCache.has(id)) return photoCache.get(id);
  const key = 'photo-' + id, box = await self.caches?.open('photos').catch(() => null);
  const hit = await box?.match(key);
  const src = hit ? await hit.text() : await api('photo', { id });
  if (box && !hit) box.put(key, new Response(src)).catch(() => {});
  photoCache.set(id, src); return src;
}
function fillThumbs() {
  sheet.querySelectorAll('[data-photo]').forEach(async el => {
    const slot = el.querySelector('span');
    try {
      const src = await photo(el.dataset.photo), img = new Image(); img.src = src; img.alt = 'Invoice';
      slot ? slot.replaceWith(img) : el.replaceChildren(img);
    } catch { (slot || el).textContent = 'Not loaded'; }
  });
}

/* ---------- Events ---------- */
const byId = id => data.expenses.find(x => x.id === id);
const actions = {
  newEvent: () => showEvent(),
  editEvent: () => showEvent(data.events.find(e => e.name === ev)),
  deleteEvent: el => sure(el, 'Tap again to remove', async () => { await change('deleteEvent', { name: el.form.dataset.was }); sheet.close(); toast('Event removed'); }),
  pushOn: el => busy(el, 'Turning on…', async () => {
    // Must come first: iPhone only shows the question straight after a tap.
    if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications were not allowed');
    store.set('push', null); await shareSession();
    // An iPhone's notification service sometimes never answers.
    await Promise.race([subscribe(), new Promise((_, no) => setTimeout(() => no(new Error('Your phone did not answer. Close Wedding, open it again and try once more.')), 30000))]);
    toast('Reminders are on');
  }),
  pushTest: el => busy(el, 'Sending…', async () => { await api('pushTest', { endpoint: store.get('push') }); toast('Test sent'); }),
  pushOff: el => busy(el, 'Turning off…', async () => {
    await api('pushOff', { endpoint: store.get('push') });
    await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe();
    store.set('push', null); toast('Reminders are off');
  }),
  add: () => showForm(),
  sync: refresh,
  close: el => el.closest('dialog').close(),
  open: el => showExpense(byId(el.dataset.id)),
  edit: el => showForm(byId(el.dataset.id)),
  pay: el => showPay(byId(el.dataset.id)),
  view: async el => { try { viewer.querySelector('img').src = await photo(el.dataset.photo); viewer.showModal(); } catch (e) { toast(e.message); } },
  dropNew: el => { draftPhotos = draftPhotos.filter(p => p.id !== el.dataset.id); el.parentElement.remove(); },
  dropSaved: el => { removedPhotos.push(el.dataset.id); el.parentElement.remove(); },
  delete: el => sure(el, 'Tap again to delete', async () => { await change('deleteExpense', { id: el.dataset.id }); sheet.close(); toast('Expense deleted'); }),
  unpay: el => sure(el, 'Tap again', async () => { await change('deletePayment', { id: el.dataset.id }); showExpense(byId(el.dataset.x)); toast('Payment removed'); })
};
async function sure(el, label, fn) {
  if (!el.dataset.sure) {
    const was = el.textContent; el.dataset.sure = 1; el.textContent = label;
    setTimeout(() => { if (el.isConnected && !el.disabled) { delete el.dataset.sure; el.textContent = was; } }, 4000);
    return;
  }
  el.disabled = true; el.textContent = 'Removing…';
  try { await fn(); } catch (e) { el.disabled = false; delete el.dataset.sure; el.textContent = 'Try again'; const p = sheet.querySelector('.error'); if (p) p.textContent = e.message; }
}
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) { if (e.target === sheet && !sheet.querySelector('form')) sheet.close(); return; }
  if (b.dataset.act) actions[b.dataset.act](b);
  else if (b.dataset.tab) { tab = b.dataset.tab; main.innerHTML = ''; render(); scrollTo(0, 0); }
  else if (b.dataset.ev) { ev = b.dataset.ev; render(); scrollTo(0, 0); $('#events [aria-pressed=true]').scrollIntoView({ inline: 'center', block: 'nearest' }); $('#events [aria-pressed=true]').focus({ preventScroll: true }); }
  else if (b.dataset.filter) { filter = b.dataset.filter; renderAll(); }
});
document.addEventListener('input', e => {
  if (e.target.type === 'date') markDate(e.target);
  if (e.target.id === 'search') { query = e.target.value; renderAll(); }
  if (e.target.name === 'advance' || e.target.name === 'type') formState();
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.type === 'file') addPhotos(t);
  if (t.name === 'by') { $('#other').hidden = t.value !== '+'; if (t.value === '+') t.form.otherName.focus(); }
});
document.addEventListener('focusout', e => { const t = e.target; if (['amount', 'advance'].includes(t.name) && num(t.value)) t.value = plain(num(t.value)); });

const payer = f => f.by.value === '+' ? f.otherName.value.trim() : f.by.value;
const submits = {
  async join(f) {
    const who = { code: f.code.value.trim(), name: f.elements.name.value.trim() };
    const d = await api('join', {}, who);
    me = { code: who.code, name: d.you }; store.set('me', me); shareSession(); accept(d); main.innerHTML = ''; render();
  },
  async expense(f) {
    const v = n => f.elements[n].value.trim();
    const amount = num(v('amount')), due = v('type') === 'due', adv = num(v('advance')), old = byId(f.dataset.id);
    if (!amount) throw new Error('Enter the amount.');
    if (!v('what')) throw new Error('Say what it is for.');
    if (due && !v('due')) throw new Error('Pick the date it has to be paid by.');
    if (due && v('advance') && !adv && !/^0*\.?0*$/.test(v('advance'))) throw new Error('The advance is not a number.');
    if (due && adv > amount) throw new Error('The advance is more than the total.');
    const later = old ? sum(old.payments.filter(p => p.id !== old.id + '-0'), p => p.amount) : 0;
    const firstAmount = due ? adv : round(amount - later);
    if (firstAmount > 0 && !payer(f)) throw new Error('Add the name of who paid.');
    if (firstAmount > 0 && !v('date')) throw new Error('Pick the date it was paid.');
    await change('saveExpense', {
      expense: { id: f.dataset.id, item: v('what'), amount, event: v('event'), type: v('type'), due: v('due'), category: v('category'), vendor: v('vendor'), note: v('note') },
      first: firstAmount > 0 ? { amount: firstAmount, date: v('date'), by: payer(f) } : null, photos: draftPhotos, removedPhotos
    });
    sheet.close(); toast(f.dataset.new ? 'Expense added' : 'Changes saved');
  },
  async event(f) {
    const name = f.elements.title.value.trim(), was = f.dataset.was;
    if (!name) throw new Error('Give the event a name.');
    await change('saveEvent', { was: was || undefined, event: { name, date: f.elements.date.value } });
    ev = data.events.find(e => e.name.toLowerCase() === name.toLowerCase())?.name || ALL;
    sheet.close(); render(); $('#events [aria-pressed=true]').scrollIntoView({ inline: 'center', block: 'nearest' });
    toast(was ? 'Changes saved' : 'Event added');
  },
  async payment(f) {
    const amount = num(f.amount.value);
    if (!amount) throw new Error('Enter the amount.');
    if (!payer(f)) throw new Error('Add the name of who paid.');
    if (!f.date.value) throw new Error('Pick the date it was paid.');
    await change('pay', { payment: { id: f.dataset.id, expenseId: f.dataset.x, amount, date: f.date.value, by: payer(f) } });
    sheet.close(); toast('Payment saved');
  }
};
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('.primary'), err = f.querySelector('.error'), label = b.textContent;
  if (b.disabled) return;
  err.textContent = ''; b.disabled = true; b.textContent = f.id === 'join' ? 'Joining…' : 'Saving…';
  try { await submits[f.id](f); } catch (x) { err.textContent = x.message; err.scrollIntoView({ block: 'nearest' }); }
  b.disabled = false; b.textContent = label;
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
addEventListener('online', refresh);
setInterval(() => { if (!document.hidden) refresh(); }, 60000);

navigator.serviceWorker?.register('sw.js').catch(() => {});
const goDue = () => { if (!me) return; tab = 'due'; ev = ALL; sheet.close(); viewer.close(); main.innerHTML = ''; render(); };
navigator.serviceWorker?.addEventListener('message', e => { if (e.data === 'due') goDue(); });
if (location.hash === '#due') { history.replaceState(null, '', location.pathname); goDue(); }
render(); refresh();
if (me && C.apiUrl) { shareSession(); if (pushState() === 'on') subscribe().catch(() => {}); }
