/* Flow core instrument QC: prototype dashboard.
   Loads data/runs.json (made by src/build_dashboard_data.py) and can read
   dropped CytoFLEX .qcr / .csv files in the browser. */
{
// ------------------------------------------------------------------ setup
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const NS = 'http://www.w3.org/2000/svg';
const DAY = 864e5;
const LOT_COLORS = ['#257de0','#f47230','#00b894','#f2a600','#ee7fac','#008a17','#6a4ce2','#ec4647'];
const LASER_COLOR = {UV:'#7d3cf0', Violet:'#5b4cdb', Blue:'#257de0', Yellow:'#e8c300', Red:'#ec4647', IR:'#8a1c1c'};
const LASER_ORDER = ['UV','NUV','Violet','Blue','Yellow','Red','IR'];
// CytoFLEX QC files name lasers by colour only; wavelengths from the CytoFLEX/S/LX IFU B49006AP, p. 1-39 (laser specifications).
const LASER_NM = {UV:355, NUV:375, Violet:405, Blue:488, Yellow:561, Red:638, IR:808};
const lname = L => LASER_NM[L] ? LASER_NM[L] + ' nm' : L;

// Filled from data/instruments.json (made from registry/instruments.csv).
// Each instrument's key (i.sn) is "i" + its asset tag. i.serial is the manufacturer serial (may be blank).
const INSTRUMENTS = [];
const SERIALS = {};          // serial number -> instrument key (registry + links saved in the database)
// Guesses from the data (bursts of repeat runs + step changes). Not confirmed. Keyed by serial.
const INFERRED = {XX00002: [
  {d:'2026-01-07', note:'Possible violet laser service (inferred)'},
  {d:'2026-03-11', note:'Possible service visit (inferred)'},
  {d:'2026-06-24', note:'UV delay step first seen (inferred)'},
]};

const runsBySn = {};         // instrument key -> runs, oldest first
const seen = new Set();      // run keys already loaded (for duplicate checks)
const state = {sn:'', model:'', laser:'', range:'1y', from:'', to:'', page:'home'};   // page: home | about | help | future | add | inst   // range/from/to: one date range for every page
const parseT = t => { const [d, h] = t.split(' '); const [y,m,dd] = d.split('-').map(Number); const [hh,mi] = (h||'0:0').split(':').map(Number); return new Date(y, m-1, dd, hh, mi); };
const parseD = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); };
const fmtD = d => d.toLocaleDateString(undefined, {month:'short', day:'numeric', year:'numeric'});
const fmtDT = d => fmtD(d) + ' ' + d.toLocaleTimeString(undefined, {hour:'2-digit', minute:'2-digit'});
const median = a => { const s = [...a].sort((x,y)=>x-y); const n = s.length; return n ? (n % 2 ? s[(n-1)/2] : (s[n/2-1] + s[n/2]) / 2) : NaN; };
const mean = a => a.reduce((x,y)=>x+y,0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((x,y)=>x+(y-m)**2,0) / Math.max(1, a.length-1)); };
const isIR = r => /^IR/i.test(r.lot);
// Some CytoFLEX S configurations name detectors by dye instead of laser+wavelength (DJ Catnip: CytoFLEX S V4-B2-Y4-R3 default dye names).
const DYE_LASER = {PB450:'Violet', KO525:'Violet', Violet610:'Violet', Violet660:'Violet', FITC:'Blue', PerCP:'Blue',
  PE:'Yellow', ECD:'Yellow', 'PC5.5':'Yellow', PC7:'Yellow', APC:'Red', 'APC-A700':'Red', 'APC-A750':'Red'};
const laserOf = ch => ch === 'FSC' || ch === 'SSC' ? 'Scatter' : DYE_LASER[ch] ? DYE_LASER[ch] : ch.startsWith('NUV') ? 'NUV' : ch.startsWith('UV') ? 'UV' : ch.startsWith('IR') ? 'IR' : ({B:'Blue',Y:'Yellow',R:'Red',V:'Violet'})[ch[0]] || 'Other';
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
// One QC run = one instrument serial + QC date/time + bead lot. Safe as a database id.
const runKey = r => (r.sn + '_' + r.t + '_' + r.lot).replace(/[^A-Za-z0-9_\-.~:@+]/g, '-');
const instOf = key => INSTRUMENTS.find(i => i.sn === key);

// Add runs whose instrument is known; skip ones already loaded. Returns how many were new.
function addRuns(list) {
  let added = 0;
  for (const r of list) {
    const key = SERIALS[r.sn] || (instOf(r.instKey) && r.instKey);
    if (!key) continue;
    const k = runKey(r);
    if (seen.has(k)) continue;
    seen.add(k); r.date = parseT(r.t);
    (runsBySn[key] ||= []).push(r); added++;
  }
  for (const k in runsBySn) runsBySn[k].sort((a,b) => a.date - b.date);
  return added;
}

// ------------------------------------------------------------------ alerts

// ------------------------------------------------------------------ drift vs step changes
// Audit 2026-12-21 (docs/decisions.md D13): laser delay and power mostly move in steps (realignment, fluidics
// work, often at a service visit), not as slow drift. Comparing the first and last runs of the whole history adds
// those steps up and calls it drift. So: find step changes, and measure drift only since the latest
// service record or step change.
function findSteps(pts, W, thr) {   // pts [{d, v}] by date; median of next W vs previous W
  const v = pts.map(p => p.v), c = [];
  for (let i = W; i <= v.length - W; i++) { const dl = median(v.slice(i, i + W)) - median(v.slice(i - W, i)); if (Math.abs(dl) >= thr) c.push({i, dl}); }
  c.sort((a, b) => Math.abs(b.dl) - Math.abs(a.dl));
  const keep = [];
  for (const x of c) if (keep.every(k => Math.abs(k.i - x.i) > W)) keep.push(x);
  return keep.sort((a, b) => a.i - b.i).map(k => ({d:pts[k.i].d, dl:k.dl}));
}
function svcNear(key, d, days = 21) {
  return markersFor(key).filter(m => m.user && Math.abs(m.date - d) <= days * DAY).sort((a, b) => Math.abs(a.date - d) - Math.abs(b.date - d))[0];
}
function driftCheck(key, pts, {W, stepThr, driftThr, minPts = 20, minDays = 30}) {
  if (pts.length < 2 * W) return {steps:[], drift:null};
  const steps = findSteps(pts, W, stepThr), end = pts[pts.length - 1].d;
  const lastSvc = markersFor(key).filter(m => m.user && m.date <= end).map(m => m.date).sort((a, b) => b - a)[0];
  const lastStep = steps.length ? steps[steps.length - 1].d : null;
  let base = pts[0].d, why = 'start of data';
  if (lastSvc && lastSvc > base) { base = lastSvc; why = 'service record ' + fmtD(lastSvc); }
  if (lastStep && lastStep > base) { base = lastStep; why = 'step change ' + fmtD(lastStep); }
  const seg = pts.filter(p => p.d >= base);
  let drift = null;
  if (seg.length >= minPts && seg[seg.length - 1].d - seg[0].d >= minDays * DAY) {
    const a = median(seg.slice(0, 10).map(p => p.v)), b = median(seg.slice(-10).map(p => p.v));
    if (Math.abs(b - a) >= driftThr(a)) drift = {a, b, from:seg[0].d, n:seg.length, why};
  }
  return {steps, drift};
}
// Step changes in the last `days` days, with the matching service record if there is one.
function recentSteps(key, steps, end, days = 45) {
  return steps.filter(s => s.d >= new Date(end - days * DAY)).map(s => ({...s, svc:svcNear(key, s.d)}));
}
const stepNote = s => s.svc ? `Service record ${fmtD(s.svc.date)}: ${s.svc.note}.` : 'No service record within 21 days.';


// Compact alert list: one line each (click for detail), first 4 shown, the rest behind "N more".
function alertList(alerts, attr) {
  if (!alerts.length) return '';
  const row = (a, i) => `<details class="alert ${a.sev}"><summary><span class="ic" aria-hidden="true">${a.sev === 'info' ? 'i' : '!'}</span><span class="lbl">${a.sev === 'critical' ? 'Action' : a.sev === 'warning' ? 'Warning' : 'Note'}</span><b>${esc(a.t)}</b>${a[attr] ? `<button class="vt" data-${attr}="${i}">view trend</button>` : ''}</summary><p>${esc(a.p)}</p></details>`;
  const SHOW = 4, rows = alerts.map(row);
  return `<div class="alerts">${rows.slice(0, SHOW).join('')}${rows.length > SHOW ? `<details class="amore"><summary>${rows.length - SHOW} more</summary><div class="alerts">${rows.slice(SHOW).join('')}</div></details>` : ''}</div>`;
}

function alertsFor(runs, key = state.sn) {
  const out = [];
  if (!runs.length) return out;
  const last = runs[runs.length-1];
  const today = new Date(); today.setHours(0,0,0,0);
  const days = Math.round((today - new Date(last.date.getFullYear(), last.date.getMonth(), last.date.getDate())) / DAY);
  if (days > 3) out.push({sev:'warning', t:`No QC for ${days} days`, p:`Last run ${fmtD(last.date)}.`});

  // bead expiry: latest run of each bead type
  for (const type of [false, true]) {
    const rs = runs.filter(r => isIR(r) === type); if (!rs.length) continue;
    const r = rs[rs.length-1];
    if (r.exp && parseD(r.exp) < r.date) {
      const since = rs.filter(x => x.lot === r.lot && parseD(x.exp) < x.date).length;
      out.push({sev:'critical', t:`${type ? 'IR QC' : 'Daily QC'} beads expired ${fmtD(parseD(r.exp))}`, p:`Lot ${r.lot} is still in use: ${since} runs since it expired.`});
    }
  }
  // several bead lots in the last 60 days
  const cut = new Date(last.date - 60*DAY);
  const lots = [...new Set(runs.filter(r => r.date >= cut && !isIR(r)).map(r => r.lot))];
  if (lots.length > 1) out.push({sev:'info', t:`${lots.length} daily QC bead lots in use in the last 60 days`, p:`${lots.join(', ')}. Each lot has its own target values; selecting the wrong lot number in CytExpert gives erroneous QC results (CytoFLEX IFU p. 5-5). Mixing lots also adds noise to trends.`});

  // laser delay / power: step changes in the last 45 days, and drift since the latest service record or step
  const passing = runs.filter(r => r.ok && !isIR(r)), endD = last.date, shifts = [];
  for (const [idx, what, unit] of [[0, 'delay', 'µs'], [1, 'power', 'mW']]) {
    for (const L of LASER_ORDER) {
      if (idx === 0 && L === 'Blue') continue;   // Blue is the delay reference (always 0)
      const pts = passing.filter(r => r.L[L] && r.L[L][idx] != null && (idx === 0 || r.L[L][1] > 0)).map(r => ({d:r.date, v:r.L[L][idx]}));
      const opt = idx === 0 ? {W:10, stepThr:2.5, driftThr:() => 2.5} : {W:10, stepThr:Math.max(3, 0.06 * median(pts.map(p => p.v))), driftThr:a => Math.max(2, 0.05 * a)};
      const {steps, drift} = driftCheck(key, pts, opt);
      const go = {metric:idx ? 'power' : 'delay', ch:L};
      for (const st of recentSteps(key, steps, endD)) shifts.push({...st, L, what, unit, go});
      if (drift && (idx === 0 || drift.b < drift.a))
        out.push({sev:idx === 0 ? 'warning' : 'info', t:`${lname(L)} laser ${what} drift ${drift.b - drift.a > 0 ? '+' : ''}${(drift.b - drift.a).toFixed(1)} ${unit} since ${fmtD(drift.from)}`,
          p:`${drift.a.toFixed(1)} → ${drift.b.toFixed(1)} ${unit} over ${drift.n} passing runs, measured from ${drift.why}.${idx === 0 ? ' Daily QC checks change from the previous run only (±5 µs).' : ''}`, go});
    }
  }
  // shifts within 3 days of each other are one event (e.g. all lasers after fluidics work): one alert per event
  shifts.sort((a, b) => a.d - b.d);
  const events = [];
  for (const x of shifts) { const e = events[events.length - 1]; if (e && x.d - e[0].d <= 3 * DAY) e.push(x); else events.push([x]); }
  for (const e of events) {
    const svc = e.find(x => x.svc), kinds = [...new Set(e.map(x => x.what))].join(' and ');
    out.push({sev:svc ? 'info' : 'warning', t:`Laser ${kinds} shift on ${fmtD(e[0].d)}: ${e.length} ${e.length > 1 ? 'values' : 'value'}`,
      p:e.map(x => `${lname(x.L)} ${x.what} ${x.dl > 0 ? '+' : ''}${x.dl.toFixed(1)} ${x.unit}`).join(', ') + '. ' + stepNote(svc || e[0]) +
        (e.some(x => x.what === 'delay' && Math.abs(x.dl) > 5) ? ' CytoFLEX IFU (p. 5-2): QC changes the laser delay automatically when it moves more than 2 µs, and requires a manual laser delay adjustment when it moves more than 5 µs.' : ''), go:e[0].go});
  }
  // rCV close to its limit (>= 90% of it) in the last 10 runs of each type: one combined alert
  const near = [];
  for (const type of [false, true]) {
    const rs = runs.filter(r => isIR(r) === type && r.ok).slice(-10);
    const worst = {};
    for (const r of rs) for (const [ch, c] of Object.entries(r.C)) {
      if (c[3] == null || !c[4]) continue;
      const f = c[3] / c[4];
      if (f >= 0.9 && (!worst[ch] || f > worst[ch].f)) worst[ch] = {ch, f, v:c[3], lim:c[4]};
    }
    near.push(...Object.values(worst));
  }
  if (near.length) {
    near.sort((a, b) => b.f - a.f);
    out.push({sev:'warning', t:`${near.length === 1 ? near[0].ch + ' rCV' : near.length + ' channels'} near the rCV limit`, p:near.map(w => `${w.ch} ${w.v.toFixed(2)}% (limit ${w.lim}%)`).join(', ') + '. Highest in the last 10 runs.', go:{metric:'rcv', ch:near[0].ch}});
  }
  // recent failures, counted per QC day and type (daily QC / IR QC): repeated attempts on one day are one QC event,
  // and a day counts as failed only if no run of that type passed that day. Attempts with no beads detected are
  // acquisitions that did not run, not measured failures, and are counted separately.
  const noBeads = r => Object.values(r.C || {}).every(c => c[0] == null);
  const recent = runs.filter(r => r.date >= new Date(last.date - 30*DAY)), qcDays = new Map();
  for (const r of recent) { const k = (isIR(r) ? 'IR QC' : 'Daily QC') + '|' + r.date.toDateString(); (qcDays.get(k) || qcDays.set(k, []).get(k)).push(r); }
  const firstLot = new Map(); for (const r of runs) if (!firstLot.has(r.lot)) firstLot.set(r.lot, r.date.getTime());
  const failDays = [...qcDays.entries()].filter(([, rs]) => !rs.some(r => r.ok)).map(([k, rs]) => {
    const st = rs.map(runStatus), worst = st.some(x => x.level === 'fail') ? 'fail' : 'caution';
    const why = [...new Set(rs.map(r => noBeads(r) ? 'no beads detected' : failReason(r)))].join('; ');
    const measured = rs.filter(r => !r.ok && !noBeads(r)).length;
    // first use of a bead lot: target gains are established over the first runs (IFU p. 5-13: up to 3 failures)
    const day0 = new Date(rs[0].date).setHours(0, 0, 0, 0);
    const newLot = rs.map(r => r.lot).find(l => firstLot.get(l) >= day0 && firstLot.get(l) < day0 + DAY);
    return {type:k.split('|')[0], date:rs[0].date, n:rs.length, worst, why, measured, newLot:newLot && measured <= 3 ? newLot : null};
  });
  const nbRetry = recent.filter(r => noBeads(r) && qcDays.get((isIR(r) ? 'IR QC' : 'Daily QC') + '|' + r.date.toDateString()).some(x => x.ok)).length;
  if (failDays.length) {
    const realFail = failDays.filter(f => f.worst === 'fail' && !f.newLot);
    out.push({sev:realFail.length >= 2 ? 'warning' : 'info',
      t:`${failDays.length} of ${qcDays.size} QC days without a passing run in the last 30 days`,
      p:failDays.map(f => `${fmtD(f.date)} ${f.type}: ${f.worst === 'caution' ? 'Caution' : 'Failed'}, ${f.n} attempt${f.n > 1 ? 's' : ''} (${f.why})${f.newLot ? ` [first use of bead lot ${f.newLot}: the CytoFLEX IFU expects up to 3 failures while target gains are established (p. 5-13)]` : f.measured >= 2 && f.worst === 'fail' ? ' [failed twice or more in one day: the CytoFLEX IFU says to contact Beckman Coulter if QC fails twice in a row on the same day after troubleshooting (p. 5-22)]' : ''}`).join('; ') + '.' +
        (nbRetry ? ` Also ${nbRetry} attempt${nbRetry > 1 ? 's' : ''} with no beads detected on days that later passed.` : '') + ' Daily QC and IR QC days are counted separately; repeated attempts on one day count once.'});
  } else if (nbRetry >= 3) {
    out.push({sev:'info', t:`${nbRetry} QC attempts with no beads detected in the last 30 days`, p:'Each of those days later passed. These are QC runs stopped for low event rate, which the CytoFLEX IFU does not count as QC failures (p. 5-13). Causes listed in the IFU (p. 10-21): bead dilution too low, clogged sample probe or sample line.'});
  }
  const rank = {critical:0, warning:1, info:2};
  return out.sort((a,b) => rank[a.sev] - rank[b.sev]);
}

