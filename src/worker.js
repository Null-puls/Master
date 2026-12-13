/* NullPuls Master – worker body. DSP (dsp.js) is prepended to this text at runtime. */
const MONO = {};
let REP = null, SPECS = null, BASE = null, FXS = null, ORIG = null, ORIG0 = null, SCAN = null, MASTER = null, LAST = null, FS = 44100, ORIG_LF = -14, lameLoaded = false;
const withFx = (prog) => FXS ? DSP.effects(BASE, FS, FXS, prog) : BASE;
const rebuild = (prog) => { BASE = SPECS && SPECS.length ? DSP.specEdit(REP, FS, SPECS) : REP; ORIG = withFx(prog); };
const thin = (a, k) => a.filter((_, i) => i % k === 0).map(v => Math.round(v * 10) / 10);
function envelope(chs, bins) { // min/max per bin of the mono mix, for the overview picture
  const n = chs[0].length, step = n / bins, out = [];
  for (let b = 0; b < bins; b++) {
    let lo = 0, hi = 0; const s = Math.floor(b * step), e = Math.min(n, Math.floor((b + 1) * step));
    for (let i = s; i < e; i += 2) { const v = (chs[0][i] + (chs[1] ? chs[1][i] : chs[0][i])) / 2; if (v < lo) lo = v; if (v > hi) hi = v; }
    out.push(Math.round(lo * 1000) / 1000, Math.round(hi * 1000) / 1000);
  }
  return out;
}
function analyzeBalance(chs) { return DSP.balance(chs, FS); }
function summary(a) {
  return { lufs: a.lufs, lra: a.lra, truePeak: a.truePeak, samplePeak: a.samplePeak, clipped: a.clipped,
           balance: a.balance, dropouts: a.dropouts, duration: a.duration, timeline: thin(a.timeline, 1) };
}
self.onmessage = async (e) => {
  const m = e.data;
  const prog = (p, msg) => self.postMessage({ id: m.id, type: 'progress', p, msg });
  try {
    if (m.cmd === 'load') {
      ORIG = ORIG0 = BASE = REP = m.chs; FXS = null; SPECS = null; FS = m.fs; MASTER = null; LAST = null; SCAN = null;
      const a = DSP.analyze(ORIG, FS, prog);
      ORIG_LF = a.lufs;
      const res = summary(a); res.env = envelope(ORIG, 1000);
      try { prog(0.95, 'Songaufbau erkennen'); res.sections = DSP.structure(ORIG, FS); } catch (err) { res.sections = []; }
      self.postMessage({ id: m.id, type: 'done', result: res });
    } else if (m.cmd === 'process') {
      if (!ORIG) throw new Error('Kein Song geladen');
      const r = DSP.process(ORIG, FS, m.settings, (p, msg) => prog(p * 0.8, msg));
      MASTER = r.channels;
      prog(0.82, 'Master analysieren');
      const a = DSP.analyze(MASTER, FS, (p, msg) => prog(0.82 + p * 0.12, msg));
      prog(0.96, 'Vorhören vorbereiten');
      const wav = DSP.encodeWav(MASTER, FS, 16);
      self.postMessage({ id: m.id, type: 'done', result: { info: r.info, analysis: summary(a), wav } }, [wav]);
    } else if (m.cmd === 'render') {
      if (!ORIG) throw new Error('Kein Song geladen');
      if (LAST && LAST.ch !== MASTER) LAST = null;          // free memory before the next render
      const r = DSP.process(ORIG, FS, m.settings, (p, msg) => prog(p * 0.85, msg));
      LAST = { key: m.key, sig: m.sig, ch: r.channels };
      prog(0.88, 'Messen');
      const L = DSP.loudness(r.channels, FS), P = DSP.peaks(r.channels), B = analyzeBalance(r.channels);
      prog(0.95, 'Vorhören vorbereiten');
      const wav = DSP.encodeWav(r.channels, FS, 16);
      self.postMessage({ id: m.id, type: 'done', result: { key: m.key, sig: m.sig, wav, info: r.info,
        analysis: { lufs: L.integrated, lra: L.lra, timeline: thin(L.timeline, 1), truePeak: P.truePeak, samplePeak: P.samplePeak, balance: B, duration: r.channels[0].length / FS } } }, [wav]);
    } else if (m.cmd === 'adopt') {
      if (!ORIG) throw new Error('Kein Song geladen');
      if (LAST && LAST.sig === m.sig) MASTER = LAST.ch;
      else { const r = DSP.process(ORIG, FS, m.settings, prog); MASTER = r.channels; LAST = { key: m.key, sig: m.sig, ch: MASTER }; }
      self.postMessage({ id: m.id, type: 'done', result: { sig: m.sig } });
    } else if (m.cmd === 'scan') {
      if (!ORIG0) throw new Error('Kein Song geladen');
      prog(0.1, 'Song wird gescannt');
      SCAN = DSP.scan(ORIG0, FS, m.sens);
      const lite = a => a.slice(0, 300).map(k => ({ t: Math.round(k.t * 100) / 100, d: Math.round((k.e - k.s) / FS * 10000) / 10 }));
      self.postMessage({ id: m.id, type: 'done', result: { clicks: lite(SCAN.clicks), clicksTotal: SCAN.clicksTotal, clips: lite(SCAN.clips),
        clipsTotal: SCAN.clipsTotal, hum: SCAN.hum, dc: SCAN.dc, sens: SCAN.sens } });
    } else if (m.cmd === 'qcheck') { // double-check the finished master against its source
      if (!MASTER) throw new Error('Noch nicht gemastert');
      prog(0.1, 'Master wird geprüft');
      // compare at the same loudness, so a louder master does not look like "new clicks"
      const lm = DSP.loudness(MASTER, FS).integrated, lo = DSP.loudness(ORIG, FS).integrated, g = Math.pow(10, (lo - lm) / 20);
      const Mq = MASTER.map(ch => { const o = new Float32Array(ch.length); for (let i = 0; i < ch.length; i++) o[i] = ch[i] * g; return o; });
      // the source is scanned more sensitively: anything it already had, even quietly, is not "new"
      const sm = DSP.scan(Mq, FS, 'vorsichtig'), so = DSP.scan(ORIG, FS, 'gruendlich');
      const newClicks = sm.clicks.filter(c => !so.clicks.some(o => Math.abs(o.t - c.t) < 0.15)).map(c => Math.round(c.t * 10) / 10);
      prog(0.7, 'Stereo prüfen');
      const phase = X => { if (X.length < 2) return { corr: 1, min: 1 }; const L = X[0], R = X[1], W = FS; let ll = 0, rr = 0, lr = 0, mn = 1;
        for (let s0 = 0; s0 + W <= L.length; s0 += W) { let a = 0, b = 0, c = 0; for (let i = s0; i < s0 + W; i++) { a += L[i] * L[i]; b += R[i] * R[i]; c += L[i] * R[i]; }
          ll += a; rr += b; lr += c; if (a > 1e-4 * W && b > 1e-4 * W) mn = Math.min(mn, c / Math.sqrt(a * b)); }
        return { corr: lr / Math.sqrt(ll * rr + 1e-20), min: mn }; };
      const pm = phase(MASTER), po = phase(ORIG);
      self.postMessage({ id: m.id, type: 'done', result: { newClicks: newClicks.slice(0, 20), newClicksTotal: newClicks.length, corr: Math.round(pm.corr * 100) / 100, minCorr: Math.round(pm.min * 100) / 100,
        srcMinCorr: Math.round(po.min * 100) / 100, dc: !!sm.dc, durDiff: (MASTER[0].length - ORIG[0].length) / FS } });
    } else if (m.cmd === 'scancheck') { // scan the repaired audio again, only to show what is fixed
      if (!REP || REP === ORIG0) throw new Error('Nichts repariert');
      prog(0.1, 'Reparatur wird geprüft');
      const c = DSP.scan(REP, FS, m.sens);
      const lite = a => a.slice(0, 600).map(k => ({ t: Math.round(k.t * 100) / 100 }));
      self.postMessage({ id: m.id, type: 'done', result: { clicks: lite(c.clicks), clicksTotal: c.clicksTotal, clips: lite(c.clips), clipsTotal: c.clipsTotal, hum: c.hum, dc: c.dc } });
    } else if (m.cmd === 'repair') {
      if (!SCAN) throw new Error('Erst scannen');
      prog(0.1, 'Reparieren');
      REP = DSP.repair(ORIG0, FS, SCAN, m.opts); MASTER = null; LAST = null;
      if (m.opts.fills && m.opts.fills.length) { prog(0.3, 'Löcher füllen'); DSP.fillGaps(REP, FS, m.opts.fills); }
      if (FXS || SPECS) prog(0.35, 'Bearbeitungen anwenden');
      rebuild();
      const a = DSP.analyze(ORIG, FS, (p, msg) => prog(0.4 + p * 0.5, msg));
      ORIG_LF = a.lufs;
      const wav = DSP.encodeWav(ORIG, FS, 16);
      self.postMessage({ id: m.id, type: 'done', result: { analysis: summary(a), wav } }, [wav]);
    } else if (m.cmd === 'refprofile') {
      prog(0.2, 'Referenz messen');
      const ref = DSP.profile(m.chs, m.fs);
      prog(0.6, 'Deinen Song messen');
      const song = DSP.profile(ORIG, FS);
      self.postMessage({ id: m.id, type: 'done', result: { ref, song, settings: DSP.matchSettings(song, ref, m.base) } });
    } else if (m.cmd === 'refmatch') {
      const song = DSP.profile(ORIG, FS);
      self.postMessage({ id: m.id, type: 'done', result: { song, settings: DSP.matchSettings(song, m.ref, m.base) } });
    } else if (m.cmd === 'inspect') {
      const src = m.src === 'master' && MASTER ? MASTER : m.src === 'original' ? ORIG0 : ORIG;
      if (!src) throw new Error('Kein Song geladen');
      const t0 = Math.max(0, Number(m.t0) || 0), t1 = Math.min(src[0].length / FS, Math.max(t0 + 0.2, Math.min(t0 + 30, Number(m.t1) || t0 + 2)));
      self.postMessage({ id: m.id, type: 'done', result: DSP.inspect(src, FS, t0, t1) });
    } else if (m.cmd === 'unrepair') {
      REP = ORIG0; MASTER = null; LAST = null; rebuild(prog); ORIG_LF = DSP.loudness(ORIG, FS).integrated;
      if (!FXS && !(SPECS && SPECS.length)) { self.postMessage({ id: m.id, type: 'done', result: true }); return; }
      const a = DSP.analyze(ORIG, FS); const wav = DSP.encodeWav(ORIG, FS, 16);
      self.postMessage({ id: m.id, type: 'done', result: { analysis: summary(a), wav } }, [wav]);
    } else if (m.cmd === 'setmono') {
      MONO[m.key] = m.data || null; if (m.fs) FS = m.fs; self.postMessage({ id: m.id, type: 'done', result: true });
    } else if (m.cmd === 'setwav') { // 16-bit PCM WAV -> mono, for the spectrum view
      const v = new DataView(m.wav); let o = 12, ch = 2, data = null;
      while (o + 8 <= v.byteLength) { const id = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)), sz = v.getUint32(o + 4, true);
        if (id === 'fmt ') { ch = v.getUint16(o + 10, true); FS = v.getUint32(o + 12, true); } if (id === 'data') { data = [o + 8, Math.min(sz, v.byteLength - o - 8)]; break; } o += 8 + sz + (sz & 1); }
      if (data) { const n = Math.floor(data[1] / (2 * ch)), mono = new Float32Array(n); let q = data[0];
        for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < ch; c++) { s += v.getInt16(q, true); q += 2; } mono[i] = s / (ch * 32768); } MONO[m.key] = mono; }
      self.postMessage({ id: m.id, type: 'done', result: true });
    } else if (m.cmd === 'spec') {
      const mono = MONO[m.src === 'cur' ? 'cur' : 'orig'];
      const src = mono ? [mono] : m.src === 'cur' ? ORIG : m.src === 'base' ? BASE : ORIG0; if (!src) throw new Error('Kein Song geladen');
      const cols = Math.max(10, Math.min(2400, m.cols | 0)), rows = Math.max(32, Math.min(512, m.rows | 0));
      const img = DSP.spectrogram(src, FS, Math.max(0, +m.t0 || 0), Math.min(src[0].length / FS, +m.t1 || src[0].length / FS), cols, rows);
      self.postMessage({ id: m.id, type: 'done', result: { img, cols, rows, fs: FS, t0: m.t0, t1: m.t1, tag: m.tag } }, [img.buffer]);
    } else if (m.cmd === 'specapply') {
      if (!REP) throw new Error('Kein Song geladen');
      SPECS = m.edits && m.edits.length ? m.edits : null; MASTER = null; LAST = null;
      prog(0.1, 'Spektral bearbeiten'); rebuild((p, msg) => prog(0.1 + p * 0.5, msg));
      const a = DSP.analyze(ORIG, FS, (p, msg) => prog(0.65 + p * 0.3, msg)); ORIG_LF = a.lufs;
      const wav = DSP.encodeWav(ORIG, FS, 16);
      self.postMessage({ id: m.id, type: 'done', result: { analysis: summary(a), wav } }, [wav]);
    } else if (m.cmd === 'env') {
      const src = m.src === 'cur' ? ORIG : ORIG0; if (!src) throw new Error('Kein Song geladen');
      self.postMessage({ id: m.id, type: 'done', result: envelope(src, m.bins || 16000) });
    } else if (m.cmd === 'fx') {
      if (!BASE) throw new Error('Kein Song geladen');
      FXS = m.fx || null; MASTER = null; LAST = null;
      ORIG = withFx((p, msg) => prog(p * 0.7, msg));
      const a = DSP.analyze(ORIG, FS, (p, msg) => prog(0.7 + p * 0.25, msg)); ORIG_LF = a.lufs;
      const wav = DSP.encodeWav(ORIG, FS, 16);
      self.postMessage({ id: m.id, type: 'done', result: { analysis: summary(a), wav } }, [wav]);
    } else if (m.cmd === 'wavplain') {
      if (!MASTER) throw new Error('Noch nicht gemastert');
      prog(0.3, 'WAV schreiben');
      self.postMessage({ id: m.id, type: 'done', result: new Blob([DSP.encodeWav(MASTER, FS, 24)], { type: 'audio/wav' }) });
    } else if (m.cmd === 'wavcrc') { // one album track: 24-bit WAV + its checksum for the album ZIP
      if (!MASTER) throw new Error('Noch nicht gemastert');
      prog(0.3, 'WAV schreiben');
      const u8 = new Uint8Array(DSP.encodeWav(MASTER, FS, 24)), crc = DSP.crc32(u8);
      self.postMessage({ id: m.id, type: 'done', result: { blob: new Blob([u8], { type: 'audio/wav' }), crc, size: u8.length } });
    } else if (m.cmd === 'wavzip') {
      if (!MASTER) throw new Error('Noch nicht gemastert');
      prog(0.2, 'WAV schreiben');
      const wav = new Uint8Array(DSP.encodeWav(MASTER, FS, 24));
      prog(0.8, 'ZIP packen');
      const blob = DSP.zip([{ name: m.name + '.wav', data: wav }]);
      self.postMessage({ id: m.id, type: 'done', result: blob });
    } else if (m.cmd === 'mp3') {
      if (!MASTER) throw new Error('Noch nicht gemastert');
      if (!lameLoaded) { importScripts('https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js'); lameLoaded = true; }
      const enc = new lamejs.Mp3Encoder(MASTER.length, FS, m.kbps || 320);
      const toI16 = ch => { const o = new Int16Array(ch.length); for (let i = 0; i < ch.length; i++) { const v = Math.max(-1, Math.min(1, ch[i])); o[i] = v < 0 ? v * 32768 : v * 32767; } return o; };
      const L = toI16(MASTER[0]), R = MASTER[1] ? toI16(MASTER[1]) : null;
      const parts = [], blk = 1152 * 20;
      for (let i = 0; i < L.length; i += blk) {
        const buf = R ? enc.encodeBuffer(L.subarray(i, i + blk), R.subarray(i, i + blk)) : enc.encodeBuffer(L.subarray(i, i + blk));
        if (buf.length) parts.push(new Uint8Array(buf));
        if ((i / blk) % 40 === 0) prog(i / L.length, 'MP3 kodieren');
      }
      const end = enc.flush(); if (end.length) parts.push(new Uint8Array(end));
      if (m.crc) { let size = 0; parts.forEach(p => size += p.length); const all = new Uint8Array(size); let o = 0; parts.forEach(p => { all.set(p, o); o += p.length; });
        self.postMessage({ id: m.id, type: 'done', result: { blob: new Blob([all], { type: 'audio/mpeg' }), crc: DSP.crc32(all), size } }); return; }
      self.postMessage({ id: m.id, type: 'done', result: new Blob(parts, { type: 'audio/mpeg' }) });
    }
  } catch (err) {
    self.postMessage({ id: m.id, type: 'error', message: String(err && err.message || err) });
  }
};
