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

// Zoom: ensisijaisesti kameran oma zoom (Android Chrome), muuten kuvan keskiosan rajaus ohjelmallisesti.
const ZOOM_KEY = 'darts-zoom';
const cam = { zoom: +(localStorage.getItem(ZOOM_KEY) || 2), hw: 1, digital: 1 };

async function applyZoom() {
  cam.hw = 1; cam.digital = cam.zoom;
  const vt = vid.srcObject && vid.srcObject.getVideoTracks()[0];
  const caps = vt && vt.getCapabilities ? vt.getCapabilities() : {};
  if (caps.zoom) {
    const z = Math.min(Math.max(cam.zoom, caps.zoom.min || 1), caps.zoom.max || 1);
    try { await vt.applyConstraints({ advanced: [{ zoom: z }] }); cam.hw = z; cam.digital = Math.max(1, cam.zoom / z); }
    catch (e) { cam.hw = 1; cam.digital = cam.zoom; }
  }
  if (cam.digital < 1.01) cam.digital = 1;
  Detector.setZoom(cam.zoom);
  zoomInfo();
}
function zoomInfo() {
  const el = $('#zoom-info'); if (!el) return;
  el.textContent = !useVid ? '' : cam.zoom === 1 ? 'Ei zoomia.'
    : cam.digital === 1 ? `Kameran oma zoom ${cam.hw}x.`
    : cam.hw > 1 ? `Kameran zoom ${cam.hw}x + rajaus ${cam.digital.toFixed(1)}x.`
    : `Kamera ei tue zoomia: kuvan keskiosa rajataan (${cam.zoom}x).`;
}
// Käytettävä alue kuvalähteestä [sx, sy, sw, sh]: kameran kuvasta keskiosa ohjelmallisen zoomin mukaan.
function cropRect(src) {
  const w = src.videoWidth || src.naturalWidth || src.width, h = src.videoHeight || src.naturalHeight || src.height;
  if (src !== vid || cam.digital <= 1) return [0, 0, w, h];
  const cw = w / cam.digital, ch = h / cam.digital;
  return [(w - cw) / 2, (h - ch) / 2, cw, ch];
}

async function startCamera() {
  if (useVid) return true;
  try {
    // Suurempi resoluutio, jotta ohjelmallinen zoom (rajaus) ei heikennä tarkkuutta liikaa.
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false
    });
    vid.srcObject = s; await vid.play();
    img = null; useVid = true; camErr = false;
    await applyZoom();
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
const track = { on: localStorage.getItem(TRACK_KEY) !== '0', ok: false, okAt: 0, inliers: [], last: 0, saved: 0 };
const det = { on: localStorage.getItem(DETECT_KEY) !== '0', debug: localStorage.getItem('darts-diag') === '1', last: null, msg: '' };

function visionStep() {
  const src = source();
  if (!Hb || pts.length < 4 || !src) return;
  const detecting = view === 'game' && det.on && S && !S.over;
  if (!track.on && !detecting) return;
  const now = performance.now();
  if (now - track.last < 100) return;          // noin 10 kertaa sekunnissa
  track.last = now;
  if (!Tracker.grab(src, cropRect(src))) return;
  if (track.on) {
    const wasOk = track.ok, r = Tracker.refine(Hb);
    if (r) {
      track.ok = r.good; track.inliers = r.inliers;
      if (r.good) {
        track.okAt = now;
        // Alle 0,5 px:n korjauksia ei käytetä: taulun paikka ei väräjä, eikä värinä näy tunnistuksessa liikkeenä.
        if (Tracker.shift(Hb, r.H) > 0.5) applyH(r.H);
        if (now - track.saved > 2000) { saveCalibration(); track.saved = now; }
      }
    }
    if (wasOk !== track.ok) { updateHint(); if (view === 'calib') calibStatus(); }
  }
  // Tunnistus vain, kun taulun paikka tiedetään (seuranta lukittu viimeisen sekunnin aikana tai seuranta pois).
  if (detecting && (!track.on || now - track.okAt < 1000)) {
    const ev = Detector.tick(Hb);
    if (ev) onDetect(ev, now);
  }
}

