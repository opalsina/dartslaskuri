'use strict';

/* ================= Geometria: homografia ja pisteytys ================= */
// Taulun koordinaatit millimetreinä, keskipiste (0,0), 20-sektori ylöspäin (-y).
const R = 170, ORDER = [20,1,18,4,13,6,10,15,2,17,3,19,7,16,8,11,14,9,12,5];
const BP = [[0,-R],[R,0],[0,R],[-R,0]];          // kalibrointipisteet: 20, 6, 3, 11
const NAMES = ['20-sektorin','6-sektorin','3-sektorin','11-sektorin'];

function solve(A, b) {
  const n = 8, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = M[r][i] / M[i][i];
      for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function homog(s, d) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = s[i], [u, v] = d[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}
function ap(H, x, y) {
  const w = H[6] * x + H[7] * y + 1;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}
function score(x, y) {
  const r = Math.hypot(x, y);
  if (r <= 6.35) return ['Bull', 50];
  if (r <= 15.9) return ['25', 25];
  if (r > R) return ['Ohi', 0];
  const a = ((Math.atan2(x, -y) * 180 / Math.PI + 9) % 360 + 360) % 360;
  const s = ORDER[Math.floor(a / 18)];
  if (r >= 99 && r <= 107) return ['T' + s, 3 * s];
  if (r >= 162) return ['D' + s, 2 * s];
  return ['' + s, s];
}
// score()-nimi → laskurin nuoli {v, m}
function scoreToDart(name) {
  if (name === 'Bull') return { v: 25, m: 2 };
  if (name === '25') return { v: 25, m: 1 };
  if (name === 'Ohi') return { v: 0, m: 1 };
  if (name[0] === 'T') return { v: +name.slice(1), m: 3 };
  if (name[0] === 'D') return { v: +name.slice(1), m: 2 };
  return { v: +name, m: 1 };
}

/* ================= Apufunktiot ja näkymät ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let view = 'setup';
function show(v) {
  view = v;
  for (const id of ['setup', 'calib', 'game']) $('#view-' + id).hidden = id !== v;
  if (v === 'calib') calibStatus();
  if (v === 'game') { Detector.reset(); render(); }
}

/* ================= Kamera / kuvalähde ================= */
const vid = document.createElement('video');
vid.playsInline = true; vid.muted = true; vid.setAttribute('playsinline', '');
let img = null, useVid = false, camErr = false;

function source() {
  if (useVid && vid.readyState >= 2) return vid;
  return img;
}
async function startCamera() {
  if (useVid) return true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false
    });
    vid.srcObject = s; await vid.play();
    img = null; useVid = true; camErr = false;
    return true;
  } catch (err) {
    camErr = true;
    return false;
  }
}
function stopCamera() {
  if (vid.srcObject) vid.srcObject.getTracks().forEach(t => t.stop());
  vid.srcObject = null; useVid = false;
}

/* ================= Kalibrointi ================= */
// Pisteet tallennetaan suhteellisina (0–1) kuvan leveyteen/korkeuteen nähden,
// joten kalibrointi ei riipu canvaksen pikselikoosta.
const CAL_KEY = 'darts-kalibrointi';
let pts = [], Hi = null, Hb = null;   // Hi: kuva → taulu, Hb: taulu → kuva

function saveCalibration() {
  try { localStorage.setItem(CAL_KEY, JSON.stringify(pts)); } catch (e) {}
}
function setPoints(p) {
  pts = p;
  track.ok = false; track.inliers = [];
  if (pts.length === 4) {
    Hi = homog(pts, BP); Hb = homog(BP, pts);
    saveCalibration();
  } else {
    Hi = Hb = null;
  }
}
function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const r = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d];
  const s = r[8];
  return r.map(x => x / s);
}
// Uusi homografia seurannasta: päivitetään myös 4 kalibrointipistettä, jotta tallennus toimii kuten ennen.
function applyH(H) {
  Hb = H; Hi = inv3(H);
  pts = BP.map(([x, y]) => ap(Hb, x, y));
}

/* ---------- Konenäkö: taulun seuranta (tracker.js) ja nuolen tunnistus (detector.js) ---------- */
const TRACK_KEY = 'darts-seuranta', DETECT_KEY = 'darts-tunnistus';
const track = { on: localStorage.getItem(TRACK_KEY) !== '0', ok: false, inliers: [], last: 0, saved: 0 };
const det = { on: localStorage.getItem(DETECT_KEY) !== '0', last: null, msg: '' };

