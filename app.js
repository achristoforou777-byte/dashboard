(() => {
const C = window.CFG, LS = 'pd-code';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const eur = n => (n < -0.004 ? '−' : '') + '€' + Math.abs(n).toLocaleString('el-GR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const iso = d => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10) };
const today = () => iso(new Date());
const fmtDate = (s, o = { day: 'numeric', month: 'short' }) => s ? new Date(s + 'T12:00').toLocaleDateString('el-GR', o) : '';
const client = code => supabase.createClient(C.url, C.key, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { headers: code ? { 'x-dash-key': code } : {} }
});
const getCode = () => { try { return localStorage.getItem(LS) } catch { return null } };
const setCode = c => { try { c ? localStorage.setItem(LS, c) : localStorage.removeItem(LS) } catch {} };
let db = null, D = { projects: [], tasks: [], tx: [], rec: [], notes: [], rem: [] };
const pById = id => D.projects.find(p => p.id === id);
const pc = id => pById(id)?.color || 'var(--accent)';
const pdot = id => `<span class="pdot" style="background:${pc(id)}"></span>`;
const ICON = {
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  left: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>'
};
const KIND = { expense: 'Έξοδο', income: 'Έσοδο', settle: 'Μου πλήρωσε ο συνέταιρος', payout: 'Πλήρωσα τον συνέταιρο', return: 'Επιστροφή χρημάτων' };
const PAID = { me: 'εγώ', company: 'η εταιρεία', partner: 'ο συνέταιρος' };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function toast(t) { const el = $('toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.add('hidden'), 2200) }

/* ================= lock ================= */
let firstRun = false;
async function showLock(msg) {
  $('shell').classList.add('hidden'); $('lock').classList.remove('hidden');
  const { data: isSet } = await client().rpc('key_is_set');
  firstRun = isSet === false;
  $('lockTitle').textContent = firstRun ? 'Φτιάξε τον κωδικό σου' : 'Uphill';
  $('lockText').textContent = firstRun ? 'Διάλεξε κωδικό (τουλάχιστον 8 χαρακτήρες).' : 'Βάλε τον κωδικό σου.';
  $('go').textContent = firstRun ? 'Αποθήκευση' : 'Είσοδος';
  $('err').textContent = msg || '';
}
async function tryCode(code) { const { data, error } = await client(code).rpc('has_key'); return !error && data === true }
$('go').onclick = async () => {
  const code = $('code').value.trim(); $('err').textContent = '';
  if (firstRun) {
    if (code.length < 8) { $('err').textContent = 'Τουλάχιστον 8 χαρακτήρες.'; return }
    const { data, error } = await client().rpc('setup_key', { code });
    if (error || data !== true) { $('err').textContent = 'Δεν αποθηκεύτηκε.'; return }
  }
  if (await tryCode(code)) { setCode(code); boot(code) } else $('err').textContent = 'Λάθος κωδικός.';
};
$('code').addEventListener('keydown', e => { if (e.key === 'Enter') $('go').click() });
$('lockBtn').onclick = () => { setCode(null); location.hash = '#/'; showLock() };

/* ================= data ================= */
async function load() {
  const r = await Promise.all([
    db.from('projects').select('*').order('sort'),
    db.from('tasks').select('*'),
    db.from('transactions').select('*').order('date', { ascending: false }),
    db.from('recurring').select('*'),
    db.from('notes').select('*').order('date', { ascending: false }),
    db.from('reminders').select('*').order('remind_at')
  ]);
  for (const q of r) if (q.error) throw q.error;
  [D.projects, D.tasks, D.tx, D.rec, D.notes, D.rem] = r.map(q => q.data);
}
async function mutate(p, okMsg) {
  const { error } = await p;
  if (error) { toast('Κάτι πήγε στραβά: ' + error.message); return false }
  await load(); route(); if (okMsg) toast(okMsg); return true;
}

/* ================= money ================= */
function money(tx) {
  const m = { put: 0, back: 0, cost: 0, income: 0 };
  for (const t of tx) {
    const a = Number(t.amount) || 0, sh = (t.my_share ?? 100) / 100;
    if (t.kind === 'expense') { if (t.paid_by === 'me') m.put += a; m.cost += a * sh }
    else if (t.kind === 'income') m.income += a * sh;
    else if (t.kind === 'settle' || t.kind === 'return') m.back += a;
    else if (t.kind === 'payout') m.put += a;
  }
  m.net = m.put - m.back; m.result = m.income - m.cost; return m;
}
// >0: partner owes me, <0: I owe partner
function partnerBal(p) {
  if (!p || !p.partner || p.my_share == null) return null;
  let b = 0;
  for (const t of D.tx.filter(x => x.project_id === p.id)) {
    const a = +t.amount || 0, s = (t.my_share ?? p.my_share) / 100;
    if (t.kind === 'expense' && t.paid_by === 'me') b += a * (1 - s);
    else if (t.kind === 'expense' && t.paid_by === 'partner') b -= a * s;
    else if (t.kind === 'settle') b -= a;
    else if (t.kind === 'payout') b += a;
  }
  return Math.round(b * 100) / 100;
}
const balTxt = (p, b) => Math.abs(b) < 0.005 ? `Είσαι πάτσι με ${esc(p.partner)}` : b > 0 ? `${esc(p.partner)} σου χρωστάει` : `Χρωστάς σε ${esc(p.partner)}`;
const activeRec = () => D.rec.filter(r => !r.end_date || r.end_date >= today());
const monthly = rec => rec.reduce((s, r) => s + Number(r.amount) * ((r.my_share ?? 100) / 100), 0);
// next payment date of a monthly recurring item (same day of month as start_date)
function nextPay(r, from = today()) {
  const day = +r.start_date.slice(8, 10), f = new Date(from + 'T12:00');
  for (let i = 0; i < 3; i++) {
    const y = f.getFullYear(), mo = f.getMonth() + i, last = new Date(y, mo + 1, 0).getDate();
    const d = iso(new Date(y, mo, Math.min(day, last), 12));
    if (d >= from && d >= r.start_date) return d;
  }
}

/* ================= pieces ================= */
function dueTxt(t) {
  if (!t.due_date) return '<span>Χωρίς ημερομηνία</span>';
  const days = Math.round((new Date(t.due_date + 'T12:00') - new Date(today() + 'T12:00')) / 864e5);
  const when = fmtDate(t.due_date, { weekday: 'short', day: 'numeric', month: 'short' }) + (t.due_time ? ' · ' + t.due_time : '');
  if (t.done) return `<span>${when}</span>`;
  if (days < 0) return `<span class="late">Καθυστερεί ${-days} ${-days === 1 ? 'μέρα' : 'μέρες'}</span> · ${when}`;
  if (days === 0) return `<span class="late">Σήμερα</span>${t.due_time ? ' · ' + t.due_time : ''}`;
  if (days === 1) return `Αύριο${t.due_time ? ' · ' + t.due_time : ''}`;
  return when;
}
const sortTasks = ts => ts.slice().sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || (a.due_time || '').localeCompare(b.due_time || ''));
function taskRows(ts, showProject = true) {
  if (!ts.length) return '<div class="empty">Τίποτα εδώ.</div>';
  return ts.map(t => `<div class="row">
    <button class="check ${t.done ? 'done' : ''}" data-act="toggle" data-id="${t.id}" title="${t.done ? 'Άνοιξε ξανά' : 'Ολοκληρώθηκε'}"></button>
    <div class="main click" data-act="edittask" data-id="${t.id}"><div class="t">${esc(t.title)}${t.priority === 'high' ? '<span class="pill">σημαντικό</span>' : ''}</div>
      <div class="m">${showProject ? pdot(t.project_id) + esc(pById(t.project_id)?.name || '') + ' · ' : ''}${dueTxt(t)}</div></div>
    <button class="x" data-act="deltask" data-id="${t.id}" title="Διαγραφή">${ICON.trash}</button></div>`).join('');
}
function txRows(tx, showProject = true) {
  if (!tx.length) return '<div class="empty">Καμία κίνηση ακόμα.</div>';
  return tx.map(t => {
    const sign = t.kind === 'expense' || t.kind === 'payout' ? '−' : '+';
    const who = t.kind === 'expense' && t.paid_by ? ' · πλήρωσε ' + PAID[t.paid_by] : '';
    return `<div class="row"><div class="main click" data-act="edittx" data-id="${t.id}"><div class="t">${esc(t.description || KIND[t.kind])}</div>
      <div class="m">${fmtDate(t.date)}${showProject ? ' · ' + pdot(t.project_id) + esc(pById(t.project_id)?.name || '') : ''} · ${KIND[t.kind]}${who}${t.category ? ' · ' + esc(t.category) : ''}</div></div>
      <div class="amt ${t.kind !== 'expense' && t.kind !== 'payout' ? 'acc' : ''}">${sign}${eur(+t.amount)}</div>
      <button class="x" data-act="deltx" data-id="${t.id}" title="Διαγραφή">${ICON.trash}</button></div>`;
  }).join('');
}
function recRows(rec) {
  if (!rec.length) return '<div class="empty">Κανένα πάγιο.</div>';
  return rec.map(r => `<div class="row"><div class="main click" data-act="editrec" data-id="${r.id}"><div class="t">${esc(r.description)}</div>
    <div class="m">${pdot(r.project_id)}${esc(pById(r.project_id)?.name || '')} · κάθε μήνα στις ${+r.start_date.slice(8, 10)} · επόμενη ${fmtDate(nextPay(r))}</div></div>
    <div class="amt">${eur(+r.amount)}</div>
    <button class="x" data-act="delrec" data-id="${r.id}" title="Διαγραφή">${ICON.trash}</button></div>`).join('');
}
function noteRows(ns) {
  if (!ns.length) return '<div class="empty">Καμία σημείωση.</div>';
  return ns.map(n => `<div class="row"><div class="main click" data-act="editnote" data-id="${n.id}"><div class="t">${esc(n.text)}</div><div class="m">${fmtDate(n.date)}</div></div>
    <button class="x" data-act="delnote" data-id="${n.id}" title="Διαγραφή">${ICON.trash}</button></div>`).join('');
}
const fmtDT = s => new Date(s).toLocaleString('el-GR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function remRows(rs) {
  if (!rs.length) return '<div class="empty">Καμία υπενθύμιση. Γράψε στο chat «θύμισέ μου…».</div>';
  return rs.map(r => `<div class="row"><div class="main"><div class="t">⏰ ${esc(r.text)}</div><div class="m">${r.project_id ? pdot(r.project_id) + esc(pById(r.project_id)?.name || '') + ' · ' : ''}${fmtDT(r.remind_at)}</div></div>
    <button class="x" data-act="delrem" data-id="${r.id}" title="Διαγραφή">${ICON.trash}</button></div>`).join('');
}
const upcomingRem = () => D.rem.filter(r => !r.sent_at);
const stat = (l, v, h = '', cls = '') => `<div class="card stat ${cls}"><div class="l">${l}</div><div class="v">${v}</div>${h ? `<div class="h">${h}</div>` : ''}</div>`;

/* ================= pages ================= */
function pageHome() {
  const all = money(D.tx), open = sortTasks(D.tasks.filter(t => !t.done));
  const late = open.filter(t => t.due_date && t.due_date < today()).length;
  const soonPays = activeRec().map(r => ({ r, d: nextPay(r) })).filter(x => x.d).sort((a, b) => a.d.localeCompare(b.d)).slice(0, 4);
  return `<div class="ph"><div><div class="sub">${new Date().toLocaleDateString('el-GR', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      <h1>Σήμερα<span class="d">.</span></h1></div>
      <div class="acts"><button class="btn primary" data-act="addtask">${ICON.plus}Task</button><button class="btn" data-act="addtx">${ICON.plus}Πληρωμή</button></div></div>
    ${pushOn() ? '' : `<div class="card pushcard"><div><b>🔔 Ενεργοποίησε τις ειδοποιήσεις</b><div class="m">Για tasks με ώρα, υπενθυμίσεις και πρωινή σύνοψη στις 08:00.</div></div><button class="btn acc" data-act="push">Ενεργοποίηση</button></div>`}
    <div class="grid g4">
      ${stat('Αποτέλεσμα όλων (το μερίδιό μου)', `<span class="acc">${eur(all.result)}</span>`, `Έσοδα ${eur(all.income)} · κόστος ${eur(all.cost)}`, 'hero')}
      ${stat('Έβαλα από την τσέπη μου', eur(all.put), `Πήρα πίσω ${eur(all.back)}`)}
      ${stat('Καθαρά έξω', eur(all.net), `Πάγια ${eur(monthly(activeRec()))} / μήνα`)}
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div><h2>Ανοιχτά tasks</h2><div class="card pad0">${taskRows(open)}</div></div>
      <div><h2>Προς παρακολούθηση</h2>
        <div class="card stat"><div class="l">Ανοιχτά tasks</div><div class="v">${open.length}</div>
          ${late ? `<div style="margin-top:10px"><span class="badge">✕ ${late} καθυστερούν</span></div>` : ''}</div>
        <h2>Λογαριασμοί με συνεταίρους</h2><div class="card pad0">${D.projects.map(p => ({ p, b: partnerBal(p) })).filter(x => x.b != null).map(x => `<a class="row" href="#/p/${x.p.id}"><div class="main"><div class="t">${balTxt(x.p, x.b)}</div><div class="m">${pdot(x.p.id)}${esc(x.p.name)}</div></div><div class="amt acc">${eur(Math.abs(x.b))}</div></a>`).join('') || '<div class="empty">Κανένας.</div>'}</div>
        <h2>Υπενθυμίσεις</h2><div class="card pad0">${remRows(upcomingRem().slice(0, 5))}</div>
        <h2>Επόμενες πληρωμές</h2><div class="card pad0">${soonPays.length ? soonPays.map(x => `<div class="row"><div class="main"><div class="t">${esc(x.r.description)}</div><div class="m">${fmtDate(x.d, { weekday: 'short', day: 'numeric', month: 'short' })}</div></div><div class="amt">${eur(+x.r.amount)}</div></div>`).join('') : '<div class="empty">Καμία.</div>'}</div>
      </div>
    </div>
    <h2>Projects</h2><div class="grid g3">${D.projects.map(projCard).join('')}</div>`;
}
function projCard(p) {
  const m = money(D.tx.filter(t => t.project_id === p.id)), open = D.tasks.filter(t => t.project_id === p.id && !t.done).length;
  return `<a class="card pc" href="#/p/${p.id}" style="--pc:${p.color || 'var(--accent)'}"><div class="top"><span class="n">${esc(p.name)}</span>
    <span class="s">${[p.my_share != null ? p.my_share + '%' : '', p.partner ? 'με ' + esc(p.partner) : ''].filter(Boolean).join(' · ')}</span></div>
    <div class="nums"><div>Αποτέλεσμα<b class="acc">${eur(m.result)}</b></div>${(() => { const b = partnerBal(p); return b == null ? `<div>Έβαλα<b>${eur(m.put)}</b></div>` : `<div>${Math.abs(b) < .005 ? 'Πάτσι' : b > 0 ? 'Σου χρωστάει' : 'Χρωστάς'}<b>${eur(Math.abs(b))}</b></div>` })()}<div>Tasks<b>${open}</b></div></div></a>`;
}
let projTab = 'tasks';
function pageProject(id) {
  const p = pById(id); if (!p) return '<div class="empty">Δεν βρέθηκε το project.</div>';
  const tx = D.tx.filter(t => t.project_id === id), m = money(tx);
  const ts = D.tasks.filter(t => t.project_id === id);
  const open = sortTasks(ts.filter(t => !t.done)), done = ts.filter(t => t.done).sort((a, b) => (b.done_at || '').localeCompare(a.done_at || ''));
  const rec = activeRec().filter(r => r.project_id === id), notes = D.notes.filter(n => n.project_id === id);
  const tabs = [['tasks', `Tasks (${open.length})`], ['money', `Κινήσεις (${tx.length})`], ['rec', `Πάγια (${rec.length})`], ['notes', `Σημειώσεις (${notes.length})`], ['done', `Ολοκληρωμένα (${done.length})`]];
  const body = { tasks: () => taskRows(open, false), money: () => txRows(tx, false), rec: () => recRows(rec), notes: () => noteRows(notes), done: () => taskRows(done, false) }[projTab]();
  const addBtn = { tasks: ['addtask', 'Task'], done: ['addtask', 'Task'], money: ['addtx', 'Πληρωμή'], rec: ['addrec', 'Πάγιο'], notes: ['addnote', 'Σημείωση'] }[projTab];
  return `<div class="ph"><div><div class="sub">${[p.my_share != null ? 'Το ποσοστό μου ' + p.my_share + '%' : '', p.partner ? 'με ' + esc(p.partner) : ''].filter(Boolean).join(' · ') || 'Project'}</div>
      <h1>${esc(p.name)}${p.name.endsWith('.') ? '' : `<span class="d" style="color:${p.color || 'var(--accent)'}">.</span>`}</h1>${p.description ? `<div class="m" style="color:var(--muted);margin-top:6px;max-width:640px">${esc(p.description)}</div>` : ''}</div>
      <div class="acts"><button class="btn primary" data-act="addtask" data-p="${id}">${ICON.plus}Task</button><button class="btn" data-act="addtx" data-p="${id}">${ICON.plus}Πληρωμή</button></div></div>
    <div class="grid g4">
      ${stat('Αποτέλεσμα (το μερίδιό μου)', `<span class="acc">${eur(m.result)}</span>`, `Έσοδα ${eur(m.income)} · κόστος ${eur(m.cost)}`)}
      ${(() => { const b = partnerBal(p); return b == null ? stat('Έβαλα', eur(m.put), `Πήρα πίσω ${eur(m.back)}`) :
        `<div class="card stat bal"><div class="l">${balTxt(p, b)}</div><div class="v acc">${eur(Math.abs(b))}</div>
         ${Math.abs(b) >= 0.005 ? `<button class="btn small acc" style="margin-top:10px" data-act="settle" data-p="${id}">Εξόφληση</button>` : ''}</div>` })()}
      ${stat('Έβαλα', eur(m.put), `Πήρα πίσω ${eur(m.back)}`)}${stat('Πάγια / μήνα (μερίδιό μου)', eur(monthly(rec)))}
    </div>
    <div class="tabs" style="margin-top:26px">${tabs.map(([k, l]) => `<button class="${projTab === k ? 'on' : ''}" data-act="tab" data-k="${k}">${l}</button>`).join('')}</div>
    <div class="card pad0">${body}</div>
    <div style="margin-top:12px"><button class="btn small" data-act="${addBtn[0]}" data-p="${id}">${ICON.plus}${addBtn[1]}</button></div>`;
}
function pageTasks() {
  const open = sortTasks(D.tasks.filter(t => !t.done));
  return `<div class="ph"><div><h1>Όλα τα tasks<span class="d">.</span></h1></div><div class="acts"><button class="btn primary" data-act="addtask">${ICON.plus}Task</button></div></div>
    <div class="card pad0">${taskRows(open)}</div>`;
}
function pageMoney() {
  return `<div class="ph"><div><h1>Κινήσεις<span class="d">.</span></h1></div><div class="acts"><button class="btn primary" data-act="addtx">${ICON.plus}Πληρωμή</button><button class="btn" data-act="addrec">${ICON.plus}Πάγιο</button></div></div>
    <h2>Μηνιαία πάγια</h2><div class="card pad0">${recRows(activeRec())}</div>
    <h2>Όλες οι κινήσεις</h2><div class="card pad0">${txRows(D.tx)}</div>`;
}
function pageReminders() {
  return `<div class="ph"><div><h1>Υπενθυμίσεις<span class="d">.</span></h1></div><div class="acts"><a class="btn primary" href="#/chat">Νέα από το chat</a></div></div>
    <h2>Επόμενες</h2><div class="card pad0">${remRows(upcomingRem())}</div>
    <h2>Στάλθηκαν</h2><div class="card pad0">${remRows(D.rem.filter(r => r.sent_at).reverse().slice(0, 20))}</div>`;
}
function pageProjects() {
  return `<div class="ph"><div><h1>Projects<span class="d">.</span></h1></div></div><div class="grid g3">${D.projects.map(projCard).join('')}</div>
    <h2>Περισσότερα</h2><div class="card pad0">
      <a class="row" href="#/money"><div class="main"><div class="t">Όλες οι κινήσεις</div></div>›</a>
      <a class="row" href="#/tasks"><div class="main"><div class="t">Όλα τα tasks</div></div>›</a>
      <a class="row" href="#/reminders"><div class="main"><div class="t">Υπενθυμίσεις</div></div>›</a>
      <a class="row" href="#/calendar"><div class="main"><div class="t">Ημερολόγιο</div></div>›</a></div>`;
}
let calMonth = new Date(); calMonth.setDate(1);
function pageCalendar() {
  const y = calMonth.getFullYear(), mo = calMonth.getMonth();
  const first = new Date(y, mo, 1), start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
  const ev = {};
  const add = (d, h) => (ev[d] ??= []).push(h);
  D.tasks.filter(t => t.due_date).forEach(t => add(t.due_date, `<span class="ev click ${t.done ? 'done' : ''}" style="border-left:3px solid ${pc(t.project_id)}" data-act="edittask" data-id="${t.id}" title="${esc(t.title)}">${t.due_time ? t.due_time + ' ' : ''}${esc(t.title)}</span>`));
  activeRec().forEach(r => { for (let i = -1; i <= 1; i++) { const d = nextPay(r, iso(new Date(y, mo + i, 1, 12))); if (d) add(d, `<span class="ev pay click" style="border-left:3px solid ${pc(r.project_id)}" data-act="editrec" data-id="${r.id}" title="${esc(r.description)}">€ ${esc(r.description)}</span>`) } });
  D.rem.forEach(r => { const k = iso(new Date(r.remind_at)); add(k, `<span class="ev ${r.sent_at ? 'done' : ''}" title="${esc(r.text)}">⏰ ${new Date(r.remind_at).toLocaleTimeString('el-GR', { hour: '2-digit', minute: '2-digit' })} ${esc(r.text)}</span>`) });
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i); const k = iso(d);
    cells += `<div class="day ${d.getMonth() !== mo ? 'out' : ''} ${k === today() ? 'today' : ''}" data-act="dayadd" data-d="${k}"><div class="num">${d.getDate()}</div>${[...new Set(ev[k] || [])].join('')}</div>`;
  }
  return `<div class="ph"><div><h1>Ημερολόγιο<span class="d">.</span></h1></div><div class="acts"><button class="btn primary" data-act="addtask">${ICON.plus}Task</button></div></div>
    <div class="cal-head"><button class="btn small" data-act="calprev">${ICON.left}</button><h3>${first.toLocaleDateString('el-GR', { month: 'long', year: 'numeric' })}</h3><button class="btn small" data-act="calnext">${ICON.right}</button><button class="btn small" data-act="caltoday">Σήμερα</button></div>
    <div class="cal">${['Δευ', 'Τρι', 'Τετ', 'Πεμ', 'Παρ', 'Σαβ', 'Κυρ'].map(d => `<div class="dn">${d}</div>`).join('')}${cells}</div>`;
}

/* ================= chat ================= */
const CH = 'uphill-chat';
let chat = (() => { try { return JSON.parse(localStorage.getItem(CH)) || [] } catch { return [] } })();
const saveChat = () => { try { localStorage.setItem(CH, JSON.stringify(chat.slice(-60))) } catch {} };
let chatBusy = false;
const ACT_LABEL = { task: 'Task', tx: 'Κίνηση', rec: 'Πάγιο', note: 'Σημείωση', reminder: 'Υπενθύμιση', complete_task: 'Ολοκλήρωση task' };
function actSummary(x) {
  const p = x.project_id ? pdot(x.project_id) + esc(pById(x.project_id)?.name || '') : '';
  switch (x.type) {
    case 'task': return `<b>${esc(x.title)}</b><div class="m">${p}${x.due_date ? ' · ' + fmtDate(x.due_date, { weekday: 'short', day: 'numeric', month: 'short' }) : ''}${x.due_time ? ' · ' + esc(x.due_time) : ''}${x.priority === 'high' ? ' · σημαντικό' : ''}</div>`;
    case 'tx': return `<b>${esc(x.description || KIND[x.kind] || '')} · ${eur(+x.amount || 0)}</b><div class="m">${p} · ${KIND[x.kind] || ''}${x.kind === 'expense' ? ' · πλήρωσε ' + (PAID[x.paid_by || 'me']) : ''}${x.category ? ' · ' + esc(x.category) : ''} · ${fmtDate(x.date || today())}</div>`;
    case 'rec': return `<b>${esc(x.description)} · ${eur(+x.amount || 0)}/μήνα</b><div class="m">${p} · από ${fmtDate(x.start_date || today())}</div>`;
    case 'note': return `<b>${esc(x.text)}</b><div class="m">${p}</div>`;
    case 'reminder': return `<b>⏰ ${esc(x.text)}</b><div class="m">${p ? p + ' · ' : ''}${x.remind_at ? fmtDT(x.remind_at) : ''}</div>`;
    case 'complete_task': { const t = D.tasks.find(y => y.id === x.task_id); return `<b>✓ ${esc(t?.title || 'task')}</b><div class="m">σημειώνεται ως ολοκληρωμένο</div>` }
  }
  return '';
}
async function applyAction(x) {
  const pid = x.project_id;
  const share = x.my_share ?? pById(pid)?.my_share ?? null;
  switch (x.type) {
    case 'task': return db.from('tasks').insert({ project_id: pid, title: x.title, due_date: x.due_date || null, due_time: x.due_time || null, priority: x.priority || 'normal' });
    case 'tx': return db.from('transactions').insert({ project_id: pid, kind: x.kind || 'expense', paid_by: (x.kind || 'expense') === 'expense' ? (x.paid_by || 'me') : (x.kind === 'income' ? 'company' : null), amount: +x.amount, date: x.date || today(), description: x.description || '', category: x.category || '', my_share: ['expense', 'income'].includes(x.kind || 'expense') ? share : null });
    case 'rec': return db.from('recurring').insert({ project_id: pid, description: x.description, amount: +x.amount, start_date: x.start_date || today(), paid_by: x.paid_by || 'me', my_share: share });
    case 'note': return db.from('notes').insert({ project_id: pid, text: x.text });
    case 'reminder': return db.from('reminders').insert({ project_id: pid || null, text: x.text, remind_at: new Date(x.remind_at).toISOString() });
    case 'complete_task': return db.from('tasks').update({ done: true, done_at: new Date().toISOString() }).eq('id', x.task_id);
  }
}
function pageChat() {
  const msgs = chat.map((m, i) => {
    if (m.role === 'user') return `<div class="msg me">${esc(m.text)}</div>`;
    const acts = (m.actions || []).map((x, j) => `<div class="act ${x.state || ''}"><div class="atype">${ACT_LABEL[x.type] || ''}</div><div class="abody">${actSummary(x)}</div>
      ${x.state === 'done' ? '<div class="astate">✓ Καταχωρήθηκε</div>' : x.state === 'skip' ? '<div class="astate">Ακυρώθηκε</div>' :
        `<div class="abtn"><button class="btn small acc" data-act="chatok" data-i="${i}" data-j="${j}">ΟΚ</button><button class="btn small" data-act="chatno" data-i="${i}" data-j="${j}">Όχι</button></div>`}</div>`).join('');
    const pending = (m.actions || []).filter(x => !x.state).length;
    return `<div class="msg bot"><img src="icon.svg" alt=""><div><div class="bubble">${esc(m.text)}</div>${acts}${pending > 1 ? `<button class="btn small acc" style="margin-top:8px" data-act="chatall" data-i="${i}">Όλα ΟΚ (${pending})</button>` : ''}</div></div>`;
  }).join('');
  return `<div class="ph"><div><div class="sub">Ο βοηθός σου</div><h1>Uphill chat<span class="d">.</span></h1></div>
      <div class="acts">${chat.length ? '<button class="btn small" data-act="chatclear">Καθαρισμός</button>' : ''}</div></div>
    <div class="chat"><div class="msgs" id="msgs">${msgs || `<div class="msg bot"><img src="icon.svg" alt=""><div><div class="bubble">Γεια σου Ανδρέα! Γράψε μου τι έγινε ή τι θέλεις να θυμηθείς, π.χ.<br>• «πλήρωσα 40€ υλικά για No Street»<br>• «την Πέμπτη στις 10 να πάρω τη BonArea»<br>• «θύμισέ μου αύριο στις 9 να πληρώσω τη ΔΕΗ»<br>• «ο Σωτήρης μου έδωσε 100€»<br>Θα σου δείξω τι κατάλαβα και πατάς ΟΚ.</div></div></div>`}
      ${chatBusy ? '<div class="msg bot"><img src="icon.svg" alt=""><div><div class="bubble typing"><span></span><span></span><span></span></div></div></div>' : ''}</div>
    <form class="composer" id="chatForm"><textarea id="chatIn" rows="1" placeholder="Γράψε στον Uphill…"></textarea><button class="btn primary" ${chatBusy ? 'disabled' : ''}>Στείλε</button></form></div>`;
}
async function sendChat(text) {
  chat.push({ role: 'user', text }); chatBusy = true; saveChat(); route();
  let reply = { reply: 'Κάτι πήγε στραβά. Δοκίμασε ξανά.', actions: [] };
  try {
    const r = await fetch(C.url + '/functions/v1/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: C.key, 'x-dash-key': getCode() },
      body: JSON.stringify({ messages: chat.slice(-12).map(m => ({ role: m.role, text: m.text + (m.actions?.length ? ' [' + m.actions.map(x => (x.state === 'done' ? 'καταχωρήθηκε: ' : x.state === 'skip' ? 'ακυρώθηκε: ' : 'προτάθηκε: ') + (x.title || x.description || x.text || x.type)).join('; ') + ']' : '') })) }) });
    reply = await r.json();
  } catch {}
  chat.push({ role: 'assistant', text: reply.reply || '', actions: (reply.actions || []).map(x => ({ ...x })) });
  chatBusy = false; saveChat(); route();
}
async function chatConfirm(i, j) {
  const x = chat[i].actions[j]; if (x.state) return;
  const { error } = await applyAction(x) || {};
  if (error) { toast('Δεν καταχωρήθηκε: ' + error.message); return }
  x.state = 'done'; saveChat(); await load(); route();
}
function afterChatRender() {
  const f = $('chatForm'); if (!f) return;
  const inp = $('chatIn'), box = $('msgs');
  box.scrollTop = box.scrollHeight;
  inp.addEventListener('input', () => { inp.style.height = 'auto'; inp.style.height = Math.min(inp.scrollHeight, 140) + 'px' });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit() } });
  f.onsubmit = e => { e.preventDefault(); const t = inp.value.trim(); if (!t || chatBusy) return; sendChat(t) };
  if (!chatBusy && window.innerWidth > 820) inp.focus();
}