// Caution vs Fail (after UMGCC InstrumentQC): a failed QC run counts as Fail if FSC, SSC, a laser, or one of the
// indicator channels (one main channel per laser) failed, or if no beads were detected. If only other channels
// failed, the run is Caution: the instrument can be used, with reduced performance in those channels.
const INDICATOR = ['FSC', 'SSC', 'UV405', 'V450-PB', 'B525-FITC', 'Y585-PE', 'R660-APC', 'IR840-A790'];
function runStatus(r) {
  if (r.ok) return {level:'pass', word:'Passed'};
  const chans = Object.entries(r.C || {}).filter(([, c]) => !c[5]).map(([k]) => k);
  const lasers = Object.entries(r.L || {}).filter(([, l]) => !l[2]).map(([k]) => k);
  const noBeads = Object.values(r.C || {}).every(c => c[0] == null);
  const caution = !noBeads && chans.length && !lasers.length && chans.every(c => !INDICATOR.includes(c));
  return caution ? {level:'caution', word:'Caution', chans} : {level:'fail', word:'Failed', chans};
}
const resWord = r => { const st = runStatus(r); return st.level === 'pass' ? 'Passed' : `<b class="${st.level === 'caution' ? 'cau' : 'bad'}">${st.word}</b>`; };
function failReason(r) {
  const chans = Object.entries(r.C).filter(([,c]) => !c[5]).map(([k]) => k);
  if (Object.values(r.C).every(c => c[0] == null)) return 'no beads detected';
  return chans.length ? chans.join(', ') : Object.entries(r.L).filter(([,l]) => !l[2]).map(([k]) => lname(k) + ' laser').join(', ') || 'failed';
}

// ------------------------------------------------------------------ render: chips + page

// ------------------------------------------------------------------ home page
// Shown on load and from Home / the title. Add data and About are open here and close when an instrument is chosen.
// Content is a first draft (instrument status table); to be decided.
function renderHome() {
  renderChips();
  $('svcsec').hidden = true;
  const rows = INSTRUMENTS.map(i => {
    const st = instStatus(i);
    let al = [];
    try { al = SORTERS[i.sn] ? sorterAlerts(SORTERS[i.sn]) : (runsBySn[i.sn] || []).length ? alertsFor(runsBySn[i.sn], i.sn) : []; } catch (e) { console.error(e); }
    const n = sev => al.filter(a => a.sev === sev).length;
    return {i, st, crit:n('critical'), warn:n('warning'), note:n('info')};
  });
  const withData = rows.filter(r => r.st);
  rows.sort((a, b) => (!!b.st - !!a.st) || (b.crit - a.crit) || (b.warn - a.warn) || (isSorter(a.i.model) - isSorter(b.i.model)) || a.i.model.localeCompare(b.i.model) || a.i.nick.localeCompare(b.i.nick));
  $('view').innerHTML = `<section class="panel">
    <div class="head"><div><h2>Instrument status</h2><p class="lbl">${withData.length} of ${rows.length} instruments with data · ${withData.filter(r => !r.st.ok).length} failed at last QC/calibration · ${rows.reduce((x, r) => x + r.crit + r.warn, 0)} action/warning alerts. Select a row to open the instrument.</p></div></div>
    <div class="scroll"><table class="stack home"><thead><tr><th>Instrument</th><th>Model</th><th>Room</th><th>Last result</th><th>Date</th><th>Alerts</th></tr></thead><tbody>${rows.map(r => `
      <tr data-open="${esc(r.i.sn)}" tabindex="0"><td><span class="dot ${!r.st ? '' : r.st.ok ? 'ok' : r.st.caution ? 'warn' : 'bad'}"></span> <b>${esc(r.i.nick)}</b></td><td>${esc(r.i.model)}</td><td>${esc(r.i.room || '')}</td>
      <td class="res ${r.st && !r.st.ok ? (r.st.caution ? 'cau' : 'bad') : ''}">${r.st ? esc(r.st.word) : '<span class="note">No data</span>'}</td><td>${r.st ? esc(fmtD(r.st.date)) : ''}</td>
      <td>${[r.crit && `<span class="tag crit">${r.crit} action</span>`, r.warn && `<span class="tag warn">${r.warn} warning</span>`, r.note && `<span class="tag">${r.note} note</span>`].filter(Boolean).join(' ')}</td></tr>`).join('')}</tbody></table></div>
  </section>`;
}
document.addEventListener('keydown', e => { const row = e.key === 'Enter' && e.target.closest && e.target.closest('tr[data-open]'); if (row) openInstrument(row.dataset.open); });
// Pages: Home (status dashboard), About, Add QC data, or an instrument. One shown at a time.
function goPage(page) { state.page = page; if (page === 'home') state.sn = ''; render(); window.scrollTo(0, 0); }
function goHome() { goPage('home'); }
function openInstrument(sn) { state.sn = sn; state.page = 'inst'; render(); window.scrollTo(0, 0); }

function lastRun(i) { const rs = runsBySn[i.sn] || []; return rs[rs.length-1]; }
function instStatus(i) { const r = lastRun(i); if (!r) return sorterStatus(i); const st = runStatus(r); return {ok:r.ok, caution:st.level === 'caution', date:r.date, word:st.word}; }
// Sidebar: Analyzers | Sorters switch, then one dropdown per model listing its instruments.
// The selected instrument's sections are tabs in the main panel (setupTabs).
const isSorter = m => /MA900|SH800|sorter/i.test(m);
const openModels = new Set();   // model groups the user has opened (all collapsed by default)
function renderChips() {
  const cur = state.page === 'inst' ? instOf(state.sn) : null;
  const kind = state.kind = cur ? (isSorter(cur.model) ? 'sorter' : 'analyzer') : state.kind || 'analyzer';
  const models = [...new Set(INSTRUMENTS.map(i => i.model))].filter(m => (isSorter(m) ? 'sorter' : 'analyzer') === kind);
  const count = k => INSTRUMENTS.filter(i => (isSorter(i.model) ? 'sorter' : 'analyzer') === k).length;
  $('side').innerHTML = `<nav class="snav">${[['home', 'Home'], ['about', 'About'], ['help', 'Help'], ['future', 'Future'], ['add', 'Add QC data'], ['bookit', 'Quick bookitlab']].map(([p, l]) => `<button class="sitem" data-page="${p}" aria-current="${state.page === p}">${l}</button>`).join('')}</nav><div class="shead">Instrument QC</div><div class="seg kind" role="group" aria-label="Instrument type">${[['analyzer', 'Analyzers'], ['sorter', 'Sorters']].map(([k, l]) =>
      `<button data-kind="${k}" aria-pressed="${k === kind}">${l} <small>${count(k)}</small></button>`).join('')}</div>` +
    models.map(m => {
      const list = INSTRUMENTS.filter(i => i.model === m);
      const withData = list.filter(instStatus), bad = withData.filter(i => !instStatus(i).ok && !instStatus(i).caution).length, cau = withData.filter(i => instStatus(i).caution).length;
      const cls = !withData.length ? '' : bad ? 'bad' : cau ? 'warn' : 'ok';
      const sub = `${withData.length}/${list.length} reporting${bad ? ` · ${bad} failed` : ''}${cau ? ` · ${cau} caution` : ''}`;
      return `<details class="sgrp" data-model="${esc(m)}"${openModels.has(m) ? ' open' : ''}><summary class="sgh"><span class="dot ${cls}"></span>${esc(m)}<small>${esc(sub)}</small></summary><ul>` + list.map(i => {
        const last = instStatus(i), c = !last ? '' : last.ok ? 'ok' : last.caution ? 'warn' : 'bad';
        const s2 = last ? last.word + ' ' + fmtD(last.date) : 'No data' + (i.room ? ' · Rm ' + i.room : '');
        const here = state.page === 'inst' && i.sn === state.sn;
        return `<li><button class="sitem" data-sn="${esc(i.sn)}" aria-current="${here}"><span class="dot ${c}"></span><span>${esc(i.nick)}<small>${esc(s2)}</small></span></button></li>`;
      }).join('') + '</ul></details>';
    }).join('');
  $('side').querySelectorAll('details.sgrp').forEach(d => d.addEventListener('toggle', () => d.open ? openModels.add(d.dataset.model) : openModels.delete(d.dataset.model)));
}
// ---------- Quick bookitlab: shortcuts to bookitlab calendars, reservation lists and user pages ----------
// Settings and the bookitlab instrument list are in data/bookit.json (instrument list refreshed by src/import_bookit.py).
const BK = 'https://core.bookitlab.com/broad/';
const bkCal = eids => `${BK}schedule/calendar?period=ThisWeek&eid=${eids.map(encodeURIComponent).join('%7C')}`;
const bkRes = (eids, period, un = '') => `${BK}reservations?period=${encodeURIComponent(period || '')}&eid=${eids.map(encodeURIComponent).join('%7C')}&stid=&un=${encodeURIComponent(un)}&bid=&iid=&adg=&tr=&loan=`;
let bookit = null;   // null = not loaded, false = load failed
function bkMatch(i, f, rooms) {
  const n = i.name.toLowerCase();
  if (f.nameContains && !f.nameContains.some(k => n.includes(k.toLowerCase()))) return false;
  if (f.category && i.category !== f.category) return false;
  if (f.rooms) { const list = typeof f.rooms === 'string' ? rooms[f.rooms] || [] : f.rooms; if (!list.includes(i.room)) return false; }
  return true;
}
function renderbookitlab() {
  const sec = $('bookitsec');
  if (bookit === null) {
    sec.innerHTML = '<h2>Quick bookitlab</h2><p class="lbl">Loading…</p>';
    fetch('data/bookit.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(d => { bookit = d; }, () => { bookit = false; }).then(() => { if (state.page === 'bookit') renderbookitlab(); });
    return;
  }
  if (!bookit) { sec.innerHTML = '<h2>Quick bookitlab</h2><p class="lbl">bookitlab instrument list not available in this build.</p>'; return; }
  const B = bookit, I = B.instruments || [], rooms = B.rooms || {};
  const btn = (href, label, n, title = '') => `<a class="bkbtn" href="${esc(href)}" target="_blank" rel="noopener"${title ? ` title="${esc(title)}"` : ''}><b>${n}</b>${esc(label)}</a>`;
  const cal = (B.calendar_groups || []).map(g => { const m = I.filter(i => bkMatch(i, g.filter || {}, rooms)); return m.length ? btn(bkCal(m.map(i => i.editId)), g.label, m.length, m.map(i => i.name).join('\n')) : ''; }).join('');
  const res = (B.reservation_groups || []).map(g => { const e = g.eids || I.filter(i => bkMatch(i, g.filter || {}, rooms)).map(i => i.editId); return e.length ? btn(bkRes(e, g.period || 'TodayTomorrow'), g.label + (g.period === 'TodayTomorrow' || !g.period ? ' (today and tomorrow)' : ''), e.length) : ''; }).join('');
  const cats = {};
  for (const i of I) (cats[i.category || 'Uncategorized'] ||= []).push(i);
  const catNames = Object.keys(cats).sort((a, b) => (b.startsWith('Flow Cytometry') - a.startsWith('Flow Cytometry')) || a.localeCompare(b));
  const list = catNames.map(c => `<details class="bkcat"><summary>${esc(c)}<small>${cats[c].length}</small>${btn(bkCal(cats[c].map(i => i.editId)), 'Open all', cats[c].length)}</summary>` +
    cats[c].map(i => `<div class="bkinst" data-q="${esc((i.name + ' ' + c + ' ' + i.room).toLowerCase())}"><label><input type="checkbox" class="bkchk" data-eid="${esc(i.editId)}"><span>${esc(i.name)}${i.room ? ` <small>· Room ${esc(i.room)}</small>` : ''}</span></label><a href="${esc(bkCal([i.editId]))}" target="_blank" rel="noopener">Calendar</a></div>`).join('') + '</details>').join('');
  const look = (id, title, desc, label) => `<div class="mc"><h4 style="margin:0 0 4px">${title}</h4><p class="lbl">${desc}</p><div class="bkrow"><input type="text" id="${id}" placeholder="Broad username" autocomplete="off" spellcheck="false"><a class="bkbtn plain" id="${id}-go" href="#" target="_blank" rel="noopener" aria-disabled="true">${label}</a></div></div>`;
  sec.innerHTML = `<div class="bk"><h2>Quick bookitlab</h2>
    <p class="lbl">Shortcuts to bookitlab (core.bookitlab.com). Links open in a new tab; bookitlab sign-in required. Instrument list from ${esc(B.source || 'bookitlab')}, ${I.length} instruments.</p>
    <section class="bksec"><h3>Calendars: this week</h3><p class="lbl">Hover a button to see the instruments it includes.</p><div class="bkrow">${cal || '<span class="lbl">No calendar groups configured.</span>'}</div></section>
    <section class="bksec"><h3>Reservations</h3><div class="bkrow">${res || '<span class="lbl">No reservation groups configured.</span>'}</div></section>
    <section class="bksec"><h3>User lookup</h3><div class="bklook">
      ${look('bk-train', 'Training approval', 'Opens the bookitlab training page for a user, to add an approval.', 'Open training page')}
      ${look('bk-co', 'Cost object', 'Opens the reservation history for a user, which lists the cost objects used.', 'Open reservation history')}
    </div></section>
    ${(B.links || []).length ? `<section class="bksec"><h3>Links</h3><div class="bkrow">${B.links.map(l => `<a class="bkbtn plain" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('')}</div></section>` : ''}
    <section class="bksec"><h3>Instruments</h3><p class="lbl">Select instruments to open their calendars together, or open one category.</p>
    <div class="bkbar"><input type="search" id="bk-q" placeholder="Search name, category or room" aria-label="Search instruments">
      <button class="dlbtn" id="bk-exp">Expand all</button><button class="dlbtn" id="bk-col">Collapse all</button>
      <a class="bkbtn" id="bk-open" href="#" target="_blank" rel="noopener" aria-disabled="true"><b>0</b>Open selected</a><button class="dlbtn" id="bk-clr">Clear</button></div>
    <div id="bk-list">${list}</div><p class="lbl" id="bk-none" hidden>No matching instruments.</p></section></div>`;
  const sel = () => {
    const e = [...sec.querySelectorAll('.bkchk:checked')].map(c => c.dataset.eid), a = $('bk-open');
    a.querySelector('b').textContent = e.length; a.href = e.length ? bkCal(e) : '#'; a.setAttribute('aria-disabled', !e.length);
  };
  sec.querySelectorAll('.bkchk').forEach(c => c.addEventListener('change', sel));
  $('bk-clr').onclick = () => { sec.querySelectorAll('.bkchk:checked').forEach(c => { c.checked = false; }); sel(); };
  const cats$ = () => sec.querySelectorAll('details.bkcat');
  $('bk-exp').onclick = () => cats$().forEach(d => { if (!d.hidden) d.open = true; });
  $('bk-col').onclick = () => cats$().forEach(d => { d.open = false; });
  $('bk-q').oninput = e => {
    const q = e.target.value.toLowerCase().trim(); let any = false;
    cats$().forEach(d => {
      let vis = false;
      d.querySelectorAll('.bkinst').forEach(r => { const m = !q || r.dataset.q.includes(q); r.hidden = !m; vis ||= m; });
      d.hidden = !vis; if (vis) { any = true; if (q) d.open = true; }
    });
    $('bk-none').hidden = any;
  };
  const user = (id, url) => $(id).oninput = e => { const u = e.target.value.trim(), a = $(id + '-go'); a.href = u ? url(u) : '#'; a.setAttribute('aria-disabled', !u); };
  user('bk-train', u => `${BK}usertraining?un=${encodeURIComponent(u)}`);
  user('bk-co', u => bkRes([], '', u));
  sec.querySelectorAll('details.bkcat summary .bkbtn').forEach(a => a.addEventListener('click', e => e.stopPropagation()));
}

// bookitlab schedule for the current week (eid = registry bookit_edit_id; format from the bookitlab quick-reservations page)
const bookitLink = i => i.bookit ? ` · <a class="bookit" href="https://core.bookitlab.com/broad/schedule/calendar?period=ThisWeek&amp;eid=${encodeURIComponent(i.bookit)}" target="_blank" rel="noopener">bookitlab</a>` : '';
const where = i => [i.room && 'Room ' + i.room, i.building && '(' + i.building + ')'].filter(Boolean).join(' ');

function render() {
  $('addsec').hidden = state.page !== 'add';
  $('aboutsec').hidden = state.page !== 'about';
  $('helpsec').hidden = state.page !== 'help';
  $('futuresec').hidden = state.page !== 'future';
  $('bookitsec').hidden = state.page !== 'bookit';
  if (state.page === 'bookit') renderbookitlab();
  if (['about', 'help', 'future', 'add', 'bookit'].includes(state.page)) { renderChips(); $('view').innerHTML = ''; $('svcsec').hidden = true; return; }
  if (state.page === 'home' || !state.sn) { state.page = 'home'; renderHome(); return; }
  const inst = instOf(state.sn);
  state.model = inst.model;
  renderChips();
  const runs = runsBySn[state.sn] || [];
  renderSvc();
  $('svcsec').hidden = false;
  if (SORTERS[state.sn]) { renderSorter(inst); return; }
  if (!runs.length) {
    const how = inst.parser === 'cytoflex'
      ? `Drop ${esc(inst.nick)}'s .qcr files in the box above, or anywhere on the page.${inst.serial ? '' : ' Serial number not in registry; instrument must be selected on first drop.'}`
      : /MA900|SH800/.test(inst.model) ? `No sorter logs loaded. Source: Sony software logs (<code>Logs\\Cell Sorter Software *.log</code> on the instrument PC), loaded by the import script.`
      : `QC file format for ${esc(inst.model)} not yet supported. No data.`;
    $('view').innerHTML = `<div class="panel empty"><p class="lbl">${esc(inst.model)} · ${esc(where(inst))}${bookitLink(inst)}</p><h2>No QC data for ${esc(inst.nick)} yet</h2><p>${how}</p></div>`;
    return;
  }
  const last = runs[runs.length-1];
  const lastRTU = [...runs].reverse().find(r => !isIR(r));
  const lastIR = [...runs].reverse().find(isIR);
  const alerts = alertsFor(runs);
  const beadLine = r => r ? `${esc(r.lot)} · ${parseD(r.exp) < r.date ? '<b style="color:var(--alarm)">expired ' + esc(fmtD(parseD(r.exp))) + '</b>' : 'expires ' + esc(fmtD(parseD(r.exp)))}` : '-';
  const resLine = r => r ? `${resWord(r)} · ${esc(fmtDT(r.date))}` : '-';
  $('view').innerHTML = `
  <div class="hero">
    <div class="panel readout">
      <p class="lbl">${esc(inst.model)} · ${esc(where(inst))}${bookitLink(inst)}</p>
      <h2>${esc(inst.nick)}</h2>
      <div class="state ${last.ok ? '' : runStatus(last).level === 'caution' ? 'cau' : 'bad'}">${runStatus(last).word}</div>
      <p>Latest QC · ${esc(fmtDT(last.date))}</p>
      <dl>
        <dt>Daily QC</dt><dd>${resLine(lastRTU)}</dd>
        <dt>IR QC</dt><dd>${resLine(lastIR)}</dd>
        <dt>Daily beads</dt><dd>${beadLine(lastRTU)}</dd>
        <dt>IR beads</dt><dd>${beadLine(lastIR)}</dd>
        <dt>History</dt><dd>${runs.length} runs since ${esc(fmtD(runs[0].date))}</dd>
        <dt>Last service</dt><dd>${(() => { const e = (serviceByKey[state.sn] || []).filter(x => x.d).pop(); return e ? esc(fmtD(parseD(e.d))) + ' · ' + esc(e.issue) : 'none on record'; })()}</dd>
      </dl>
    </div>
    <div class="panel">
      <h2>${alerts.length ? 'Alerts (' + alerts.length + ')' : 'No alerts'}</h2>
      ${alertList(alerts, 'go')}
    </div>
  </div>

  <nav class="tabs" id="tabs" role="tablist"></nav>
  <section class="panel" data-tab="Detectors">
    <div class="head stack">
      <div><h2>Detectors and lasers</h2><p class="lbl">One point per QC run. Red points: channel or laser outside the CytoFLEX QC limits in that run. Dashed red lines: QC limits (median within ±5% of target; rCV limit per channel). Vertical lines: service records.</p></div>
      <div class="controls">${rangeCtl('range')}</div>
    </div>
    <div class="seg" id="lasersel" aria-label="Laser" style="display:inline-flex;margin:4px 0 6px">${cytoGroups(runs).map(g => `<button data-laser="${esc(g.g)}" aria-pressed="false">${laserColor(g.g) ? `<i class="ldot" style="background:${laserColor(g.g)}"></i>` : ''}${esc(lname(g.g))}</button>`).join('')}</div>
    <div id="dgrid"></div>
    <div class="legend">${MINI_LEGEND}</div>
  </section>
    <section class="panel" data-tab="Run log">
      <div class="head"><div><h2>Recent runs</h2><p class="lbl" id="logsub">Latest 25, newest first</p></div><button class="dlbtn" data-dl>Download CSV (all runs)</button></div>
      <div class="scroll"><table class="stack" id="log"><thead><tr><th>When</th><th>Beads</th><th>Result</th><th>Notes</th></tr></thead><tbody></tbody></table></div>
    </section>${pcHealthHTML(inst)}`;
  renderLog(runs);
  view.alerts = alerts;
  setCytoGrid(runs);
  setupTabs();
}
const view = {alerts:[]};

function niceTicks(a, b, n = 5) {
  if (a === b) { a -= 1; b += 1; }
  const step0 = (b - a) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1,2,2.5,5,10].map(x => x*mag).find(x => x >= step0);
  const t = []; for (let v = Math.ceil(a/step)*step; v <= b + 1e-9; v += step) t.push(+v.toFixed(10));
  return t;
}
function el(tag, attrs, parent) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent && parent.appendChild(e); return e; }