function visionStep() {
  const src = source();
  if (!Hb || pts.length < 4 || !src) return;
  const detecting = view === 'game' && det.on && S && !S.over;
  if (!track.on && !detecting) return;
  const now = performance.now();
  if (now - track.last < 100) return;          // noin 10 kertaa sekunnissa
  track.last = now;
  if (!Tracker.grab(src)) return;
  if (track.on) {
    const wasOk = track.ok, r = Tracker.refine(Hb);
    if (r) {
      track.ok = r.good; track.inliers = r.inliers;
      if (r.good) {
        applyH(r.H);
        if (now - track.saved > 2000) { saveCalibration(); track.saved = now; }
      }
    }
    if (wasOk !== track.ok) { updateHint(); if (view === 'calib') calibStatus(); }
  }
  // Tunnistus vain, kun taulun paikka tiedetään (seuranta lukittu tai seuranta pois päältä).
  if (detecting && (!track.on || track.ok)) {
    const ev = Detector.tick(Hb);
    if (ev) onDetect(ev, now);
  }
}

function onDetect(ev, now) {
  if (ev.type === 'clear') { det.msg = 'Tikat poistettu. Heitä!'; updateHint(); return; }
  if (ev.type !== 'dart') return;
  const [name] = score(ev.x, ev.y), d = scoreToDart(name);
  det.last = { x: ev.x, y: ev.y, name, pts: ev.pts, t: now };
  det.msg = `Tunnistettu: ${name}. Jos väärin, paina Kumoa ja napauta oikeaa kohtaa.`;
  dart(d.v, d.m);
}
function loadCalibration() {
  try {
    const p = JSON.parse(localStorage.getItem(CAL_KEY));
    if (Array.isArray(p) && p.length === 4) setPoints(p);
  } catch (e) {}
}
function resetCalibration() {
  setPoints([]);
  Detector.fullReset();
  try { localStorage.removeItem(CAL_KEY); } catch (e) {}
  $('#res').textContent = '';
  calibStatus();
}
function calibStatus() {
  const st = $('#st');
  if (!source() && camErr) {
    st.textContent = 'Kamera ei käynnisty. Salli kameran käyttö tai kokeile "Lataa kuva". (Kamera vaatii https-osoitteen.)';
  } else if (!source()) {
    st.textContent = Hi
      ? 'Tallennettu kalibrointi löytyi. Käynnistä kamera ja tarkista, että renkaat osuvat taulun päälle.'
      : 'Käynnistä kamera tai lataa kuva taulusta.';
  } else if (pts.length < 4) {
    st.innerHTML = `<b>${pts.length + 1}/4:</b> Napauta ${NAMES[pts.length]} kohta taulun ulkoreunalla (tuplarenkaan ulkoreuna, sektorin keskellä).`;
  } else if (!track.on) {
    st.textContent = 'Valmis. Tarkista, että renkaat osuvat taulun renkaiden päälle.';
  } else if (track.ok) {
    st.textContent = 'Valmis. Taulu tunnistettu väreistä ja seurannassa. Siniset pisteet ovat löydettyjä reunakohtia.';
  } else {
    st.textContent = 'Taulua ei tunnisteta. Varmista, että koko taulu näkyy ja on hyvin valaistu, tai kalibroi uudelleen.';
  }
  $('#btn-cam').hidden = useVid;
}

/* ================= Piirto ================= */
const cvCal = $('#cv-calib'), cvGame = $('#cv-game');
let mark = null;   // viimeisin napautus pelinäkymässä {x, y, t}

