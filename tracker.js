'use strict';
/*
  Taulun tunnistus ja seuranta värien perusteella (ilman kirjastoja).

  Lähtöarvauksena on nykyinen homografia Hb (taulu mm → kuva 0–1). Sen avulla
  tiedetään, missä renkaiden pitäisi näkyä. Kuvasta etsitään:
   - säteittäin tupla- ja triplarenkaan sekä bullin punavihreiden alueiden reunat
     (määräävät taulun koon, paikan ja kallistuksen)
   - renkaita pitkin sektorirajat, joissa väri vaihtuu punaisesta vihreään
     (määräävät kierron)
  Löydetyistä pisteistä (satoja) sovitetaan uusi homografia pienimmän neliösumman
  menetelmällä, ja huonosti sopivat pisteet hylätään.

  Käyttää app.js:n funktioita ap(), solve() ja inv3(), joita kutsutaan vasta ajon aikana.
*/
const Tracker = (() => {
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });
  let data = null, W = 0, H = 0;

  // Kopioi kuvalähteen alue rect = [sx, sy, sw, sh] (oletus: koko kuva) pienennettynä työcanvakseen ja lue pikselit.
  function grab(src, rect) {
    const fw = src.videoWidth || src.naturalWidth || src.width, fh = src.videoHeight || src.naturalHeight || src.height;
    const [sx, sy, sw, sh] = rect || [0, 0, fw, fh];
    if (!sw || !sh) return false;
    const s = Math.min(1, 960 / Math.max(sw, sh));
    W = Math.round(sw * s); H = Math.round(sh * s);
    if (work.width !== W || work.height !== H) { work.width = W; work.height = H; }
    wctx.drawImage(src, sx, sy, sw, sh, 0, 0, W, H);
    data = wctx.getImageData(0, 0, W, H).data;
    return true;
  }

  // Pikselin luokka: -1 = kuvan ulkopuolella, 0 = muu (musta/beige/tausta), 1 = punainen, 2 = vihreä
  function cls(u, v) {
    const x = Math.floor(u * W), y = Math.floor(v * H);
    if (x < 0 || y < 0 || x >= W || y >= H) return -1;
    const i = (y * W + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (mx < 35 || d < 0.28 * mx) return 0;          // tumma tai harmaa/vaalea
    let h;
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 25 || h > 335) return 1;
    if (h > 75 && h < 175) return 2;
    return 0;
  }

  // Näytteet säteen suuntaan kulmassa th (rad): palauttaa värillisen jakson [sisäreuna, ulkoreuna] mm,
  // joka on lähimpänä odotettua väliä [eLo, eHi]. allowStart: jakso saa alkaa ikkunan alusta (bull).
  const STEP = 0.5;
  function radialRun(Hb, th, rLo, rHi, eLo, eHi, allowStart) {
    const s = Math.sin(th), c = Math.cos(th), n = Math.round((rHi - rLo) / STEP) + 1;
    const col = new Array(n);
    for (let k = 0; k < n; k++) {
      const r = rLo + k * STEP, [u, v] = ap(Hb, r * s, -r * c), q = cls(u, v);
      if (q < 0) return null;
      col[k] = q > 0;
    }
    for (let k = 1; k < n - 1; k++) if (!col[k] && col[k - 1] && col[k + 1]) col[k] = true;  // yksittäiset aukot umpeen
    const want = eHi - eLo;
    let best = null, bestCost = Infinity;
    for (let k = 0; k < n; k++) {
      if (!col[k] || (k > 0 && col[k - 1])) continue;
      let e = k; while (e + 1 < n && col[e + 1]) e++;
      if ((k === 0 && !allowStart) || e === n - 1) continue;     // jakso katkeaa ikkunan reunaan
      const a = k === 0 ? rLo : rLo + (k - 0.5) * STEP, b = rLo + (e + 0.5) * STEP, len = b - a;
      if (len < 0.4 * want || len > 2.2 * want) continue;
      const cost = Math.abs(a - eLo) + Math.abs(b - eHi);
      if (cost < bestCost) { bestCost = cost; best = [a, b]; }
    }
    return best;
  }

  // Sektorirajan haku renkaan keskisäteellä r: missä väri vaihtuu punainen ↔ vihreä kulman bDeg lähellä.
  function boundary(Hb, r, bDeg) {
    const span = 8, step = 0.25, n = Math.round(2 * span / step) + 1, lab = new Array(n);
    for (let k = 0; k < n; k++) {
      const a = (bDeg - span + k * step) * Math.PI / 180, [u, v] = ap(Hb, r * Math.sin(a), -r * Math.cos(a));
      lab[k] = cls(u, v);
      if (lab[k] < 0) return null;
    }
    let bestK = -1, bestS = 0;
    for (const [cL, cR] of [[1, 2], [2, 1]]) {
      let left = 0, right = 0;
      for (let k = 0; k < n; k++) if (lab[k] === cR) right++;
      for (let k = 1; k < n; k++) {        // raja ennen näytettä k
        if (lab[k - 1] === cL) left++;
        if (lab[k - 1] === cR) right--;
        if (left < 0.4 * k || right < 0.4 * (n - k)) continue;
        if (left + right > bestS) { bestS = left + right; bestK = k; }
      }
    }
    if (bestK < 0 || bestS < 0.7 * n) return null;
    return bDeg - span + (bestK - 0.5) * step;
  }

  // Kerää vastinpisteet [taulu x, taulu y, kuva u, kuva v, tyyppi, oikea säde (r/b) tai sektorirajan kulma (t)]
  function collect(Hb) {
    const P = [];
    const add = (rTrue, th, rFound, type) => {
      const s = Math.sin(th), c = Math.cos(th), [u, v] = ap(Hb, rFound * s, -rFound * c);
      P.push([rTrue * s, -rTrue * c, u, v, type, rTrue]);
    };
    for (let i = 0; i < 20; i++) {
      for (const off of [-5, 0, 5]) {
        const th = (18 * i + off) * Math.PI / 180;
        let run = radialRun(Hb, th, 135, 195, 162, 170);
        if (run) { add(162, th, run[0], 'r'); add(170, th, run[1], 'r'); }
        run = radialRun(Hb, th, 80, 126, 99, 107);
        if (run) { add(99, th, run[0], 'r'); add(107, th, run[1], 'r'); }
        run = radialRun(Hb, th, 0, 32, 0, 15.9, true);
        if (run) add(15.9, th, run[1], 'b');
      }
      const bDeg = 9 + 18 * i;
      for (const r of [166, 103]) {
        const a = boundary(Hb, r, bDeg);
        if (a === null) continue;
        // Kuvapiste löydetystä kulmasta, taulupiste oikealta sektorirajalta.
        const af = a * Math.PI / 180, t = bDeg * Math.PI / 180, [u, v] = ap(Hb, r * Math.sin(af), -r * Math.cos(af));
        P.push([r * Math.sin(t), -r * Math.cos(t), u, v, 't', t]);
      }
    }
    return P;
  }

  // Käyrän normaali kuvassa (pikseliyksiköissä) pisteen p kohdalla nykyisellä arviolla Hm:
  // rengaspisteelle säteen suunta, sektorirajapisteelle kehän suunta.
  function normal(Hm, p) {
    const r = Math.hypot(p[0], p[1]), th = Math.atan2(p[0], -p[1]);
    let a, b;
    if (p[4] === 't') {
      const d = 0.01; a = ap(Hm, r * Math.sin(th - d), -r * Math.cos(th - d)); b = ap(Hm, r * Math.sin(th + d), -r * Math.cos(th + d));
    } else {
      a = ap(Hm, (r - 1) * Math.sin(th), -(r - 1) * Math.cos(th)); b = ap(Hm, (r + 1) * Math.sin(th), -(r + 1) * Math.cos(th));
    }
    const nx = (b[0] - a[0]) * W, ny = (b[1] - a[1]) * H, l = Math.hypot(nx, ny) || 1;
    return [nx / l, ny / l];
  }

  // Homografia pienimmällä neliösummalla (taulun koordinaatit skaalattu, jotta yhtälöt ovat hyvin ehdollisia).
  // Jos Hm annetaan, käytetään piste–käyrä-virhettä: jokaisesta pisteestä vain käyrän normaalin suuntainen osa.
  function fitH(P, Hm) {
    const k = 1 / 170, M = Array.from({ length: 8 }, () => new Array(8).fill(0)), y = new Array(8).fill(0);
    const acc = (row, t) => { for (let a = 0; a < 8; a++) { y[a] += row[a] * t; for (let b = 0; b < 8; b++) M[a][b] += row[a] * row[b]; } };
    for (const p of P) {
      const [bx, by, u, v] = p, x = bx * k, z = by * k;
      const ru = [x, z, 1, 0, 0, 0, -u * x, -u * z], rv = [0, 0, 0, x, z, 1, -v * x, -v * z];
      if (Hm) {
        const [nx, ny] = normal(Hm, p), a = nx * W, b = ny * H;
        acc(ru.map((t, i) => a * t + b * rv[i]), a * u + b * v);
      } else {
        acc(ru, u); acc(rv, v);
      }
    }
    const h = solve(M, y);
    if (h.some(t => !isFinite(t))) return null;
    return [h[0] * k, h[1] * k, h[2], h[3] * k, h[4] * k, h[5], h[6] * k, h[7] * k, 1];
  }
  const errPx = (Hm, p) => { const [u, v] = ap(Hm, p[0], p[1]); return Math.hypot((u - p[2]) * W, (v - p[3]) * H); };

  // Päivitä vastinpisteiden taulukoordinaatit uuden arvion mukaan: rengasreunan piste rajoittaa vain
  // etäisyyttä keskipisteestä (kulma otetaan arviosta) ja sektorirajan piste vain kulmaa (säde arviosta).
  // Näin säteittäiset pisteet eivät lukitse kiertoa, vaan kierron määräävät sektorirajat.
  function relabel(P, Hm) {
    const Hn = inv3(Hm);
    for (const p of P) {
      const [bx, by] = ap(Hn, p[2], p[3]), r = Math.hypot(bx, by), th = Math.atan2(bx, -by);
      if (p[4] === 't') { p[0] = r * Math.sin(p[5]); p[1] = -r * Math.cos(p[5]); }
      else { p[0] = p[5] * Math.sin(th); p[1] = -p[5] * Math.cos(th); }
    }
  }

  function robustFit(P) {
    if (P.length < 16) return null;
    // Ilman sektorirajoja kierto jäisi auki, joten silloin pidetään alkuperäiset kulmat (= kierto ennallaan).
    const free = P.filter(p => p[4] === 't').length >= 6;
    let use = P, Hm = fitH(use);
    for (let it = 0; it < 5 && Hm; it++) {
      if (free) relabel(P, Hm);
      // Poikkeavat pisteet karsitaan tyypeittäin, jotta harvat sektorirajapisteet eivät huku rengaspisteisiin.
      const e = P.map(p => errPx(Hm, p)), thr = {};
      for (const t of ['r', 'b', 't']) {
        const s = e.filter((x, i) => P[i][4] === t).sort((a, b) => a - b);
        thr[t] = s.length ? Math.max(1.5, 3 * s[s.length >> 1]) : 0;
      }
      use = P.filter((p, i) => e[i] < thr[p[4]]);
      if (use.length < 16) return null;
      const nT = use.filter(p => p[4] === 't').length;
      Hm = fitH(use, free && nT >= 6 ? Hm : null);
    }
    if (!Hm) return null;
    const rms = Math.sqrt(use.reduce((s, p) => s + errPx(Hm, p) ** 2, 0) / use.length);
    return { H: Hm, inliers: use, rms };
  }

  // Järkevyystarkistus: taulun keskipiste kuvassa ja koko vähintään 30 px.
  function sane(Hm) {
    const [cu, cv] = ap(Hm, 0, 0), [tu, tv] = ap(Hm, 0, -170), [ru, rv] = ap(Hm, 170, 0);
    const a = Math.hypot((tu - cu) * W, (tv - cv) * H), b = Math.hypot((ru - cu) * W, (rv - cv) * H);
    return cu > 0 && cu < 1 && cv > 0 && cv < 1 && a > 30 && b > 30 && a / b < 6 && b / a < 6;
  }

  // Väritarkistus: perinteisessä taulussa 20-sektorin tupla ja tripla ovat punaisia, ja värit vuorottelevat.
  // Palauttaa [oikein, väärin päin] -näytteiden määrät.
  function parity(Hm) {
    let good = 0, bad = 0;
    for (let i = 0; i < 20; i++) {
      const a = 18 * i * Math.PI / 180, want = i % 2 === 0 ? 1 : 2;
      for (const r of [166, 103]) {
        const [u, v] = ap(Hm, r * Math.sin(a), -r * Math.cos(a)), q = cls(u, v);
        if (q === want) good++; else if (q === 3 - want) bad++;
      }
    }
    return [good, bad];
  }
  // Kierrä taulun koordinaatistoa yhden sektorin (18°) verran: Hm ∘ kierto.
  function rotate18(Hm) {
    const c = Math.cos(Math.PI / 10), s = Math.sin(Math.PI / 10), m = Hm;
    const r = [m[0] * c + m[1] * s, -m[0] * s + m[1] * c, m[2],
               m[3] * c + m[4] * s, -m[3] * s + m[4] * c, m[5],
               m[6] * c + m[7] * s, -m[6] * s + m[7] * c, m[8]];
    return r.map(x => x / r[8]);
  }
  // Suurin muutos pikseleinä kalibrointipisteissä kahden homografian välillä.
  function shift(A, B) {
    let m = 0;
    for (const [x, y] of BP) { const [a, b] = ap(A, x, y), [c, d] = ap(B, x, y); m = Math.max(m, Math.hypot((a - c) * W, (b - d) * H)); }
    return m;
  }

  /**
   * Tarkenna homografia viimeksi kaapatusta kuvasta (ks. grab). Iteroidaan, kunnes tulos ei enää muutu
   * (enintään maxIter kierrosta). Palauttaa { H, good, inliers, rms, nRot }.
   */
  function refine(Hb0, maxIter = 6) {
    if (!data) return null;
    let Hb = Hb0, res = null, flipped = false;
    for (let i = 0; i < maxIter; i++) {
      const r = robustFit(collect(Hb));
      if (!r || !sane(r.H)) break;
      const d = shift(Hb, r.H);
      Hb = r.H; res = r;
      const [pg, pb] = parity(Hb);
      if (!flipped && pb > pg && pb >= 10) { Hb = rotate18(Hb); flipped = true; res = null; continue; }
      if (d < 0.3) break;
    }
    if (!res) return { H: Hb0, good: false, inliers: [], rms: Infinity, nRot: 0 };
    const nRot = res.inliers.filter(p => p[4] === 't').length;
    const [pg, pb] = parity(res.H);
    const good = res.inliers.length >= 80 && nRot >= 6 && res.rms < 3 && pg >= 2 * pb;
    return { H: res.H, good, inliers: res.inliers, rms: res.rms, nRot };
  }

  // grab(src): kaappaa kehys (yhteinen seurannalle ja nuolen tunnistukselle), frame(): kaapatun kehyksen pikselit
  return { grab, refine, shift, frame: () => ({ data, W, H }) };
})();