function onDetect(ev, now) {
  if (ev.type === 'clear') {
    if (ev.midTurn && S && !S.over && S.turn.length) {
      // Tikat vedettiin pois ennen kolmatta kirjattua tikkaa (esim. yksi meni ohi taulun tai putosi):
      // puuttuvat kirjataan ohiksi ja vuoro vaihtuu. Taulu on jo tyhjä, joten poistoa ei odoteta.
      const n = 3 - S.turn.length;
      while (S.turn.length && !S.over) dart(0, 1);
      Detector.setWaiting(false);
      det.msg = `Tikat poistettu: ${n} puuttuvaa tikkaa kirjattiin ohiksi. Korjaa tarvittaessa nuolipaikoista.`;
      render();
      return;
    }
    det.msg = 'Tikat poistettu. Heitä!'; updateHint(); return;
  }
  if (ev.type !== 'dart') return;
  const [name] = score(ev.x, ev.y), d = scoreToDart(name);
  det.last = { x: ev.x, y: ev.y, name, pts: ev.pts, t: now };
  det.msg = `Tunnistettu: ${name}.`;
  sel = null;
  dart(d.v, d.m, [ev.x, ev.y]);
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
    cx.fillStyle = track.ok ? '#5fd68a' : '#FF6B5B';
    cx.beginPath(); cx.arc(16 * k, 17 * k, 4.5 * k, 0, 7); cx.fill();
    cx.fillStyle = '#fff'; cx.fillText(txt, 26 * k, 22 * k);
  }
  if (view === 'calib' && pts.length < 4) {
    pts.forEach(([x, y], i) => {
      cx.fillStyle = '#FF6B5B'; cx.beginPath(); cx.arc(x * W, y * H, 8 * k, 0, 7); cx.fill();
      cx.fillStyle = '#fff'; cx.font = `${16 * k}px sans-serif`; cx.fillText(i + 1, x * W + 10 * k, y * H - 10 * k);
    });
  }
  // Viimeksi tunnistettu nuoli: muutosalue (sininen) ja kärki (punainen rengas + tulos), 5 s.
  if (view === 'game' && det.debug) drawDiag(cv, cx, k);
  // Korjattavat tikat numeroituina merkkeinä osumakohdissaan (valittu punaisella, edellinen vuoro himmeänä).
  if (view === 'game' && Hb && S) {
    const e = editable();
    e.darts.forEach((d, i) => {
      if (!d.pos) return;
      const [u, v] = P(d.pos[0], d.pos[1]), on = sel === i;
      cx.globalAlpha = e.prev && !on ? 0.55 : 1;
      cx.fillStyle = on ? '#FF6B5B' : '#F4EDE0'; cx.strokeStyle = '#000'; cx.lineWidth = 2 * k;
      cx.beginPath(); cx.arc(u, v, 8 * k, 0, 7); cx.fill(); cx.stroke();
      cx.fillStyle = on ? '#fff' : '#14213D'; cx.font = `700 ${11 * k}px sans-serif`;
      cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText(i + 1, u, v + 0.5 * k);
      cx.textAlign = 'start'; cx.textBaseline = 'alphabetic'; cx.globalAlpha = 1;
    });
  }
  if (view === 'game' && det.last && Hb && performance.now() - det.last.t < 5000) {
    cx.fillStyle = 'rgba(79,195,247,.8)';
    for (const [x, y] of det.last.pts) { const [u, v] = P(x, y); cx.fillRect(u - 1.5 * k, v - 1.5 * k, 3 * k, 3 * k); }
    const [u, v] = P(det.last.x, det.last.y);
    cx.strokeStyle = '#FF6B5B'; cx.lineWidth = 3 * k;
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
// Diagnostiikka: tunnistuksen muutosmaski pienenä kuvana (taulu ylhäältä, punainen = muuttunut) ja luvut.
const diagCv = document.createElement('canvas');
function drawDiag(cv, cx, k) {
  const st = Detector.stats, n = Detector.N, now = performance.now();
  const tila = !det.on ? 'tunnistus pois päältä'
    : !Hb || pts.length < 4 ? 'ei kalibrointia'
    : !source() ? 'kamera ei päällä'
    : track.on && now - track.okAt >= 1000 ? 'TAUKO: taulu ei seurannassa'
    : S && S.over ? 'peli päättynyt'
    : Detector.waiting ? 'odottaa tikkojen poistoa'
    : 'valmis';
  const size = 120 * k, x0 = 6 * k, y0 = cv.height - size - 46 * k;
  if (st.mask) {
    if (diagCv.width !== n) { diagCv.width = n; diagCv.height = n; }
    const g = diagCv.getContext('2d'), id = g.createImageData(n, n), d = id.data;
    for (let i = 0; i < n * n; i++) {
      const o = i * 4, on = st.mask[i];
      d[o] = on ? 255 : 20; d[o + 1] = on ? 60 : 40; d[o + 2] = on ? 60 : 30; d[o + 3] = 255;
    }
    g.putImageData(id, 0, 0);
    cx.drawImage(diagCv, x0, y0, size, size);
    cx.strokeStyle = '#ffe066'; cx.lineWidth = 1 * k;
    cx.beginPath(); cx.arc(x0 + size / 2, y0 + size / 2, size / 2 * 170 / 225, 0, 7); cx.stroke();
  }
  const lines = [
    `${tila}`,
    `liike ${st.motion} (raja ${Detector.MOTION}) · vakaa ${st.still}/${Detector.STILL} · muutos ${st.area} (min ${Detector.MIN_AREA})`,
    `viimeisin: ${st.last || '–'}`,
  ];
  cx.font = `600 ${11 * k}px sans-serif`;
  const w = Math.max(...lines.map(s => cx.measureText(s).width)) + 12 * k;
  cx.fillStyle = 'rgba(0,0,0,.7)'; cx.fillRect(x0, cv.height - 44 * k, w, 40 * k);
  cx.fillStyle = '#fff';
  lines.forEach((s, i) => cx.fillText(s, x0 + 6 * k, cv.height - 32 * k + i * 12.5 * k));
}
function frame() {
  const cv = view === 'calib' ? cvCal : view === 'game' ? cvGame : null;
  if (cv) {
    visionStep();
    const cx = cv.getContext('2d'), src = source();
    if (src) {
      // Näytettävä canvas enintään 1280 px leveä (riittää näytölle ja säästää puhelimen tehoa).
      const r = cropRect(src), s = Math.min(1, 1280 / Math.max(r[2], r[3]));
      const w = Math.round(r[2] * s), h = Math.round(r[3] * s);
      if (w && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
      if (w) cx.drawImage(src, r[0], r[1], r[2], r[3], 0, 0, cv.width, cv.height);
    } else {
      cx.fillStyle = '#14213D'; cx.fillRect(0, 0, cv.width, cv.height);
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
// Suunnitellut katkot (lähde: darts katkot.txt). Muoto: pisteet:reitti, '-' = ei mahdollinen.
const CHART = {};
`
2:D1|3:1 D1|4:D2|5:1 D2|6:D3|7:3 D2|8:D4|9:1 D4
10:D5|11:3 D4|12:D6|13:5 D4|14:D7|15:7 D4|16:D8|17:1 D8
18:D9|19:3 D8|20:D10|21:5 D8|22:D11|23:7 D8|24:D12|25:9 D8
26:D13|27:11 D8|28:D14|29:13 D8|30:D15|31:15 D8|32:D16|33:1 D16
34:D17|35:3 D16|36:D18|37:5 D16|38:D19|39:7 D16|40:D20|41:9 D16
42:10 D16|43:11 D16|44:12 D16|45:13 D16|46:6 D20|47:15 D16|48:16 D16|49:9 D20
50:Bull|51:11 D20|52:12 D20|53:13 D20|54:14 D20|55:15 D20|56:16 D20|57:17 D20
58:18 D20|59:19 D20|60:20 D20|61:T15 D8|62:T10 D16|63:T13 D12|64:T16 D8|65:25 D20
66:T10 D18|67:T17 D8|68:T20 D4|69:T19 D6|70:T10 D20|71:T13 D16|72:T16 D12|73:T19 D8
74:T14 D16|75:T17 D12|76:T20 D8|77:T19 D10|78:T18 D12|79:T19 D11|80:T20 D10|81:T19 D12
82:Bull D16|83:T17 D16|84:T20 D12|85:T15 D20|86:T18 D16|87:T17 D18|88:T20 D14|89:T19 D16
90:T18 D18|91:T17 D20|92:T20 D16|93:T19 D18|94:T18 D20|95:T19 D19|96:T20 D18|97:T19 D20
98:T20 D19|99:T19 10 D16|100:T20 D20|101:T20 9 D16|102:T20 10 D16|103:T19 10 D18|104:T18 18 D16|105:T20 13 D16
106:T20 10 D18|107:T19 18 D16|108:T20 16 D16|109:T20 17 D16|110:T20 18 D16|111:T20 19 D16|112:T20 12 D20|113:T20 13 D20
114:T20 14 D20|115:T20 15 D20|116:T20 16 D20|117:T20 17 D20|118:T20 18 D20|119:T19 T12 D13|120:T20 20 D20|121:T20 T11 D14
122:T18 T18 D7|123:T19 T16 D9|124:T20 T16 D8|125:25 T20 D20|126:T19 T19 D6|127:T20 T17 D8|128:T18 T14 D16|129:T19 T16 D12
130:T20 T20 D5|131:T20 T13 D16|132:Bull Bull D16|133:T20 T19 D8|134:T20 T14 D16|135:Bull T15 D20|136:T20 T20 D8|137:T20 T19 D10
138:T20 T18 D12|139:T19 T14 D20|140:T20 T20 D10|141:T20 T19 D12|142:T20 T14 D20|143:T20 T17 D16|144:T20 T20 D12|145:T20 T15 D20
146:T20 T18 D16|147:T20 T17 D18|148:T20 T16 D20|149:T20 T19 D16|150:T20 T18 D18|151:T20 T17 D20|152:T20 T20 D16|153:T20 T19 D18
154:T20 T18 D20|155:T20 T19 D19|156:T20 T20 D18|157:T20 T19 D20|158:T20 T20 D19|159:-|160:T20 T20 D20|161:T20 T17 Bull
162:-|163:-|164:T20 T18 Bull|165:-|166:-|167:T20 T19 Bull|168:-|169:-
170:T20 T20 Bull
`.trim().split(/[|\n]/).forEach(e => { const [p, r] = e.split(':'); CHART[+p] = r === '-' ? null : r.split(' '); });

// Lopetusehdotus: ensisijaisesti taulukon reitti, jos jäljellä olevat tikat riittävät; muuten paras laskettu reitti.
function checkout(r, k) {
  if (r < 2 || r > 170 || k < 1) return null;
  const c = CHART[r];
  if (c === null) return null;
  if (c && c.length <= k) return c;
  for (let n = 1; n <= k; n++) { const x = find(r, n); if (x) return x; }
  return null;
}
const lab = d => d.v === 0 ? 'Ohi' : d.m === 1 ? '' + d.v : d.m === 2 ? (d.v === 25 ? 'Bull' : 'D' + d.v) : 'T' + d.v;

/* ---------- Pelaajalista (aloitusnäkymä) ---------- */
const MAX_PLAYERS = 8, NAMES_KEY = 'darts-pelaajat';
let names = (() => {
  try {
    const a = JSON.parse(localStorage.getItem(NAMES_KEY));
    if (Array.isArray(a) && a.length >= 1 && a.length <= MAX_PLAYERS) return a.map(String);
  } catch (e) {}
  return ['Pelaaja 1', 'Pelaaja 2'];
})();
function renderPlayers() {
  const box = $('#plist');
  box.innerHTML = '';
  names.forEach((n, i) => {
    const row = document.createElement('div'); row.className = 'prow';
    const num = document.createElement('span'); num.className = 'pnum num'; num.textContent = i + 1;
    const inp = document.createElement('input');
    inp.id = 'pn' + i; inp.value = n; inp.maxLength = 20; inp.setAttribute('aria-label', `Pelaaja ${i + 1}, nimi`);
    inp.oninput = () => { names[i] = inp.value; };
    const del = document.createElement('button');
    del.className = 'del'; del.textContent = '×'; del.setAttribute('aria-label', `Poista pelaaja ${i + 1}`);
    del.hidden = names.length <= 1;
    del.onclick = () => { names.splice(i, 1); renderPlayers(); };
    row.append(num, inp, del); box.append(row);
  });
  const add = $('#btn-add'), full = names.length >= MAX_PLAYERS;
  add.disabled = full;
  add.textContent = full ? `Enintään ${MAX_PLAYERS} pelaajaa` : '+ Lisää pelaaja';
}
function addPlayer() {
  if (names.length >= MAX_PLAYERS) return;
  let k = names.length + 1;
  while (names.includes('Pelaaja ' + k)) k++;
  names.push('Pelaaja ' + k);
  renderPlayers();
  const inp = $('#pn' + (names.length - 1)); inp.focus(); inp.select();
}

function startGame() {
  const sc = +$('#sc').value, mk = (n, i) => ({ n: n.trim() || 'Pelaaja ' + (i + 1), rem: sc, legs: 0, pts: 0, darts: 0 });
  try { localStorage.setItem(NAMES_KEY, JSON.stringify(names)); } catch (e) {}
  S = { start: sc, legs: +$('#lg').value, p: names.map(mk), cur: 0, starter: 0, turn: [], ts: sc, msg: '', over: false };
  hist = []; mult = 1;
  Detector.fullReset(); det.last = null; det.msg = '';
}
function endTurn() {
  const p = S.p[S.cur];
  p.pts += S.ts - p.rem; p.darts += 3;
  S.lastTurn = { p: S.cur, darts: S.turn };
  S.turn = []; S.cur = (S.cur + 1) % S.p.length;   // vuoro kiertää pelaajajärjestyksessä
}
let replaying = false;   // true, kun vuoroa lasketaan uudelleen korjauksen jälkeen
let sel = null;          // korjattavaksi valitun tikan indeksi (editable()-listassa) tai null

// Yksi nuoli: v = sektori (0 = ohi, 25 = bull), m = kerroin, pos = osumakohta taulun koordinaateissa (mm)
// tai null (näppäimistö). Kamera, kuvan napautus ja näppäimistö käyttävät kaikki tätä.
function dart(v, m, pos = null) {
  if (!S || S.over) return;
  if (v === 0) m = 1;
  if (v === 25 && m === 3) return;
  hist.push(JSON.stringify(S));
  const p = S.p[S.cur];
  if (!S.turn.length) { S.ts = p.rem; S.lastTurn = null; }
  S.turn.push({ v, m, pos }); S.msg = '';
  const nr = p.rem - v * m;
  if (nr === 0 && m === 2) {
    p.rem = 0; p.pts += S.ts; p.darts += S.turn.length; p.legs++;
    if (p.legs >= S.legs) { S.over = true; S.msg = p.n + ' voitti ottelun!'; }
    else {
      S.msg = p.n + ' voitti legin!';
      S.p.forEach(x => x.rem = S.start);
      S.lastTurn = { p: S.cur, darts: S.turn };
      S.turn = []; S.starter = (S.starter + 1) % S.p.length; S.cur = S.starter;   // aloittaja vaihtuu legeittäin
    }
  } else if (nr <= 1) {
    p.rem = S.ts; S.msg = 'Yli! Pisteet palautuvat, vuoro vaihtuu.'; endTurn();
  } else {
    p.rem = nr;
    if (S.turn.length === 3) endTurn();
  }
  if (replaying) return;
  // Vuoro päättyi (3 tikkaa, yli tai legi voitettu): tunnistus odottaa, että tikat poistetaan taulusta.
  if (!S.turn.length) Detector.setWaiting(true);
  sel = null; mult = 1; render();
}

// Korjattavat tikat: käynnissä olevan vuoron tikat, tai jos vuoro juuri vaihtui, päättyneen vuoron tikat
// (kunnes seuraava pelaaja heittää ensimmäisen tikkansa). Niiden lähtötilanteet ovat historian viimeisinä.
function editable() {
  if (!S) return { darts: [], prev: false };
  if (S.turn.length) return { darts: S.turn, prev: false, p: S.cur };
  if (S.lastTurn && S.lastTurn.darts.length) return { darts: S.lastTurn.darts, prev: true, p: S.lastTurn.p };
  return { darts: [], prev: false };
}
// Korjaa tikka i (nd = {v, m, pos}) tai poista se (nd = null): palataan vuoron alkuun ja lasketaan
// vuoro uudelleen. Jos korjattu vuoro päättyy aiemmin (yli tai lopetus), loput tikat mitätöityvät.
function replaceDart(i, nd) {
  const e = editable(), k = e.darts.length;
  if (i < 0 || i >= k || hist.length < k) return;
  if (nd && nd.v === 25 && nd.m === 3) return;
  const list = e.darts.map(d => ({ ...d }));
  if (nd) list[i] = nd; else list.splice(i, 1);
  const base = hist.length - k;
  S = JSON.parse(hist[base]); hist.length = base;
  let ended = false;
  replaying = true;
  try {
    for (const d of list) {
      dart(d.v, d.m, d.pos);
      if (!S.turn.length || S.over) { ended = true; break; }
    }
  } finally { replaying = false; }
  if (ended) Detector.setWaiting(true);
  else if (Detector.waiting) Detector.resume();
  sel = null; mult = 1; det.msg = nd ? `Korjattu: ${lab(nd)}.` : 'Tikka poistettu.';
  render();
}
function undo() {
  if (!hist.length) return;
  S = JSON.parse(hist.pop()); mult = 1; sel = null;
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
  // Pistekorttien ruudukko pelaajamäärän mukaan: 1–3 rinnakkain, 4 = 2×2, 5–6 = 3 sarakkeessa, 7–8 = 4 sarakkeessa.
  const np = S.p.length, cols = np <= 3 ? np : np === 4 ? 2 : np <= 6 ? 3 : 4;
  let h = `<div class="sub">${S.start} · ensin ${S.legs} leg${S.legs > 1 ? 'iä' : 'iin'}</div><div class="players c${cols}" style="grid-template-columns:repeat(${cols},1fr)">`;
  S.p.forEach((p, i) => {
    const avg = p.darts ? (p.pts / p.darts * 3).toFixed(1) : '–';
    h += `<div class="pl ${i === S.cur && !S.over ? 'on' : ''}"><div class="n">${esc(p.n)}</div><div class="r num">${p.rem}</div><div class="s">${cols >= 3 ? `L ${p.legs} · ${avg}` : `Legit ${p.legs} · Ka ${avg}`}</div></div>`;
  });
  h += `</div>`;
  const e = editable();
  if (S.over) h += `<div class="win">${esc(S.msg)}</div>`;
  else h += `<div class="co">${co ? 'Lopetus: <b>' + co.join(' · ') + '</b>' : '&nbsp;'}</div>`;
  if (!S.over || sel !== null || e.darts.length) {
    // Nuolipaikat: napauttamalla tikan voi korjata. Päättyneen vuoron tikat näytetään himmeinä.
    h += e.prev ? `<div class="sub">Edellinen vuoro (${esc(S.p[e.p].n)}): napauta tikkaa korjataksesi</div>` : '';
    h += `<div class="slots">`;
    for (let i = 0; i < 3; i++) {
      const d = e.darts[i];
      h += `<button class="slot num ${d ? 'f' : ''} ${e.prev ? 'prev' : ''} ${sel === i ? 'edit' : ''}" data-slot="${i}" ${d ? '' : 'disabled'} aria-label="Tikka ${i + 1}${d ? ': ' + lab(d) + ', napauta korjataksesi' : ''}">${d ? lab(d) : ''}</button>`;
    }
    h += `</div>`;
    if (sel !== null && e.darts[sel]) {
      h += `<div class="edit-bar"><b>Korjaa ${sel + 1}. tikka (${lab(e.darts[sel])})</b>: valitse oikea arvo näppäimistöltä
        (tarvittaessa ensin Tupla tai Kolmoinen). Voit myös napauttaa oikeaa kohtaa kuvassa.
        <div class="row"><button data-act="del">Poista tikka</button><button data-act="cancel">Peruuta</button></div></div>`;
    } else if (S.msg && !S.over) h += `<div class="msg">${esc(S.msg)}</div>`;
    else if (e.darts.length) h += `<div class="fix-hint">Väärä arvo? Napauta tikkaa yllä (vasen = 1., keski = 2., oikea = 3.) ja valitse oikea arvo näppäimistöltä.</div>`;
    else h += `<div class="msg"></div>`;
  }
  if (!S.over || sel !== null) {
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
$('#zoom').value = String(cam.zoom);
$('#zoom').onchange = async e => {
  cam.zoom = +e.target.value;
  try { localStorage.setItem(ZOOM_KEY, String(cam.zoom)); } catch (err) {}
  // Kuvan mittakaava muuttuu, joten vanha kalibrointi ei enää päde.
  resetCalibration();
  if (useVid) await applyZoom();
  calibStatus();
};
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
  im.onload = () => { stopCamera(); img = im; Detector.setZoom(1); zoomInfo(); calibStatus(); };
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
// Kuvan napautus: korjaa valittu tikka tai kirjaa uusi tikka napautettuun kohtaan.
cvGame.addEventListener('pointerdown', e => {
  if (!Hi || !source() || !S) return;
  if (S.over && sel === null) return;
  const [x, y] = toNorm(cvGame, e);
  mark = { x, y, t: performance.now() };
  const pos = ap(Hi, x, y), d = scoreToDart(score(pos[0], pos[1])[0]);
  if (sel !== null) replaceDart(sel, { v: d.v, m: d.m, pos });
  else dart(d.v, d.m, pos);
});
$('#score').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  if (b.dataset.slot !== undefined) { const i = +b.dataset.slot; sel = sel === i ? null : i; mult = 1; render(); }
  else if (b.dataset.act === 'del') replaceDart(sel, null);
  else if (b.dataset.act === 'cancel') { sel = null; render(); }
  else if (b.dataset.m) { mult = +b.dataset.m; render(); }
  else if (b.dataset.v !== undefined) {
    const v = +b.dataset.v;
    if (sel !== null) replaceDart(sel, { v, m: v === 0 ? 1 : mult, pos: null });
    else dart(v, mult);
  }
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
$('#chk-diag').checked = det.debug;
$('#chk-diag').onchange = e => {
  det.debug = e.target.checked;
  try { localStorage.setItem('darts-diag', det.debug ? '1' : '0'); } catch (err) {}
};

/* ================= Käynnistys ================= */
loadCalibration();
renderPlayers();
$('#btn-add').onclick = addPlayer;
show('setup');
frame();

// Offline-tuki: service worker vain julkaistussa versiossa (localhostissa välimuisti haittaisi kehitystä).
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