function overlay(cv, cx) {
  // k = kuvapikseleitä yhtä näytön CSS-pikseliä kohden, jotta viivat ja tekstit ovat aina samankokoisia näytöllä
  const W = cv.width, H = cv.height, k = W / (cv.clientWidth || W);
  const P = (bx, by) => { const [u, v] = ap(Hb, bx, by); return [u * W, v * H]; };
  if (Hb) {
    cx.strokeStyle = '#ffe066'; cx.lineWidth = 2 * k;
    for (const r of [6.35, 15.9, 99, 107, 162, 170]) {
      cx.beginPath();
      for (let i = 0; i <= 72; i++) {
        const t = i * Math.PI / 36, [u, v] = P(r * Math.sin(t), -r * Math.cos(t));
        i ? cx.lineTo(u, v) : cx.moveTo(u, v);
      }
      cx.stroke();
    }
    cx.strokeStyle = 'rgba(255,255,255,.55)'; cx.lineWidth = 1 * k;
    for (let i = 0; i < 20; i++) {
      const a = (9 + 18 * i) * Math.PI / 180;
      const [u1, v1] = P(15.9 * Math.sin(a), -15.9 * Math.cos(a)), [u2, v2] = P(R * Math.sin(a), -R * Math.cos(a));
      cx.beginPath(); cx.moveTo(u1, v1); cx.lineTo(u2, v2); cx.stroke();
    }
  }
  if (view === 'calib' && track.on && track.ok) {
    cx.fillStyle = '#4fc3f7';
    for (const p of track.inliers) cx.fillRect(p[2] * W - 1.5 * k, p[3] * H - 1.5 * k, 3 * k, 3 * k);
  }
  if (Hb && pts.length === 4 && track.on && source()) {
    const txt = track.ok ? 'Taulu seurannassa' : 'Taulu kadoksissa';
    cx.font = `600 ${13 * k}px sans-serif`;
    const tw = cx.measureText(txt).width;
    cx.fillStyle = 'rgba(0,0,0,.55)'; cx.fillRect(6 * k, 6 * k, tw + 30 * k, 22 * k);
    cx.fillStyle = track.ok ? '#5fd68a' : '#e0503a';
    cx.beginPath(); cx.arc(16 * k, 17 * k, 4.5 * k, 0, 7); cx.fill();
    cx.fillStyle = '#fff'; cx.fillText(txt, 26 * k, 22 * k);
  }
  if (view === 'calib' && pts.length < 4) {
    pts.forEach(([x, y], i) => {
      cx.fillStyle = '#e0503a'; cx.beginPath(); cx.arc(x * W, y * H, 8 * k, 0, 7); cx.fill();
      cx.fillStyle = '#fff'; cx.font = `${16 * k}px sans-serif`; cx.fillText(i + 1, x * W + 10 * k, y * H - 10 * k);
    });
  }
  // Viimeksi tunnistettu nuoli: muutosalue (sininen) ja kärki (punainen rengas + tulos), 5 s.
  if (view === 'game' && det.last && Hb && performance.now() - det.last.t < 5000) {
    cx.fillStyle = 'rgba(79,195,247,.8)';
    for (const [x, y] of det.last.pts) { const [u, v] = P(x, y); cx.fillRect(u - 1.5 * k, v - 1.5 * k, 3 * k, 3 * k); }
    const [u, v] = P(det.last.x, det.last.y);
    cx.strokeStyle = '#e0503a'; cx.lineWidth = 3 * k;
    cx.beginPath(); cx.arc(u, v, 9 * k, 0, 7); cx.stroke();
    cx.font = `700 ${16 * k}px sans-serif`; cx.lineWidth = 4 * k; cx.strokeStyle = '#000';
    cx.strokeText(det.last.name, u + 12 * k, v - 10 * k);
    cx.fillStyle = '#fff'; cx.fillText(det.last.name, u + 12 * k, v - 10 * k);
  }
  if (mark && (view === 'calib' || performance.now() - mark.t < 1500)) {
    cx.strokeStyle = '#fff'; cx.lineWidth = 3 * k;
    cx.beginPath(); cx.arc(mark.x * W, mark.y * H, 10 * k, 0, 7); cx.stroke();
  }
}
function frame() {
  const cv = view === 'calib' ? cvCal : view === 'game' ? cvGame : null;
  if (cv) {
    visionStep();
    const cx = cv.getContext('2d'), src = source();
    if (src) {
      const w = src.videoWidth || src.naturalWidth, h = src.videoHeight || src.naturalHeight;
      if (w && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
      cx.drawImage(src, 0, 0, cv.width, cv.height);
    } else {
      cx.fillStyle = '#0f2a20'; cx.fillRect(0, 0, cv.width, cv.height);
    }
    overlay(cv, cx);
  }
  requestAnimationFrame(frame);
}
function toNorm(cv, e) {
  const r = cv.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}
function hitAt(x, y) {
  const [bx, by] = ap(Hi, x, y);
  return score(bx, by);
}

/* ================= Peli (pistelaskuri) ================= */
let S = null, hist = [], mult = 1;
const TH = [], DB = [];
for (let v = 20; v >= 1; v--) TH.push([3 * v, 'T' + v]);
for (let v = 20; v >= 1; v--) TH.push([v, '' + v]);
TH.push([25, '25']);
DB.push([50, 'Bull']);
for (let v = 20; v >= 1; v--) DB.push([2 * v, 'D' + v]);

function find(r, n) {
  if (n === 1) { const d = DB.find(x => x[0] === r); return d ? [d[1]] : null; }
  for (const t of TH) { if (r - t[0] >= 2) { const x = find(r - t[0], n - 1); if (x) return [t[1], ...x]; } }
  return null;
}
function checkout(r, k) {
  if (r < 2 || r > 170 || k < 1) return null;
  for (let n = 1; n <= k; n++) { const x = find(r, n); if (x) return x; }
  return null;
}
const lab = d => d.v === 0 ? 'Ohi' : d.m === 1 ? '' + d.v : d.m === 2 ? (d.v === 25 ? 'Bull' : 'D' + d.v) : 'T' + d.v;

function startGame() {
  const sc = +$('#sc').value, mk = n => ({ n: n.trim() || 'Pelaaja', rem: sc, legs: 0, pts: 0, darts: 0 });
  S = { start: sc, legs: +$('#lg').value, p: [mk($('#a').value), mk($('#b').value)], cur: 0, starter: 0, turn: [], ts: sc, msg: '', over: false };
  hist = []; mult = 1;
  Detector.fullReset(); det.last = null; det.msg = '';
}
function endTurn() {
  const p = S.p[S.cur];
  p.pts += S.ts - p.rem; p.darts += 3;
  S.turn = []; S.cur = 1 - S.cur;
}
// Yksi nuoli: v = sektori (0 = ohi, 25 = bull), m = kerroin. Sekä näppäimistö että kamera käyttävät tätä.
function dart(v, m) {
  if (!S || S.over) return;
  if (v === 0) m = 1;
  if (v === 25 && m === 3) return;
  hist.push(JSON.stringify(S));
  const p = S.p[S.cur];
  if (!S.turn.length) S.ts = p.rem;
  S.turn.push({ v, m }); S.msg = '';
  const nr = p.rem - v * m;
  if (nr === 0 && m === 2) {
    p.rem = 0; p.pts += S.ts; p.darts += S.turn.length; p.legs++;
    if (p.legs >= S.legs) { S.over = true; S.msg = p.n + ' voitti ottelun!'; }
    else {
      S.msg = p.n + ' voitti legin!';
      S.p.forEach(x => x.rem = S.start);
      S.turn = []; S.starter = 1 - S.starter; S.cur = S.starter;
    }
  } else if (nr <= 1) {
    p.rem = S.ts; S.msg = 'Yli! Pisteet palautuvat, vuoro vaihtuu.'; endTurn();
  } else {
    p.rem = nr;
    if (S.turn.length === 3) endTurn();
  }
  // Vuoro päättyi (3 tikkaa, yli tai legi voitettu): tunnistus odottaa, että tikat poistetaan taulusta.
  if (!S.turn.length) Detector.setWaiting(true);
  mult = 1; render();
}
function undo() {
  if (!hist.length) return;
  S = JSON.parse(hist.pop()); mult = 1;
  // Kumottiin vuoron viimeinen tikka: vuoro jatkuu, joten tikkojen poistoa ei enää odoteta.
  if (S.turn.length && Detector.waiting) Detector.resume();
  render();
}
function updateHint() {
  const waiting = det.on && Detector.waiting;
  $('#tap-hint').textContent = !Hi ? 'Kalibroi kamera, niin voit napauttaa osumia kuvaan.'
    : !source() ? 'Kamera ei ole päällä. Paina "Kalibroi" ja käynnistä kamera.'
    : track.on && !track.ok ? 'Taulu kadoksissa: suuntaa kamera tauluun. Näppäimistö toimii aina.'
    : waiting ? 'Vuoro vaihtui. Poista tikat taulusta, niin tunnistus jatkuu.'
    : det.on ? (det.msg || 'Tunnistus päällä: heitä. Voit myös napauttaa osumakohtaa kuvassa.')
    : 'Napauta osumakohtaa kuvassa tai käytä näppäimistöä.';
  $('#btn-cleared').hidden = !(waiting && Hi && source());
}
function render() {
  if (!S) return;
  updateHint();
  const cur = S.p[S.cur], left = 3 - S.turn.length;
  const co = S.over ? null : checkout(cur.rem, left);
  let h = `<div class="sub">${S.start} · ensin ${S.legs} leg${S.legs > 1 ? 'iä' : 'iin'}</div><div class="players">`;
  S.p.forEach((p, i) => {
    const avg = p.darts ? (p.pts / p.darts * 3).toFixed(1) : '–';
    h += `<div class="pl ${i === S.cur && !S.over ? 'on' : ''}"><div class="n">${esc(p.n)}</div><div class="r num">${p.rem}</div><div class="s">Legit ${p.legs} · Ka ${avg}</div></div>`;
  });
  h += `</div>`;
  if (S.over) h += `<div class="win">${esc(S.msg)}</div>`;
  else {
    h += `<div class="co">${co ? 'Lopetus: <b>' + co.join(' · ') + '</b>' : '&nbsp;'}</div><div class="slots">`;
    for (let i = 0; i < 3; i++) { const d = S.turn[i]; h += `<div class="slot num ${d ? 'f' : ''}">${d ? lab(d) : ''}</div>`; }
    h += `</div><div class="msg">${esc(S.msg)}</div>`;
    h += `<div class="mult">` + [['Yksi', 1], ['Tupla', 2], ['Kolmoinen', 3]].map(([t, m]) => `<button class="${mult === m ? 'sel' : ''}" data-m="${m}">${t}</button>`).join('') + `</div><div class="pad">`;
    for (let v = 1; v <= 20; v++) h += `<button class="num" data-v="${v}">${v}</button>`;
    h += `<button class="num" data-v="25" ${mult === 3 ? 'disabled' : ''}>Bull</button><button class="x" data-v="0">Ohi</button></div>`;
  }
  $('#score').innerHTML = h;
}

/* ================= Tapahtumat ================= */
$('#btn-start').onclick = () => {
  startGame();
  show('calib');
  startCamera().then(calibStatus);
};
$('#btn-cam').onclick = () => startCamera().then(calibStatus);
$('#btn-recal').onclick = resetCalibration;
$('#chk-track').checked = track.on;
$('#chk-track').onchange = e => {
  track.on = e.target.checked; track.ok = false; track.inliers = [];
  try { localStorage.setItem(TRACK_KEY, track.on ? '1' : '0'); } catch (err) {}
  calibStatus(); updateHint();
};
$('#btn-to-game').onclick = () => show('game');
$('#file').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const im = new Image();
  im.onload = () => { stopCamera(); img = im; calibStatus(); };
  im.src = URL.createObjectURL(f);
};