// ------------------------------------------------------------------ date range (shared by every chart, heatmap and log)
const PRESETS = [['1m','1M',30],['3m','3M',91],['6m','6M',183],['1y','1Y',365],['all','All',0],['custom','Custom',0]];
function rangeCtl(id) {
  return `<div class="seg" id="${id}">${PRESETS.map(([v, l]) => `<button data-r="${v}" aria-pressed="${state.range === v}">${l}</button>`).join('')}</div>`
    + `<span class="custom"${state.range === 'custom' ? '' : ' style="visibility:hidden"'}><input type="date" class="rfrom" aria-label="From" value="${state.from}"> – <input type="date" class="rto" aria-label="To" value="${state.to}"></span>`;
}
// The date fields always take their space (hidden unless Custom), so choosing Custom doesn't move other controls.
// [from, to] for data spanning first..end. Custom dates are whole days; a blank end means the start or end of the data.

// Picking Custom the first time fills in the last 90 days of this instrument's data as a starting point.
function setRange(r) {
  state.range = r;
  if (r === 'custom' && !state.from && !state.to) {
    const S = SORTERS[state.sn], runs = runsBySn[state.sn] || [];
    const end = S ? S.end : runs.length ? runs[runs.length - 1].date : new Date();
    const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
    state.from = iso(new Date(end - 90 * DAY)); state.to = iso(end);
  }
  const y = window.scrollY; render(); window.scrollTo(0, y);
}
function rangeWindow(first, end) {
  if (state.range === 'custom') return [state.from ? parseD(state.from) : first, state.to ? new Date(parseD(state.to).getTime() + DAY - 1) : end];
  const span = (PRESETS.find(p => p[0] === state.range) || [])[2];
  return [span ? new Date(end - span * DAY) : first, end];
}
const isCustom = () => state.range === 'custom';

// ------------------------------------------------------------------ trend charts (D21)
// Plain trend plots, one metric per chart, after UMGCC InstrumentQC: one point per run over time, out-of-limit points
// in red, vendor QC limits as dashed red lines, service records as vertical lines. No SD bands or Westgard rules
// (Westgard rules are described on the Future page).
const fmtTick = t => Math.abs(t) >= 10000 ? +(t / 1000).toFixed(1) + 'k' : String(t);
const mid = (...p) => p.join('-').replace(/[^A-Za-z0-9_-]/g, '_');
// Laser colours (approximate emission colour; text shades checked for contrast in light and dark mode).
const LASER_VAR = {UV:'--las-uv', NUV:'--las-uv', Violet:'--las-violet', Blue:'--las-blue', Yellow:'--las-yellow', Red:'--las-red', IR:'--las-ir', Scatter:'--las-scatter'};
const laserColor = g => LASER_VAR[g] ? `var(${LASER_VAR[g]})` : '';
const nmLaser = nm => { nm = +nm; return nm < 380 ? 'UV' : nm < 450 ? 'Violet' : nm < 530 ? 'Blue' : nm < 600 ? 'Yellow' : nm < 700 ? 'Red' : 'IR'; };
const cellHTML = (id, title, color) => `<div class="mc" id="mc-${id}"><div class="mch"><b${color ? ` style="color:${color}"` : ''}>${esc(title)}</b><span class="lbl" id="mv-${id}"></span></div><svg id="ms-${id}" height="160" role="img" aria-label="${esc(title)} trend"></svg></div>`;
const MINI_LEGEND = `<span><i style="background:var(--trace);border-radius:50%;width:8px;height:8px"></i>Within limits</span>`
  + `<span><i style="background:var(--alarm);border-radius:50%;width:10px;height:10px"></i>Outside QC limits in that run</span>`
  + `<span><i style="background:none;border-top:1.5px dashed var(--alarm);height:0;width:18px;border-radius:0"></i>QC limit</span>`
  + `<span><i style="background:none;border-left:1.5px solid var(--ink);height:12px;width:0;border-radius:0"></i>Service record</span>`
  + `<span><i style="background:none;border-left:1.5px dashed var(--mute);height:12px;width:0;border-radius:0"></i>Inferred service (from QC data)</span>`;
// Sorter legend: the Sony logs give no per-metric acceptance limits, so points are successful calibrations only;
// failed calibration sessions are marked on the axis. Service lines come from the service-record spreadsheet.
const SORTER_LEGEND = (sorts) => `<span><i style="background:var(--trace);border-radius:50%;width:8px;height:8px"></i>${sorts ? 'Successful calibration (or median drive per sort)' : 'Successful calibration'}</span>`
  + (sorts ? `<span><i style="background:var(--line);width:3px;height:12px;border-radius:0"></i>Min–max drive per sort</span>` : '')
  + `<span><i style="background:none;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid var(--alarm);width:0;height:0;border-radius:0"></i>Failed calibration session</span>`
  + `<span><i style="background:none;border-left:1.5px solid var(--ink);height:12px;width:0;border-radius:0"></i>Service record (service spreadsheet)</span>`;