/* ================= notifications ================= */
const b64u = s => { const p = '='.repeat((4 - s.length % 4) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map(c => c.charCodeAt(0))) };
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return toast(/iphone|ipad/i.test(navigator.userAgent) ? 'Στο iPhone: πρόσθεσε πρώτα το Uphill στην αρχική οθόνη και άνοιξέ το από εκεί.' : 'Αυτός ο browser δεν υποστηρίζει ειδοποιήσεις.');
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Δεν δόθηκε άδεια για ειδοποιήσεις.');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(C.vapid) });
  const j = sub.toJSON();
  const { error } = await db.from('push_subs').upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
  if (error) return toast('Σφάλμα: ' + error.message);
  try { localStorage.setItem('uphill-push', '1') } catch {}
  const r = await fetch(C.url + '/functions/v1/push', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: C.key, 'x-dash-key': getCode() }, body: '{}' }).then(r => r.json()).catch(() => ({}));
  toast(r.sent ? 'Ειδοποιήσεις ενεργές ✓' : 'Ενεργοποιήθηκαν. Αν δεν ήρθε δοκιμαστική ειδοποίηση, πες μου.');
  route();
}
const pushOn = () => { try { return localStorage.getItem('uphill-push') === '1' && Notification.permission === 'granted' } catch { return false } };

