'use strict';
/*
  Nuolen tunnistus erotuskuvasta (ilman kirjastoja).

  1. Joka kehyksellä kamerakuva "suoristetaan" ylhäältä katsotuksi tauluksi homografian Hb avulla
     (1,5 mm / pikseli). Koska seuranta pitää Hb:n ajan tasalla, kameran pieni liike ei näy erotuksena.
  2. Kun kuva on ollut hetken liikkumatta, sitä verrataan vertailukuvaan. Uusi nuolen kokoinen alue = nuoli.
     Vertailukuva päivitetään jokaisen tapahtuman jälkeen, joten taulussa jo olevat nuolet eivät häiritse.
  3. Kärki: kamera kuvaa sivusta, joten taulun pinnasta koholla oleva runko ja siivet näkyvät suoristetussa
     kuvassa venyneinä poispäin kameran kohdasta. Kärki on alueen se pää, joka on lähimpänä kameran kohtaa
     (kameran paikka lasketaan homografiasta oletetulla polttovälillä). Jos runko ei erotu taustasta (tumma
     runko mustalla), kuljetaan tikan linjaa kameran kohtaa kohti: tummalla alustalla tikka voi olla piilossa,
     vaalealla tai värikkäällä se näkyisi. Näkyvissä vain sulka -> kärki on linjan tummalla välillä (poissulku).
  4. Odotustila (vuoro päättynyt): nuolia ei raportoida, vaan odotetaan, että taulu näyttää taas samalta kuin
     vuoron alussa (tikat poistettu).

  Käyttää tracker.js:n kaappaamaa kehystä (Tracker.frame()) ja app.js:n funktiota ap().
*/
const Detector = (() => {
  const MM = 1.5, RAD = 225, N = Math.round(2 * RAD / MM);   // 300 × 300 pikseliä, säde 225 mm
  const T_HI = 70;               // pikselin muutosraja (RGB-erojen summa)
  const T_LO = 45;               // matalampi raja ohuen kärjen etsintään jo löydetyn nuolen vierestä
  const MOTION = 30;             // näin monta muuttunutta pikseliä peräkkäisissä kehyksissä = liikettä
  const STILL = 3;               // näin monta liikkumatonta kehystä ennen vertailua
  const MIN_AREA = 40;           // pienin nuoli (pikseleinä, 1 px = 2,25 mm²)
  const MAX_AREA = 5000;         // tätä suurempi muutos ei ole yksi nuoli (käsi, valaistus, kamera siirtyi)
  const CLEAR_AREA = 80;         // näin pieni ero vuoron alun kuvaan = tikat poistettu

  const inside = new Uint8Array(N * N);
  const BX = new Float32Array(N), BY = new Float32Array(N);
  for (let i = 0; i < N; i++) { BX[i] = -RAD + (i + 0.5) * MM; BY[i] = BX[i]; }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) inside[j * N + i] = Math.hypot(BX[i], BY[j]) <= RAD ? 1 : 0;

  let ref = null, base = null, prev = null, still = 0, waiting = false, zoom = 1;
  const old = new Uint8Array(N * N); let nDarts = 0;   // vuoron aiempien nuolten alueet ja määrä
  // Diagnostiikka: viimeisimmät luvut ja muutosmaski (näytetään pelinäkymässä, jos valittu)
  const stats = { motion: 0, still: 0, area: 0, last: '', mask: null };

  // Suoristettu RGB-kuva taulusta (bilineaarinen näytteistys). Kuvan ulkopuolelle osuvat pikselit merkitään.
  function rectify(Hb) {
    const { data, W, H } = Tracker.frame();
    const out = new Uint8ClampedArray(N * N * 3), ok = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      const by = BY[j];
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        if (!inside[idx]) continue;
        const bx = BX[i], w = Hb[6] * bx + Hb[7] * by + 1;
        const x = (Hb[0] * bx + Hb[1] * by + Hb[2]) / w * W - 0.5, y = (Hb[3] * bx + Hb[4] * by + Hb[5]) / w * H - 0.5;
        const x0 = Math.floor(x), y0 = Math.floor(y);
        if (x0 < 0 || y0 < 0 || x0 + 1 >= W || y0 + 1 >= H) continue;
        const fx = x - x0, fy = y - y0, a = (y0 * W + x0) * 4, b = a + 4, c = a + W * 4, d = c + 4, o = idx * 3;
        for (let k = 0; k < 3; k++) {
          out[o + k] = (data[a + k] * (1 - fx) + data[b + k] * fx) * (1 - fy) + (data[c + k] * (1 - fx) + data[d + k] * fx) * fy;
        }
        ok[idx] = 1;
      }
    }
    return { px: out, ok };
  }

  // Muutosmaski a vs b. Kirkkausero (esim. automaattivalotus) tasataan koko kuvan keskiarvolla.
  // Pikseli on muuttunut vain, jos se eroaa KAIKISTA b:n 3×3-naapuruston pikseleistä: näin seurannan
  // pieni värinä (alle 1 pikseli) ei näy taulun terävissä reunoissa muutoksena.
  function diff(a, b, T = T_HI) {
    let sa = 0, sb = 0;
    for (let idx = 0; idx < N * N; idx += 7) {
      if (!a.ok[idx] || !b.ok[idx]) continue;
      const o = idx * 3; sa += a.px[o] + a.px[o + 1] + a.px[o + 2]; sb += b.px[o] + b.px[o + 1] + b.px[o + 2];
    }
    const g = sb > 0 ? sa / sb : 1, m = new Uint8Array(N * N), A = a.px, B = b.px;
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const idx = j * N + i;
      if (!a.ok[idx] || !b.ok[idx]) continue;
      const o = idx * 3, r = A[o], gg = A[o + 1], bl = A[o + 2];
      let best = Infinity;
      for (let dj = -1; dj <= 1 && best > T; dj++) for (let di = -1; di <= 1; di++) {
        const q = idx + dj * N + di;
        if (!b.ok[q]) continue;
        const p = q * 3, e = Math.abs(r - g * B[p]) + Math.abs(gg - g * B[p + 1]) + Math.abs(bl - g * B[p + 2]);
        if (e < best) { best = e; if (best <= T) break; }
      }
      if (best > T && best !== Infinity) m[idx] = 1;
    }
    return m;
  }
  const count = m => { let n = 0; for (let i = 0; i < m.length; i++) n += m[i]; return n; };

  // Avaus (eroosio + dilaatio 3×3): poistaa yksittäiset kohinapisteet ja ohuet reunaviivat.
  function morph(m, erode) {
    const out = new Uint8Array(N * N);
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      let s = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) s += m[(j + dj) * N + i + di];
      out[j * N + i] = erode ? (s === 9 ? 1 : 0) : (s > 0 ? 1 : 0);
    }
    return out;
  }
  const open = m => morph(morph(m, true), false);

  // Yhtenäiset alueet (4-naapurusto), joissa vähintään minSize pikseliä. Palauttaa pikseli-indeksilistat.
  function components(m, minSize) {
    const seen = new Uint8Array(N * N), out = [];
    for (let s = 0; s < N * N; s++) {
      if (!m[s] || seen[s]) continue;
      const comp = [], stack = [s]; seen[s] = 1;
      while (stack.length) {
        const p = stack.pop(); comp.push(p);
        const i = p % N, j = (p - i) / N;
        for (const q of [i > 0 ? p - 1 : -1, i < N - 1 ? p + 1 : -1, j > 0 ? p - N : -1, j < N - 1 ? p + N : -1]) {
          if (q >= 0 && m[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
      if (comp.length >= minSize) out.push(comp);
    }
    return out;
  }
  // Merkitse alue (laajennettuna r pikseliä) maskiin.
  function paint(mask, comp, r) {
    for (const p of comp) {
      const i = p % N, j = (p - i) / N;
      for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
        const ii = i + di, jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < N && jj < N) mask[jj * N + ii] = 1;
      }
    }
  }

  // Kasvata avauksella siistitty alue takaisin raakamaskiin (enintään `depth` pikseliä), jotta ohut kärki,
  // jonka avaus poisti, tulee mukaan.
  function grow(comp, raw, depth = 8) {
    const inC = new Uint8Array(N * N); for (const p of comp) inC[p] = 1;
    let front = comp.slice(); const all = comp.slice();
    for (let d = 0; d < depth && front.length; d++) {
      const next = [];
      for (const p of front) {
        const i = p % N, j = (p - i) / N;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
          const q = jj * N + ii;
          if (raw[q] && !inC[q]) { inC[q] = 1; next.push(q); all.push(q); }
        }
      }
      front = next;
    }
    return all;
  }

  // Kameran kohta taulun tasossa (mm): homografian hajotelma H = K [r1 r2 t], polttoväli oletettu.
  function cameraFoot(Hb) {
    // Polttoväli: tyypillinen puhelimen pääkamera (~0,8 × kuvan leveys) kerrottuna zoomilla.
    const { W, H } = Tracker.frame(), f = 0.8 * Math.max(W, H) * zoom, cx = W / 2, cy = H / 2;
    const r0 = [Hb[0] * W, Hb[1] * W, Hb[2] * W], r1 = [Hb[3] * H, Hb[4] * H, Hb[5] * H], r2 = [Hb[6], Hb[7], Hb[8]];
    const B = [0, 1, 2].map(c => [(r0[c] - cx * r2[c]) / f, (r1[c] - cy * r2[c]) / f, r2[c]]);  // sarakkeet b1, b2, b3
    const norm = v => Math.hypot(v[0], v[1], v[2]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const l = 2 / (norm(B[0]) + norm(B[1])), c1 = B[0].map(x => x * l), c2 = B[1].map(x => x * l), t = B[2].map(x => x * l);
    const fx = -dot(c1, t), fy = -dot(c2, t);
    return isFinite(fx) && isFinite(fy) ? [fx, fy] : null;
  }

  // Kärki: alueen pikselit, jotka ovat lähimpänä kameran kohtaa F (keskiarvo lähimmistä 3 %:sta).
  function findTip(comp, F) {
    const P = comp.map(p => { const i = p % N; return [BX[i], BY[(p - i) / N]]; });
    if (!F) {   // varalla: alueen keskipiste
      const s = P.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]);
      return [s[0] / P.length, s[1] / P.length];
    }
    const dist = p => Math.hypot(p[0] - F[0], p[1] - F[1]);
    P.sort((a, b) => dist(a) - dist(b));
    // Sivusuuntainen paikka: lähimpien 3 %:n keskiarvo. Etäisyys kamerasta: toiseksi lähin pikseli
    // (yksi kohinapikseli ei siirrä tulosta) miinus puoli pikseliä (pikselin reuna, ei keskipiste).
    const n = Math.max(3, Math.round(P.length * 0.03)), s = [0, 0];
    for (let k = 0; k < n; k++) { s[0] += P[k][0]; s[1] += P[k][1]; }
    const M = [s[0] / n - F[0], s[1] / n - F[1]], l = Math.hypot(M[0], M[1]) || 1;
    const d = dist(P[Math.min(1, P.length - 1)]) - MM / 2;
    return [F[0] + M[0] / l * d, F[1] + M[1] / l * d];
  }

  const toXY = p => { const i = p % N; return [BX[i], BY[(p - i) / N]]; };
  const pix = (x, y) => {
    const i = Math.floor((x + RAD) / MM), j = Math.floor((y + RAD) / MM);
    return i >= 0 && j >= 0 && i < N && j < N ? j * N + i : -1;
  };

  // Kärjen haku tikan linjaa pitkin. Taulun pinnasta koholla olevat osat näkyvät suoristetussa kuvassa
  // poispäin kameran kohdasta F, joten kärki on näkyvän alueen F:n puoleisesta päästä F:ää kohti.
  // Runko voi erottua taustasta huonosti (tumma runko mustalla), joten kuljetaan linjaa F:ää kohti:
  //  - muuttuneet pikselit linjan lähellä = tikka näkyy, jäljen pää siirtyy eteenpäin
  //  - tumma alusta ilman muutosta = tikka voi olla piilossa, jatketaan
  //  - vaalea tai värikäs alusta ilman muutosta (vaalea sektori, tripla- tai tuplarengas) = tikka näkyisi
  //    siinä, joten kärki ei ole täällä: lopetetaan (poissulku)
  // Jos jäljen pään jälkeen tulee tumma väli, jossa tikkaa ei näy, kärki on välillä piilossa: kärjeksi
  // välin keskikohta (koko väli on samaa mustaa aluetta, joten pistemäärä on oikea).
  function traceTip(vis, best, lo, F, refImg, curImg) {
    const P = findTip(vis, F);
    if (!F) return P;
    const R = refImg.px, maxc = idx => Math.max(R[idx * 3], R[idx * 3 + 1], R[idx * 3 + 2]);
    // Tumman rajana 40 % vaaleimpien pintojen kirkkaudesta (sopeutuu valaistukseen).
    const hist = new Uint32Array(256); let tot = 0;
    for (let idx = 0; idx < N * N; idx += 3) if (refImg.ok[idx]) { hist[maxc(idx)]++; tot++; }
    let acc = 0, p90 = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= 0.9 * tot) { p90 = v; break; } }
    const darkT = 0.4 * p90;
    const dark = idx => maxc(idx) < darkT;
    // Tikan näkyvän osan (lähinnä sulan) keskiväri: samanvärinen alusta voi myös kätkeä tikan.
    const dc = [0, 0, 0];
    for (const p of best) for (let k = 0; k < 3; k++) dc[k] += curImg.px[p * 3 + k] / best.length;
    const hide = idx => dark(idx) || Math.abs(R[idx * 3] - dc[0]) + Math.abs(R[idx * 3 + 1] - dc[1]) + Math.abs(R[idx * 3 + 2] - dc[2]) < 75;
    // Linjan suunta: kohti F:ää, tai sulan venymän suunta, jos alue on selvästi pitkulainen (tikan kallistus).
    let cx = 0, cy = 0;
    for (const p of best) { const [x, y] = toXY(p); cx += x; cy += y; }
    cx /= best.length; cy /= best.length;
    let ux = F[0] - cx, uy = F[1] - cy; const L = Math.hypot(ux, uy);
    if (L < 30) return P;
    ux /= L; uy /= L;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of best) { const [x, y] = toXY(p), dx = x - cx, dy = y - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
    const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr - l1;
    // (ei, jos alue leikkautuu suoristetun kuvan reunaan: leikattu pala ei kerro suuntaa)
    const clipped = best.some(p => { const [x, y] = toXY(p); return Math.hypot(x, y) > RAD - 4; });
    if (!clipped && l1 > 4 * Math.max(l2, 1e-6)) {          // pituus/leveys > 2
      let ex = sxy, ey = l1 - sxx;
      if (Math.hypot(ex, ey) < 1e-9) { ex = l1 - syy; ey = sxy; }
      const el = Math.hypot(ex, ey); ex /= el; ey /= el;
      if (ex * ux + ey * uy < 0) { ex = -ex; ey = -ey; }
      if (ex * ux + ey * uy > Math.cos(35 * Math.PI / 180)) { ux = ex; uy = ey; }
    }
    // Linja kulkee alueen keskipisteen kautta (sulka ja runko ovat tikan akselilla) alkaen jäljen pään P
    // kohdalta; sivusuuntainen siirtymä (off) tarkentuu, kun tikkaa löytyy.
    const sP = (P[0] - cx) * ux + (P[1] - cy) * uy, O = clipped ? P : [cx + sP * ux, cy + sP * uy];
    const SMAX = Math.min(Math.hypot(F[0] - O[0], F[1] - O[1]) - 5, 200), nb = Math.ceil(SMAX / MM) + 2;
    const bins = Array.from({ length: nb }, () => []);
    const inVis = new Uint8Array(N * N); for (const p of vis) inVis[p] = 1;
    for (let idx = 0; idx < N * N; idx++) {
      if (!lo[idx] || old[idx] || inVis[idx]) continue;
      const [x, y] = toXY(idx), dx = x - O[0], dy = y - O[1], s = dx * ux + dy * uy;
      if (s <= 0 || s > SMAX || Math.abs(dx * uy - dy * ux) > 3 + 0.3 * s) continue;
      bins[Math.floor(s / MM)].push(idx);
    }
    const lat = p => { const [x, y] = toXY(p); return (x - O[0]) * uy - (y - O[1]) * ux; };
    // runs: tummat välit jäljen pään jälkeen [alku, loppu] (mm linjaa pitkin)
    let off = 0, lastVis = 0, runs = [[0, 0]], inDark = true, light = 0, lightGap = false; const ext = [];
    for (let b = 0; b * MM < SMAX; b++) {
      const s = (b + 0.5) * MM, w = 4 + 0.25 * (s - lastVis);
      const near = bins[b].filter(p => Math.abs(lat(p) - off) <= w);
      const prevN = b > 0 ? bins[b - 1].filter(p => Math.abs(lat(p) - off) <= w).length : 0;
      if (near.length && near.length + prevN >= 2) {   // tikka näkyy (ei yksittäinen kohinapiste)
        off = near.reduce((a, p) => a + lat(p), 0) / near.length;
        lastVis = s; runs = [[s, s]]; inDark = true; light = 0; lightGap = false; ext.push(...near); continue;
      }
      const x = O[0] + s * ux + off * uy, y = O[1] + s * uy - off * ux, idx = pix(x, y);
      if (idx < 0 || !refImg.ok[idx]) break;
      if (dark(idx)) { if (inDark) runs[runs.length - 1][1] = s; else runs.push([s, s]); inDark = true; light = 0; }
      else if (hide(idx)) { inDark = false; light = 0; }  // tikan (sulan) värinen alusta: ei ratkaise
      else {                                         // vaalea: tikka näkyisi tässä
        inDark = false; if (++light >= 2 && runs.length === 1) lightGap = true;
        if (light >= 3) break;                       // yli 3 mm vaaleaa ilman tikkaa: ei pelkkä lanka
      }
    }
    const all = ext.length ? vis.concat(ext) : vis, T = ext.length ? findTip(all, F) : P;
    // Kärki on ensimmäisellä tummalla välillä (sulan värisen alueen takana vain, jos jälki loppuu siihen).
    const r0 = runs[0], hid = r0[1] - r0[0] >= 3 ? r0 : r0[1] - r0[0] < MM && !lightGap && runs[1] && runs[1][1] - runs[1][0] >= 3 ? runs[1] : null;
    if (!hid) return T;
    // Kapea jälki (kärki tai runko näkyy) tai tikka näkyy tummalla alustalla: jäljen pää on kärki.
    // Sulka on leveä, joten sen pää mustalla ei kelpaa tähän.
    let onDark = 0, lmin = Infinity, lmax = -Infinity;
    for (const p of all) {
      const [x, y] = toXY(p), dx = x - T[0], dy = y - T[1], s = dx * ux + dy * uy;
      if (s > 2 || s < -6) continue;
      const l = dx * uy - dy * ux; lmin = Math.min(lmin, l); lmax = Math.max(lmax, l);
      if (dark(p)) onDark++;
    }
    if (lmax - lmin < 10 || (onDark >= 2 && lmax - lmin < 15)) return T;
    stats.hidden = hid[1] - hid[0];
    const sm = (hid[0] + hid[1]) / 2;
    return [O[0] + sm * ux + off * uy, O[1] + sm * uy - off * ux];
  }

  /**
   * Käsittele viimeksi kaapattu kehys (Tracker.grab) homografialla Hb. Palauttaa tapahtuman tai null:
   *  { type: 'dart', x, y, area, pts }  uusi nuoli, kärki taulun koordinaateissa (mm)
   *  { type: 'clear', midTurn }         taulu on taas kuin vuoron alussa (tikat poistettu); midTurn = ei
   *                                     odotustilassa, eli tikat vedettiin pois ennen kuin vuoro päättyi
   *  { type: 'scene', area }            iso muutos (käsi, valaistus); vertailukuva päivitettiin
   *
   * Useampi nuoli taulussa: vuoron aiempien nuolten alueet muistetaan (old). Muutos, joka on pääosin
   * vanhan nuolen kohdalla (uusi nuoli tönäisi sitä), ei ole uusi nuoli. Muutos, jossa taulu näyttää taas
   * vuoron alun kuvalta (nuoli putosi tai vedettiin pois), ei myöskään ole uusi nuoli.
   */
  function tick(Hb) {
    const cur = rectify(Hb);
    if (!prev) { prev = cur; return null; }
    // Liike = muutos edelliseen kehykseen; avaus poistaa kohdistusvärinän ohuet reunaviivat.
    const mm = open(diff(cur, prev)), motion = count(mm);
    stats.motion = motion; stats.mask = mm;
    prev = cur;
    if (motion > MOTION) { still = 0; stats.still = 0; return null; }
    still++; stats.still = still;
    if (!ref) { if (still >= STILL) { ref = cur; if (!base) setBase(cur); } return null; }
    if (still < STILL) return null;

    if (waiting) {
      const cm = open(diff(cur, base)), ca = count(cm);
      stats.area = ca; stats.mask = cm;
      if (ca < CLEAR_AREA) { waiting = false; ref = cur; setBase(cur); stats.last = 'tikat poistettu'; return { type: 'clear', midTurn: false }; }
      ref = cur;
      return null;
    }
    const ref0 = ref, raw = diff(cur, ref), m = open(raw), area = count(m);
    stats.area = area; stats.mask = raw;
    // Ei uutta nuolta: vertailukuvaksi aina tuorein vakaa kuva (seuraa valaistusta ja kameran pientä liikettä).
    if (area < MIN_AREA) { ref = cur; return null; }
    // Vuoron tikat vedettiin pois (tai putosivat) ennen kuin vuoro päättyi: taulu on taas kuin vuoron alussa.
    const baseRaw = diff(cur, base);
    if (nDarts > 0 && count(open(baseRaw)) < CLEAR_AREA) {
      ref = cur; setBase(cur); stats.last = 'tikat poistettu kesken vuoron';
      return { type: 'clear', midTurn: true };
    }
    ref = cur;
    if (area > MAX_AREA) { stats.last = 'iso muutos ' + area; return { type: 'scene', area }; }
    // Ehdokkaat: muutosalueet, jotka eivät ole pääosin vanhan nuolen kohdalla eivätkä katoamisia.
    let best = null, why = 'hajanainen muutos ' + area; const cands = [];
    for (const c of components(m, 10)) {
      let onOld = 0, gone = 0;
      for (const p of c) { onOld += old[p]; if (!baseRaw[p]) gone++; }
      if (onOld > 0.5 * c.length) { why = 'vanha nuoli liikkui'; continue; }
      if (gone > 0.6 * c.length) { why = 'nuoli poistui'; continue; }
      cands.push(c);
      if (c.length >= MIN_AREA && (!best || c.length > best.length)) best = c;
    }
    if (!best) { stats.last = why; return null; }
    // Tikka voi jakautua useaksi alueeksi, jos osa siitä on taustan värinen (esim. punainen sulka
    // punaisen renkaan päällä): yhdistetään enintään ~10 mm:n päässä olevat alueet.
    cands.splice(cands.indexOf(best), 1);
    for (let merged = true; merged;) {
      merged = false;
      const near = new Uint8Array(N * N); paint(near, best, 7);
      for (let k = 0; k < cands.length; k++) {
        const c = cands[k];
        if (!c.some(p => near[p])) continue;
        best = best.concat(c); cands.splice(k, 1); merged = true; break;
      }
    }
    // Kärki etsitään vain uuden nuolen pikseleistä (ei vanhan nuolen kohdalta, jos alueet koskettavat).
    // Ohut kärki voi erottua taustasta heikosti (esim. hopeinen kärki beigellä): kasvatetaan aluetta
    // matalammalla kynnyksellä, mutta vain löydetyn nuolen vierestä.
    const lo = diff(cur, ref0, T_LO), F = cameraFoot(Hb);
    const tipPix = grow(best, lo).filter(p => !old[p]);
    stats.hidden = 0;
    const [x, y] = traceTip(tipPix.length >= 3 ? tipPix : best, best, lo, F, ref0, cur);
    paint(old, best, 2); nDarts++;
    stats.last = 'nuoli ' + best.length + (stats.hidden ? ', kärki piilossa' : '');
    const pts = [];
    for (let k = 0; k < best.length; k += Math.max(1, Math.floor(best.length / 300))) {
      const p = best[k], i = p % N; pts.push([BX[i], BY[(p - i) / N]]);
    }
    return { type: 'dart', x, y, area: best.length, pts };
  }
  // Uuden vuoron alku: tyhjän taulun kuva ja vuoron nuolten muisti nollataan.
  function setBase(img) { base = img; old.fill(0); nDarts = 0; }

  return {
    tick,
    // Unohda vertailukuva (näkymä vaihtui). Vuoron alun kuva (base) säilyy, koska suoristettu kuva
    // ei riipu kameran paikasta.
    reset() { ref = prev = null; still = 0; },
    // Kaikki alusta (uusi peli tai uusi kalibrointi).
    fullReset() { ref = prev = null; setBase(null); still = 0; waiting = false; },
    // Vuoro päättyi: älä raportoi nuolia ennen kuin tikat on poistettu.
    setWaiting(w) { waiting = w; },
    // Jatka samaa vuoroa (Kumoa): nykyinen kuva on vertailukuva, vuoron alun kuva säilyy.
    resume() { waiting = false; if (prev) ref = prev; },
    // Käyttäjä kuittasi tikat poistetuiksi: nykyinen kuva on uuden vuoron alku.
    markCleared() { waiting = false; if (prev) { ref = prev; setBase(prev); } },
    // Kameran zoom (vaikuttaa polttovälin arvioon kärjen päättelyssä).
    setZoom(z) { zoom = z || 1; },
    get waiting() { return waiting; },
    stats, N, MIN_AREA, MOTION, STILL,
  };
})();