function miniChart(svg, o) {
  svg.innerHTML = '';
  const W = svg.clientWidth || 360, H = +svg.getAttribute('height') || 160, ml = 44, mr = 8, mt = 16, mb = 22;
  const pts = o.pts.filter(p => p.d >= o.a && p.d <= o.b);
  if (!pts.length) { el('text', {x:W / 2, y:H / 2, 'text-anchor':'middle', fill:'var(--mute)', 'font-size':12}, svg).textContent = 'No data in this range'; return null; }
  let lo = Math.min(...pts.map(p => p.lo ?? p.v)), hi = Math.max(...pts.map(p => p.hi ?? p.v));
  for (const l of o.limits || []) { lo = Math.min(lo, l.v); hi = Math.max(hi, l.v); }
  if (hi - lo < 1e-9) { const e = Math.abs(hi) * 0.05 || 1; lo -= e; hi += e; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const X = d => ml + (d - o.a) / Math.max(1, o.b - o.a) * (W - ml - mr), Y = v => mt + (hi - v) / (hi - lo) * (H - mt - mb);
  for (const t of niceTicks(lo, hi, 4)) {
    if (t < lo || t > hi) continue;
    el('line', {x1:ml, x2:W - mr, y1:Y(t), y2:Y(t), stroke:'var(--grid)'}, svg);
    el('text', {x:ml - 6, y:Y(t) + 4, 'text-anchor':'end', fill:'var(--mute)', 'font-size':11}, svg).textContent = fmtTick(t);
  }
  const months = [];
  for (let m = new Date(o.a.getFullYear(), o.a.getMonth() + 1, 1); m <= o.b; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) months.push(m);
  const every = Math.ceil(months.length / Math.max(2, Math.floor((W - ml - mr) / 52)));
  el('line', {x1:ml, x2:W - mr, y1:H - mb, y2:H - mb, stroke:'var(--line)'}, svg);
  months.forEach((m, i) => {
    if (i % every) return;
    el('line', {x1:X(m), x2:X(m), y1:H - mb, y2:H - mb + 4, stroke:'var(--mute)'}, svg);
    el('text', {x:X(m), y:H - 6, 'text-anchor':'middle', fill:'var(--mute)', 'font-size':11}, svg).textContent =
      m.toLocaleDateString(undefined, {month:'short'}) + (m.getMonth() === 0 || i === 0 ? ' ' + String(m.getFullYear()).slice(2) : '');
  });
  for (const l of o.limits || []) {
    el('line', {x1:ml, x2:W - mr, y1:Y(l.v), y2:Y(l.v), stroke:'var(--alarm)', 'stroke-width':1.25, 'stroke-dasharray':'5 4'}, svg);
    el('text', {x:W - mr - 2, y:Y(l.v) - 3, 'text-anchor':'end', fill:'var(--alarm)', 'font-size':10}, svg).textContent = l.label;
  }
  for (const m of o.marks || []) {
    if (m.date < o.a || m.date > o.b) continue;
    const x = X(m.date);
    el('line', {x1:x, x2:x, y1:mt - 4, y2:H - mb, stroke:m.user ? 'var(--ink)' : 'var(--mute)', 'stroke-width':1.25, 'stroke-dasharray':m.user ? '' : '2 3'}, svg);
    el('path', {d:`M${x - 5},${mt - 11} L${x + 5},${mt - 11} L${x},${mt - 4} Z`, fill:m.user ? 'var(--ink)' : 'var(--mute)'}, svg).dataset.tip =
      `<b>${m.user ? 'Service' : 'Inferred service'} ${esc(fmtD(m.date))}</b><br>${esc(m.note || '')}${m.extra ? '<br>' + esc(m.extra) : ''}`;
  }
  for (const f of o.fails || []) {
    if (f.d < o.a || f.d > o.b) continue;
    const x = X(f.d);
    el('path', {d:`M${x - 4},${H - mb} L${x + 4},${H - mb} L${x},${H - mb - 7} Z`, fill:'var(--alarm)'}, svg).dataset.tip = f.tip;
  }
  for (const p of pts) if (p.lo != null) el('line', {x1:X(p.d), x2:X(p.d), y1:Y(p.lo), y2:Y(p.hi), stroke:'var(--line)', 'stroke-width':2}, svg);
  el('path', {d:pts.map((p, i) => (i ? 'L' : 'M') + X(p.d).toFixed(1) + ',' + Y(p.v).toFixed(1)).join(''), fill:'none', stroke:'var(--trace)', 'stroke-width':1.25, opacity:.45}, svg);
  for (const p of pts) el('circle', p.bad ? {cx:X(p.d), cy:Y(p.v), r:4, fill:'var(--alarm)', stroke:'var(--panel)', 'stroke-width':1.5} : {cx:X(p.d), cy:Y(p.v), r:2.75, fill:'var(--trace)'}, svg);
  const xs = pts.map(p => X(p.d));
  const hit = el('rect', {x:ml, y:mt, width:W - ml - mr, height:Math.max(1, H - mt - mb - 8), fill:'transparent'}, svg);
  const cross = el('line', {y1:mt, y2:H - mb, stroke:'var(--mute)', 'stroke-width':1, visibility:'hidden'}, svg);
  hit.addEventListener('pointermove', e => {
    const mx = e.clientX - svg.getBoundingClientRect().left;
    let best = 0, bd = 1e9; xs.forEach((x, i) => { const d = Math.abs(x - mx); if (d < bd) { bd = d; best = i; } });
    cross.setAttribute('x1', xs[best]); cross.setAttribute('x2', xs[best]); cross.setAttribute('visibility', 'visible');
    showTip(e, pts[best].tip);
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  return pts;
}
// Draw every chart of the visible tab (charts on hidden tabs are drawn when their tab is shown).
function drawMinis() {
  for (const m of view.minis || []) {
    const svg = $('ms-' + m.id); if (!svg || svg.closest('[hidden]')) continue;
    const o = m.build(), pts = miniChart(svg, o), v = $('mv-' + m.id);
    if (v) v.textContent = pts && pts.length ? `latest ${pts[pts.length - 1].v.toFixed(o.dp)}${o.unit ? ' ' + o.unit : ''}` : '';
  }
  const S = SORTERS[state.sn];
  if (S && $('stime') && !$('stime').closest('[hidden]')) { const [a, b] = sRange(S); drawTimeline(S, a, b); }
}
function flashCell(id) {
  requestAnimationFrame(() => { const c = $('mc-' + id); if (!c) return; c.scrollIntoView({behavior:'smooth', block:'center'}); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1800); });
}

// CytoFLEX Detectors tab: one group per laser (plus Scatter). Each group: laser power and delay, then one row per
// detector with gain | median vs target | rCV.
function cytoGroups(runs) {
  const chs = new Set(), las = new Set();
  for (const r of runs) { Object.keys(r.C).forEach(c => chs.add(c)); Object.keys(r.L).forEach(l => las.add(l)); }
  return [...LASER_ORDER, 'Scatter', 'Other'].map(g => ({g, laser:las.has(g) ? g : null, chs:[...chs].filter(c => laserOf(c) === g)})).filter(x => x.laser || x.chs.length);
}
function setCytoGrid(runs) {
  const gr = cytoGroups(runs);
  if (!gr.some(x => x.g === state.laser)) state.laser = gr.length ? gr[0].g : '';
  document.querySelectorAll('#lasersel button').forEach(b => b.setAttribute('aria-pressed', b.dataset.laser === state.laser));
  const G = gr.find(x => x.g === state.laser), minis = [];
  view.minis = minis;
  if (!G) { $('dgrid').innerHTML = ''; return; }
  const win = () => { const end = runs.length ? runs[runs.length - 1].date : new Date(); return rangeWindow(runs.length ? runs[0].date : end, end); };
  const tipOf = (r, title, v, unit, dp, bad) => `<b>${esc(fmtDT(r.date))}</b><br>${esc(title)}: <b>${esc(v.toFixed(dp))}${unit ? ' ' + esc(unit) : ''}</b>${bad ? ' (outside QC limit)' : ''}<br>Beads: ${esc(r.lot)}<br>${r.ok ? 'QC passed' : 'QC failed: ' + esc(failReason(r))}`;
  const col = laserColor(G.g);
  const add = (id, title, unit, dp, get, limitsOf) => {
    minis.push({id, build:() => {
      const [a, b] = win(), pts = [];
      for (const r of runs) { const g = get(r); if (!g || g.v == null || Number.isNaN(g.v)) continue; pts.push({d:r.date, v:g.v, bad:g.bad, tip:tipOf(r, title, g.v, unit, dp, g.bad)}); }
      return {pts, a, b, marks:markersFor(state.sn), limits:limitsOf ? limitsOf(runs.filter(r => r.date >= a && r.date <= b)) : [], dp, unit};
    }});
    return cellHTML(id, title, col);
  };
  let html = '';
  if (G.laser) {
    const L = G.laser;
    html += `<h3 class="mhead" style="color:${col}">${esc(lname(L))} laser</h3><div class="mgrid">`
      + add(mid('L', L, 'power'), `${lname(L)} laser power`, 'mW', 1, r => r.L[L] && {v:r.L[L][1], bad:r.L[L][2] === 0})
      + add(mid('L', L, 'delay'), `${lname(L)} laser delay`, 'µs', 1, r => r.L[L] && {v:r.L[L][0], bad:r.L[L][2] === 0}) + '</div>';
  }
  if (G.chs.length) {
    const scatter = G.g === 'Scatter';
    html += `<h3 class="mhead" style="color:${col}">${G.g === 'Scatter' ? 'Scatter' : esc(lname(G.g)) + ' laser'} detectors</h3><div class="mgrid mcols"><span>Gain</span><span>Median vs target (%)</span><span>${scatter ? '' : 'rCV (%)'}</span></div><div class="mgrid">`;
    for (const ch of G.chs) {
      html += add(mid('C', ch, 'gain'), `${ch} gain`, '', 0, r => r.C[ch] && {v:r.C[ch][0], bad:r.C[ch][5] === 0})
        + add(mid('C', ch, 'mdiff'), `${ch} median vs target`, '%', 1, r => r.C[ch] && {v:r.C[ch][2], bad:r.C[ch][5] === 0}, () => [{v:5, label:'+5%'}, {v:-5, label:'−5%'}])
        + (scatter ? '<div></div>' : add(mid('C', ch, 'rcv'), `${ch} rCV`, '%', 2, r => r.C[ch] && {v:r.C[ch][3], bad:r.C[ch][5] === 0},
            rs => { const lim = Math.max(0, ...rs.map(r => (r.C[ch] && r.C[ch][4]) || 0)); return lim ? [{v:lim, label:'limit ' + lim + '%'}] : []; }));
    }
    html += '</div>';
  }
  $('dgrid').innerHTML = html;
  drawMinis();
}

function csvCell(v) { if (v == null) return ''; const t = String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }
function cytoCSV(sn) {
  const runs = runsBySn[sn] || [], inst = instOf(sn) || {};
  const chs = [...new Set(runs.flatMap(r => Object.keys(r.C || {})))], las = [...new Set(runs.flatMap(r => Object.keys(r.L || {})))];
  const head = ['datetime', 'instrument', 'serial', 'result', 'bead_lot', 'bead_expiry',
    ...chs.flatMap(c => [`${c}_gain`, `${c}_median`, `${c}_median_vs_target_pct`, `${c}_rcv_pct`, `${c}_rcv_limit_pct`]),
    ...las.flatMap(l => [`${LASER_NM[l] ? LASER_NM[l] + 'nm' : l}_laser_delay_us`, `${LASER_NM[l] ? LASER_NM[l] + 'nm' : l}_laser_power_mw`])];
  const rows = runs.map(r => [r.t, inst.nick, r.sn || inst.serial, runStatus(r).level, r.lot, r.exp,
    ...chs.flatMap(c => { const x = (r.C || {})[c] || []; return [x[0], x[1], x[2], x[3], x[4]]; }),
    ...las.flatMap(l => { const x = (r.L || {})[l] || []; return [x[0], x[1]]; })]);
  return [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
}
function sorterCSV(sn) {
  const S = SORTERS[sn], inst = instOf(sn) || {};
  const lps = [...new Set(S.cals.flatMap(c => Object.keys(c.lp || {})))].sort();
  const head = ['start', 'end', 'instrument', 'model', 'result', 'step', 'chip_size_um', 'chip', 'bead_cv_pct', 'bead_hp_cv_pct', 'bead_mean',
    ...Array.from({length:12}, (_, i) => `FL${i + 1}_bead_mean`), 'drop_clock_hz', 'drop_drive', 'breakoff', 'sort_delay_drops', 'sheath_kpa',
    'deflection_1', 'deflection_2', 'deflection_3', 'deflection_4', ...lps.map(l => `laser_${l}`), 'room_temp_c'];
  const rows = S.cals.map(c => [c.t, c.te, inst.nick, S.model, c.r === 'S' ? 'success' : 'fail', c.st, c.z, c.chip, c.cv, c.hp, c.mn,
    ...Array.from({length:12}, (_, i) => (c.fl || [])[i]), c.ck, c.dr, c.bo, c.sd, c.sh, ...[0, 1, 2, 3].map(i => (c.df || [])[i]),
    ...lps.map(l => (c.lp || {})[l]), c.amb]);
  return [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
}
document.addEventListener('click', e => {
  if (!e.target.closest('[data-dl]')) return;
  const inst = instOf(state.sn) || {}, sorter = !!SORTERS[state.sn];
  const csv = sorter ? sorterCSV(state.sn) : cytoCSV(state.sn);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], {type:'text/csv'}));
  a.download = `${(inst.nick || 'instrument').replace(/\s+/g, '_')}_${(inst.model || '').replace(/\s+/g, '-')}_${sorter ? 'calibrations' : 'QC_runs'}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

function renderLog(runs) {
  const [la, lb] = rangeWindow(runs[0].date, runs[runs.length - 1].date);
  const shown = isCustom() ? runs.filter(r => r.date >= la && r.date <= lb).slice(-500) : runs.slice(-25);
  if ($('logsub')) $('logsub').textContent = isCustom() ? `${shown.length} runs, ${fmtD(la)} – ${fmtD(lb)}, newest first${shown.length === 500 ? ' (latest 500)' : ''}` : 'Latest 25, newest first';
  $('log').tBodies[0].innerHTML = shown.reverse().map(r => {
    const notes = [];
    if (!r.ok) notes.push((runStatus(r).level === 'caution' ? 'non-indicator channels: ' : '') + failReason(r));
    if (r.exp && parseD(r.exp) < r.date) notes.push('beads expired');
    if (r.addedAt) notes.push('added by file drop');
    return `<tr><td>${esc(fmtDT(r.date))}</td><td>${esc(isIR(r) ? 'IR ' + r.lot.replace(/^IR QC beads\s*/i, '') : r.lot.replace(/ Rev AA$/, ''))}</td><td class="res ${r.ok ? '' : runStatus(r).level === 'caution' ? 'cau' : 'bad'}">${runStatus(r).word}</td><td>${esc(notes.join('; '))}</td></tr>`;
  }).join('');
}


// ------------------------------------------------------------------ section tabs
// Panels in #view marked data-tab, plus the service record (#svcsec, outside #view), one shown at a time.
// The chosen tab is kept when switching instruments if the new page has it.
let curTab = 'Detectors';

// ------------------------------------------------------------------ notes + Claude summary
// notes/<id>  {key, text, cat, at (event time, ISO), created (ISO), by (viewer id)}. Shared with everyone who can
// open the page. Author names are resolved at render time from the id (never stored).
const NOTES = {};
const NOTE_CATS = ['Observation', 'Issue', 'Maintenance', 'QC', 'Other'];
let notesReady = false, me = '', userCap = null;
function watchNotes() {
  db.collection('notes').onSnapshot(snap => {
    for (const k in NOTES) delete NOTES[k];
    for (const d of snap.docs) { const v = d.data(); if (v && v.key && v.text) (NOTES[v.key] ||= []).push({id:d.id, ...v}); }
    for (const k in NOTES) NOTES[k].sort((a, b) => (b.at || '').localeCompare(a.at || ''));
    notesReady = true;
    if (state.page === 'inst' && $('notessec')) { renderNotes(); const b = $('tabs') && $('tabs').querySelector('[data-tabname="Notes"]'); if (b) b.textContent = 'Notes' + ((NOTES[state.sn] || []).length ? ` (${NOTES[state.sn].length})` : ''); }
  }, () => {});
}
(async () => { try { userCap = await window.claude.use('user'); if (userCap) me = await userCap.id(); } catch { userCap = null; } })();
const localISO = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function notesHTML() {
  return `<section class="panel" data-tab="Notes" id="notessec">
    <div class="notesgrid">
      <div>
        <h2>Notes</h2>
        <p class="lbl">Dated notes on this instrument: observations, issues, maintenance done by staff. Visible to everyone with access to this page, with the author's name.</p>
        <form id="noteform" class="noteform">
          <div class="noterow">
            <label>Category <select id="notecat">${NOTE_CATS.map(c => `<option>${c}</option>`).join('')}</select></label>
            <label>Date and time <input type="datetime-local" id="noteat"></label>
          </div>
          <textarea id="notetext" rows="3" maxlength="2000" placeholder="e.g. Sheath filter replaced; QC rerun after prime; clog during sort at 14:00"></textarea>
          <div class="noterow"><button type="submit" class="dlbtn" id="notesave">Save note</button><span class="lbl" id="notemsg" role="status"></span></div>
        </form>
        <div id="notelist"></div>
      </div>
      <div>
        <h2>Summary</h2>
        <p class="lbl">Claude summarizes this instrument's QC history (monthly figures, last 12 months), current alerts, service records and notes. Nothing is saved; the summary is generated on request.</p>
        <button class="dlbtn" id="sumbtn">Summarize with Claude</button>
        <div id="sumout" class="sumout" aria-live="polite"></div>
      </div>
    </div>
  </section>`;
}
async function renderNotes() {
  const box = $('notelist'); if (!box) return;
  if ($('noteat') && !$('noteat').value) $('noteat').value = localISO(new Date());
  if (!db) { box.innerHTML = '<p class="note">Notes need saved data, which is unavailable in this view.</p>'; $('notesave').disabled = true; return; }
  const list = NOTES[state.sn] || [];
  if (!list.length) { box.innerHTML = `<p class="note">${notesReady ? 'No notes for this instrument.' : 'Loading notes…'}</p>`; return; }
  let names = {};
  try { if (userCap) names = await userCap.profiles([...new Set(list.map(n => n.by).filter(Boolean))]); } catch {}
  box.innerHTML = `<ul class="notes">${list.map(n => `<li><div class="nh"><b>${esc(fmtDT(new Date(n.at)))}</b> · <span class="tag">${esc(n.cat || 'Note')}</span> · <span class="lbl">${esc((names[n.by] && names[n.by].name) || 'Staff')}</span>${n.by && n.by === me ? ` <button class="linkbtn" data-delnote="${esc(n.id)}">Delete</button>` : ''}</div><div class="nt">${esc(n.text)}</div></li>`).join('')}</ul>`;
}
document.addEventListener('submit', async e => {
  if (e.target.id !== 'noteform') return;
  e.preventDefault();
  const text = $('notetext').value.trim(); if (!text || !db) return;
  const at = $('noteat').value ? new Date($('noteat').value) : new Date();
  const id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  $('notesave').disabled = true; $('notemsg').textContent = 'Saving…';
  try {
    await db.collection('notes').doc(id).set({key:state.sn, text, cat:$('notecat').value, at:at.toISOString(), created:new Date().toISOString(), by:me || ''});
    $('notetext').value = ''; $('noteat').value = localISO(new Date()); $('notemsg').textContent = 'Saved.';
  } catch (err) { $('notemsg').textContent = 'Not saved' + (err && err.message ? ': ' + err.message : '.'); }
  $('notesave').disabled = false;
});
document.addEventListener('click', async e => {
  const d = e.target.closest('[data-delnote]'); if (!d || !db) return;
  if (!confirm('Delete this note?')) return;
  try { await db.collection('notes').doc(d.dataset.delnote).delete(); } catch (err) { alert('Not deleted' + (err && err.message ? ': ' + err.message : '.')); }
});

// Compact text summary of everything the dashboard knows about one instrument, for Claude.
const ym = d => d.toISOString().slice(0, 7);
function byMonth(items, dateOf, since) { const m = new Map(); for (const x of items) { const d = dateOf(x); if (d >= since) (m.get(ym(d)) || m.set(ym(d), []).get(ym(d))).push(x); } return [...m.entries()].sort(); }
const f1 = (v, dp = 1) => v == null || !isFinite(v) ? '-' : (+v).toFixed(dp);
function instrumentContext(sn) {
  const inst = instOf(sn) || {}, out = [], S = SORTERS[sn];
  out.push(`Instrument: ${inst.nick} · ${inst.model} · serial ${inst.serial || '?'} · ${where(inst)}`);
  const end = S ? S.end : ((runsBySn[sn] || []).slice(-1)[0] || {}).date || new Date(), since = new Date(end - 365 * DAY);
  out.push(`Data through ${fmtD(end)}.`);
  if (!S) {
    const runs = runsBySn[sn] || [], last = runs[runs.length - 1];
    if (last) out.push(`Latest QC ${fmtDT(last.date)}: ${runStatus(last).word}${last.ok ? '' : ' (' + failReason(last) + ')'}. Bead lot ${last.lot}, expires ${last.exp}.`);
    { const al = alertsFor(runs, sn); out.push('', 'Current alerts:', ...(al.length ? al.map(a => `- [${a.sev}] ${a.t}: ${a.p}`) : ['- none']), ''); }
    out.push('Daily QC by month (runs / passed / caution / failed / days without a pass):');
    for (const [m, rs] of byMonth(runs.filter(r => !isIR(r)), r => r.date, since)) {
      const days = new Map(); for (const r of rs) (days.get(r.date.toDateString()) || days.set(r.date.toDateString(), []).get(r.date.toDateString())).push(r);
      out.push(`${m}: ${rs.length} / ${rs.filter(r => r.ok).length} / ${rs.filter(r => runStatus(r).level === 'caution').length} / ${rs.filter(r => runStatus(r).level === 'fail').length} / ${[...days.values()].filter(d => !d.some(r => r.ok)).length}`);
    }
    const lasers = [...new Set(runs.flatMap(r => Object.keys(r.L || {})))];
    out.push('', 'Laser delay (µs) and power (mW), monthly median of passing runs:');
    for (const L of lasers) out.push(`${lname(L)} laser: ` + byMonth(runs.filter(r => r.ok && r.L[L]), r => r.date, since).map(([m, rs]) => `${m} ${f1(median(rs.map(r => r.L[L][0])))}/${f1(median(rs.map(r => r.L[L][1])))}`).join(', '));
    const ok = runs.filter(r => r.ok && !isIR(r)), recent = ok.slice(-10), old = ok.filter(r => r.date < new Date(end - 90 * DAY) && r.date >= new Date(end - 180 * DAY));
    out.push('', 'Channels: latest gain, gain change vs 3–6 months ago (%), latest rCV % (limit):');
    for (const ch of [...new Set(recent.flatMap(r => Object.keys(r.C)))]) {
      const g = median(recent.map(r => r.C[ch] && r.C[ch][0]).filter(v => v != null)), g0 = median(old.map(r => r.C[ch] && r.C[ch][0]).filter(v => v != null));
      const lr = recent[recent.length - 1].C[ch] || [];
      out.push(`${ch}: gain ${f1(g, 0)} (${g0 ? (g / g0 * 100 - 100 > 0 ? '+' : '') + f1(g / g0 * 100 - 100) + '%' : 'n/a'}), rCV ${f1(lr[3], 2)} (${lr[4] ?? '-'})`);
    }
    const lots = new Map(); for (const r of runs) { const x = lots.get(r.lot) || {a:r.date, b:r.date, n:0}; x.b = r.date; x.n++; lots.set(r.lot, x); }
    out.push('', 'Bead lots (first use – last use, runs): ' + [...lots.entries()].filter(([, x]) => x.b >= since).map(([l, x]) => `${l} ${fmtD(x.a)}–${fmtD(x.b)} (${x.n})`).join('; '));
  } else {
    const last = S.sessions[S.sessions.length - 1];
    if (last) out.push(`Latest calibration session ${fmtDT(last.start)}: ${last.ok ? 'succeeded' : 'failed at ' + last.failedAt}, ${last.tries} attempt(s), ${last.z || '?'} µm chip.`);
    { const al = sorterAlerts(S); out.push('', 'Current alerts:', ...(al.length ? al.map(a => `- [${a.sev}] ${a.t}: ${a.p}`) : ['- none']), ''); }
    out.push('Calibration sessions by month (sessions / failed):');
    for (const [m, ss] of byMonth(S.sessions, x => x.start, since)) out.push(`${m}: ${ss.length} / ${ss.filter(x => !x.ok).length}`);
    for (const z of [...new Set(S.cals.map(c => c.z))].filter(Boolean)) {
      out.push('', `${z} µm chips, successful calibrations, monthly median: n, bead HP-CV %, drop drive, sort delay (drops), sheath kPa, room °C:`);
      for (const [m, cs] of byMonth(S.cals.filter(c => c.r === 'S' && c.z === z), c => c.date, since))
        out.push(`${m}: ${cs.length}, ${f1(median(cs.map(c => c.hp).filter(v => v != null)), 2)}, ${f1(median(cs.map(c => c.dr).filter(v => v != null)))}, ${f1(median(cs.map(c => c.sd).filter(v => v != null)), 0)}, ${f1(median(cs.map(c => c.sh).filter(v => v != null)))}, ${f1(median(cs.map(c => c.amb).filter(v => v != null)))}`);
      const ps = byMonth(S.periods.filter(p => p.z === z && p.md != null), p => p.date, since);
      if (ps.length) out.push(`Drive during sorts (${z} µm), monthly: sorts, median of per-sort drive range (max–min): ` + ps.map(([m, xs]) => `${m} ${xs.length}, ${f1(median(xs.map(p => p.ma - p.mi)))}`).join('; '));
    }
    const lps = [...new Set(S.cals.flatMap(c => Object.keys(c.lp || {})))];
    if (lps.length) out.push('', 'Laser power at calibration, monthly median: ' + lps.map(l => `${l}: ` + byMonth(S.cals.filter(c => c.lp && c.lp[l] != null), c => c.date, since).map(([m, cs]) => `${m} ${f1(median(cs.map(c => c.lp[l])), 0)}`).join(', ')).join(' | '));
    out.push('', 'Instrument warnings by month and type:');
    for (const [m, es] of byMonth(S.events, e => e.date, since)) { const c = {}; for (const e of es) c[e.cat] = (c[e.cat] || 0) + 1; out.push(`${m}: ` + Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ')); }
  }
  const svc = serviceByKey[sn] || [];
  out.push('', `Service records (${svc.length}):`, ...svc.map(e => `- ${e.d || e.dRaw || 'no date'}: ${e.issue || e.notes || ''}${e.resolution ? ' → ' + e.resolution : ''}`));
  const notes = (NOTES[sn] || []).slice().reverse();
  out.push('', `Staff notes (${notes.length}):`, ...notes.map(n => `- ${fmtDT(new Date(n.at))} [${n.cat}]: ${n.text}`));
  return out.join('\n');
}
document.addEventListener('click', async e => {
  if (e.target.id !== 'sumbtn') return;
  const btn = e.target, outEl = $('sumout');
  let sample = null; try { sample = await window.claude.use('sample'); } catch {}
  if (!sample) { outEl.textContent = 'Claude is unavailable in this view.'; return; }
  btn.disabled = true; outEl.textContent = 'Summarizing…';
  const ctx = instrumentContext(state.sn);
  const prompt = `You support the staff of a flow cytometry core facility. Below is everything the QC dashboard knows about one instrument: QC or calibration results summarised by month for the last 12 months, the dashboard's current alerts, the service record, and dated staff notes.

Write a short technical summary for core staff, in plain text (no Markdown symbols), with these headings on their own lines:
Status
Trends and changes
Service and notes in context
Suggested checks

Rules: technical report style, no conversational phrasing, no "we" or "you". Cite dates and values from the data. Link staff notes and service records to changes in the data where the dates match, and say when a change has no recorded explanation. Do not invent causes; give possible causes only when the data supports them, and label them as possible. Keep it under 300 words.

DATA
${ctx}`;
  try {
    const r = await sample(prompt, {modelTier:'default', cache:false, onText:({text}) => { outEl.textContent = text; }});
    outEl.textContent = r.text + (r.truncated ? '\n[truncated]' : '') + `\n\nGenerated ${fmtDT(new Date())} by Claude from the data shown on this page. Check against the charts before acting on it.`;
  } catch (err) {
    outEl.textContent = err && err.code === 'not_granted' ? 'Claude access was not granted for this page.' : err && err.code === 'rate_limited' ? 'Rate limit reached. Try again later.' : 'Summary failed' + (err && err.message ? ': ' + err.message : '.');
  }
  btn.disabled = false;
});

function setupTabs() {
  if (!$('notessec')) { $('view').insertAdjacentHTML('beforeend', notesHTML()); renderNotes(); }
  const names = [...$('view').querySelectorAll('[data-tab]')].map(e => e.dataset.tab).concat('Service record');
  if (!names.includes(curTab)) curTab = names[0];
  const n = (serviceByKey[state.sn] || []).length;
  $('tabs').innerHTML = names.map(t => `<button role="tab" data-tabname="${esc(t)}" aria-selected="${t === curTab}">${esc(t)}${t === 'Service record' && n ? ` (${n})` : ''}${t === 'Notes' && (NOTES[state.sn] || []).length ? ` (${NOTES[state.sn].length})` : ''}</button>`).join('');
  showTab(curTab);
}
function showTab(t) {
  if (!$('tabs')) return;
  curTab = t;
  $('view').querySelectorAll('[data-tab]').forEach(e => e.hidden = e.dataset.tab !== t);
  $('svcsec').hidden = t !== 'Service record';
  $('tabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', b.dataset.tabname === t));
  drawMinis();   // reading the chart width forces layout, so the newly shown tab can be drawn at once
}
document.addEventListener('click', e => { const b = e.target.closest('[data-tabname]'); if (b) { showTab(b.dataset.tabname); const sec = b.dataset.tabname === 'Service record' ? $('svcsec') : $('view').querySelector(`[data-tab="${b.dataset.tabname}"]`); } });

// ------------------------------------------------------------------ sorters (Sony MA900 / SH800)
// data/sorters.json is made by src/build_dashboard_data.py from the Sony software logs (src/import_sony_logs.py).
// A calibration "session" = attempts less than 90 min apart; it succeeded if any attempt did (retries aren't failures of the day).
const SORTERS = {};
const sst = {size:'', metric:'hp', ch:0};
const STEP_NAME = {ChipAlignment:'chip alignment', DropletCalibration:'droplet calibration', SideStreamCalibration:'side-stream calibration', SortDelayCalibration:'sort delay calibration'};
const SM = [
  {k:'hp', name:'Bead HP-CV (%)', short:'Bead HP-CV', unit:'%', get:c => c.hp, dp:2, tip:'Setup bead CV at the optimal chip position. An increase indicates optical or alignment degradation.'},
  {k:'dr', name:'Drop drive at calibration', short:'Drop drive', tip:'Piezo drive amplitude set by droplet calibration. Set per chip and takes a few repeated values, so chip-to-chip jumps are expected; not used for drift alerts.', get:c => c.dr, dp:1},
  {k:'drv', name:'Drive during sorts', short:'Drive during sorts', tip:'Median drive applied by break-off feedback during each sort (bar = min–max). Wide ranges indicate unstable break-off.', periods:true, dp:1},
  {k:'ck', name:'Drop clock (kHz)', short:'Drop clock', unit:'kHz', get:c => c.ck && c.ck / 1000, dp:1},
  {k:'bo', name:'Break-off position', short:'Break-off position', get:c => c.bo, dp:0},
  {k:'sd', name:'Sort delay (drops)', short:'Sort delay', unit:'drops', get:c => c.sd, dp:0},
  {k:'fl', name:'Detector bead mean', short:'Detector mean', chs:() => Array.from({length:12}, (_, i) => 'FL' + (i + 1)), get:c => c.fl && c.fl[sst.ch], dp:0, tip:'Setup bead mean per detector at calibration. A decline in one detector points to that detector or its filter; a decline in all detectors on one laser points to the laser.'},
  {k:'sh', name:'Sheath air pressure (kPa)', short:'Sheath pressure', unit:'kPa', get:c => c.sh, dp:1},
  {k:'df', name:'Side-stream deflection', short:'Deflection', chs:S => S.model === 'SH800' ? ['Left stream', 'Right stream'] : ['Far left', 'Left', 'Right', 'Far right'], get:c => c.df && c.df[sst.ch], dp:0, tip:'Side-stream deflection setting (stream angle) chosen by side-stream calibration (MA900 Operator\'s Guide p. 142).'},
  {k:'lp', name:'Laser power', short:'Laser power', chs:S => Object.keys(Object.assign({}, ...S.cals.map(c => c.lp || {}))).sort(), get:(c, S) => c.lp && c.lp[sorterChs(S)[sst.ch]], unitOf:(S) => { const nm = sorterChs(S)[sst.ch]; const c = S.cals.find(c => c.lu && c.lu[nm]); return c ? c.lu[nm] : ''; }, dp:0, ma900:true, tip:'Laser output logged at calibration. The MA900 laser module uses Automatic Power Control to hold output constant (Operator\'s Guide p. 211), so the value should stay flat; a drop means the laser can no longer reach its set power.'},
  {k:'amb', name:'Room temperature (°C)', short:'Room temperature', unit:'°C', get:c => c.amb, dp:1, tip:'Recommended operating range 19.5–27.5 °C; lasers shut down above 35 °C or below 10 °C. Sudden changes in room temperature change droplet shape and require a new sort calibration (MA900 Operator\'s Guide pp. 11, 227, 237).'},
];
const WCAT = [['Leak', /leak/i], ['Laser / temperature', /laser|LD\d|temperature|prism/i], ['Pressure / air', /pressure|air hose|regulator/i], ['Chip / tube handling', /chip|tube|sample stage|support guide|loader|door/i], ['Other', /./]];
const wcat = m => WCAT.find(([, re]) => re.test(m))[0];
const sMetric = () => SM.find(m => m.k === sst.metric) || SM[0];
const sorterChs = S => { const m = sMetric(); return m.chs ? m.chs(S) : []; };
const pT = s => parseT(s);

function prepSorter(key, S) {
  for (const c of S.cals) c.date = pT(c.t);
  for (const p of S.periods) { p.date = pT(p.t); p.dateE = p.te ? pT(p.te) : p.date; }
  for (const e of S.events) { e.date = pT(e.t); e.cat = wcat(e.m); }
  const ss = []; let cur = null;
  for (const c of S.cals) {
    const end = c.te ? pT(c.te) : c.date;
    if (cur && c.date - cur.end <= 90 * 60e3) { cur.cals.push(c); if (end > cur.end) cur.end = end; }
    else { cur = {start:c.date, end, cals:[c]}; ss.push(cur); }
  }
  for (const s of ss) {
    s.ok = s.cals.some(c => c.r === 'S'); s.last = s.cals[s.cals.length - 1]; s.good = s.cals.filter(c => c.r === 'S').pop();
    s.z = (s.good || s.last).z; s.tries = s.cals.length;
    s.errors = [...new Set(s.cals.flatMap(c => (c.e || '').split(' ').filter(Boolean)))];
    s.failedAt = s.ok ? '' : STEP_NAME[s.last.st] || s.last.st || 'start';
    s.period = S.periods.find(p => p.date >= s.start && p.date <= new Date(s.end.getTime() + 10 * 60e3));
  }
  S.sessions = ss;
  S.end = new Date(Math.max(...S.cals.map(c => c.date), ...S.events.map(e => e.date), ...S.periods.map(p => p.dateE)));
  S.sizes = Object.entries(S.cals.reduce((a, c) => (c.z && (a[c.z] = (a[c.z] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).map(x => x[0]);   // most used first (drift alerts use S.sizes[0])
  S.sizeOrder = [...S.sizes].sort((a, b) => b - a);   // button order: largest nozzle first (130, 100, 70)
  SORTERS[key] = S;
}
function sorterStatus(i) {
  const S = SORTERS[i.sn]; if (!S || !S.sessions.length) return null;
  const s = S.sessions[S.sessions.length - 1];
  return {ok:s.ok, date:s.start, word:s.ok ? 'Calibrated' : 'Calibration failed'};
}
const medianOf = a => median(a.filter(v => v != null && isFinite(v)));
function sorterAlerts(S) {
  const out = [], end = S.end, ago = d => new Date(end - d * DAY);
  const last = S.sessions[S.sessions.length - 1];
  if (last && !last.ok) out.push({sev:'critical', t:`Last calibration failed at ${last.failedAt}`, p:`${fmtDT(last.start)} · ${last.tries} attempt${last.tries > 1 ? 's' : ''}${last.errors.length ? ' · error ' + last.errors.join(', ') : ''}. Check chip, beads and sheath; recalibrate.`});
  const s30 = S.sessions.filter(s => s.start >= ago(30)), f30 = s30.filter(s => !s.ok);
  if (s30.length >= 3 && f30.length / s30.length >= 0.3) out.push({sev:'warning', t:`${f30.length} of ${s30.length} calibration sessions failed in the last 30 days`, p:'Steps that failed: ' + [...new Set(f30.map(s => s.failedAt))].join(', ') + '.'});
  const leak14 = S.events.filter(e => e.cat === 'Leak' && e.date >= ago(14)).length, leakPrev = S.events.filter(e => e.cat === 'Leak' && e.date < ago(14) && e.date >= ago(74)).length;
  if (leak14 >= 5) out.push({sev:'warning', t:`Leak warnings: ${leak14} in last 14 days`, p:`${leakPrev} in the preceding 60 days. Same pattern preceded Pudge waste pump replacement (May 2026). Inspect collection area and waste line.`});
  const las = S.events.filter(e => e.cat === 'Laser / temperature' && e.date >= ago(30));
  if (las.length) out.push({sev:'warning', t:`${las.length} laser / temperature warning${las.length > 1 ? 's' : ''} in the last 30 days`, p:[...new Set(las.map(e => e.m.replace(/\s+/g, ' ')))].slice(0, 3).join(' · ')});
  const pr = S.events.filter(e => e.cat === 'Pressure / air' && e.date >= ago(30));
  if (pr.length >= 3) out.push({sev:'info', t:`${pr.length} pressure warnings in the last 30 days`, p:[...new Set(pr.map(e => e.m))].slice(0, 2).join(' · ')});
  // Drift, on the most-used chip size, measured since the latest service record or step change (see driftCheck).
  // Drop drive, drop clock and sort delay are not checked: they are set per chip at calibration and jump between
  // a few values from chip to chip (audit 2026-12-21), so a change there is not instrument drift.
  const size = S.sizes[0], key = Object.keys(SORTERS).find(k => SORTERS[k] === S);
  const good = S.cals.filter(c => c.r === 'S' && c.z === size);
  const check = (name, get, opt, fmt, go) => {
    const pts = good.map(c => ({d:c.date, v:get(c)})).filter(p => p.v != null && isFinite(p.v));
    const {steps, drift} = driftCheck(key, pts, {W:8, ...opt});
    for (const st of recentSteps(key, steps, S.end))
      out.push({sev:st.svc ? 'info' : 'warning', t:`${name} shifted ${st.dl > 0 ? '+' : ''}${fmt(st.dl)} on ${fmtD(st.d)} (${size} µm chips)`, p:stepNote(st), sgo:go});
    if (drift) out.push({sev:'warning', t:`${name} drift ${drift.b - drift.a > 0 ? '+' : ''}${fmt(drift.b - drift.a)} since ${fmtD(drift.from)} (${size} µm chips)`,
      p:`${fmt(drift.a)} → ${fmt(drift.b)} over ${drift.n} successful calibrations, measured from ${drift.why}.`, sgo:go});
  };
  check('Bead HP-CV', c => c.hp, {stepThr:0.6, driftThr:() => 0.6}, x => x.toFixed(2) + ' %', {metric:'hp', size, ch:0});
  check('Sheath pressure', c => c.sh, {stepThr:1.5, driftThr:() => 1.5}, x => x.toFixed(1) + ' kPa', {metric:'sh', size, ch:0});
  for (let i = 0; i < 12; i++)
    check(`FL${i + 1} bead mean`, c => c.fl && c.fl[i] > 1000 ? c.fl[i] : null, {stepThr:Infinity, driftThr:a => 0.15 * a}, x => x.toFixed(0), {metric:'fl', size, ch:i});
  if (S.model === 'MA900') {
    const nms = Object.keys(Object.assign({}, ...S.cals.map(c => c.lp || {}))).sort();
    nms.forEach((nm, i) => check(`${nm} nm laser power`, c => c.lp && c.lp[nm], {stepThr:Infinity, driftThr:a => 0.05 * a}, x => x.toFixed(1), {metric:'lp', size, ch:i}));
  }
  const order = {critical:0, warning:1, info:2};
  return out.sort((a, b) => order[a.sev] - order[b.sev]);
}

function renderSorter(inst) {
  const S = SORTERS[inst.sn];
  if (!S.sizes.includes(sst.size)) sst.size = S.sizes.includes('100') ? '100' : S.sizes[0] || '';   // default 100 µm
  const minis = [], detHTML = sorterGridHTML(S, 'det', minis), sortHTML = sorterGridHTML(S, 'sort', minis);
  const last = S.sessions[S.sessions.length - 1], lastGood = [...S.cals].reverse().find(c => c.r === 'S');
  const s30 = S.sessions.filter(s => s.start >= new Date(S.end - 30 * DAY));
  const lastP = S.periods[S.periods.length - 1];
  const lasers = lastGood && lastGood.lp ? Object.keys(lastGood.lp).sort().map(nm => `${nm} nm ${lastGood.lp[nm]}${lastGood.lu[nm] === '%' ? '%' : ' mW'}`).join(' · ') : '';
  const w30 = S.events.filter(e => e.date >= new Date(S.end - 30 * DAY));
  const wc = Object.entries(w30.reduce((a, e) => (a[e.cat] = (a[e.cat] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1]);
  const svc = (serviceByKey[inst.sn] || []).filter(x => x.d).pop();
  const alerts = sorterAlerts(S); view.salerts = alerts;
  $('view').innerHTML = `
  <div class="hero">
    <div class="panel readout">
      <p class="lbl">${esc(inst.model)} cell sorter · ${esc(where(inst))}${bookitLink(inst)}</p>
      <h2>${esc(inst.nick)}</h2>
      <div class="state ${last.ok ? '' : 'bad'}">${last.ok ? 'Calibrated' : 'Failed'}</div>
      <p>Latest calibration · ${esc(fmtDT(last.start))}${last.tries > 1 ? ` · ${last.tries} attempts` : ''}</p>
      <dl>
        <dt>Last result</dt><dd>${last.ok ? `Succeeded · ${esc(last.z)} µm chip` : `<b style="color:var(--alarm)">Failed at ${esc(last.failedAt)}</b>${last.errors.length ? ' · ' + esc(last.errors.join(', ')) : ''}`}</dd>
        <dt>Last 30 days</dt><dd>${s30.filter(s => s.ok).length} of ${s30.length} calibration sessions succeeded</dd>
        <dt>Last sort</dt><dd>${lastP ? `${esc(fmtD(lastP.date))} · ${(lastP.m / 60).toFixed(1)} h · drive ${lastP.f} → ${lastP.l}` : '-'}</dd>
        ${lasers ? `<dt>Lasers</dt><dd>${esc(lasers)}</dd>` : ''}
        <dt>Warnings (30 d)</dt><dd>${w30.length ? esc(wc.map(([k, n]) => `${n} ${k.toLowerCase()}`).join(' · ')) : 'none'}</dd>
        <dt>History</dt><dd>${S.cals.length} calibrations in ${S.sessions.length} sessions since ${esc(fmtD(S.cals[0].date))}</dd>
        <dt>Last service</dt><dd>${svc ? esc(fmtD(parseD(svc.d))) + ' · ' + esc(svc.issue) : 'none on record'}</dd>
      </dl>
    </div>
    <div class="panel">
      <h2>${alerts.length ? 'Alerts (' + alerts.length + ')' : 'No alerts'}</h2>
      ${alertList(alerts, 'sgo')}
      <p class="note" style="margin-top:12px">Data through ${esc(fmtD(S.end))}. 30-day counts are relative to this date.</p>
    </div>
  </div>

  <nav class="tabs" id="tabs" role="tablist"></nav>
  <section class="panel" data-tab="Detectors">
    <div class="head stack">
      <div><h2>Detectors</h2><p class="lbl">Values at each successful calibration on the selected chip size: setup bead HP-CV, laser power and setup bead mean per detector. Red triangles: failed calibration sessions. Vertical lines: service records.</p></div>
      <div class="controls"><div class="seg" id="ssize" aria-label="Chip size">${S.sizeOrder.map(z => `<button data-z="${esc(z)}" aria-pressed="${z === sst.size}">${esc(z)} µm</button>`).join('')}</div>${rangeCtl('srange')}</div>
    </div>
    <div class="mgrid m4">${detHTML}</div>
    <div class="legend">${SORTER_LEGEND(false)}</div>
  </section>

  <section class="panel" data-tab="Sorting">
    <div class="head stack">
      <div><h2>Sorting</h2><p class="lbl">Droplet and stream settings at each successful calibration on the selected chip size, drive during sorts (bar = min–max per sort), sheath pressure and room temperature. Red triangles: failed calibration sessions. Vertical lines: service records.</p></div>
      <div class="controls"><div class="seg" id="hsize" aria-label="Chip size">${S.sizeOrder.map(z => `<button data-z="${esc(z)}" aria-pressed="${z === sst.size}">${esc(z)} µm</button>`).join('')}</div>${rangeCtl('srange2')}</div>
    </div>
    <div class="mgrid">${sortHTML}</div>
    <div class="legend">${SORTER_LEGEND(true)}</div>
  </section>

  <section class="panel" data-tab="Errors and warnings">
    <div class="head"><div><h2>Errors and warnings by date</h2><p class="lbl">Calibration results, instrument error/warning messages and service records. Date range follows the Trend range setting. Routine door and tank messages excluded.</p></div></div>
    <div class="chart"><svg id="stime" role="img" aria-label="Timeline of calibrations, warnings and service"></svg></div>
    <div class="legend" id="stimeleg"></div>
  </section>

  <section class="panel" data-tab="Calibration log">
    <div class="head"><div><h2>Calibration log</h2><p class="lbl">${isCustom() ? (() => { const [a, b] = sRange(S); return `Sessions ${esc(fmtD(a))} – ${esc(fmtD(b))}`; })() : 'Last 25 sessions'}, newest first. Attempts within 90 min are grouped as one session.</p></div><button class="dlbtn" data-dl>Download CSV (all calibrations)</button></div>
    <div class="scroll"><table class="stack"><thead><tr><th>Date</th><th>Chip</th><th>Attempts</th><th>Result</th><th>Drop clock / drive</th><th>Subsequent sort</th></tr></thead><tbody>${
      (isCustom() ? (() => { const [a, b] = sRange(S); return S.sessions.filter(x => x.start >= a && x.start <= b); })() : S.sessions.slice(-25)).reverse().map(s => {
        const g = s.good;
        return `<tr><td>${esc(fmtDT(s.start))}</td><td>${esc(s.z || '-')} µm</td><td>${s.tries}</td><td class="res ${s.ok ? '' : 'bad'}">${s.ok ? 'Succeeded' : 'Failed at ' + esc(s.failedAt)}${s.errors.length ? `<br><span class="note">${esc(s.errors.join(', '))}</span>` : ''}</td><td>${g && g.ck ? esc((g.ck / 1000).toFixed(1)) + ' kHz / ' + esc(g.dr) : '-'}</td><td>${s.period ? esc((s.period.m / 60).toFixed(1)) + ' h · drive ' + esc(s.period.f) + ' → ' + esc(s.period.l) : '-'}</td></tr>`;
      }).join('')}</tbody></table></div>
  </section>${pcHealthHTML(inst)}`;
  view.minis = minis;
  setupTabs();
}
// PC Health tab (placeholder): readout of the instrument PC, to be filled by the collection script once it exists.
function pcHealthHTML(inst) {
  return `<section class="panel" data-tab="PC health">
    <div class="head"><div><h2>PC health</h2><p class="lbl">Instrument PC status for ${esc(inst.nick)}. No data: this readout will be filled by the collection script on the instrument PC (not yet deployed).</p></div></div>
    <table class="about">
      <tr><th>Planned item</th><th>Source on the instrument PC</th><th>Why it matters</th></tr>
      <tr><td><b>Disk capacity and free space</b> (per drive)</td><td>Windows drive information</td><td>A full data drive stops acquisition and QC file writing; instrument software slows down when the system drive is nearly full.</td></tr>
      <tr><td><b>Windows errors and warnings</b></td><td>Windows Event Log (System and Application)</td><td>Disk, USB, driver and application errors often precede software crashes or lost data.</td></tr>
      <tr><td><b>Last restart and uptime</b></td><td>Windows</td><td>Long uptimes and pending restarts after updates are a common cause of instrument software problems.</td></tr>
      <tr><td><b>Windows and instrument software versions</b></td><td>Windows; CytExpert / Cell Sorter Software</td><td>Version changes can change QC file formats and instrument behaviour; useful alongside service records.</td></tr>
      <tr><td><b>QC data collection status</b></td><td>Collection script</td><td>Last successful copy and any copy errors, so missing QC data is noticed.</td></tr>
    </table>
    <p class="lbl" style="margin-top:8px">Collected read-only, together with the QC files, at each scheduled run. Requires the same IT approval as the collection script (see About).</p>
  </section>`;
}
// Sorter charts. kind 'det': detector metrics; 'sort': droplet, stream and environment metrics.
function sorterGridHTML(S, kind, minis) {
  const win = () => sRange(S);
  const fails = () => S.sessions.filter(x => !x.ok).map(f => ({d:f.start, tip:`<b>Calibration failed ${esc(fmtDT(f.start))}</b><br>At ${esc(f.failedAt)} · ${f.tries} attempt${f.tries > 1 ? 's' : ''}`}));
  const add = (id, title, unit, dp, ptsOf, color) => { minis.push({id, build:() => { const [a, b] = win(); return {pts:ptsOf(), a, b, marks:markersFor(state.sn).filter(x => x.user), fails:fails(), dp, unit}; }}); return cellHTML(id, title, color); };
  const cal = (get, title, unit, dp) => () => S.cals.filter(c => c.r === 'S' && c.z === sst.size).map(c => ({d:c.date, v:get(c), c})).filter(p => p.v != null && isFinite(p.v))
    .map(p => ({...p, tip:`<b>${esc(fmtDT(p.d))}</b><br>${esc(title)}: <b>${esc(p.v.toFixed(dp))}${unit ? ' ' + esc(unit) : ''}</b><br>${esc(p.c.z)} µm chip ${esc(p.c.chip || '')}`}));
  const sm = k => SM.find(x => x.k === k);
  const one = (k, get) => { const m = sm(k); return add(mid('S', k), m.name, m.unit || '', m.dp, cal(get || m.get, m.name, m.unit || '', m.dp)); };
  let html = '';
  if (kind === 'det') {
    html += one('hp');
    if (S.model === 'MA900') for (const nm of Object.keys(Object.assign({}, ...S.cals.map(c => c.lp || {}))).sort()) {
      const u = (S.cals.find(c => c.lu && c.lu[nm]) || {lu:{}}).lu[nm] || '';
      html += add(mid('S', 'lp', nm), `${nm} nm laser power`, u, 0, cal(c => c.lp && c.lp[nm], `${nm} nm laser power`, u, 0), laserColor(nmLaser(nm)));
    }
    for (let i = 0; i < 12; i++) if (S.cals.some(c => c.fl && c.fl[i] != null)) html += add(mid('S', 'fl', i), `FL${i + 1} bead mean`, '', 0, cal(c => c.fl && c.fl[i], `FL${i + 1} bead mean`, '', 0));
  } else {
    html += one('dr');
    html += add(mid('S', 'drv'), 'Drive during sorts', '', 1, () => S.periods.filter(p => p.z === sst.size && p.md != null).map(p => ({d:p.date, v:p.md, lo:p.mi, hi:p.ma,
      tip:`<b>${esc(fmtDT(p.date))}</b><br>Median drive: <b>${esc(p.md.toFixed(1))}</b><br>Range ${esc(p.mi)}–${esc(p.ma)} · ${esc((p.m / 60).toFixed(1))} h sorting${p.u ? ` · ${esc(p.u)} unstable moments` : ''}`})));
    html += one('ck') + one('bo') + one('sd');
    (S.model === 'SH800' ? ['Left stream', 'Right stream'] : ['Far left', 'Left', 'Right', 'Far right']).forEach((nm, i) => {
      html += add(mid('S', 'df', i), `Deflection ${nm}`, '', 0, cal(c => c.df && c.df[i], `Deflection ${nm}`, '', 0));
    });
    html += one('sh') + one('amb');
  }
  return html;
}
function sRange(S) {
  return rangeWindow(new Date(Math.min(...S.cals.map(c => c.date))), S.end);
}
function timeAxis(svg, X, a, b, y, H) {
  const months = []; const m0 = new Date(a.getFullYear(), a.getMonth() + 1, 1);
  for (let m = m0; m <= b; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) months.push(m);
  const every = Math.ceil(months.length / 12);
  months.forEach((m, i) => {
    if (i % every) return;
    el('line', {x1:X(m), x2:X(m), y1:y, y2:H, stroke:'var(--grid)'}, svg);
    const t = el('text', {x:X(m), y:H + 16, 'text-anchor':'middle', fill:'var(--mute)', 'font-size':12}, svg);
    t.textContent = m.toLocaleDateString(undefined, {month:'short'}) + (m.getMonth() === 0 || i === 0 ? ' ' + String(m.getFullYear()).slice(2) : '');
  });
}
function drawTimeline(S, a, b) {
  const svg = $('stime'); if (!svg) return;
  const rows = [['Calibrations', 'cal'], ...WCAT.map(([k]) => [k, k]), ['Service', 'svc']];
  const W = svg.clientWidth || 800, ml = 150, mr = 16, rh = 30, mt = 8, H = mt + rows.length * rh;
  svg.setAttribute('height', H + 26); svg.innerHTML = '';
  const X = d => ml + (d - a) / Math.max(1, b - a) * (W - ml - mr);
  timeAxis(svg, X, a, b, mt, H);
  const day = d => d.toISOString().slice(0, 10);
  rows.forEach(([name, k], r) => {
    const cy = mt + r * rh + rh / 2;
    el('line', {x1:ml, x2:W - mr, y1:cy, y2:cy, stroke:'var(--grid)'}, svg);
    const t = el('text', {x:ml - 10, y:cy + 4, 'text-anchor':'end', fill:'var(--ink)', 'font-size':13}, svg); t.textContent = name;
    let items = [];
    if (k === 'cal') items = S.sessions.filter(s => s.start >= a && s.start <= b).map(s => ({d:s.start, bad:!s.ok, txt:`${fmtDT(s.start)}: ${s.ok ? 'calibrated' : 'failed at ' + s.failedAt}${s.tries > 1 ? ` (${s.tries} tries)` : ''}`}));
    else if (k === 'svc') items = (serviceByKey[state.sn] || []).filter(e => e.d).map(e => ({d:parseD(svcDate(e)), svc:true, txt:`${fmtD(parseD(e.d))}: ${e.issue}${e.resolution ? ' · ' + e.resolution : ''}`})).filter(x => x.d >= a && x.d <= b);
    else items = S.events.filter(e => e.cat === k && e.date >= a && e.date <= b).map(e => ({d:e.date, warn:true, txt:`${fmtDT(e.date)}: ${e.m} (${e.id})`}));
    const byDay = new Map();
    for (const it of items) { const kk = day(it.d); if (!byDay.has(kk)) byDay.set(kk, []); byDay.get(kk).push(it); }
    for (const [, list] of byDay) {
      const bad = list.some(x => x.bad), n = list.length, x = X(list[0].d);
      const rad = Math.min(9, 3.5 + Math.sqrt(n) * 1.3);
      const fill = k === 'cal' ? (bad ? 'var(--alarm)' : 'var(--good)') : k === 'svc' ? 'var(--ink)' : 'var(--warn)';
      const mk = k === 'svc' ? el('rect', {x:x - 4, y:cy - 9, width:8, height:18, fill}, svg) : el('circle', {cx:x, cy, r:rad, fill, stroke:'var(--panel)', 'stroke-width':1.5}, svg);
      const uniq = [...new Set(list.map(x => x.txt))];
      mk.dataset.tip = `<b>${esc(name)}${n > 1 ? ' · ' + n : ''}</b><br>` + uniq.slice(0, 6).map(esc).join('<br>') + (uniq.length > 6 ? `<br>… ${uniq.length - 6} more` : '');
    }
  });
  const routine = Object.entries(S.routine || {}).filter(([m]) => m >= day(a).slice(0, 7)).reduce((x, [, n]) => x + n, 0);
  $('stimeleg').innerHTML = `<span><i style="background:var(--good);border-radius:50%;width:10px"></i>Calibrated</span><span><i style="background:var(--alarm);border-radius:50%;width:10px"></i>Calibration failed</span><span><i style="background:var(--warn);border-radius:50%;width:10px"></i>Instrument error/warning (size = count per day)</span><span><i style="background:var(--ink);width:6px"></i>Service record</span><span>${routine} routine door/tank messages excluded</span>`;
}

// ------------------------------------------------------------------ service log (from the spreadsheet)
// Cleaning / decontamination entries with no repair, part or alignment work don't change instrument performance
// baselines (InstrumentQC/UMGCC also leaves cleaning entries off its service lines).
function isCleaningOnly(e) {
  const t = (e.issue || '') + ' ' + (e.resolution || '') + ' ' + (e.notes || '');
  return /clean|decontam|bleach|rinse|flush|sanitiz/i.test(t) && !/replac|align|repair|install|swap|\bnew\b|laser|\bPM\b|prevent|calibrat|upgrade|filter/i.test(t);
}
function markersFor(sn) {
  const sheet = (serviceByKey[sn] || []).filter(e => e.d).map(e => ({date:parseD(svcDate(e)), note:e.issue + (e.resolution ? ' · ' + e.resolution : ''),
    extra:(e.visit && e.visit !== e.d && svcDate(e) === e.visit ? 'Reported ' + fmtD(parseD(e.d)) + ' · ' : '') + (e.engineer ? 'Engineer: ' + e.engineer : ''), user:true, clean:isCleaningOnly(e)}));
  return inferredFor(sn).map(m => ({date:parseD(m.d), note:m.note, user:false})).concat(sheet);
}
// Guesses from the QC data, minus any the spreadsheet already explains (an entry within 14 days).
function inferredFor(sn) {
  const real = (serviceByKey[sn] || []).filter(e => e.d).map(e => parseD(svcDate(e)).getTime());
  return (INFERRED[(instOf(sn) || {}).serial] || []).filter(m => !real.some(t => Math.abs(t - parseD(m.d).getTime()) <= 14 * DAY));
}
function svcLine(e) {
  const when = e.d ? fmtD(parseD(e.d)) : (e.dRaw || 'No date');
  const bits = [e.visit && e.visit !== e.d ? 'on site ' + fmtD(parseD(e.visit)) : e.visitRaw && !/^(y|yes|n|no|n\/a|na)$/i.test(e.visitRaw) && !e.visit ? 'on site ' + e.visitRaw : '',
    e.engineer && !/^(n\/a|na|no)$/i.test(e.engineer) ? e.engineer : '', e.ref && !/^(n\/a|na)$/i.test(e.ref) ? 'ref ' + e.ref : ''].filter(Boolean);
  const open = !/^y/i.test(e.resolved) && !e.resolution;
  return `<li><span><b>${esc(when)}</b> · ${esc(e.issue || e.notes)}${e.resolution ? `<br><span class="lbl">${esc(e.resolution)}</span>` : ''}${bits.length ? `<br><span class="note">${esc(bits.join(' · '))}</span>` : ''}</span>${open ? '<span class="st st-ask">Open?</span>' : ''}</li>`;
}
let svcOpen = false;
function renderSvc() {
  const inst = instOf(state.sn), list = serviceByKey[state.sn] || [];
  const inf = inferredFor(state.sn);
  $('svctitle').textContent = 'Service record' + (inst ? ': ' + inst.nick : '');
  $('svcsub').textContent = list.length
    ? `${list.length} entries from the service spreadsheet${svcImportedAt ? ', updated ' + fmtD(new Date(svcImportedAt)) : ''}. Shown as solid markers on trend plots.`
    : 'No service entries yet. Download the service spreadsheet as .xlsx and drop it on this page to bring them in.';
  // Newest 5 by default; the rest behind "Show all" (stays open while you move between instruments).
  const rows = [...list].reverse().map(svcLine), SHOW = 5;
  const infRows = inf.map(m => `<li><span class="lbl">${esc(fmtD(parseD(m.d)))} · ${esc(m.note)} (a change seen in the QC data with no service entry near it)</span></li>`).join('');
  $('svclist').innerHTML = `<ul class="svclist">${rows.slice(0, SHOW).join('')}${infRows}</ul>`
    + (rows.length > SHOW ? `<details class="svcmore"${svcOpen ? ' open' : ''}><summary>Show all ${rows.length} entries (${rows.length - SHOW} older)</summary><ul class="svclist" style="margin-top:0">${rows.slice(SHOW).join('')}</ul></details>` : '');
  const det = $('svclist').querySelector('details');
  if (det) det.addEventListener('toggle', () => { svcOpen = det.open; det.querySelector('summary').textContent = det.open ? `Show fewer (newest ${SHOW})` : `Show all ${rows.length} entries (${rows.length - SHOW} older)`; });
  if (det && det.open) det.querySelector('summary').textContent = `Show fewer (newest ${SHOW})`;
}

// ------------------------------------------------------------------ tooltip
const tip = $('tip');
function showTip(e, html) {
  tip.innerHTML = html; tip.style.display = 'block';
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + w > innerWidth - 8) x = e.clientX - w - 14;
  if (y + h > innerHeight - 8) y = e.clientY - h - 14;
  tip.style.left = Math.max(8, x) + 'px'; tip.style.top = Math.max(8, y) + 'px';
}
function hideTip() { tip.style.display = 'none'; }
document.addEventListener('pointerover', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) showTip(e, t.dataset.tip); });
document.addEventListener('pointermove', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) showTip(e, t.dataset.tip); });
document.addEventListener('pointerout', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) hideTip(); });

// ------------------------------------------------------------------ events
document.addEventListener('click', e => {
  const chip = e.target.closest('.chip[data-model]');
  if (chip) {
    state.model = chip.dataset.model;
    const list = INSTRUMENTS.filter(i => i.model === state.model);
    if (!list.some(i => i.sn === state.sn)) state.sn = (list.find(instStatus) || list[0]).sn;
    render(); return;
  }
  const kb = e.target.closest('[data-kind]');
  if (kb) {   // switch Analyzers/Sorters: go to the first instrument of that type with data (or the first one)
    const list = INSTRUMENTS.filter(i => (isSorter(i.model) ? 'sorter' : 'analyzer') === kb.dataset.kind);
    if (state.page !== 'inst') { state.kind = kb.dataset.kind; renderChips(); return; }   // not on an instrument page: just switch the list
    if (list.length && !list.some(i => i.sn === state.sn)) { state.sn = (list.find(instStatus) || list[0]).sn; render(); }
    return;
  }
  const pg = e.target.closest('[data-page]');
  if (pg) { goPage(pg.dataset.page); return; }
  const pill = e.target.closest('.pill, .sitem[data-sn]');
  if (pill) { openInstrument(pill.dataset.sn); return; }
  const row = e.target.closest('tr[data-open]');
  if (row) { openInstrument(row.dataset.open); return; }
  if (e.target.closest('#hometitle')) { goHome(); return; }
  const link = e.target.closest('[data-link]');
  if (link) { const sel = link.closest('.ask').querySelector('select'); link.disabled = true; linkSerial(link.dataset.link, sel.value); return; }
  const sz = e.target.closest('#ssize button, #hsize button');
  if (sz) { sst.size = sz.dataset.z; document.querySelectorAll('#ssize button, #hsize button').forEach(b => b.setAttribute('aria-pressed', b.dataset.z === sst.size)); drawMinis(); return; }
  const lb = e.target.closest('#lasersel button');
  if (lb) { state.laser = lb.dataset.laser; setCytoGrid(runsBySn[state.sn] || []); return; }
  const sr = e.target.closest('#srange button, #srange2 button');
  if (sr) { setRange(sr.dataset.r); return; }
  const lr = e.target.closest('#lrange button');
  if (lr) { setRange(lr.dataset.r); return; }
  const sg = e.target.closest('[data-sgo]');
  if (sg) { const a = (view.salerts || [])[+sg.dataset.sgo]; if (a && a.sgo) { if (a.sgo.size) sst.size = a.sgo.size; renderSorter(instOf(state.sn)); showTab(['hp', 'fl', 'lp'].includes(a.sgo.metric) ? 'Detectors' : 'Sorting'); flashCell(mid('S', a.sgo.metric)); } return; }
  const r = e.target.closest('#range button');
  if (r) { setRange(r.dataset.r); return; }
  const go = e.target.closest('[data-go]');
  if (go) { const a = view.alerts[+go.dataset.go]; if (a && a.go) { const L = a.go.metric === 'delay' || a.go.metric === 'power'; state.laser = L ? a.go.ch : laserOf(a.go.ch); showTab('Detectors'); setCytoGrid(runsBySn[state.sn] || []); flashCell(mid(L ? 'L' : 'C', a.go.ch, a.go.metric)); } return; }
});
document.addEventListener('change', e => {
  if (e.target.matches('.rfrom, .rto')) {
    state[e.target.matches('.rfrom') ? 'from' : 'to'] = e.target.value;
    if (state.from && state.to && state.from > state.to) {   // keep the date just edited; move the other end to match
      if (e.target.matches('.rfrom')) state.to = state.from; else state.from = state.to;
    }
    render(); return;
  }
  if (e.target.id === 'files') { handleFiles(e.target.files); e.target.value = ''; }
});
// Files can be dropped anywhere on the page.
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); document.body.classList.remove('dragging');
  if (state.page !== 'add') { state.page = 'add'; render(); }   // dropped files: show the Add QC data page with the results
  handleFiles(e.dataTransfer.files); $('addsec').scrollIntoView({block:'nearest', behavior:'smooth'});
});
const ro = new ResizeObserver(() => drawMinis());
ro.observe(document.querySelector('main'));

// ------------------------------------------------------------------ service record spreadsheet
// The BTS service-record Google Sheet stays the place records are kept. Staff download it
// (File > Download > .xlsx) and drop it here. We read the "Instrument Information" tab (serial
// numbers) and the tabs of our own instruments. Tabs that look like logins/passwords are never
// opened, and the spreadsheet file itself is never saved.
// service/<id>  one service entry {instKey, nick, d, visit, issue, status, engineer, notes, ref, resolved, resolution, addedBy, hash}
const serviceByKey = {};     // instrument key -> entries, oldest first
let svcImportedAt = '';
const SENSITIVE_TAB = /pass(word)?|login|credential|secret|account/i;
const normName = s => String(s ?? '').toLowerCase().replace(/[\[(].*?[\])]/g, '').replace(/[^a-z0-9]/g, '');
const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h.toString(36); };
const pad2 = n => String(n).padStart(2, '0');

async function unzip(bytes, want) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not an .xlsx file');
  const n = dv.getUint16(eocd + 10, true), td = new TextDecoder(), out = {};
  let p = dv.getUint32(eocd + 16, true);
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged .xlsx file');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = td.decode(bytes.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + xl + cl;
    if (!want(name)) continue;
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const data = bytes.subarray(start, start + csize);
    out[name] = td.decode(method === 0 ? data
      : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
  }
  return out;
}
const xmlText = s => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) =>
  ({lt:'<', gt:'>', amp:'&', quot:'"', apos:"'"})[e.toLowerCase()] ?? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)));
const attr = (s, a) => { const m = s.match(new RegExp('(?:^|\\s)' + a + '="([^"]*)"')); return m ? xmlText(m[1]) : null; };
const tTexts = s => [...s.replace(/<(\w+:)?rPh\b[\s\S]*?<\/(\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => xmlText(m[1])).join('');
function sheetRows(xml, shared) {
  const rows = [];
  for (const rm of xml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const body = cm[2] || '', ref = attr(cm[1], 'r') || '', t = attr(cm[1], 't');
      const v = body.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/);
      let val = null;
      if (t === 's' && v) val = shared[+v[1]];
      else if (t === 'inlineStr') val = tTexts(body);
      else if (v) val = t === 'str' || t === 'e' ? xmlText(v[1]) : t === 'b' ? v[1] === '1' : (isNaN(+v[1]) ? xmlText(v[1]) : +v[1]);
      if (val === null || val === '') continue;
      let col = 0; for (const ch of ref.replace(/\d+/g, '')) col = col * 26 + ch.charCodeAt(0) - 64;
      row[(col || row.length + 1) - 1] = typeof val === 'string' ? val.trim() : val;
    }
    rows.push(row);
  }
  return rows;
}
async function readWorkbook(bytes) {
  const meta = await unzip(bytes, n => n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || n === 'xl/sharedStrings.xml');
  if (!meta['xl/workbook.xml']) throw new Error('not an Excel workbook');
  const shared = [...(meta['xl/sharedStrings.xml'] || '').matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m => tTexts(m[1]));
  const rels = {};
  for (const m of (meta['xl/_rels/workbook.xml.rels'] || '').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    const tg = attr(m[0], 'Target') || ''; rels[attr(m[0], 'Id')] = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg;
  }
  const tabs = [...meta['xl/workbook.xml'].matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)].map(m => ({name:attr(m[0], 'name'), path:rels[attr(m[0], 'r:id')]}));
  const open = tabs.filter(t => t.path && !SENSITIVE_TAB.test(t.name));
  const files = await unzip(bytes, n => open.some(t => t.path === n));
  return {tabs, skipped:tabs.length - open.length, sheets:open.map(t => ({name:t.name, rows:sheetRows(files[t.path] || '', shared)}))};
}

// Excel stores dates as day numbers; people also type "12/9/19-12/13/19" or "11.16.26".
function sheetDate(v) {
  let y, m, d;
  if (typeof v === 'number' && v > 30000 && v < 80000) {
    const x = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * DAY); y = x.getUTCFullYear(); m = x.getUTCMonth() + 1; d = x.getUTCDate();
  } else if (typeof v === 'string') {
    const k = v.match(/(\d{4})-(\d{1,2})-(\d{1,2})/) || null;
    const s = k ? null : v.match(/(\d{1,2})[\/.](\d{1,2})[\/.](\d{4}|\d{2})(?!\d)/);
    if (k) [y, m, d] = [+k[1], +k[2], +k[3]];
    else if (s) { [m, d, y] = [+s[1], +s[2], +s[3]]; if (y < 100) y += 2000; }
  }
  if (!y || m < 1 || m > 12 || d < 1 || d > 31 || y < 2010 || y > new Date().getFullYear() + 1) return '';
  return `${y}-${pad2(m)}-${pad2(d)}`;
}
const cellText = v => v === null || v === undefined ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toFixed(4))) : String(v);
const serialText = v => typeof v === 'number' ? String(Math.round(v)) : cellText(v).trim();

function matchInstrument(tab) {
  // 1) an info block at the top of the tab ("Nickname | Serial Number | Broad Inventory Number ...")
  const hi = tab.rows.slice(0, 4).findIndex(r => r && /^nickname$/i.test(cellText(r[0])));
  if (hi >= 0) {
    const h = tab.rows[hi].map(cellText), v = tab.rows[hi + 1] || [];
    const sn = serialText(v[h.findIndex(x => /^serial/i.test(x))]), inv = serialText(v[h.findIndex(x => /inventory/i.test(x))]);
    const bySn = sn && SERIALS[sn], byInv = inv && INSTRUMENTS.find(i => i.tag === inv);
    if (bySn) return {key:bySn, sn};
    if (byInv) return {key:byInv.sn, sn};
    const byNick = INSTRUMENTS.find(i => normName(i.nick) && normName(i.nick) === normName(v[0]));
    if (byNick) return {key:byNick.sn, sn};
  }
  // 2) the tab name is the nickname ("Mrs Norris" = "Mrs. Norris", "Baron" = "Baron")
  const t = normName(tab.name);
  if (t.length < 3) return null;
  const exact = INSTRUMENTS.filter(i => normName(i.nick) === t);
  const pre = exact.length ? exact : INSTRUMENTS.filter(i => normName(i.nick).startsWith(t));
  return pre.length === 1 ? {key:pre[0].sn, sn:''} : null;
}
function entriesFrom(tab, key) {
  const hi = tab.rows.findIndex(r => r && /^date$/i.test(cellText(r[0])));
  if (hi < 0) return [];
  const h = tab.rows[hi].map(x => normName(x));
  const col = re => h.findIndex(x => re.test(x));
  const C = {issue:col(/^issue/), visit:col(/^onsite/), status:col(/^currentstatus|^status/), engineer:col(/^serviceengineer|^engineer/),
    notes:col(/^notes/), ref:col(/^reference/), resolved:col(/^resolved/), resolution:col(/^resolution/), addedBy:col(/^addedby/)};
  const inst = instOf(key), out = [], used = {};
  for (const r of tab.rows.slice(hi + 1)) {
    if (!r) continue;
    const g = k => C[k] >= 0 ? cellText(r[C[k]]).trim() : '';
    const e = {instKey:key, nick:inst.nick, d:sheetDate(r[0]), dRaw:cellText(r[0]), visit:sheetDate(C.visit >= 0 ? r[C.visit] : null), visitRaw:g('visit'),
      issue:g('issue'), status:g('status'), engineer:g('engineer'), notes:g('notes'), ref:g('ref'), resolved:g('resolved'), resolution:g('resolution'), addedBy:g('addedBy')};
    if (!e.issue && !e.notes && !e.resolution) continue;
    if (e.visit === e.dRaw) e.visit = '';
    let id = (key + '_' + (e.d || 'nodate') + '_' + fnv(normName(e.issue))).replace(/[^A-Za-z0-9_\-.~:@+]/g, '-');
    used[id] = (used[id] || 0) + 1; if (used[id] > 1) id += '_' + used[id];
    e.id = id;
    e.hash = fnv(JSON.stringify([e.d, e.dRaw, e.visitRaw, e.issue, e.status, e.engineer, e.notes, e.ref, e.resolved, e.resolution, e.addedBy]));
    out.push(e);
  }
  return out;
}
function setService(list) {
  for (const k in serviceByKey) delete serviceByKey[k];
  for (const e of list) (serviceByKey[e.instKey] ||= []).push(e);
  for (const k in serviceByKey) serviceByKey[k].sort((a, b) => (a.d || '9') < (b.d || '9') ? -1 : 1);
}

async function importServiceSheet(bytes, res) {
  const book = await readWorkbook(bytes);
  // serial numbers from the "Instrument Information" tab
  let serialsFilled = 0;
  const info = book.sheets.find(s => /instrument\s*information/i.test(s.name));
  if (info) {
    const h = (info.rows[0] || []).map(cellText);
    const ci = re => h.findIndex(x => re.test(x));
    const cN = ci(/^nickname/i), cS = ci(/^serial/i), cI = ci(/inventory/i);
    for (const r of info.rows.slice(1)) {
      if (!r || cS < 0) continue;
      const sn = serialText(r[cS]), inv = serialText(r[cI]);
      if (!sn) continue;
      const inst = INSTRUMENTS.find(i => inv && i.tag === inv) || INSTRUMENTS.find(i => normName(i.nick) && normName(i.nick) === normName(r[cN]));
      if (!inst) continue;
      if (!inst.serial) { inst.serial = sn; serialsFilled++; }
      if (!SERIALS[sn]) {
        SERIALS[sn] = inst.sn;
        if (db) try { await db.collection('serials').doc(sn.replace(/[^A-Za-z0-9_\-.~:@+]/g, '-')).set({sn, key:inst.sn, nick:inst.nick, model:inst.model, source:'service sheet', linkedAt:new Date().toISOString()}); } catch {}
      }
    }
  }
  // service entries from each of our instruments' tabs
  const fresh = {}, matched = new Set();
  let otherTabs = 0;
  for (const tab of book.sheets) {
    if (tab === info) continue;
    const m = matchInstrument(tab);
    if (!m) { otherTabs++; continue; }
    matched.add(m.key);
    for (const e of entriesFrom(tab, m.key)) fresh[e.id] = e;
  }
  const old = {};
  for (const k of matched) for (const e of serviceByKey[k] || []) old[e.id] = e;
  const added = [], changed = [], removed = [];
  for (const id in fresh) (!old[id] ? added : old[id].hash !== fresh[id].hash ? changed : []).push(fresh[id]);
  for (const id in old) if (!fresh[id]) removed.push(old[id]);
  const keep = Object.values(serviceByKey).flat().filter(e => !matched.has(e.instKey));
  setService(keep.concat(Object.values(fresh)));
  svcImportedAt = new Date().toISOString();
  const missing = INSTRUMENTS.filter(i => !matched.has(i.sn)).map(i => i.nick);
  let saved = '';
  if (db && dbState !== 'off') {
    try {
      const now = svcImportedAt, jobs = [...added, ...changed].map(e => () => db.collection('service').doc(e.id).set({...e, importedAt:now}))
        .concat(removed.map(e => () => db.collection('service').doc(e.id).delete()));
      for (let i = 0; i < jobs.length; i += 10) await Promise.all(jobs.slice(i, i + 10).map(f => f()));
      await db.collection('service').doc('_import').set({at:now, entries:Object.keys(fresh).length, instruments:matched.size});
      saved = ' Saved.';
    } catch (e) { saved = ' Shown for now, but saving failed' + (e && e.message ? ': ' + e.message : '.'); res.st = 'err'; }
  } else saved = ' Shown until reload (saving unavailable).';
  const n = Object.keys(fresh).length;
  res.st = res.st === 'err' ? 'err' : 'svc';
  res.text = `Service records for ${matched.size} of our instruments: ${added.length} new, ${changed.length} updated, ${n - added.length - changed.length} unchanged`
    + (removed.length ? `, ${removed.length} removed (no longer in the sheet)` : '') + '.'
    + (serialsFilled ? ` Filled in ${serialsFilled} serial number${serialsFilled > 1 ? 's' : ''}.` : '')
    + ` ${otherTabs} tabs for other equipment ignored` + (book.skipped ? `; ${book.skipped} login/password tab${book.skipped > 1 ? 's' : ''} not opened` : '') + '.'
    + (missing.length ? ` No tab found for: ${missing.join(', ')}.` : '') + saved + ' The spreadsheet file itself is not stored.';
}
function watchService() {
  db.collection('service').onSnapshot(snap => {
    const list = [];
    for (const d of snap.docs) { const v = d.data(); if (d.id === '_import') svcImportedAt = v.at || ''; else if (v && v.instKey && instOf(v.instKey)) list.push({...v}); }
    if (!snap.metadata.fromCache || list.length) { setService(list); if (state.sn) { renderSvc(); render(); } }
  }, () => {});
}
const svcDate = e => e.visit && e.visit >= e.d && (parseD(e.visit) - parseD(e.d)) < 120 * DAY ? e.visit : e.d;

// ------------------------------------------------------------------ file reading (NRBF + CSV)
// ------------------------------------------------------------------ saved data (artifact database)
// runs/<runKey>  one parsed QC run (+ instKey, rawId, addedAt)
// raw/<sha256>   the dropped file itself, base64 (so nothing is lost if a parser changes)
// serials/<sn>   serial number -> instrument key, for serials not yet in the registry
let db = null, dbState = 'connecting', dbMsg = '', savedCount = 0, savedRuns = [];
const pending = {};          // serial -> files waiting for the user to say which instrument it is
const NO_SN = '(no serial)'; // pending key for files that carry no serial at all
let results = [];            // what happened to each file in the latest drop
const STATUS = {svc:'Service records', added:'New', dup:'Duplicate', ask:'Which instrument?', skip:'Skipped', wait:'Reading', err:'Not saved'};

function setDbNote() {
  const t = {connecting:'Connecting to saved data…',
    ok:`Saved data: ${savedCount} run${savedCount === 1 ? '' : 's'} added by file drop, raw files kept.`,
    slow:'Storage unavailable. Added files may not be saved.',
    off:'Storage unavailable in this view. Added files are kept until page reload only.',
    error:'Saved data couldn’t be loaded' + (dbMsg ? ': ' + dbMsg : '.')}[dbState];
  $('dbnote').textContent = t;
}
async function connectDb() {
  try { db = window.claude && window.claude.use ? await window.claude.use('db') : null; } catch { db = null; }
  if (!db) { dbState = 'off'; setDbNote(); return; }
  const timer = setTimeout(() => { if (dbState === 'connecting') { dbState = 'slow'; setDbNote(); } }, 10000);
  db.collection('serials').onSnapshot(snap => {
    let changed = false;
    for (const d of snap.docs) {
      const v = d.data();
      if (v && v.sn && v.key && instOf(v.key) && SERIALS[v.sn] !== v.key) { SERIALS[v.sn] = v.key; changed = true; }
    }
    if (changed && addRuns(savedRuns)) render();
  }, () => {});
  watchService();
  watchNotes();
  db.collection('runs').onSnapshot(snap => {
    if (!snap.metadata.fromCache) { clearTimeout(timer); dbState = 'ok'; }
    savedRuns = snap.docs.map(d => ({...d.data()}));
    savedCount = savedRuns.length;
    if (addRuns(savedRuns)) render();
    setDbNote();
  }, e => { clearTimeout(timer); dbState = 'error'; dbMsg = e.message; setDbNote(); });
}

async function sha256(bytes) {
  try {
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {   // fallback if Web Crypto isn't available
    let h1 = 0x811c9dc5, h2 = 0;
    for (const b of bytes) { h1 = Math.imul(h1 ^ b, 16777619) >>> 0; h2 = (h2 * 31 + b) >>> 0; }
    return 'f' + h1.toString(16) + h2.toString(16) + bytes.length.toString(16);
  }
}
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function handleFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  results = files.map(f => ({name:f.name, st:'wait', text:''}));
  renderResults();
  const batch = new Set();
  let lastKey = null;
  for (let n = 0; n < files.length; n++) {
    const f = files[n], res = results[n];
    let run, bytes, kind;
    try {
      bytes = new Uint8Array(await f.arrayBuffer());
      if (/\.qcr$/i.test(f.name)) { run = parseQcr(bytes.slice().buffer, f.name); kind = 'qcr'; }
      else if (/\.csv$/i.test(f.name)) { run = parseCsv(new TextDecoder('utf-8').decode(bytes), f.name); kind = 'csv'; }
      else if (/\.xlsx$/i.test(f.name)) { await importServiceSheet(bytes, res); renderResults(); render(); continue; }
      else { Object.assign(res, {st:'skip', text:'Not a QC file (.qcr or .csv) or the service spreadsheet (.xlsx).'}); continue; }
    } catch (err) { Object.assign(res, {st:'skip', text:'Couldn’t read it: ' + err.message}); continue; }
    const when = fmtDT(parseT(run.t));
    if (!run.sn) {   // older CytExpert files don't say which instrument they came from: ask, but don't remember
      (pending[NO_SN] ||= []).push({run, bytes, kind, name:f.name, res});
      Object.assign(res, {st:'ask', text:`${when}, ${run.lot}: no serial number in file (older CytExpert version).`});
      continue;
    }
    const k = runKey(run), key = SERIALS[run.sn], inst = instOf(key);
    if (seen.has(k) || batch.has(k)) {
      Object.assign(res, {st:'dup', text:`${inst ? inst.nick : run.inst + ' ' + run.sn}, ${when}, ${run.lot}: duplicate, not added.`});
      continue;
    }
    batch.add(k);
    if (!key) {
      (pending[run.sn] ||= []).push({run, bytes, kind, name:f.name, res});
      Object.assign(res, {st:'ask', text:`${run.inst} serial ${run.sn}, ${when}: this serial isn’t linked to one of our instruments yet.`});
      continue;
    }
    await saveRun(run, key, bytes, kind, f.name, res);
    lastKey = key;
    renderResults();
  }
  if (lastKey) state.sn = lastKey;
  renderResults(); render();
}

async function saveRun(run, key, bytes, kind, name, res) {
  const inst = instOf(key);
  run.instKey = key;
  addRuns([run]);
  const what = `${inst.nick}, ${fmtDT(parseT(run.t))}, ${run.lot}, QC ${run.ok ? 'passed' : 'failed'}.`;
  if (!db || dbState === 'off') { Object.assign(res, {st:'added', text:what + ' Shown until reload (saving unavailable).'}); return; }
  try {
    const hash = await sha256(bytes), now = new Date().toISOString();
    await db.collection('raw').doc(hash).set({name, kind, size:bytes.length, sha256:hash, encoding:'base64', data:b64(bytes),
      sn:run.sn, instKey:key, runKey:runKey(run), addedAt:now});
    const {date, ...plain} = run;
    await db.collection('runs').doc(runKey(run)).set({...plain, rawId:hash, addedAt:now});
    Object.assign(res, {st:'added', text:what + ' Raw file saved.'});
  } catch (e) {
    Object.assign(res, {st:'err', text:what + ' Shown for now, but saving failed' + (e && e.message ? ': ' + e.message : '.')});
  }
}

async function linkSerial(sn, key) {
  const inst = instOf(key);
  if (!inst) return;
  if (sn === NO_SN) {        // this batch only: stamp the chosen instrument on each run, then check for duplicates
    const list = pending[NO_SN] || []; delete pending[NO_SN];
    for (const p of list) {
      p.run.sn = inst.serial || inst.sn; p.run.inst = p.run.inst || inst.model; p.run.ns = 1;
      if (seen.has(runKey(p.run))) { Object.assign(p.res, {st:'dup', text:`${inst.nick}, ${fmtDT(parseT(p.run.t))}, ${p.run.lot}: duplicate, not added.`}); continue; }
      await saveRun(p.run, key, p.bytes, p.kind, p.name, p.res); renderResults();
    }
    state.sn = key; renderResults(); render(); return;
  }
  SERIALS[sn] = key;
  if (db) {
    try { await db.collection('serials').doc(sn.replace(/[^A-Za-z0-9_\-.~:@+]/g, '-')).set({sn, key, nick:inst.nick, model:inst.model, linkedAt:new Date().toISOString()}); } catch {}
  }
  const list = pending[sn] || [];
  delete pending[sn];
  for (const p of list) { await saveRun(p.run, key, p.bytes, p.kind, p.name, p.res); renderResults(); }
  state.sn = key;
  renderResults(); render();
}

function renderResults() {
  const c = {svc:0, added:0, dup:0, ask:0, skip:0, err:0, wait:0};
  results.forEach(r => c[r.st]++);
  const parts = [c.svc && 'service spreadsheet read', c.added && `${c.added} new run${c.added > 1 ? 's' : ''} added`, c.dup && `${c.dup} duplicate${c.dup > 1 ? 's' : ''} skipped`,
    c.ask && `${c.ask} pending instrument selection`, c.skip && `${c.skip} not QC file${c.skip > 1 ? 's' : ''}`, c.err && `${c.err} not saved`, c.wait && 'reading…'].filter(Boolean);
  const asks = Object.entries(pending).map(([sn, list]) => {
    const model = list[0].run.inst || 'CytoFLEX';
    const opts = sn === NO_SN ? INSTRUMENTS.filter(i => i.parser === 'cytoflex') : INSTRUMENTS.filter(i => i.model === model);
    const choices = (opts.length ? opts : INSTRUMENTS).map(i => `<option value="${esc(i.sn)}">${esc(i.nick)} · ${esc(i.model)}${i.room ? ' · Rm ' + esc(i.room) : ''}</option>`).join('');
    const q = sn === NO_SN ? `Select instrument for ${list.length} file${list.length > 1 ? 's' : ''} without serial number.</b> Applies to this drop only.`
      : `Unknown serial ${esc(sn)} (${esc(model)}): select instrument.</b> ${list.length} run${list.length > 1 ? 's' : ''} pending.`;
    return `<div class="ask"><p><b>${q}</p>
      <div class="controls"><select aria-label="Instrument for serial ${esc(sn)}">${choices}</select><button class="btn" data-link="${esc(sn)}">Link and add</button></div>
      <p class="note">${sn === NO_SN ? 'Duplicates are checked after selection.' : 'Serial will be linked for future drops. Add it to registry/instruments.csv.'}</p></div>`;
  }).join('');
  $('addlog').innerHTML = (parts.length ? `<p class="sum">${esc(parts.join(' · '))}</p>` : '') + asks
    + `<ul class="res">${results.map(r => `<li><span class="st st-${r.st}">${STATUS[r.st]}</span><span><b>${esc(r.name)}</b><br>${esc(r.text)}</span></li>`).join('')}</ul>`;
}

function nrbfStreams(buf) {
  let u8 = new Uint8Array(buf);
  // cut the CytExpert integrity trailer ("CytExpertIntegrityCheck" in UTF-32LE)
  const mk = [...'CytExpertIntegrityCheck'].flatMap(c => [c.charCodeAt(0), 0, 0, 0]);
  outer: for (let i = 0; i + mk.length <= u8.length; i++) {
    for (let j = 0; j < mk.length; j++) if (u8[i + j] !== mk[j]) continue outer;
    u8 = u8.subarray(0, i); break;
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), td = new TextDecoder('utf-8');
  let p = 0, objects = {}, classes = {};
  const END = {}, u1 = () => u8[p++], i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
  const str = () => { let n = 0, sh = 0, b; do { b = u1(); n |= (b & 127) << sh; sh += 7; } while (b & 128); const s = td.decode(u8.subarray(p, p + n)); p += n; return s; };
  const i64 = () => { const lo = dv.getUint32(p, true), hi = dv.getInt32(p + 4, true); p += 8; return hi * 4294967296 + lo; };
  const prim = t => {
    switch (t) {
      case 1: return u1() !== 0; case 2: return u1(); case 10: return dv.getInt8(p++);
      case 3: { const f = u8[p], n = f < 0x80 ? 1 : f < 0xE0 ? 2 : f < 0xF0 ? 3 : 4; const s = td.decode(u8.subarray(p, p + n)); p += n; return s; }
      case 5: case 18: return str();
      case 6: { const v = dv.getFloat64(p, true); p += 8; return v; }
      case 7: { const v = dv.getInt16(p, true); p += 2; return v; }
      case 14: { const v = dv.getUint16(p, true); p += 2; return v; }
      case 8: return i32();
      case 15: { const v = dv.getUint32(p, true); p += 4; return v; }
      case 9: case 12: case 13: case 16: return i64();
      case 11: { const v = dv.getFloat32(p, true); p += 4; return v; }
      case 17: return null;
    }
    throw new Error('unknown primitive ' + t);
  };
  const typeInfo = n => { const bt = []; for (let i = 0; i < n; i++) bt.push(u1()); return bt.map(b => [b, b === 0 || b === 7 ? u1() : b === 3 ? str() : b === 4 ? (str(), i32()) : null]); };
  const classInfo = () => { const id = i32(), name = str(), n = i32(), m = []; for (let i = 0; i < n; i++) m.push(str()); return [id, name, m]; };
  const values = (id, name, members, types) => { const o = {__class__: name}; objects[id] = o; members.forEach((m, i) => { o[m] = types[i][0] === 0 ? prim(types[i][1]) : rec(); }); return o; };
  const elems = n => { const out = []; while (out.length < n) { const v = rec(); if (v && v.__nulls) for (let k = 0; k < v.__nulls; k++) out.push(null); else out.push(v); } return out; };
  function rec() {
    const rt = u1();
    switch (rt) {
      case 0: p += 16; return rec();
      case 12: i32(); str(); return rec();
      case 11: return END;
      case 10: return null;
      case 13: return {__nulls: u1()};
      case 14: return {__nulls: i32()};
      case 9: return {__ref: i32()};
      case 8: return prim(u1());
      case 6: { const id = i32(), s = str(); objects[id] = s; return s; }
      case 4: case 5: { const [id, name, m] = classInfo(); const t = typeInfo(m.length); if (rt === 5) i32(); classes[id] = [name, m, t]; return values(id, name, m, t); }
      case 2: case 3: { const [id, name, m] = classInfo(); if (rt === 3) i32(); const t = m.map(() => [2, null]); classes[id] = [name, m, t]; return values(id, name, m, t); }
      case 1: { const id = i32(), meta = i32(); const [name, m, t] = classes[meta]; return values(id, name, m, t); }
      case 15: { const id = i32(), n = i32(), t = u1(), a = []; for (let i = 0; i < n; i++) a.push(prim(t)); objects[id] = a; return a; }
      case 16: case 17: { const id = i32(), n = i32(), a = elems(n); objects[id] = a; return a; }
      case 7: {
        const id = i32(), at = u1(), rank = i32(); let total = 1; const lens = []; for (let i = 0; i < rank; i++) lens.push(i32());
        if (at === 3 || at === 4 || at === 5) for (let i = 0; i < rank; i++) i32();
        const [[bt, ex]] = typeInfo(1); lens.forEach(n => total *= n);
        const a = []; if (bt === 0) for (let i = 0; i < total; i++) a.push(prim(ex)); else a.push(...elems(total));
        objects[id] = a; return a;
      }
    }
    throw new Error('unsupported record ' + rt + ' at byte ' + (p - 1));
  }
  const resolve = (v, seen = new Set()) => {
    if (v && v.__ref !== undefined) return seen.has(v.__ref) ? null : resolve(objects[v.__ref], new Set([...seen, v.__ref]));
    if (Array.isArray(v)) return v.map(x => resolve(x, seen));
    if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = resolve(v[k], seen); return o; }
    return v;
  };
  const simplify = v => {
    if (Array.isArray(v)) return v.map(simplify);
    if (v && typeof v === 'object') {
      const ks = Object.keys(v).filter(k => k !== '__class__');
      if (ks.length === 1 && (ks[0] === 'value__' || ks[0] === 'm_value')) return simplify(v[ks[0]]);
      if (ks.includes('_items') && ks.includes('_size')) return (v._items || []).slice(0, v._size).map(simplify);
      const o = {}; for (const k in v) o[k] = simplify(v[k]); return o;
    }
    return v;
  };
  const out = [];
  while (p < u8.length) {
    objects = {}; classes = {}; let root, first = true;
    for (;;) { const v = rec(); if (v === END) break; if (first) { root = v; first = false; } }
    out.push(simplify(resolve(root)));
  }
  return out;
}
const rnd = (v, n) => v == null || Number.isNaN(v) ? null : +v.toFixed(n);
function parseQcr(buf, name) {
  const s = nrbfStreams(buf);
  if (s[0] !== 11) throw new Error('unknown .qcr version ' + s[0]);
  const info = s[4], R = x => x === 2 ? 1 : 0;
  const L = {}; for (const l of s[5]) L[l.m_LaserName] = [rnd(l.m_Delay, 2), rnd(l.m_Power, 1), Number.isNaN(l.m_Delay) ? 0 : R(l.m_Result)];
  const C = {}; for (const c of s[6]) { const sc = c.m_Parameter === 'FSC' || c.m_Parameter === 'SSC';
    C[c.m_Parameter] = [rnd(c.m_Gain, 1), rnd(c.m_Median, 0), rnd(c.m_MedianDifference, 2), sc ? null : rnd(c.m_RCV, 2), sc ? null : rnd(c.m_TargetRCV, 2), R(c.m_Result)]; }
  return {t:s[2], inst:info.m_CytometerTypeName, sn:info.m_SerialNO, lot:s[3], exp:s[10], ok:R(s[9]), L, C, f:name};
}
function parseCsv(text, name) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const H = {}; for (const ln of lines) if (ln.includes(': ') && !ln.includes(',')) { const i = ln.indexOf(': '); H[ln.slice(0, i).trim()] = ln.slice(i + 2).trim(); }
  if (!H['QC Date'] || !H['Cytometer SN']) throw new Error('not a CytoFLEX QC report');
  const num = v => { v = (v || '').trim(); return v === '' || v === '-' || v.startsWith('#') ? null : +v; };
  const table = title => { const i = lines.indexOf(title), rows = []; if (i < 0) return rows; for (const ln of lines.slice(i + 2)) { if (!ln.trim()) break; rows.push(ln.split(',')); } return rows; };
  const L = {}; for (const r of table('Laser')) L[r[0]] = [num(r[1]), num(r[4]), r[6].trim() === 'Passed' ? 1 : 0];
  const C = {}; for (const r of table('Signal Value')) C[r[0]] = [num(r[1]), num(r[4]), num(r[6]), num(r[7]), num(r[8]), r[10].trim() === 'Passed' ? 1 : 0];
  const res = lines[lines.indexOf('Result') + 1] || '';
  return {t:H['QC Date'], inst:H['Cytometer Name'], sn:H['Cytometer SN'], lot:H['Bead Lot No.'], exp:H['Bead Expires'], ok:/Passed/.test(res) ? 1 : 0, L, C, f:name};
}

// ------------------------------------------------------------------ boot
Promise.all([fetch('data/instruments.json').then(r => r.json()), fetch('data/runs.json').then(r => r.json()),
  fetch('data/sorters.json').then(r => r.ok ? r.json() : {}).catch(() => ({}))]).then(([insts, list, sorters]) => {
  for (const i of insts) { i.sn = 'i' + i.tag; INSTRUMENTS.push(i); if (i.serial) SERIALS[i.serial] = i.sn; }
  addRuns(list);
  for (const [k, S] of Object.entries(sorters)) if (instOf(k) && S.cals && S.cals.length) prepSorter(k, S);
  const latest = Object.values(runsBySn).map(rs => rs[rs.length - 1].date).concat(Object.values(SORTERS).map(S => S.end)).sort((a, b) => b - a)[0];
  $('asof').textContent = latest ? `Preview · sample data through ${fmtD(latest)}` : 'Preview';
  render();
  setDbNote();
  connectDb();
}).catch(err => { $('asof').textContent = 'Error loading QC history file'; console.error(err); });
document.addEventListener('click', e => { if (e.target.closest('.vt')) e.preventDefault(); }, true);   // 'view trend' inside an alert summary shouldn't also open the alert
}