/* ================= router ================= */
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [a, b] = h.split('/');
  const map = { '': pageHome, calendar: pageCalendar, tasks: pageTasks, money: pageMoney, projects: pageProjects, chat: pageChat, reminders: pageReminders };
  $('main').innerHTML = a === 'p' ? pageProject(b) : (map[a] || pageHome)();
  const key = a === 'p' ? 'p/' + b : (a || 'home');
  document.querySelectorAll('#side nav a, #tabbar a').forEach(el => {
    const r = el.dataset.r || el.getAttribute('href').replace('#/', '');
    el.classList.toggle('on', r === key || (a === 'p' && r === 'projects'));
  });
  $('pushBtn').textContent = pushOn() ? '🔔 Ειδοποιήσεις ενεργές' : '🔔 Ενεργοποίηση ειδοποιήσεων';
  if (a === 'chat') afterChatRender();
  $('navProjects').innerHTML = D.projects.map(p => `<a href="#/p/${p.id}" class="${key === 'p/' + p.id ? 'on' : ''}"><span class="dotp" style="background:${p.color || 'var(--accent)'}"></span>${esc(p.name)}</a>`).join('');
}
window.addEventListener('hashchange', () => { projTab = 'tasks'; route(); window.scrollTo(0, 0) });

/* ================= forms ================= */
function openSheet(html, onSubmit, extra = '') {
  $('sheetBox').innerHTML = `<form id="sf">${html}<div class="sheet-acts">${extra}<button type="button" class="btn" id="sc">Άκυρο</button><button class="btn primary">Αποθήκευση</button></div></form>`;
  $('sheet').classList.remove('hidden');
  $('sc').onclick = closeSheet;
  $('sheetBox').querySelectorAll('.seg').forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; e.preventDefault();
    seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    seg.dataset.v = b.dataset.v; seg.dispatchEvent(new Event('change'));
  }));
  $('sf').onsubmit = async e => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); $('sheetBox').querySelectorAll('.seg').forEach(s => f[s.dataset.name] = s.dataset.v); if (await onSubmit(f)) closeSheet() };
  setTimeout(() => $('sheetBox').querySelector('input,textarea')?.focus(), 50);
}
function closeSheet() { $('sheet').classList.add('hidden') }
$('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet() });
const projSelect = sel => `<div class="f"><label>Project</label><select name="project_id">${D.projects.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
const seg = (name, opts, v) => `<div class="seg" data-name="${name}" data-v="${v}">${opts.map(([k, l]) => `<button data-v="${k}" class="${k === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const curProject = () => { const m = location.hash.match(/#\/p\/([^/]+)/); return m ? m[1] : D.projects[0]?.id };

const delBtn = (act, id) => id ? `<button type="button" class="btn ghost" data-act="${act}" data-id="${id}" style="margin-right:auto">${ICON.trash}Διαγραφή</button>` : '';
function formTask(pid, t) {
  openSheet(`<h3>${t ? 'Επεξεργασία task' : 'Νέο task'}</h3>${projSelect(t ? t.project_id : pid)}
    <div class="f"><label>Τι πρέπει να γίνει</label><input name="title" required value="${esc(t?.title || '')}"></div>
    <div class="f2"><div class="f"><label>Ημερομηνία</label><input type="date" name="due_date" value="${t ? (t.due_date || '') : (formTask.date || today())}"></div>
    <div class="f"><label>Ώρα (προαιρετικά)</label><input type="time" name="due_time" value="${t?.due_time || ''}"></div></div>
    <div class="f"><label>Προτεραιότητα</label>${seg('priority', [['normal', 'Κανονική'], ['high', 'Σημαντικό']], t?.priority || 'normal')}</div>
    ${t ? `<div class="f"><label>Κατάσταση</label>${seg('done', [['0', 'Ανοιχτό'], ['1', 'Ολοκληρώθηκε']], t.done ? '1' : '0')}</div>` : ''}`,
    f => {
      const row = { project_id: f.project_id, title: f.title.trim(), due_date: f.due_date || null, due_time: f.due_time || null, priority: f.priority };
      if (!t) return mutate(db.from('tasks').insert(row), 'Το task προστέθηκε');
      const done = f.done === '1'; row.done = done; row.done_at = done ? (t.done_at || new Date().toISOString()) : null;
      return mutate(db.from('tasks').update(row).eq('id', t.id), 'Αποθηκεύτηκε');
    }, delBtn('deltask', t?.id));
  formTask.date = null;
}
function formTx(pid, t, preset) {
  const p0 = pById(t ? t.project_id : pid), v = t || preset || {};
  const kind = v.kind || 'expense';
  openSheet(`<h3>${t ? 'Επεξεργασία κίνησης' : (preset ? 'Εξόφληση' : 'Νέα πληρωμή')}</h3>${projSelect(p0?.id)}
    <div class="f"><label>Τι είναι</label>${seg('kind', [['expense', 'Έξοδο'], ['income', 'Έσοδο'], ['settle', 'Μου έδωσε'], ['payout', 'Του έδωσα']], kind)}</div>
    <div class="f" id="paidWrap"><label>Ποιος πλήρωσε</label>${seg('paid_by', [['me', 'Εγώ'], ['company', 'Εταιρεία'], ['partner', 'Συνέταιρος']], v.paid_by || 'me')}</div>
    ${t || preset ? '' : `<div class="f" id="repWrap"><label>Επανάληψη</label>${seg('repeat', [['once', 'Μία φορά'], ['monthly', 'Κάθε μήνα']], 'once')}<div class="hint" id="repHint"></div></div>`}
    <div class="f2"><div class="f"><label>Ποσό (€)</label><input name="amount" type="number" step="0.01" min="0" inputmode="decimal" required value="${v.amount ?? ''}"></div>
    <div class="f"><label>Ημερομηνία</label><input type="date" name="date" value="${v.date || today()}"></div></div>
    <div class="f"><label>Περιγραφή</label><input name="description" placeholder="π.χ. Υλικά Pack4U" value="${esc(v.description || '')}"></div>
    <div class="f2" id="shareWrap"><div class="f"><label>Κατηγορία</label><input name="category" list="cats" value="${esc(v.category || '')}"><datalist id="cats">${[...new Set(D.tx.map(x => x.category).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join('')}</datalist></div>
    <div class="f"><label>Το ποσοστό μου %</label><input name="my_share" type="number" min="0" max="100" value="${v.my_share ?? p0?.my_share ?? 100}"></div></div>`,
    f => {
      const row = { project_id: f.project_id, kind: f.kind, paid_by: f.kind === 'expense' ? f.paid_by : (f.kind === 'income' ? 'company' : null), amount: +f.amount, date: f.date, description: f.description.trim(), category: (f.category || '').trim(), my_share: f.my_share === '' || f.my_share == null ? null : +f.my_share };
      if (!t && f.repeat === 'monthly' && f.kind === 'expense') return saveMonthly(row);
      return t ? mutate(db.from('transactions').update(row).eq('id', t.id), 'Αποθηκεύτηκε') : mutate(db.from('transactions').insert(row), 'Καταχωρήθηκε');
    }, delBtn('deltx', t?.id));
  const k = $('sheetBox').querySelector('[data-name=kind]');
  const rp = $('sheetBox').querySelector('[data-name=repeat]'), dt = $('sheetBox').querySelector('[name=date]');
  const sync = () => {
    $('paidWrap').classList.toggle('hidden', k.dataset.v !== 'expense'); $('shareWrap').classList.toggle('hidden', !['expense', 'income'].includes(k.dataset.v));
    if (rp) { $('repWrap').classList.toggle('hidden', k.dataset.v !== 'expense');
      $('repHint').textContent = rp.dataset.v === 'monthly' && dt.value ? `Θα περνάει μόνο του κάθε ${+dt.value.slice(8, 10)} του μήνα, και θα σε ειδοποιώ μία μέρα πριν.` : '' }
  };
  k.addEventListener('change', sync); rp?.addEventListener('change', sync); dt.addEventListener('input', sync); sync();
}
// monthly payment: create the recurring item, and record this month's payment now if its date has come
async function saveMonthly(row) {
  const { data: r, error } = await db.from('recurring').insert({ project_id: row.project_id, description: row.description || 'Μηνιαία πληρωμή', amount: row.amount, category: row.category, paid_by: row.paid_by, my_share: row.my_share, start_date: row.date }).select().single();
  if (error) { toast('Κάτι πήγε στραβά: ' + error.message); return false }
  if (row.date <= today()) return mutate(db.from('transactions').insert({ ...row, description: row.description || 'Μηνιαία πληρωμή', recurring_id: r.id }), 'Καταχωρήθηκε · κάθε μήνα');
  await load(); route(); toast('Μηνιαία πληρωμή από ' + fmtDate(row.date)); return true;
}
function formRec(pid, r) {
  const p0 = pById(r ? r.project_id : pid);
  openSheet(`<h3>${r ? 'Επεξεργασία παγίου' : 'Νέο μηνιαίο πάγιο'}</h3>${projSelect(p0?.id)}
    <div class="f"><label>Τι είναι</label><input name="description" required placeholder="π.χ. Claude, email, ενοίκιο" value="${esc(r?.description || '')}"></div>
    <div class="f2"><div class="f"><label>Ποσό το μήνα (€)</label><input name="amount" type="number" step="0.01" min="0" inputmode="decimal" required value="${r?.amount ?? ''}"></div>
    <div class="f"><label>Πρώτη πληρωμή</label><input type="date" name="start_date" value="${r?.start_date || today()}"></div></div>
    <div class="f2"><div class="f"><label>Το ποσοστό μου %</label><input name="my_share" type="number" min="0" max="100" value="${r?.my_share ?? p0?.my_share ?? 100}"></div>
    <div class="f"><label>Ποιος πληρώνει</label><select name="paid_by">${[['me', 'Εγώ'], ['company', 'Εταιρεία'], ['partner', 'Συνέταιρος']].map(([k, l]) => `<option value="${k}" ${(r?.paid_by || 'me') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>`,
    f => {
      const row = { project_id: f.project_id, description: f.description.trim(), amount: +f.amount, start_date: f.start_date, paid_by: f.paid_by, my_share: f.my_share === '' ? null : +f.my_share };
      return r ? mutate(db.from('recurring').update(row).eq('id', r.id), 'Αποθηκεύτηκε') : mutate(db.from('recurring').insert(row), 'Το πάγιο προστέθηκε');
    }, delBtn('delrec', r?.id));
}
function formNote(pid, n) {
  openSheet(`<h3>${n ? 'Επεξεργασία σημείωσης' : 'Νέα σημείωση'}</h3>${projSelect(n ? n.project_id : pid)}<div class="f"><label>Σημείωση</label><textarea name="text" rows="4" required>${esc(n?.text || '')}</textarea></div>`,
    f => n ? mutate(db.from('notes').update({ project_id: f.project_id, text: f.text.trim() }).eq('id', n.id), 'Αποθηκεύτηκε')
           : mutate(db.from('notes').insert({ project_id: f.project_id, text: f.text.trim() }), 'Η σημείωση αποθηκεύτηκε'), delBtn('delnote', n?.id));
}
function chooser() {
  $('sheetBox').innerHTML = `<h3>Τι θέλεις να προσθέσεις;</h3><div class="grid" style="grid-template-columns:1fr 1fr">
    <button class="btn wide" data-act="addtask">Task</button><button class="btn wide" data-act="addtx">Πληρωμή</button>
    <button class="btn wide" data-act="addrec">Πάγιο</button><button class="btn wide" data-act="addnote">Σημείωση</button></div>
    <div class="sheet-acts"><button class="btn" id="sc2">Άκυρο</button></div>`;
  $('sheet').classList.remove('hidden'); $('sc2').onclick = closeSheet;
}
$('fab').onclick = chooser;
$('pushBtn').onclick = () => enablePush().catch(e => toast('Σφάλμα: ' + e.message));

/* ================= actions ================= */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || b.closest('.seg')) return;
  if (/^del/.test(b.dataset.act) && b.closest('#sheet')) closeSheet();
  const id = b.dataset.id, pid = b.dataset.p || curProject();
  switch (b.dataset.act) {
    case 'addtask': return formTask(pid);
    case 'addtx': return formTx(pid);
    case 'addrec': return formRec(pid);
    case 'addnote': return formNote(pid);
    case 'edittask': return formTask(null, D.tasks.find(x => x.id === id));
    case 'edittx': return formTx(null, D.tx.find(x => x.id === id));
    case 'editrec': return formRec(null, D.rec.find(x => x.id === id));
    case 'editnote': return formNote(null, D.notes.find(x => x.id === id));
    case 'dayadd': if (e.target.closest('.ev')) return; formTask.date = b.dataset.d; return formTask(curProject());
    case 'settle': { const p = pById(pid), bal = partnerBal(p); return formTx(pid, null, { kind: bal > 0 ? 'settle' : 'payout', amount: Math.abs(bal).toFixed(2), description: bal > 0 ? `Εξόφληση από ${p.partner}` : `Εξόφληση σε ${p.partner}` }) }
    case 'tab': projTab = b.dataset.k; return route();
    case 'push': return enablePush().catch(err => toast('Σφάλμα: ' + err.message));
    case 'chatok': return chatConfirm(+b.dataset.i, +b.dataset.j);
    case 'chatno': chat[+b.dataset.i].actions[+b.dataset.j].state = 'skip'; saveChat(); return route();
    case 'chatall': { const i = +b.dataset.i; for (let j = 0; j < chat[i].actions.length; j++) if (!chat[i].actions[j].state) await chatConfirm(i, j); return }
    case 'chatclear': if (confirm('Να καθαρίσει η συζήτηση; (οι καταχωρήσεις μένουν)')) { chat = []; saveChat(); route() } return;
    case 'delrem': if (confirm('Να διαγραφεί η υπενθύμιση;')) return mutate(db.from('reminders').delete().eq('id', id), 'Διαγράφηκε'); return;
    case 'calprev': calMonth.setMonth(calMonth.getMonth() - 1); return route();
    case 'calnext': calMonth.setMonth(calMonth.getMonth() + 1); return route();
    case 'caltoday': calMonth = new Date(); calMonth.setDate(1); return route();
    case 'toggle': { const t = D.tasks.find(x => x.id === id); return mutate(db.from('tasks').update({ done: !t.done, done_at: t.done ? null : new Date().toISOString() }).eq('id', id), t.done ? 'Άνοιξε ξανά' : 'Μπράβο, έγινε ✓') }
    case 'deltask': if (confirm('Να διαγραφεί αυτό το task;')) return mutate(db.from('tasks').delete().eq('id', id), 'Διαγράφηκε'); return;
    case 'deltx': if (confirm('Να διαγραφεί αυτή η κίνηση;')) return mutate(db.from('transactions').delete().eq('id', id), 'Διαγράφηκε'); return;
    case 'delrec': if (confirm('Να σταματήσει αυτό το πάγιο; (μένει στο ιστορικό)')) return mutate(db.from('recurring').update({ end_date: iso(new Date(Date.now() - 864e5)) }).eq('id', id), 'Το πάγιο σταμάτησε'); return;
    case 'delnote': if (confirm('Να διαγραφεί η σημείωση;')) return mutate(db.from('notes').delete().eq('id', id), 'Διαγράφηκε'); return;
  }
});

/* ================= boot ================= */
async function boot(code) {
  db = client(code);
  try { await load() } catch (e) { return showLock('Δεν φόρτωσαν τα στοιχεία. Βάλε ξανά τον κωδικό.') }
  $('lock').classList.add('hidden'); $('shell').classList.remove('hidden'); route();
}
document.addEventListener('visibilitychange', async () => { if (!document.hidden && db) { try { await load(); route() } catch {} } });
(async () => { const c = getCode(); if (c && await tryCode(c)) boot(c); else { setCode(null); showLock() } })();
})();
