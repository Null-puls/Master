/* NullPuls Master – audio engine (pure JS, runs in a Web Worker or Node). */
(function (root) {
  'use strict';
  const LOG10 = Math.log(10);
  const dbToLin = d => Math.exp(d * LOG10 / 20);
  const linToDb = x => 20 * Math.log(Math.max(x, 1e-12)) / LOG10;

  /* ---------- biquads (RBJ cookbook) ---------- */
  function biquad(type, f0, fs, Q, gainDb) {
    const w0 = 2 * Math.PI * f0 / fs, cw = Math.cos(w0), sw = Math.sin(w0);
    const A = Math.pow(10, (gainDb || 0) / 40);
    let b0, b1, b2, a0, a1, a2, alpha;
    switch (type) {
      case 'highpass':
        alpha = sw / (2 * Q);
        b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'lowpass':
        alpha = sw / (2 * Q);
        b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'bandpass':
        alpha = sw / (2 * Q);
        b0 = alpha; b1 = 0; b2 = -alpha;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'peak':
        alpha = sw / (2 * Q);
        b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
      case 'lowshelf': {
        alpha = sw / (2 * Q); const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw);
        b2 = A * ((A + 1) - (A - 1) * cw - s); a0 = (A + 1) + (A - 1) * cw + s;
        a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break;
      }
      case 'highshelf': {
        alpha = sw / (2 * Q); const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw);
        b2 = A * ((A + 1) + (A - 1) * cw - s); a0 = (A + 1) - (A - 1) * cw + s;
        a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; break;
      }
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  function runBiquad(x, c, out) {
    out = out || x;
    let z1 = 0, z2 = 0;
    const { b0, b1, b2, a1, a2 } = c;
    for (let i = 0, n = x.length; i < n; i++) {
      const v = x[i], y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b2 * v - a2 * y;
      out[i] = y;
    }
    return out;
  }

  /* ---------- loudness (ITU-R BS.1770-4 / EBU R128) ---------- */
  function kFilters(fs) {
    return [biquad('highshelf', 1681.974450955533, fs, 0.7071752369554196, 3.999843853973347),
            biquad('highpass', 38.13547087602444, fs, 0.5003270373238773)];
  }
  // returns per-100ms mean-square sums (summed over channels) of K-weighted signal
  function kBlocks(chs, fs) {
    const step = Math.round(fs / 10), n = chs[0].length, nb = Math.floor(n / step);
    const sums = new Float64Array(nb);
    const tmp = new Float32Array(n);
    const [f1, f2] = kFilters(fs);
    for (const ch of chs) {
      runBiquad(ch, f1, tmp); runBiquad(tmp, f2, tmp);
      for (let b = 0; b < nb; b++) {
        let s = 0; const o = b * step;
        for (let i = 0; i < step; i++) { const v = tmp[o + i]; s += v * v; }
        sums[b] += s / step;
      }
    }
    return sums;
  }
  const lk = z => -0.691 + 10 * Math.log(Math.max(z, 1e-20)) / LOG10;
  function loudness(chs, fs) {
    const sb = kBlocks(chs, fs);
    const win = (len, hop) => {
      const out = [];
      for (let i = 0; i + len <= sb.length; i += hop) {
        let s = 0; for (let k = 0; k < len; k++) s += sb[i + k];
        out.push(s / len);
      }
      return out;
    };
    const gated = (zs, rel) => {
      const abs = zs.filter(z => lk(z) > -70);
      if (!abs.length) return { list: [], thr: -70 };
      const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
      const thr = lk(mean) + rel;
      return { list: abs.filter(z => lk(z) > thr), thr };
    };
    const mom = win(4, 1);
    const g = gated(mom, -10);
    const integrated = g.list.length ? lk(g.list.reduce((a, b) => a + b, 0) / g.list.length) : -70;
    const st = win(30, 10);
    const gs = gated(st, -20).list.map(lk).sort((a, b) => a - b);
    const pct = p => gs.length ? gs[Math.min(gs.length - 1, Math.floor(p * (gs.length - 1)))] : 0;
    const lra = gs.length ? pct(0.95) - pct(0.10) : 0;
    // timeline: short-term loudness every 0.5 s (3 s window, centred)
    const timeline = [];
    for (let i = 0; i < sb.length; i += 5) {
      let s = 0, c = 0;
      for (let k = Math.max(0, i - 15); k < Math.min(sb.length, i + 15); k++) { s += sb[k]; c++; }
      timeline.push(Math.max(-60, lk(s / Math.max(c, 1))));
    }
    return { integrated, lra, timeline };
  }

  /* ---------- peaks ---------- */
  let tpTaps = null;
  function tpFilter() {
    if (tpTaps) return tpTaps;
    const L = 4, N = 48; tpTaps = [];
    for (let p = 0; p < L; p++) {
      const t = new Float32Array(N / L);
      for (let k = 0; k < N / L; k++) {
        const m = k * L + p, x = (m - (N - 1) / 2) / L;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * m / (N - 1));
        t[k] = sinc * w;
      }
      tpTaps.push(t);
    }
    return tpTaps;
  }
  function peaks(chs) {
    const taps = tpFilter(), T = taps[0].length;
    let sp = 0, tp = 0, clip = 0;
    for (const ch of chs) {
      const n = ch.length;
      for (let i = 0; i < n; i++) {
        const a = Math.abs(ch[i]);
        if (a > sp) sp = a;
        if (a >= 0.999) clip++;
      }
      const thr = sp * 0.5;
      for (let i = T; i < n; i++) {
        if (Math.abs(ch[i]) < thr && Math.abs(ch[i - T / 2]) < thr) continue;
        for (let p = 0; p < 4; p++) {
          const t = taps[p]; let s = 0;
          for (let k = 0; k < T; k++) s += t[k] * ch[i - k];
          const a = Math.abs(s); if (a > tp) tp = a;
        }
      }
    }
    return { samplePeak: linToDb(sp), truePeak: linToDb(Math.max(tp, sp)), clipped: clip };
  }

  /* ---------- spectrum balance ---------- */
  function balance(chs, fs) {
    const m = new Float32Array(chs[0].length);
    for (const ch of chs) for (let i = 0; i < m.length; i++) m[i] += ch[i] / chs.length;
    const lo = runBiquad(m, biquad('lowpass', 150, fs, 0.7071), new Float32Array(m.length));
    runBiquad(lo, biquad('lowpass', 150, fs, 0.7071));
    const hi = runBiquad(m, biquad('highpass', 4000, fs, 0.7071), new Float32Array(m.length));
    runBiquad(hi, biquad('highpass', 4000, fs, 0.7071));
    let et = 0, el = 0, eh = 0;
    for (let i = 0; i < m.length; i++) { et += m[i] * m[i]; el += lo[i] * lo[i]; eh += hi[i] * hi[i]; }
    et = Math.max(et, 1e-20);
    const low = el / et * 100, high = eh / et * 100;
    return { low, high, mid: Math.max(0, 100 - low - high) };
  }

  /* ---------- dropout detection (short holes in an otherwise running track) ---------- */
  function dropouts(chs, fs) {
    const hop = Math.round(fs * 0.025), n = chs[0].length, nb = Math.floor(n / hop);
    const full = new Float64Array(nb), low = new Float64Array(nb);
    const m = new Float32Array(n);
    for (const ch of chs) for (let i = 0; i < n; i++) m[i] += ch[i] / chs.length;
    const lo = runBiquad(m, biquad('lowpass', 150, fs, 0.7071), new Float32Array(n));
    for (let b = 0; b < nb; b++) {
      let a = 0, c = 0; const o = b * hop;
      for (let i = 0; i < hop; i++) { a += m[o + i] * m[o + i]; c += lo[o + i] * lo[o + i]; }
      full[b] = 10 * Math.log10(a / hop + 1e-12); low[b] = 10 * Math.log10(c / hop + 1e-12);
    }
    const found = [];
    const scan = (lev, kind, minDrop) => {
      const ctx = 40, skip = 6; // ±1 s context, ±150 ms excluded
      let i = ctx;
      while (i < nb - ctx) {
        const near = [];
        for (let k = i - ctx; k < i + ctx; k++) if (Math.abs(k - i) > skip) near.push(lev[k]);
        near.sort((a, b) => a - b);
        const med = near[near.length >> 1];
        if (med > -38 && lev[i] < med - minDrop) {
          let j = i; while (j < nb - ctx && lev[j] < med - minDrop * 0.6) j++;
          const dur = (j - i) * 0.025;
          const before = lev.slice(i - 10, i - 2), after = lev.slice(j + 2, j + 10);
          const avg = a => a.reduce((s, v) => s + v, 0) / Math.max(a.length, 1);
          const sustained = kind !== 'Bass-Aussetzer' ||
            (Math.max(...lev.slice(j, j + 6)) - avg(before) < 6);
          if (sustained && dur >= 0.05 && dur <= 0.8 && avg(before) > med - 8 && avg(after) > med - 8) {
            found.push({ t: i * 0.025, dur, drop: med - Math.min(...lev.slice(i, j)), kind });
          }
          i = j + 4;
        } else i++;
      }
    };
    scan(full, 'Kompletter Aussetzer', 18);
    scan(low, 'Bass-Aussetzer', 20);
    found.sort((a, b) => a.t - b.t);
    const merged = [];
    for (const f of found) {
      const last = merged[merged.length - 1];
      if (last && f.t - (last.t + last.dur) < 0.2) { if (f.kind === 'Kompletter Aussetzer') last.kind = f.kind; continue; }
      merged.push(f);
    }
    return merged.slice(0, 20);
  }

  function analyze(chs, fs, progress) {
    progress && progress(0.1, 'Lautheit messen');
    const L = loudness(chs, fs);
    progress && progress(0.45, 'Spitzenpegel messen');
    const P = peaks(chs);
    progress && progress(0.7, 'Klangbalance');
    const B = balance(chs, fs);
    progress && progress(0.85, 'Aussetzer suchen');
    const D = dropouts(chs, fs);
    return { lufs: L.integrated, lra: L.lra, timeline: L.timeline, truePeak: P.truePeak,
             samplePeak: P.samplePeak, clipped: P.clipped, balance: B, dropouts: D,
             duration: chs[0].length / fs };
  }

  /* ---------- processing ---------- */
  function compressor(chs, fs, s) {
    const T = s.compThr, R = Math.max(1, s.compRatio), W = 6;
    const aA = Math.exp(-1 / (fs * s.compAttack / 1000)), aR = Math.exp(-1 / (fs * s.compRelease / 1000));
    const L = chs[0], Rr = chs[1] || chs[0], n = L.length;
    let env = 0, maxGr = 0, sumGr = 0;
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(L[i]), Math.abs(Rr[i]));
      const xd = 20 * Math.log(x + 1e-9) / LOG10;
      const o = xd - T;
      let gr;
      if (2 * o < -W) gr = 0;
      else if (2 * Math.abs(o) <= W) gr = (1 / R - 1) * (o + W / 2) * (o + W / 2) / (2 * W);
      else gr = (1 / R - 1) * o;
      env = gr < env ? aA * env + (1 - aA) * gr : aR * env + (1 - aR) * gr;
      const g = Math.exp(env * LOG10 / 20);
      L[i] *= g; if (chs[1]) chs[1][i] *= g;
      if (env < maxGr) maxGr = env; sumGr += env;
    }
    return { maxGr: -maxGr, avgGr: -sumGr / n };
  }
  function width(chs, pct) {
    if (chs.length < 2 || Math.abs(pct - 100) < 0.5) return;
    const k = pct / 100, L = chs[0], R = chs[1];
    for (let i = 0; i < L.length; i++) {
      const m = (L[i] + R[i]) / 2, sd = (L[i] - R[i]) / 2 * k;
      L[i] = m + sd; R[i] = m - sd;
    }
  }
  // look-ahead peak limiter, stereo-linked; gain is applied from input to out
  function limit(chs, fs, gainDb, ceilDb, relMs, out) {
    const n = chs[0].length, g0 = dbToLin(gainDb), ceil = dbToLin(ceilDb);
    const La = Math.max(8, Math.round(fs * 0.005));
    const need = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let a = Math.abs(chs[0][i]); if (chs[1]) a = Math.max(a, Math.abs(chs[1][i]));
      a *= g0; need[i] = a > ceil ? ceil / a : 1;
    }
    // sliding minimum over [i, i + 2La]
    const W = 2 * La, mn = new Float32Array(n), dq = new Int32Array(n + W + 1);
    let h = 0, t = 0, j = 0;
    for (let i = 0; i < n; i++) {
      const end = Math.min(n - 1, i + W);
      while (j <= end) { while (t > h && need[dq[t - 1]] >= need[j]) t--; dq[t++] = j++; }
      while (dq[h] < i) h++;
      mn[i] = need[dq[h]];
    }
    // moving average over past La samples, then exponential release
    const rel = Math.exp(-1 / (fs * relMs / 1000));
    let acc = 0, g = 1, maxRed = 0;
    for (let i = 0; i < n; i++) {
      acc += mn[i]; if (i >= La) acc -= mn[i - La];
      const sm = acc / Math.min(i + 1, La);
      g = sm < g ? sm : rel * g + (1 - rel) * sm;
      if (g > mn[i]) g = Math.min(g, sm);
      const k = g * g0;
      out[0][i] = chs[0][i] * k; if (chs[1]) out[1][i] = chs[1][i] * k;
      if (g < 1) maxRed = Math.max(maxRed, -linToDb(g));
    }
    return maxRed;
  }

  function process(input, fs, s, progress) {
    const chs = input.map(c => Float32Array.from(c));
    const P = (p, m) => progress && progress(p, m);
    P(0.05, 'EQ');
    for (const ch of chs) {
      if (s.lowCut > 0) {
        runBiquad(ch, biquad('highpass', s.lowCut, fs, 0.7071));
        runBiquad(ch, biquad('highpass', s.lowCut, fs, 0.7071));
      }
      if (s.bass) runBiquad(ch, biquad('lowshelf', s.bassFreq, fs, 0.7071, s.bass));
      if (s.presence) runBiquad(ch, biquad('peak', 3000, fs, 0.8, s.presence));
      if (s.air) runBiquad(ch, biquad('highshelf', s.airFreq, fs, 0.7071, s.air));
    }
    P(0.2, 'Stereo-Breite');
    width(chs, s.width);
    P(0.3, 'Kompressor');
    const comp = s.compRatio > 1.01 ? compressor(chs, fs, s) : { maxGr: 0, avgGr: 0 };
    P(0.45, 'Lautheit anpassen');
    const base = loudness(chs, fs).integrated;
    const out = chs.map(c => new Float32Array(c.length));
    let ceilInt = s.ceiling - 0.3;
    let gain = Math.min(24, s.target - base), red = 0, got = base, pk;
    for (let pass = 0; pass < 3; pass++) {
      for (let it = 0; it < 5; it++) {
        red = limit(chs, fs, gain, ceilInt, s.limRelease, out);
        got = loudness(out, fs).integrated;
        P(Math.min(0.88, 0.5 + (pass * 5 + it) * 0.03), 'Limiter, Durchgang ' + (pass * 5 + it + 1));
        if (Math.abs(s.target - got) < 0.1) break;
        gain = Math.min(24, gain + (s.target - got));
      }
      pk = peaks(out);
      if (pk.truePeak <= s.ceiling + 0.02) break;
      ceilInt -= (pk.truePeak - s.ceiling) + 0.05;
    }
    P(0.9, 'True Peak prüfen');
    if (pk.truePeak > s.ceiling) {
      const k = dbToLin(s.ceiling - pk.truePeak - 0.05);
      for (const ch of out) for (let i = 0; i < ch.length; i++) ch[i] *= k;
      got = loudness(out, fs).integrated; pk = peaks(out);
    }
    return { channels: out, info: { gain, limiterMax: red, compMax: comp.maxGr, compAvg: comp.avgGr,
             lufs: got, truePeak: pk.truePeak } };
  }

  /* ---------- export ---------- */
  function encodeWav(chs, fs, bits) {
    const nc = chs.length, n = chs[0].length, bps = bits / 8;
    const buf = new ArrayBuffer(44 + n * nc * bps), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * nc * bps, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
    v.setUint32(24, fs, true); v.setUint32(28, fs * nc * bps, true); v.setUint16(32, nc * bps, true);
    v.setUint16(34, bits, true); str(36, 'data'); v.setUint32(40, n * nc * bps, true);
    let o = 44;
    const max = bits === 24 ? 8388607 : 32767;
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
      let x = chs[c][i];
      if (bits === 16) x += (Math.random() - Math.random()) / 32768;
      let q = Math.round(Math.max(-1, Math.min(1, x)) * max);
      if (bits === 24) { v.setUint8(o, q & 255); v.setUint8(o + 1, (q >> 8) & 255); v.setUint8(o + 2, (q >> 16) & 255); o += 3; }
      else { v.setInt16(o, q, true); o += 2; }
    }
    return buf;
  }
  let crcT = null;
  function crc32(u8) {
    if (!crcT) { crcT = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[i] = c >>> 0; } }
    let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zip(files) { // store-only zip; files: [{name, data:Uint8Array}]
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), sz = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
      h.setUint32(14, crc, true); h.setUint32(18, sz, true); h.setUint32(22, sz, true); h.setUint16(26, name.length, true);
      parts.push(new Uint8Array(h.buffer), name, f.data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, sz, true); c.setUint32(24, sz, true); c.setUint16(28, name.length, true);
      c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + sz;
    }
    const cs = central.reduce((a, b) => a + b.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cs, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }

  /* ---------- noise scan & repair ---------- */
  function levinson(r, p) { // autocorrelation r[0..p] -> prediction coeffs a[1..p] (x[n] ≈ Σ a[k] x[n-k])
    const a = new Float64Array(p + 1), tmp = new Float64Array(p + 1);
    let err = r[0] * 1.0001 + 1e-12;
    for (let i = 1; i <= p; i++) {
      let acc = r[i];
      for (let j = 1; j < i; j++) acc -= a[j] * r[i - j];
      const k = acc / err;
      tmp.set(a);
      a[i] = k;
      for (let j = 1; j < i; j++) a[j] = tmp[j] - k * tmp[i - j];
      err *= (1 - k * k);
      if (err <= 0) break;
    }
    return a;
  }
  function autocorr(x, o, n, p) {
    const r = new Float64Array(p + 1);
    for (let l = 0; l <= p; l++) { let s = 0; for (let i = o + l; i < o + n; i++) s += x[i] * x[i - l]; r[l] = s; }
    return r;
  }
  const SENS = { vorsichtig: 26, normal: 18, gruendlich: 13 };

  function scan(chs, fs, sens) {
    const K = SENS[sens] || SENS.normal, n = chs[0].length, P = 16, B = 2048;
    // clicks: isolated spikes in the linear-prediction residual
    const hits = [];
    for (let c = 0; c < chs.length; c++) {
      const x = chs[c], e = new Float32Array(B);
      for (let o = P + B; o + B <= n; o += B) {
        const a = levinson(autocorr(x, o - B, 2 * B, P), P);
        for (let i = 0; i < B; i++) {
          let pr = 0; const idx = o + i;
          for (let k = 1; k <= P; k++) pr += a[k] * x[idx - k];
          e[i] = Math.abs(x[idx] - pr);
        }
        const srt = Float32Array.from(e).sort(), med = srt[B >> 1] + 1e-7;
        let i = 0;
        while (i < B) {
          if (e[i] > K * med && e[i] > 0.004) {
            let j = i; while (j < B && j - i < 200 && e[j] > K * med * 0.35) j++;
            const len = j - i;
            // isolated: little residual energy just around the burst
            let around = 0, cnt = 0;
            for (let k = Math.max(0, i - 120); k < Math.min(B, j + 120); k++) if (k < i - 8 || k > j + 8) { around += e[k]; cnt++; }
            around = around / Math.max(cnt, 1);
            if (len <= Math.round(fs * 0.003) && around < 2.5 * med) hits.push({ s: o + i, e: o + j, c });
            i = j + 8;
          } else i++;
        }
      }
    }
    hits.sort((p, q) => p.s - q.s);
    const clicks = [];
    for (const h of hits) {
      const last = clicks[clicks.length - 1];
      if (last && h.s - last.e < fs * 0.002) { last.e = Math.max(last.e, h.e); last.chs |= 1 << h.c; }
      else clicks.push({ s: h.s, e: h.e, chs: 1 << h.c });
    }
    for (let i = clicks.length - 1; i >= 0; i--) if (clicks[i].e - clicks[i].s > fs * 0.004) clicks.splice(i, 1);
    // clipping: runs of samples stuck near full scale
    let pk = 0; for (const x of chs) for (let i = 0; i < n; i++) { const v = Math.abs(x[i]); if (v > pk) pk = v; }
    const clips = [];
    if (pk > 0.95) {
      const lim = pk * 0.995;
      for (let c = 0; c < chs.length; c++) {
        const x = chs[c]; let i = 0;
        while (i < n) {
          if (Math.abs(x[i]) >= lim) { let j = i; while (j < n && Math.abs(x[j]) >= lim && Math.sign(x[j]) === Math.sign(x[i])) j++;
            if (j - i >= 3) clips.push({ s: i, e: j, c }); i = j; } else i++;
        }
      }
      clips.sort((p, q) => p.s - q.s);
    }
    // hum: an exactly steady 50/60 Hz line (+ harmonics); music moves, mains hum does not
    const L2 = Math.round(fs * 2), m = new Float32Array(n);
    for (const x of chs) for (let i = 0; i < n; i++) m[i] += x[i] / chs.length;
    const win = new Float32Array(L2); for (let i = 0; i < L2; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (L2 - 1));
    const goertzel = (o, f) => { const w = 2 * Math.PI * f / fs, cw = 2 * Math.cos(w); let s1 = 0, s2 = 0;
      for (let i = 0; i < L2; i++) { const s0 = m[o + i] * win[i] + cw * s1 - s2; s2 = s1; s1 = s0; } return s1 * s1 + s2 * s2 - cw * s1 * s2; };
    const nbk = Math.floor(n / L2), step = Math.max(1, Math.floor(nbk / 40));
    let hum = null;
    for (const f of [50, 60]) {
      const per = [];
      for (let b = 0; b < nbk; b += step) {
        let sc = 0;
        for (const h of [1, 2, 3]) {
          const on = goertzel(b * L2, f * h), off = (goertzel(b * L2, f * h - 2) + goertzel(b * L2, f * h + 2)) / 2;
          sc += 10 * Math.log10((on + 1e-20) / (off + 1e-20));
        }
        per.push(sc / 3);
      }
      const strong = per.filter(v => v > 8);           // hum shows clearly wherever the music leaves room
      if (strong.length >= Math.max(2, per.length * 0.1)) {
        const db = strong.reduce((p, q) => p + q, 0) / strong.length;
        if (!hum || db > hum.db) hum = { f, db };
      }
    }
    // DC offset
    const dc = chs.map(x => { let s = 0; for (let i = 0; i < n; i++) s += x[i]; return s / n; });
    const dcOn = dc.some(v => Math.abs(v) > 0.002);
    return { clicks: clicks.slice(0, 2000).map(k => ({ t: k.s / fs, s: k.s, e: k.e })), clicksTotal: clicks.length,
             clips: clips.slice(0, 2000).map(k => ({ t: k.s / fs, s: k.s, e: k.e, c: k.c })), clipsTotal: clips.length,
             hum, dc: dcOn ? dc : null, sens: sens || 'normal' };
  }

  function arFill(x, a, b) { // replace x[a..b) by forward/backward AR prediction, crossfaded
    const g = b - a, N = Math.min(1024, Math.max(128, g * 6)), p = Math.min(32, Math.floor(N / 8));
    if (a - N - p < 0 || b + N + p > x.length) { for (let i = a; i < b; i++) x[i] = x[a - 1] + (x[b] - x[a - 1]) * (i - a + 1) / (g + 1); return; }
    const fw = levinson(autocorr(x, a - N, N, p), p);
    const rev = new Float32Array(N + p); for (let i = 0; i < N + p; i++) rev[i] = x[b + N + p - 1 - i];
    const bw = levinson(autocorr(rev, p, N, p), p);
    const F = new Float64Array(g), Bk = new Float64Array(g);
    const hist = Array.from(x.subarray(a - p, a));
    for (let i = 0; i < g; i++) { let s = 0; for (let k = 1; k <= p; k++) s += fw[k] * hist[hist.length - k]; F[i] = s; hist.push(s); }
    const hb = []; for (let k = p; k >= 1; k--) hb.push(x[b + k - 1]);
    for (let i = g - 1; i >= 0; i--) { let s = 0; for (let k = 1; k <= p; k++) s += bw[k] * hb[hb.length - k]; Bk[i] = s; hb.push(s); }
    for (let i = 0; i < g; i++) { const w = (i + 1) / (g + 1); x[a + i] = (1 - w) * F[i] + w * Bk[i]; }
  }
  function declip(x, a, b) { // cubic Hermite through the clipped run, slopes from the neighbours
    if (a < 3 || b + 3 > x.length) return;
    const y0 = x[a - 1], y1 = x[b], m0 = x[a - 1] - x[a - 2], m1 = x[b + 1] - x[b], g = b - a + 1;
    for (let i = a; i < b; i++) {
      const t = (i - a + 1) / g, t2 = t * t, t3 = t2 * t;
      x[i] = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 * g + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * m1 * g;
    }
  }
  function repair(input, fs, sc, opt) {
    const chs = input.map(c => Float32Array.from(c));
    let n = 0;
    if (opt.dc && sc.dc) chs.forEach((x, c) => { const d = sc.dc[c]; for (let i = 0; i < x.length; i++) x[i] -= d; n++; });
    if (opt.hum && sc.hum) for (const x of chs) for (const h of [1, 2, 3, 4]) runBiquad(x, notch(sc.hum.f * h, fs, 30));
    if (opt.clips) for (const k of sc.clips) { if (k.e - k.s <= 400) { declip(chs[k.c], k.s, k.e); n++; } }
    if (opt.clicks) for (const k of sc.clicks) { const a = Math.max(1, k.s - 3), b = Math.min(chs[0].length - 1, k.e + 3); for (const x of chs) arFill(x, a, b); n++; }
    return chs;
  }
  function notch(f0, fs, Q) {
    const w0 = 2 * Math.PI * f0 / fs, cw = Math.cos(w0), al = Math.sin(w0) / (2 * Q), a0 = 1 + al;
    return { b0: 1 / a0, b1: -2 * cw / a0, b2: 1 / a0, a1: -2 * cw / a0, a2: (1 - al) / a0 };
  }

  /* ---------- gap filling (only the low band, from the same sound just after the hole) ---------- */
  function lowband(x, s, e, fs) { // 100 Hz low-pass of x[s..e), causal, with 0.5 s warm-up
    const w = Math.max(0, s - Math.round(fs / 2)), seg = Float32Array.from(x.subarray(w, e));
    const c = biquad('lowpass', 100, fs, 0.7071);
    runBiquad(seg, c); runBiquad(seg, c);
    return seg.subarray(s - w);
  }
  function fillGaps(chs, fs, fills) {
    const done = [];
    for (const f of fills || []) {
      const pad = Math.round(fs * 0.04);
      const s = Math.round((f.t - 0.02) * fs), e = Math.round((f.t + f.dur + 0.02) * fs), n = chs[0].length;
      if (s - pad - fs < 0 || e + pad + Math.round(fs * 0.5) > n) continue;
      const W0 = s - pad - Math.round(fs * 0.5), W1 = e + pad + Math.round(fs * 0.5);
      const mono = new Float32Array(W1 - W0);
      for (let i = 0; i < mono.length; i++) mono[i] = (chs[0][W0 + i] + (chs[1] ? chs[1][W0 + i] : chs[0][W0 + i])) / 2;
      const lm = lowband(mono, 0, mono.length, fs);
      const at = i => lm[i - W0];
      const corr = (a0, b0, len) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < len; i++) { const a = at(a0 + i), b = at(b0 + i); ab += a * b; aa += a * a; bb += b * b; } return ab / (Math.sqrt(aa * bb) + 1e-12); };
      let best = null;
      for (const dir of [1, -1]) for (let sh = 0.15; sh <= 0.45; sh += 0.0005) {
        const off = dir * Math.round(sh * fs);
        if (s - pad + off < W0 || e + pad + off > W1) continue;
        const sc = corr(s - pad, s - pad + off, pad) + corr(e, e + off, pad);
        if (!best || sc > best.sc) best = { sc, off };
      }
      if (!best) continue;
      const rms = (a0, len) => { let q = 0; for (let i = 0; i < len; i++) q += at(a0 + i) ** 2; return Math.sqrt(q / len) + 1e-12; };
      const g = Math.min(1.5, ((rms(s - Math.round(fs * 0.1), Math.round(fs * 0.08)) + rms(e, Math.round(fs * 0.08))) / 2) / rms(s + best.off, e - s));
      const len = e - s + 2 * pad, w = new Float32Array(len);
      for (let i = 0; i < len; i++) w[i] = i < pad ? Math.sin(i / pad * Math.PI / 2) ** 2 : i >= len - pad ? Math.cos((i - (len - pad)) / pad * Math.PI / 2) ** 2 : 1;
      for (const x of chs) {
        const lo = lowband(x, s - pad, e + pad, fs), dn = lowband(x, s - pad + best.off, e + pad + best.off, fs);
        for (let i = 0; i < len; i++) x[s - pad + i] += (dn[i] * g - lo[i]) * w[i];
      }
      done.push({ t: f.t, shift: best.off / fs, gain: g });
    }
    return done;
  }
  /* ---------- detailed look at a stretch: levels in short blocks ---------- */
  function inspect(chs, fs, t0, t1) {
    const n = chs[0].length, s = Math.max(0, Math.round(t0 * fs)), e = Math.min(n, Math.round(t1 * fs));
    const span = (e - s) / fs, bms = Math.max(25, Math.ceil(span * 1000 / 300 / 25) * 25), hop = Math.round(fs * bms / 1000);
    const m = new Float32Array(e - s);
    for (const x of chs) for (let i = s; i < e; i++) m[i - s] += x[i] / chs.length;
    const lo = Float32Array.from(m), hi = Float32Array.from(m);
    const cl = biquad('lowpass', 150, fs, 0.7071), ch = biquad('highpass', 5000, fs, 0.7071);
    runBiquad(lo, cl); runBiquad(lo, cl); runBiquad(hi, ch); runBiquad(hi, ch);
    const rows = [];
    for (let o = 0; o + hop <= m.length; o += hop) {
      let a = 0, b = 0, c = 0;
      for (let i = o; i < o + hop; i++) { a += m[i] * m[i]; b += lo[i] * lo[i]; c += hi[i] * hi[i]; }
      const db = v => Math.round(10 * Math.log10(v / hop + 1e-12) * 10) / 10;
      rows.push([Math.round((t0 + o / fs) * 100) / 100, db(a), db(b), db(c)]);
    }
    return { blockMs: bms, columns: ['Sekunde', 'Gesamt dB', 'Bass <150 Hz dB', 'Höhen >5 kHz dB'], rows };
  }

  /* ---------- tonal profile (for reference matching) ---------- */
  const PBANDS = [60, 120, 250, 500, 1000, 2000, 4000, 8000, 12000];
  function profile(chs, fs) {
    const n = chs[0].length, m = new Float32Array(n), sd = new Float32Array(n);
    for (let i = 0; i < n; i++) { const l = chs[0][i], r = chs[1] ? chs[1][i] : l; m[i] = (l + r) / 2; sd[i] = (l - r) / 2; }
    let tot = 0; for (let i = 0; i < n; i++) tot += m[i] * m[i];
    const bands = PBANDS.map(f => { const y = runBiquad(m, biquad('bandpass', f, fs, 1.4), new Float32Array(n)); let e = 0; for (let i = 0; i < n; i++) e += y[i] * y[i]; return 10 * Math.log10(e / (tot + 1e-20) + 1e-12); });
    let es = 0; for (let i = 0; i < n; i++) es += sd[i] * sd[i];
    const L = loudness(chs, fs);
    return { lufs: L.integrated, lra: L.lra, bands, width: Math.sqrt(es / (tot + 1e-20)) };
  }
  function matchSettings(song, ref, base) {
    const d = i => ref.bands[i] - song.bands[i], clamp = (v, a, b) => Math.max(a, Math.min(b, v)), r5 = v => Math.round(v * 2) / 2;
    const s = Object.assign({}, base);
    s.bass = r5(clamp((d(0) + d(1)) / 2, -4, 4));
    s.presence = r5(clamp((d(5) + d(6)) / 2, -4, 4));
    s.air = r5(clamp((d(7) + d(8)) / 2, -3, 4));
    s.width = Math.round(clamp(100 * Math.pow((ref.width + 1e-4) / (song.width + 1e-4), 0.65), 70, 140));
    s.target = Math.round(clamp(ref.lufs, -16, -7) * 10) / 10;
    const dl = song.lra - ref.lra;                       // reference denser -> more compression
    s.compRatio = Math.round(clamp(1.6 + dl * 0.15, 1.2, 3) * 10) / 10;
    s.compThr = Math.round(clamp(-18 - dl * 0.5, -26, -12) * 2) / 2;
    return s;
  }

  /* ---------- song structure (Intro / Part / Hook / Bridge / Break / Outro), a best guess ---------- */
  function fftR(re, im) { // in-place radix-2
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr; re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } } }
  }
  function structure(chs, fs) {
    const n = chs[0].length, dsf = Math.max(1, Math.round(fs / 11025)), fs2 = fs / dsf, m = Math.floor(n / dsf);
    const x = new Float32Array(m), nc = chs.length;
    for (let i = 0; i < m; i++) { let s = 0; const b = i * dsf; for (let k = 0; k < dsf; k++) for (let c = 0; c < nc; c++) s += chs[c][b + k]; x[i] = s / (dsf * nc); }
    const hop = Math.round(fs2 * 0.5), F = Math.floor(m / hop), N = 4096;
    if (F < 40) return [];
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const bin2pc = new Int8Array(N / 2).fill(-1), bin2band = new Int8Array(N / 2).fill(-1);
    const edges = [40, 90, 180, 350, 700, 1400, 2800, 5000];
    for (let k = 1; k < N / 2; k++) { const f = k * fs2 / N;
      if (f >= 80 && f <= 4000) bin2pc[k] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12) % 12;
      for (let e = 0; e < edges.length - 1; e++) if (f >= edges[e] && f < edges[e + 1]) bin2band[k] = e; }
    const NBd = edges.length - 1, chroma = [], band = [], lv = new Float32Array(F);
    const re = new Float32Array(N), im = new Float32Array(N);
    for (let fr = 0; fr < F; fr++) {
      const c0 = fr * hop + (hop >> 1) - N / 2; let e = 0;
      for (let i = 0; i < N; i++) { const j = c0 + i; const v = j >= 0 && j < m ? x[j] : 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      lv[fr] = 10 * Math.log10(e / N + 1e-10);
      fftR(re, im);
      const ch = new Float32Array(12), bd = new Float32Array(NBd);
      for (let k = 1; k < N / 2; k++) { const p = re[k] * re[k] + im[k] * im[k]; if (bin2pc[k] >= 0) ch[bin2pc[k]] += Math.sqrt(p); if (bin2band[k] >= 0) bd[bin2band[k]] += p; }
      let nn = 0; for (const v of ch) nn += v * v; nn = Math.sqrt(nn) + 1e-9; for (let q = 0; q < 12; q++) ch[q] /= nn;
      for (let q = 0; q < NBd; q++) bd[q] = 10 * Math.log10(bd[q] + 1e-10);
      chroma.push(ch); band.push(bd);
    }
    // smooth over 2 s
    const smooth = (arr, D) => arr.map((_, i) => { const o = new Float32Array(D); let c = 0; for (let k = -2; k <= 2; k++) { const j = i + k; if (j >= 0 && j < F) { for (let d = 0; d < D; d++) o[d] += arr[j][d]; c++; } } for (let d = 0; d < D; d++) o[d] /= c; return o; });
    const C = smooth(chroma, 12), Bd = smooth(band, NBd);
    for (const c of C) { let nn = 0; for (const v of c) nn += v * v; nn = Math.sqrt(nn) + 1e-9; for (let q = 0; q < 12; q++) c[q] /= nn; }
    // z-score timbre bands + loudness
    const lvs = Array.from(lv, (v, i) => { let s = 0, c = 0; for (let k = -2; k <= 2; k++) { const j = i + k; if (j >= 0 && j < F) { s += lv[j]; c++; } } return s / c; });
    const T = []; { const D = NBd + 1, mu = new Float64Array(D), sd = new Float64Array(D);
      for (let i = 0; i < F; i++) { for (let d = 0; d < NBd; d++) mu[d] += Bd[i][d]; mu[NBd] += lvs[i]; } for (let d = 0; d < D; d++) mu[d] /= F;
      for (let i = 0; i < F; i++) { for (let d = 0; d < NBd; d++) sd[d] += (Bd[i][d] - mu[d]) ** 2; sd[NBd] += (lvs[i] - mu[NBd]) ** 2; } for (let d = 0; d < D; d++) sd[d] = Math.sqrt(sd[d] / F) + 1e-6;
      for (let i = 0; i < F; i++) { const t = new Float32Array(D); for (let d = 0; d < NBd; d++) t[d] = (Bd[i][d] - mu[d]) / sd[d]; t[NBd] = 1.5 * (lvs[i] - mu[NBd]) / sd[NBd]; T.push(t); } }
    const tdim = T[0].length;
    const sim = (i, j) => { let c = 0; for (let q = 0; q < 12; q++) c += C[i][q] * C[j][q]; let d = 0; for (let q = 0; q < tdim; q++) d += (T[i][q] - T[j][q]) ** 2; return 0.5 * c + 0.5 * Math.exp(-d / (2 * tdim)); };
    // novelty (checkerboard, 6 s halves)
    const L = 12, nov = new Float32Array(F);
    for (let i = L; i < F - L; i++) { let v = 0;
      for (let a = 1; a <= L; a++) for (let b = 1; b <= L; b++) { const w = Math.exp(-((a * a + b * b) / (2 * (L * 0.5) ** 2)));
        v += w * (0.5 * (sim(i - a, i - b) + sim(i + a - 1, i + b - 1)) - sim(i - a, i + b - 1)); }
      nov[i] = v; }
    let mu = 0, sd = 0; for (let i = L; i < F - L; i++) mu += nov[i]; mu /= (F - 2 * L); for (let i = L; i < F - L; i++) sd += (nov[i] - mu) ** 2; sd = Math.sqrt(sd / (F - 2 * L));
    const cand = []; for (let i = L; i < F - L; i++) { let mx = true; for (let k = -8; k <= 8; k++) if (k && nov[i + k] > nov[i]) { mx = false; break; } if (mx && nov[i] > mu + 0.3 * sd) cand.push(i); }
    const maxB = Math.max(2, Math.round(F / 30)), bnd = [];
    cand.sort((a, b) => nov[b] - nov[a]).forEach(c => { if (bnd.length < maxB && bnd.every(b => Math.abs(b - c) >= 16)) bnd.push(c); });
    bnd.sort((a, b) => a - b);
    const segs = []; { let s0 = 0; for (const b of bnd.concat([F])) { segs.push({ a: s0, b }); s0 = b; } }
    segs.forEach(s => { let e = 0; for (let i = s.a; i < s.b; i++) e += lvs[i]; s.loud = e / (s.b - s.a); });
    // sequence similarity between two segments: best diagonal alignment (same melody/lyrics = high)
    const seqSim = (A, B) => { const len = Math.min(A.b - A.a, B.b - B.a); let best = 0;
      for (let off = -4; off <= 4; off++) { let s = 0, c = 0; for (let k = 0; k < len; k += 1) { const i = A.a + k, j = B.a + k + off; if (j < B.a || j >= B.b) continue; let cc = 0; for (let q = 0; q < 12; q++) cc += C[i][q] * C[j][q]; s += cc; c++; } if (c > len * 0.6) best = Math.max(best, s / c); }
      return best; };
    const K = segs.length, M = []; for (let i = 0; i < K; i++) { M.push(new Float32Array(K)); }
    const allS = []; for (let i = 0; i < K; i++) for (let j = i + 1; j < K; j++) { const v = seqSim(segs[i], segs[j]); M[i][j] = M[j][i] = v; allS.push(v); }
    allS.sort((a, b) => a - b);
    const thr = allS.length ? allS[Math.floor(allS.length * 0.75)] : 1;
    const louds = segs.map(s => s.loud).sort((a, b) => a - b), mLoud = louds[louds.length >> 1];
    // hook: segment whose strongest partners are most similar and that is not quiet
    // remove each section's general similarity (same beat loop everywhere), keep what is specially alike
    const ok = segs.map(s => s.b - s.a >= 16 && s.loud >= mLoud - 3);
    const rmean = segs.map((_, i) => { let t = 0, c = 0; for (let j = 0; j < K; j++) if (j !== i && ok[j]) { t += M[i][j]; c++; } return c ? t / c : 0; });
    const NM = (i, j) => M[i][j] - (rmean[i] + rmean[j]) / 2;
    let hook = new Set(), sa = -1, sb = -1, sv = -1e9;
    for (let i = 0; i < K; i++) for (let j = i + 1; j < K; j++) if (ok[i] && ok[j]) { const v = NM(i, j) + 0.004 * ((segs[i].loud + segs[j].loud) / 2 - mLoud); if (v > sv) { sv = v; sa = i; sb = j; } }
    if (sa >= 0 && sv > 0) { hook.add(sa); hook.add(sb); const ref = NM(sa, sb);
      for (let j = 0; j < K; j++) if (!hook.has(j) && segs[j].b - segs[j].a >= 12 && segs[j].loud >= mLoud - 3 && (NM(j, sa) + NM(j, sb)) / 2 >= ref * 0.45) hook.add(j); }
    segs.forEach((s, i) => {
      const len = (s.b - s.a) * 0.5;
      if (i === 0 && !hook.has(i) && (s.loud < mLoud - 2.5 || len < 20)) s.lab = 'Intro';
      else if (i === K - 1 && !hook.has(i) && (s.loud < mLoud - 2 || len < 20)) s.lab = 'Outro';
      else if (hook.has(i)) s.lab = 'Hook';
      else if (s.loud < mLoud - 4 && len < 18) s.lab = 'Break';
      else s.lab = 'Part';
    });
    // merge neighbours with the same label (a verse split in two stays one Part)
    let out = [];
    segs.forEach(s => { const p = out[out.length - 1]; if (p && p.lab === s.lab) p.t1 = s.b * 0.5; else out.push({ t0: s.a * 0.5, t1: s.b * 0.5, lab: s.lab }); });
    // a Part after the 2nd hook that is shorter than earlier parts and followed by a hook → Bridge
    const hooksBefore = i => out.slice(0, i).filter(t => t.lab === 'Hook').length;
    out.forEach((s, i) => { if (s.lab === 'Part' && hooksBefore(i) >= 2 && out.slice(i + 1).some(t => t.lab === 'Hook')) { const firstPart = out.find(t => t.lab === 'Part'); if (firstPart && s !== firstPart && (s.t1 - s.t0) < (firstPart.t1 - firstPart.t0) * 0.8) s.lab = 'Bridge'; } });
    const cnt = {}, tot = {}; out.forEach(s => tot[s.lab] = (tot[s.lab] || 0) + 1);
    out.forEach(s => { cnt[s.lab] = (cnt[s.lab] || 0) + 1; s.n = tot[s.lab] > 1 ? s.lab + ' ' + cnt[s.lab] : s.lab; });
    out[out.length - 1].t1 = n / fs;
    return out.map(s => ({ t0: Math.round(s.t0 * 10) / 10, t1: Math.round(s.t1 * 10) / 10, lab: s.lab, n: s.n }));
  }

  /* ---------- Experten-Modus: Stimmen-/Klangeffekte (vor dem Mastern) ---------- */
  // pitch shift = WSOLA time-stretch (keeps the waveform continuous) + resampling; one offset path for all channels
  function pitchShiftMulti(chans, fs, semis) {
    const r = Math.pow(2, semis / 12), n = chans[0].length, nc = chans.length;
    const G = Math.round(1024 * fs / 44100) & ~1, Hs = G >> 1, Ha = Hs / r, D = Math.round(0.012 * fs);
    const ref = new Float32Array(n); for (let c = 0; c < nc; c++) for (let i = 0; i < n; i++) ref[i] += chans[c][i] / nc;
    const outLen = Math.ceil(n * r) + G, st = chans.map(() => new Float32Array(outLen));
    const w = new Float32Array(G); for (let j = 0; j < G; j++) w[j] = 0.5 - 0.5 * Math.cos(2 * Math.PI * j / G);
    let prev = 0;
    for (let k = 0; k * Hs < outLen - G; k++) {
      const nom = Math.round(k * Ha); let pos = nom;
      if (k > 0) {
        const tgt = prev + Hs; let best = -1e30;
        for (let d = -D; d <= D; d += 2) { const c0 = nom + d; if (c0 < 0 || c0 + G >= n) continue;
          let s2 = 0; for (let j = 0; j < Hs; j += 4) { const q = tgt + j; if (q >= n) break; s2 += ref[q] * ref[c0 + j]; }
          if (s2 > best) { best = s2; pos = c0; } }
      }
      if (pos + G >= n) pos = Math.max(0, n - G - 1);
      const o = k * Hs;
      for (let c = 0; c < nc; c++) { const src = chans[c], dst = st[c]; for (let j = 0; j < G; j++) dst[o + j] += src[pos + j] * w[j]; }
      prev = pos;
    }
    return st.map(y => { const z = new Float32Array(n); for (let i = 0; i < n; i++) { const p = i * r, i0 = Math.floor(p), f = p - i0; z[i] = i0 + 1 < outLen ? y[i0] * (1 - f) + y[i0 + 1] * f : 0; } return z; });
  }
  function pitchShift(x, fs, semis) { return pitchShiftMulti([x], fs, semis)[0]; }
  function reverbCh(x, fs, seed) {
    const sc = fs / 44100, combs = [1116, 1188, 1277, 1356].map(d => Math.round((d + seed) * sc)), aps = [556, 441].map(d => Math.round((d + seed) * sc));
    const out = new Float32Array(x.length);
    combs.forEach(d => { const buf = new Float32Array(d); let k = 0, lp = 0;
      for (let i = 0; i < x.length; i++) { const y = buf[k]; lp = y * 0.7 + lp * 0.3; buf[k] = x[i] + lp * 0.8; k = (k + 1) % d; out[i] += y * 0.25; } });
    aps.forEach(d => { const buf = new Float32Array(d); let k = 0;
      for (let i = 0; i < out.length; i++) { const b = buf[k], v = out[i]; const y = -v + b; buf[k] = v + b * 0.5; k = (k + 1) % d; out[i] = y; } });
    return out;
  }
  function fxChain(x, fs, c, chIdx) { // x is one channel (Float32Array), returns processed copy
    let y = new Float32Array(x);
    const n = y.length;
    if (c.pitch) y = pitchShift(y, fs, c.pitch);
    if (c.radio > 0) { const z = new Float32Array(y); runBiquad(z, biquad('highpass', 450, fs, 0.8)); runBiquad(z, biquad('lowpass', 3200, fs, 0.8)); runBiquad(z, biquad('peak', 1500, fs, 1, 6));
      const a = c.radio / 100; for (let i = 0; i < n; i++) y[i] = y[i] * (1 - a) + Math.tanh(z[i] * 2.2) * 0.8 * a; }
    if (c.distort > 0) { const a = c.distort / 100, drive = 1 + a * 24, nrm = Math.tanh(drive);
      const z = new Float32Array(n); for (let i = 0; i < n; i++) z[i] = Math.tanh(y[i] * drive) / nrm * (0.55 + 0.45 / drive);
      runBiquad(z, biquad('lowpass', 7000 - a * 2500, fs, 0.7)); for (let i = 0; i < n; i++) y[i] = y[i] * (1 - a) + z[i] * a; }
    if (c.robot > 0) { const a = c.robot / 100, f = 32 + a * 60, wv = 2 * Math.PI * f / fs;
      for (let i = 0; i < n; i++) y[i] = y[i] * (1 - a) + y[i] * Math.sin(wv * i) * a * 1.4; }
    if (c.crush > 0) { const a = c.crush / 100, bits = 16 - a * 12, q = Math.pow(2, bits - 1), hold = 1 + Math.floor(a * 14); let h = 0;
      for (let i = 0; i < n; i++) { if (i % hold === 0) h = Math.round(y[i] * q) / q; y[i] = y[i] * (1 - a) + h * a; } }
    if (c.chorus > 0) { const a = c.chorus / 100, base = 0.018 * fs, dep = 0.006 * fs, rate = (chIdx ? 0.9 : 0.7) / fs, z = new Float32Array(y);
      for (let i = 0; i < n; i++) { const d = base + dep * Math.sin(2 * Math.PI * rate * i + chIdx * 1.7), p = i - d, i0 = Math.floor(p); if (i0 < 0) continue; const f = p - i0;
        y[i] = z[i] * (1 - a * 0.4) + (z[i0] * (1 - f) + z[i0 + 1] * f) * a * 0.7; } }
    if (c.echo > 0) { const a = c.echo / 100, d = Math.round((c.echoMs || 375) / 1000 * fs) + (chIdx ? Math.round(0.012 * fs) : 0), fb = 0.25 + a * 0.4, z = new Float32Array(n);
      for (let i = 0; i < n; i++) { const prev = i >= d ? z[i - d] : 0; z[i] = y[i] + prev * fb; }
      runBiquad(z, biquad('lowpass', 5000, fs, 0.7)); for (let i = 0; i < n; i++) y[i] = y[i] + (z[i] - y[i]) * a * 0.6; }
    if (c.reverb > 0) { const a = c.reverb / 100, z = reverbCh(y, fs, chIdx ? 23 : 0); for (let i = 0; i < n; i++) y[i] = y[i] * (1 - a * 0.3) + z[i] * a * 0.9; }
    if (c.gain) { const g = Math.pow(10, c.gain / 20); for (let i = 0; i < n; i++) y[i] *= g; }
    return y;
  }
  function effects(chs, fs, c, prog) {
    const n = chs[0].length, nc = chs.length, mix = (c.mix == null ? 100 : c.mix) / 100;
    const out = chs.map(ch => new Float32Array(ch));
    // where: whole song or chosen ranges (with 40 ms fades)
    const ranges = c.ranges && c.ranges.length ? c.ranges : [[0, n / fs]];
    const gate = new Float32Array(n), fl = Math.round(0.04 * fs);
    ranges.forEach(([a, b]) => { const s = Math.max(0, Math.round(a * fs)), e = Math.min(n, Math.round(b * fs));
      for (let i = s; i < e; i++) { const k = Math.min(1, (i - s) / fl, (e - 1 - i) / fl); gate[i] = Math.max(gate[i], Math.max(0, k)); } });
    let parts;
    if (c.target === 'voice' && nc === 2) { // voice ≈ the centre (mid) in the vocal range
      const mid = new Float32Array(n); for (let i = 0; i < n; i++) mid[i] = (chs[0][i] + chs[1][i]) * 0.5;
      const v = new Float32Array(mid); runBiquad(v, biquad('highpass', 170, fs, 0.707)); runBiquad(v, biquad('highpass', 170, fs, 0.707));
      runBiquad(v, biquad('lowpass', 7500, fs, 0.707)); runBiquad(v, biquad('lowpass', 7500, fs, 0.707));
      if (prog) prog(0.2, 'Stimme bearbeiten');
      const pv = fxChain(v, fs, c, 0);
      for (let i = 0; i < n; i++) { const d = (pv[i] - v[i]) * gate[i] * mix; out[0][i] += d; out[1][i] += d; }
    } else {
      const pre = c.pitch ? (prog && prog(0.1, 'Tonhöhe ändern'), pitchShiftMulti(chs, fs, c.pitch)) : chs, c2 = Object.assign({}, c, { pitch: 0 });
      for (let ch = 0; ch < nc; ch++) { if (prog) prog(0.3 + 0.5 * ch / nc, 'Effekte berechnen');
        const p = fxChain(pre[ch], fs, c2, ch); for (let i = 0; i < n; i++) out[ch][i] += (p[i] - chs[ch][i]) * gate[i] * mix; }
    }
    // keep it from clipping before mastering
    let pk = 0; for (const ch of out) for (let i = 0; i < n; i++) { const a = Math.abs(ch[i]); if (a > pk) pk = a; }
    if (pk > 0.98) { const g = 0.98 / pk; for (const ch of out) for (let i = 0; i < n; i++) ch[i] *= g; }
    return out;
  }

  /* ---------- Spektral-Ansicht und -Bearbeitung (wie Audition) ---------- */
  // picture: cols x rows bytes (0..255), log frequency from 30 Hz to fs/2, rows[0] = top (high)
  function spectrogram(chs, fs, t0, t1, cols, rows) {
    const n = chs[0].length, nc = chs.length, N = 2048, win = new Float32Array(N);
    for (let j = 0; j < N; j++) win[j] = 0.5 - 0.5 * Math.cos(2 * Math.PI * j / N);
    const fmin = 30, fmax = fs / 2, lr = Math.log(fmax / fmin), out = new Uint8Array(cols * rows);
    const rowBin = new Float32Array(rows + 1); for (let r = 0; r <= rows; r++) rowBin[r] = fmin * Math.exp(lr * (1 - r / rows)) * N / fs;
    const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(N / 2);
    for (let c = 0; c < cols; c++) {
      const tc = t0 + (t1 - t0) * (c + 0.5) / cols, s0 = Math.round(tc * fs) - N / 2;
      for (let j = 0; j < N; j++) { const i = s0 + j; let v = 0; if (i >= 0 && i < n) { for (let ch = 0; ch < nc; ch++) v += chs[ch][i]; v /= nc; } re[j] = v * win[j]; im[j] = 0; }
      fftR(re, im);
      for (let k = 0; k < N / 2; k++) mag[k] = re[k] * re[k] + im[k] * im[k];
      for (let r = 0; r < rows; r++) {
        let b0 = rowBin[r + 1], b1 = rowBin[r], p = 0, cnt = 0;
        if (b1 - b0 < 1) { const k = Math.min(N / 2 - 1, Math.max(1, Math.round((b0 + b1) / 2))); p = mag[k]; cnt = 1; }
        else for (let k = Math.max(1, Math.floor(b0)); k <= Math.min(N / 2 - 1, Math.ceil(b1)); k++) { p += mag[k]; cnt++; }
        const db = 10 * Math.log10(p / Math.max(1, cnt) / (N * N / 16) + 1e-14);   // ≈ dBFS
        out[c * rows + r] = Math.max(0, Math.min(255, Math.round((db + 110) / 100 * 255)));
      }
    }
    return out;
  }
  // edits: [{ mode:'cut'|'heal', gain:dB, t0,t1,f0,f1, shapes:[[t0,t1,f0,f1],...] }]
  function specEdit(chs, fs, edits) {
    if (!edits || !edits.length) return chs;
    const n = chs[0].length, N = 2048, H = N / 4, win = new Float32Array(N);
    for (let j = 0; j < N; j++) win[j] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * j / N));
    const out = chs.map(c => new Float32Array(c));
    const ST = 0.012, SF = 1 / 12; // soft edges: 12 ms, 1/12 octave
    const ws = (x, a, b, soft) => x < a - soft || x > b + soft ? 0 : x < a ? 0.5 + 0.5 * Math.cos(Math.PI * (a - x) / soft) : x > b ? 0.5 + 0.5 * Math.cos(Math.PI * (x - b) / soft) : 1;
    // clusters of edits close in time
    const ed = edits.map(e => Object.assign({}, e, { shapes: e.shapes && e.shapes.length ? e.shapes : [[e.t0, e.t1, e.f0, e.f1]] })).sort((a, b) => a.t0 - b.t0);
    const cl = []; ed.forEach(e => { const l = cl[cl.length - 1]; if (l && e.t0 - 0.2 <= l.b) { l.list.push(e); l.b = Math.max(l.b, e.t1); } else cl.push({ a: e.t0, b: e.t1, list: [e] }); });
    const re = new Float32Array(N), im = new Float32Array(N);
    const specAt = (ch, centre) => { const s0 = Math.round(centre * fs) - N / 2; for (let j = 0; j < N; j++) { const i = s0 + j; re[j] = (i >= 0 && i < n ? ch[i] : 0) * win[j]; im[j] = 0; } fftR(re, im); const m = new Float32Array(N / 2 + 1); for (let k = 0; k <= N / 2; k++) m[k] = Math.hypot(re[k], im[k]); return m; };
    cl.forEach(c => {
      const s = Math.max(0, Math.floor((c.a - ST) * fs) - 2 * N), e = Math.min(n, Math.ceil((c.b + ST) * fs) + 2 * N), L = e - s;
      for (let ch = 0; ch < chs.length; ch++) {
        const src = chs[ch];
        // reference spectra for healing: just before and just after each heal edit
        c.list.forEach(x => { if (x.mode !== 'heal') return; const avg = arr => { const m = new Float32Array(N / 2 + 1); arr.forEach(t => { const q = specAt(src, t); for (let k = 0; k <= N / 2; k++) m[k] += q[k] / arr.length; }); return m; };
          const dt = H / fs; x['pre' + ch] = avg([1, 2, 3, 4].map(i => Math.max(0, x.t0 - ST - (N / 2) / fs - i * dt)));
          x['post' + ch] = avg([1, 2, 3, 4].map(i => Math.min(n / fs, x.t1 + ST + (N / 2) / fs + i * dt))); });
        const y = new Float32Array(L + 2 * N), gainK = new Float32Array(N / 2 + 1), healK = new Float32Array(N / 2 + 1), tgt = new Float32Array(N / 2 + 1);
        for (let p = -N; p < L; p += H) {
          const st = s + p, tc = (st + N / 2) / fs;
          for (let j = 0; j < N; j++) { const i = st + j; re[j] = (i >= 0 && i < n ? src[i] : 0) * win[j]; im[j] = 0; }
          fftR(re, im);
          gainK.fill(1); healK.fill(0); let any = false;
          c.list.forEach(x => {
            const wtE = ws(tc, x.t0, x.t1, ST); if (!wtE) return;
            const g = Math.pow(10, (x.gain == null ? -30 : x.gain) / 20);
            let fr = 0; if (x.mode === 'heal') { fr = x.t1 > x.t0 ? Math.max(0, Math.min(1, (tc - x.t0) / (x.t1 - x.t0))) : 0.5; }
            x.shapes.forEach(sh => { const wt = ws(tc, sh[0], sh[1], ST); if (!wt) return; any = true;
              const lf0 = Math.log2(Math.max(10, sh[2])), lf1 = Math.log2(Math.max(11, sh[3]));
              const k0 = Math.max(1, Math.floor(Math.pow(2, lf0 - SF) * N / fs)), k1 = Math.min(N / 2, Math.ceil(Math.pow(2, lf1 + SF) * N / fs));
              for (let k = k0; k <= k1; k++) { const lf = Math.log2(k * fs / N), w = wt * ws(lf, lf0, lf1, SF); if (!w) continue;
                if (x.mode === 'heal') { if (w > healK[k]) { healK[k] = w; const a = x['pre' + ch][k], b = x['post' + ch][k]; tgt[k] = a * (1 - fr) + b * fr; } }
                else gainK[k] = Math.min(gainK[k], 1 - w * (1 - g)); } });
          });
          if (any) for (let k = 0; k <= N / 2; k++) {
            let gr = gainK[k];
            if (healK[k] > 0) { const m = Math.hypot(re[k], im[k]) + 1e-12, want = Math.min(tgt[k], m * 4); gr *= (1 - healK[k]) + healK[k] * (want / m); }
            if (gr !== 1) { re[k] *= gr; im[k] *= gr; if (k > 0 && k < N / 2) { re[N - k] *= gr; im[N - k] *= gr; } }
          }
          // inverse FFT via conjugate trick
          for (let j = 0; j < N; j++) im[j] = -im[j];
          fftR(re, im);
          for (let j = 0; j < N; j++) y[p + N + j] += re[j] / N * win[j] * 0.5; // sqrt-Hann² at 75 % overlap sums to 2
        }
        // y holds identity-reconstructed audio where nothing was edited; splice with short fades at both ends
        const F = Math.min(N, Math.floor(L / 4)), dst = out[ch];
        for (let i = 0; i < L; i++) { const v = y[i + N]; let w = 1; if (i < F) w = i / F; else if (i > L - F) w = (L - i) / F; dst[s + i] = src[s + i] * (1 - w) + v * w; }
      }
    });
    return out;
  }

  const api = { profile, matchSettings, analyze, process, encodeWav, zip, loudness, peaks, balance, scan, repair, fillGaps, inspect, structure, effects, spectrogram, specEdit, crc32, biquad, runBiquad, dbToLin, linToDb };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DSP = api;
})(typeof self !== 'undefined' ? self : this);