cvCal.addEventListener('pointerdown', e => {
  if (!source()) return;
  const [x, y] = toNorm(cvCal, e);
  if (pts.length < 4) { setPoints([...pts, [x, y]]); calibStatus(); return; }
  const [n, p] = hitAt(x, y);
  mark = { x, y, t: performance.now() };
  $('#res').textContent = `${n} = ${p}`;
});
cvGame.addEventListener('pointerdown', e => {
  if (!Hi || !source() || !S || S.over) return;
  const [x, y] = toNorm(cvGame, e);
  mark = { x, y, t: performance.now() };
  const d = scoreToDart(hitAt(x, y)[0]);
  dart(d.v, d.m);
});
$('#score').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  if (b.dataset.m) { mult = +b.dataset.m; render(); }
  else if (b.dataset.v !== undefined) dart(+b.dataset.v, mult);
});
$('#btn-undo').onclick = undo;
$('#btn-calib').onclick = () => { mark = null; show('calib'); };
$('#btn-new').onclick = () => show('setup');
$('#btn-cleared').onclick = () => { Detector.markCleared(); det.msg = 'Heitä!'; updateHint(); };
$('#chk-detect').checked = det.on;
$('#chk-detect').onchange = e => {
  det.on = e.target.checked;
  try { localStorage.setItem(DETECT_KEY, det.on ? '1' : '0'); } catch (err) {}
  Detector.reset(); updateHint();
};

/* ================= Käynnistys ================= */
loadCalibration();
show('setup');
frame();

// Offline-tuki: service worker vain julkaistussa versiossa (localhostissa välimuisti haittaisi kehitystä).
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
