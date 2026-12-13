// 効果音と環境音。Web Audio API でその場で合成した音に、第22版から音の素材（js/sfx-data.js）を重ねる
// 迫力を出すために: 残響（ホールのような響き）・ひずみ・重低音・ゆらぎ（炎のちらつき）を重ねる
// 着弾・命中の音は属性ごとに作り分け、鳴った場所に合わせて左右と音量を変える
// 第59版: 魔法の音は鳴らすたびに高さと強さを少し変え、遠くの音はこもらせる。BGM は場所ごとの曲をその場で作曲し、環境音とボス戦の音を足した
(function () {
  'use strict';
  const MG = (window.MG = window.MG || {});

  let ctx = null, master = null, sfxBus = null, ambBus = null, revIn = null;
  let white = null, brown = null;
  let enabled = true;
  let synthK = 1;            // 合成した音の大きさ（素材の音を重ねるときは小さくする）
  const samples = {};        // 素材の音（解読済みの AudioBuffer）
  let sampleVoices = 0;      // 今鳴っている素材の音の数（鳴らしすぎないように）
  const MAX_VOICES = 16;
  const lastPlay = {};
  const shapers = {};
  let pitchK = 1, volK = 1, lastVary = 1; // 第59版: 鳴らすたびの音の高さ・強さのゆらぎ
  let outMeter = null;      // 出口の音量計（動作確認用）

  function now() { return ctx.currentTime; }

  // 残響の響き方（インパルス応答）をその場で作る: 初期反射 + なめらかに消える残響
  function makeImpulse(sec, decay) {
    const len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / ctx.sampleRate;
        let v = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
        if (t < 0.08 && Math.random() < 0.004) v += (Math.random() * 2 - 1) * 1.5; // 初期反射
        d[i] = v;
      }
    }
    return buf;
  }

  function unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try { ctx = new AC(); } catch (e) { ctx = null; return; }
      // 出口: 音のかたまり → 圧縮 → リミッター → スピーカー
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.25;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.1;
      master = ctx.createGain(); master.gain.value = enabled ? 0.9 : 0;
      sfxBus = ctx.createGain(); sfxBus.gain.value = 0.85;
      ambBus = ctx.createGain(); ambBus.gain.value = 0.55;
      // 残響
      const conv = ctx.createConvolver(); conv.buffer = makeImpulse(2.8, 2.6);
      revIn = ctx.createGain(); revIn.gain.value = 1;
      const revHp = ctx.createBiquadFilter(); revHp.type = 'highpass'; revHp.frequency.value = 120;
      const revOut = ctx.createGain(); revOut.gain.value = 0.5;
      revIn.connect(revHp); revHp.connect(conv); conv.connect(revOut); revOut.connect(master);
      sfxBus.connect(master); ambBus.connect(master);
      master.connect(comp); comp.connect(limiter); limiter.connect(ctx.destination);
      outMeter = ctx.createAnalyser(); outMeter.fftSize = 2048; limiter.connect(outMeter);
      // ノイズ（白: シャー / 茶: ゴー と低い）
      const len = ctx.sampleRate * 3;
      white = ctx.createBuffer(1, len, ctx.sampleRate);
      brown = ctx.createBuffer(1, len, ctx.sampleRate);
      const w = white.getChannelData(0), b = brown.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { const r = Math.random() * 2 - 1; w[i] = r; last = (last + 0.02 * r) / 1.02; b[i] = last * 3.5; }
      decodeSamples();
    }
    if (ctx.state === 'suspended') { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); }
  }

  function ready() { return ctx && enabled && ctx.state === 'running'; }

  // ---- 音の素材（第22版） ----
  // js/sfx-data.js の mp3（base64）を解読しておく。解読が終わるまでは、合成した音だけが鳴る
  function decodeSamples() {
    const data = MG.SFX_DATA || {};
    Object.keys(data).forEach((key) => {
      try {
        const bin = atob(data[key]); const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const done = (buf) => { if (buf) samples[key] = buf; };
        const pr = ctx.decodeAudioData(bytes.buffer, done, () => {});
        if (pr && pr.then) pr.then(done).catch(() => {});
      } catch (e) { /* この素材は使わない */ }
    });
  }
  // 素材を鳴らす。o: { rate（速さ＝音の高さ）, offset（何秒目から）, dur（何秒分）, vol, delay, dest（出口）, rev（残響へ送る量）, fadeIn, lp（こもらせる）}
  function sample(key, o) {
    const buf = samples[key];
    if (!buf || sampleVoices >= MAX_VOICES) return false;
    o = o || {};
    const rate = (o.rate || 1) * pitchK, off = Math.min(buf.duration - 0.05, o.offset || 0);
    const len = Math.min(o.dur || buf.duration, buf.duration - off), real = len / rate;
    const t0 = now() + (o.delay || 0), vol = Math.max(0.0002, (o.vol == null ? 0.8 : o.vol) * volK);
    const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
    const g = ctx.createGain();
    const fi = Math.min(o.fadeIn || 0, real * 0.5), fo = Math.min(0.3, real * 0.3);
    g.gain.setValueAtTime(fi ? 0.0002 : vol, t0);
    if (fi) g.gain.exponentialRampToValueAtTime(vol, t0 + fi);
    g.gain.setValueAtTime(vol, Math.max(t0 + fi, t0 + real - fo));
    g.gain.exponentialRampToValueAtTime(0.0002, t0 + real);
    let node = src;
    if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; node.connect(f); node = f; }
    node.connect(g); g.connect(o.dest || sfxBus);
    if (o.rev) { const w = ctx.createGain(); w.gain.value = o.rev; g.connect(w); w.connect(revIn); }
    src.start(t0, off, len + 0.02);
    sampleVoices++;
    src.onended = () => { sampleVoices = Math.max(0, sampleVoices - 1); try { g.disconnect(); } catch (e) { /* */ } };
    return true;
  }
  const has = (key) => !!samples[key];
  // 合成した音を、k 倍の大きさで鳴らす（素材の音と重ねるとき）
  function soft(k, fn) { const keep = synthK; synthK = k; try { fn(); } finally { synthK = keep; } }
  // 第59版: fn の中で鳴らす音の高さ（±p）と強さ（±v）を、毎回少しだけ変える（同じ魔法でも同じ音にならない）
  function varied(fn, p, v) { const kp = pitchK, kv = volK; pitchK = 1 + (Math.random() * 2 - 1) * (p == null ? 0.05 : p); volK = 1 + (Math.random() * 2 - 1) * (v == null ? 0.12 : v); lastVary = pitchK; try { fn(); } finally { pitchK = kp; volK = kv; } }
  function throttle(key, ms) {
    const t = performance.now();
    if (lastPlay[key] && t - lastPlay[key] < ms) return false;
    lastPlay[key] = t; return true;
  }

  // ひずみ（音を太く荒くする）
  function shaper(k) {
    k = Math.round(k);
    if (!shapers[k]) {
      const n = 1024, c = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / n) * 2 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
      shapers[k] = c;
    }
    const s = ctx.createWaveShaper(); s.curve = shapers[k]; s.oversample = '2x';
    return s;
  }

  // 鳴った場所に合わせた出口（ap = { pan: -1〜1, vol: 0〜1 }）と、残響への送り
  function bus(ap, rev) {
    const g = ctx.createGain(); g.gain.value = ap ? Math.max(0.05, Math.min(1, ap.vol == null ? 1 : ap.vol)) : 1;
    let out = g;
    if (ap && (ap.vol == null ? 1 : ap.vol) < 0.97) { const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(20000, 1500 * Math.pow(14, Math.max(0, ap.vol))); out.connect(lp); out = lp; } // 第59版: 遠い音ほど高い音が届かず、こもって聞こえる
    if (ap && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, ap.pan || 0)); out.connect(p); out = p; }
    out.connect(sfxBus);
    // 遠い音ほど残響の割合を増やす（距離感）
    const wet = ctx.createGain(); wet.gain.value = (rev == null ? 0.35 : rev) * (ap ? 0.6 + (1 - (ap.vol || 1)) * 0.8 : 1);
    out.connect(wet); wet.connect(revIn);
    setTimeout(() => { try { g.disconnect(); if (out !== g) out.disconnect(); wet.disconnect(); } catch (e) { /* もう外れている */ } }, 7000);
    return g;
  }

  function env(param, t0, attack, hold, dur, vol) {
    param.setValueAtTime(0.0001, t0);
    param.exponentialRampToValueAtTime(Math.max(vol, 0.0002), t0 + attack);
    if (hold) param.setValueAtTime(Math.max(vol, 0.0002), t0 + attack + hold);
    param.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }

  // 出口までの共通処理: ひずみ → 音量の形 → ゆらぎ → 出口
  function finish(src, o, t0, dur, vol) {
    let node = src;
    if (o.dist) { const s = shaper(o.dist); node.connect(s); node = s; }
    const g = ctx.createGain();
    env(g.gain, t0, o.attack || 0.005, o.hold || 0, dur, vol);
    node.connect(g);
    let out = g;
    if (o.am) { // ゆらぎ（炎のちらつき・羽音など）
      const amg = ctx.createGain(); amg.gain.value = 1 - o.am.depth / 2;
      const lfo = ctx.createOscillator(); lfo.frequency.value = o.am.freq; lfo.type = o.am.type || 'sine';
      const lg = ctx.createGain(); lg.gain.value = o.am.depth / 2;
      lfo.connect(lg); lg.connect(amg.gain); lfo.start(t0); lfo.stop(t0 + dur + 0.05);
      g.connect(amg); out = amg;
    }
    out.connect(o.dest || sfxBus);
    if (o.rev && !o.dest) { const w = ctx.createGain(); w.gain.value = o.rev; out.connect(w); w.connect(revIn); }
  }

  function tone(o) {
    const dur = o.dur || 0.3, vol = (o.vol == null ? 0.2 : o.vol) * synthK * volK;
    const t0 = now() + (o.delay || 0);
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime((o.f0 || 440) * pitchK, t0);
    if (o.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(o.f1 * pitchK, 1), t0 + (o.glide || dur));
    if (o.detune) osc.detune.value = o.detune;
    if (o.vib) {
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = o.vib; lg.gain.value = o.vibDepth || 20;
      lfo.connect(lg); lg.connect(osc.frequency); lfo.start(t0); lfo.stop(t0 + dur + 0.05);
    }
    let node = osc;
    if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; f.Q.value = o.q || 0.7; node.connect(f); node = f; }
    finish(node, o, t0, dur, vol);
    osc.start(t0); osc.stop(t0 + dur + 0.05);
  }

  function noise(o) {
    const dur = o.dur || 0.3, vol = (o.vol == null ? 0.2 : o.vol) * synthK * volK;
    const t0 = now() + (o.delay || 0);
    const src = ctx.createBufferSource();
    src.buffer = o.brown ? brown : white;
    src.loop = true;
    src.playbackRate.value = o.rate || 1;
    const f = ctx.createBiquadFilter();
    f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(Math.min(20000, (o.f0 || 1000) * pitchK), t0);
    if (o.f1) f.frequency.exponentialRampToValueAtTime(Math.min(20000, o.f1 * pitchK), t0 + (o.sweep || dur));
    f.Q.value = o.q || 1;
    finish(f, o, t0, dur, vol);
    src.connect(f);
    src.start(t0, Math.random() * 2); src.stop(t0 + dur + 0.05);
  }

  const rnd = (a, b) => a + Math.random() * (b - a);

  // ---- 共通の部品 ----
  // ドンという衝撃（低音の胴鳴り + アタックの音）
  function thump(d, s, f0, f1, len) {
    tone({ f0: f0 || 120, f1: f1 || 32, glide: 0.25, dur: (len || 0.6) * (0.8 + s * 0.3), vol: 0.75 * s, dest: d });
    noise({ type: 'lowpass', f0: 3500, f1: 400, dur: 0.06, vol: 0.5 * s, dest: d });
  }
  // 爆発の本体（ひずませた低いノイズが広がる）
  function blast(d, s, color) {
    noise({ brown: true, type: 'lowpass', f0: color || 2200, f1: 90, sweep: 0.9, q: 0.8, dur: 1.2 + s * 0.6, vol: 0.9 * s, attack: 0.004, dist: 6, dest: d });
    noise({ type: 'bandpass', f0: 900, f1: 150, q: 0.6, dur: 0.5, vol: 0.45 * s, dest: d });
  }
  // 飛び散る小石・破片
  function debris(d, s, n, lo, hi, spread) {
    for (let i = 0; i < n; i++) noise({ type: 'bandpass', f0: rnd(lo, hi), q: 3, dur: rnd(0.03, 0.08), vol: rnd(0.08, 0.2) * s, delay: 0.08 + Math.random() * (spread || 0.9), dest: d });
  }
  // パチパチはぜる火の粉
  function crackles(d, s, n, spread) {
    for (let i = 0; i < n; i++) noise({ type: 'highpass', f0: rnd(2500, 7000), dur: rnd(0.008, 0.03), vol: rnd(0.06, 0.22) * s, delay: Math.random() * (spread || 1.2), dest: d });
  }

  // ---- 属性ごとの発動音（自分の手元で鳴る） ----
  const CAST = {
    fire() { // ゴオッと炎が噴き出す
      noise({ brown: true, type: 'bandpass', f0: 250, f1: 900, q: 0.7, dur: 0.75, vol: 0.9, attack: 0.04, am: { freq: 11, depth: 0.6 }, dist: 3, rev: 0.25 });
      noise({ type: 'bandpass', f0: 600, f1: 2600, q: 0.9, dur: 0.5, vol: 0.35, attack: 0.03 });
      tone({ f0: 110, f1: 45, dur: 0.4, vol: 0.45 });
      crackles(null, 0.8, 8, 0.7);
    },
    ice() { // キィン…と凍りつく
      [2093, 2637, 3136, 3951, 4699].forEach((f, i) => tone({ f0: f, f1: f * 1.01, dur: 0.9, vol: 0.06, delay: i * 0.035, rev: 0.6 }));
      noise({ type: 'highpass', f0: 6000, dur: 0.5, vol: 0.18, attack: 0.02, rev: 0.4 });
      tone({ type: 'triangle', f0: 880, f1: 1760, dur: 0.2, vol: 0.06 });
    },
    steam() { noise({ type: 'highpass', f0: 3500, f1: 1200, dur: 0.9, vol: 0.4, attack: 0.04, rev: 0.3 }); noise({ brown: true, type: 'lowpass', f0: 400, dur: 0.5, vol: 0.3 }); },
    lightning() { // バチバチッ
      for (let i = 0; i < 7; i++) noise({ type: 'bandpass', f0: rnd(1500, 6000), q: 2.5, dur: 0.05, vol: 0.45, delay: i * rnd(0.02, 0.05), dist: 8 });
      tone({ type: 'sawtooth', f0: 2400, f1: 90, glide: 0.2, dur: 0.3, vol: 0.14, dist: 4, rev: 0.3 });
    },
    plasma() { tone({ type: 'square', f0: 160, f1: 1600, dur: 0.4, vol: 0.12, vib: 34, vibDepth: 90, lp: 3200, rev: 0.3 }); tone({ f0: 80, f1: 35, dur: 0.5, vol: 0.4 }); noise({ type: 'bandpass', f0: 2000, f1: 5000, q: 3, dur: 0.3, vol: 0.15 }); },
    light() { [880, 1320, 1760, 2640, 3520].forEach((f, i) => tone({ f0: f, dur: 0.6, vol: 0.07, delay: i * 0.03, rev: 0.6 })); noise({ type: 'highpass', f0: 7000, dur: 0.4, vol: 0.12, attack: 0.05 }); },
    acid() { for (let i = 0; i < 8; i++) tone({ f0: rnd(300, 900), f1: rnd(80, 200), dur: 0.08, vol: 0.12, delay: i * 0.04 }); noise({ type: 'bandpass', f0: 3800, q: 2, dur: 0.5, vol: 0.18, am: { freq: 17, depth: 0.7 } }); },
    metal() { [523, 1307, 2093, 3170, 4400].forEach((f, i) => tone({ type: 'triangle', f0: f, dur: 1.0 - i * 0.12, vol: 0.07, rev: 0.45 })); noise({ type: 'highpass', f0: 4000, dur: 0.06, vol: 0.3 }); },
    earth() { tone({ f0: 80, f1: 30, dur: 0.6, vol: 0.7, dist: 3 }); noise({ brown: true, type: 'lowpass', f0: 700, f1: 150, dur: 0.6, vol: 0.6 }); debris(null, 0.7, 6, 300, 1200, 0.4); },
    void() { noise({ brown: true, type: 'lowpass', f0: 120, f1: 1500, dur: 0.45, vol: 0.4, attack: 0.35 }); tone({ type: 'sawtooth', f0: 60, f1: 40, dur: 0.8, vol: 0.18, lp: 400, dist: 5, rev: 0.4 }); },
    ether() { [440, 443, 660, 664, 880].forEach((f) => tone({ f0: f, f1: f * 1.5, dur: 0.9, vol: 0.05, attack: 0.12, vib: 5, vibDepth: 8, rev: 0.7 })); },
    arcane() { tone({ f0: 400, f1: 1600, dur: 0.3, vol: 0.16, rev: 0.4 }); [2400, 3000, 3600].forEach((f, i) => tone({ f0: f, dur: 0.35, vol: 0.04, delay: 0.06 + i * 0.04, rev: 0.6 })); noise({ type: 'bandpass', f0: 2500, q: 2, dur: 0.25, vol: 0.12 }); },
    crystal() { [1568, 2093, 2637, 3136, 4186, 5274].forEach((f, i) => tone({ f0: f, dur: 1.0, vol: 0.05, delay: i * 0.05, rev: 0.7 })); },
    wind() { noise({ type: 'bandpass', f0: 350, f1: 2800, q: 1.4, dur: 0.6, vol: 0.55, attack: 0.1, rev: 0.25 }); noise({ type: 'bandpass', f0: 1200, f1: 4000, q: 4, dur: 0.4, vol: 0.12, attack: 0.15 }); },
    prism() { [523, 659, 784, 988, 1175, 1319, 1568].forEach((f, i) => tone({ f0: f * 2, dur: 0.45, vol: 0.05, delay: i * 0.025, rev: 0.6 })); },
    sound() { tone({ type: 'square', f0: 330, dur: 0.45, vol: 0.06, lp: 2000 }); tone({ type: 'square', f0: 336, dur: 0.45, vol: 0.06, lp: 2000 }); tone({ f0: 165, f1: 330, dur: 0.35, vol: 0.2, rev: 0.4 }); },
    magnet() { tone({ type: 'sawtooth', f0: 110, f1: 440, dur: 0.5, vol: 0.12, vib: 18, vibDepth: 30, lp: 1500, rev: 0.3 }); tone({ f0: 880, f1: 220, dur: 0.35, vol: 0.06 }); },
    force() { // ドンッと力を打ち出す
      tone({ f0: 95, f1: 38, dur: 0.45, vol: 0.8, dist: 4 });
      noise({ brown: true, type: 'bandpass', f0: 250, f1: 700, q: 0.8, dur: 0.35, vol: 0.6, dist: 5 });
      tone({ type: 'sawtooth', f0: 220, f1: 330, dur: 0.25, vol: 0.06, lp: 1200, rev: 0.3 });
    },
    vacuum() { // シュッと空気が吸いこまれる
      noise({ type: 'bandpass', f0: 4000, f1: 300, q: 1.5, dur: 0.45, vol: 0.45, attack: 0.02 });
      noise({ brown: true, type: 'lowpass', f0: 1200, f1: 100, dur: 0.4, vol: 0.4 });
      tone({ f0: 1800, f1: 600, dur: 0.3, vol: 0.04, rev: 0.5 });
    },
    time() { // チッ、チッと時を刻み、ふわっと巻き戻る
      [0, 0.09, 0.18].forEach((d) => tone({ type: 'square', f0: 2200, dur: 0.02, vol: 0.06, delay: d, lp: 5000 }));
      tone({ f0: 330, f1: 990, dur: 0.6, vol: 0.08, attack: 0.25, rev: 0.6 }); tone({ f0: 494, f1: 1480, dur: 0.6, vol: 0.05, attack: 0.25, rev: 0.6 });
    },
  };

  // ---- 属性ごとの着弾音（s = 大きさ 0.4〜1.6、d = 出口） ----
  const IMPACT = {
    fire(s, d) { // ドォンと爆ぜて、ゴオォォと燃え広がり、火の粉がはぜる
      thump(d, s, 130, 30, 0.8);
      blast(d, s, 2600);
      noise({ brown: true, type: 'bandpass', f0: 300, f1: 140, q: 0.6, dur: 1.6 + s * 0.6, vol: 0.7 * s, attack: 0.08, hold: 0.2, am: { freq: rnd(8, 13), depth: 0.65 }, dist: 3, dest: d });
      noise({ type: 'bandpass', f0: 1200, f1: 500, q: 0.8, dur: 1.2, vol: 0.25 * s, attack: 0.05, am: { freq: 17, depth: 0.5 }, dest: d });
      crackles(d, s, 22, 1.8);
    },
    ice(s, d) { // バキッと凍った物が割れて、破片が鈴のように散る
      thump(d, s * 0.7, 200, 60, 0.3);
      noise({ type: 'highpass', f0: 4000, f1: 2200, dur: 0.35, vol: 0.5 * s, dist: 4, dest: d });
      noise({ type: 'bandpass', f0: 2500, q: 5, dur: 0.12, vol: 0.4 * s, dest: d });
      for (let i = 0; i < 12; i++) tone({ f0: rnd(2500, 7000), f1: undefined, dur: rnd(0.3, 0.9), vol: 0.045, delay: 0.03 + Math.random() * 0.4, dest: d });
    },
    steam(s, d) { // ボフッと弾けて、シューッと噴き出す
      thump(d, s * 0.6, 100, 40, 0.4);
      noise({ type: 'highpass', f0: 3000, f1: 900, dur: 1.4, vol: 0.4 * s, attack: 0.02, hold: 0.2, dest: d });
      noise({ brown: true, type: 'lowpass', f0: 600, f1: 120, dur: 0.6, vol: 0.4 * s, dest: d });
    },
    lightning(s, d) { // バリバリッと裂けて、短くゴロッと鳴る
      noise({ type: 'highpass', f0: 1500, dur: 0.09, vol: 0.9 * s, dist: 12, dest: d });
      for (let i = 0; i < 6; i++) noise({ type: 'bandpass', f0: rnd(1500, 7000), q: 3, dur: 0.04, vol: 0.4 * s, delay: 0.03 + i * rnd(0.02, 0.05), dist: 8, dest: d });
      thump(d, s, 90, 30, 0.6);
      noise({ brown: true, type: 'lowpass', f0: 500, f1: 70, dur: 0.8, vol: 0.55 * s, delay: 0.06, attack: 0.08, am: { freq: 5, depth: 0.6, type: 'triangle' }, dest: d });
    },
    plasma(s, d) { // ビュワァンとゆがみ、低くうなる
      tone({ type: 'square', f0: 1500, f1: 60, glide: 0.35, dur: 0.5, vol: 0.14 * s, vib: 40, vibDepth: 150, lp: 2800, dist: 4, dest: d });
      thump(d, s, 100, 28, 0.7);
      noise({ type: 'bandpass', f0: 2500, f1: 600, q: 2, dur: 0.4, vol: 0.35 * s, dest: d });
    },
    light(s, d) { // パァンと光がはじけ、キラキラと響く
      noise({ type: 'highpass', f0: 2500, dur: 0.12, vol: 0.4 * s, dest: d });
      [1320, 1760, 2637, 3520, 5274].forEach((f, i) => tone({ f0: f, dur: 1.0, vol: 0.06 * s, delay: i * 0.025, dest: d }));
      tone({ f0: 220, f1: 110, dur: 0.4, vol: 0.25 * s, dest: d });
    },
    acid(s, d) { // ジュワァッと溶けて、ボコボコ泡立つ
      thump(d, s * 0.5, 120, 50, 0.3);
      noise({ type: 'bandpass', f0: 4200, q: 2.5, dur: 1.2, vol: 0.32 * s, attack: 0.02, am: { freq: 23, depth: 0.6 }, dest: d });
      for (let i = 0; i < 14; i++) tone({ f0: rnd(300, 1000), f1: rnd(120, 280), dur: 0.07, vol: 0.1 * s, delay: Math.random() * 1.1, dest: d });
    },
    metal(s, d) { // ガキィィンと金属が響き渡る
      thump(d, s, 150, 50, 0.4);
      noise({ type: 'highpass', f0: 3000, dur: 0.05, vol: 0.6 * s, dist: 6, dest: d });
      [610, 1523, 2389, 3717, 5123].forEach((f, i) => tone({ type: i % 2 ? 'sine' : 'triangle', f0: f, f1: f * 0.995, dur: 1.8 - i * 0.25, vol: 0.09 * s, dest: d }));
    },
    earth(s, d) { // ズドォンと地面が揺れ、ガラガラと岩が崩れる
      thump(d, s * 1.2, 90, 24, 1.0);
      noise({ brown: true, type: 'lowpass', f0: 900, f1: 120, dur: 1.4, vol: 0.9 * s, dist: 5, dest: d });
      debris(d, s, 22, 250, 1400, 1.4);
    },
    void(s, d) { // 空気が吸いこまれ、ズゥンと低くはじける
      noise({ brown: true, type: 'lowpass', f0: 120, f1: 2600, sweep: 0.35, dur: 0.38, vol: 0.45 * s, attack: 0.3, dest: d });
      tone({ f0: 55, f1: 20, delay: 0.32, dur: 1.4, vol: 0.85 * s, dist: 4, dest: d });
      tone({ type: 'sawtooth', f0: 70, f1: 35, delay: 0.32, dur: 1.0, vol: 0.18 * s, lp: 500, dist: 6, dest: d });
      noise({ brown: true, type: 'lowpass', f0: 1500, f1: 80, delay: 0.32, dur: 1.2, vol: 0.5 * s, dest: d });
    },
    ether(s, d) { // ふわっと霊がささやいて消える
      [520, 524, 780, 786, 1040].forEach((f) => tone({ f0: f, f1: f * 0.66, dur: 1.4, vol: 0.05 * s, attack: 0.06, vib: 6, vibDepth: 18, dest: d }));
      noise({ type: 'bandpass', f0: 1800, f1: 600, q: 1.2, dur: 1.2, vol: 0.15 * s, attack: 0.15, dest: d });
    },
    arcane(s, d) { // ボンと魔力がはじける
      thump(d, s, 160, 45, 0.5);
      tone({ f0: 700, f1: 1800, dur: 0.2, vol: 0.18 * s, dest: d });
      for (let i = 0; i < 6; i++) tone({ f0: rnd(2000, 4500), dur: 0.35, vol: 0.04, delay: 0.05 + i * 0.04, dest: d });
    },
    crystal(s, d) { // ガシャァンと結晶が砕け散る
      noise({ type: 'highpass', f0: 3500, f1: 2000, dur: 0.6, vol: 0.5 * s, dist: 3, dest: d });
      thump(d, s * 0.6, 220, 70, 0.3);
      for (let i = 0; i < 16; i++) tone({ f0: rnd(2000, 7500), dur: rnd(0.4, 1.2), vol: 0.04, delay: Math.random() * 0.45, dest: d });
    },
    wind(s, d) { // ゴウッと突風が吹き抜ける
      noise({ type: 'bandpass', f0: 1100, f1: 180, q: 1.2, dur: 1.0, vol: 0.6 * s, attack: 0.03, dest: d });
      noise({ type: 'bandpass', f0: 3000, f1: 700, q: 4, dur: 0.7, vol: 0.18 * s, delay: 0.05, dest: d });
      noise({ brown: true, type: 'lowpass', f0: 300, dur: 0.6, vol: 0.4 * s, dest: d });
    },
    prism(s, d) { // 七色の音階がこぼれ落ちる
      [1568, 1319, 1175, 988, 784, 659, 523].forEach((f, i) => tone({ f0: f * 2, dur: 0.5, vol: 0.06 * s, delay: i * 0.035, dest: d }));
      thump(d, s * 0.6, 140, 50, 0.4);
    },
    sound(s, d) { // ゴォォンと鐘のように長く響く
      [110, 220, 331, 440, 663, 1100].forEach((f, i) => tone({ f0: f, dur: 2.4 - i * 0.3, vol: (0.14 - i * 0.02) * s, dest: d }));
      tone({ type: 'square', f0: 330, dur: 0.5, vol: 0.04 * s, lp: 1500, dest: d }); tone({ type: 'square', f0: 337, dur: 0.5, vol: 0.04 * s, lp: 1500, dest: d });
      thump(d, s * 0.7, 90, 40, 0.5);
    },
    magnet(s, d) { // ブゥゥンと磁気がうなり、ガチンと引き合う
      tone({ type: 'sawtooth', f0: 110, dur: 0.6, vol: 0.15 * s, lp: 900, vib: 25, vibDepth: 10, dest: d });
      tone({ type: 'triangle', f0: 1500, f1: 1200, dur: 0.25, vol: 0.1 * s, dest: d });
      thump(d, s, 120, 40, 0.5);
    },
    force(s, d) { // ドゴォンと重い衝撃が走る
      thump(d, s * 1.3, 110, 26, 0.9);
      noise({ brown: true, type: 'lowpass', f0: 1600, f1: 120, dur: 0.9, vol: 0.8 * s, dist: 7, dest: d });
      [180, 270, 405].forEach((f) => tone({ type: 'triangle', f0: f, f1: f * 0.9, dur: 0.8, vol: 0.06 * s, dest: d }));
    },
    vacuum(s, d) { // 空気が一気に吸いこまれ、パンッと閉じる
      noise({ type: 'bandpass', f0: 300, f1: 4000, sweep: 0.3, q: 1.2, dur: 0.32, vol: 0.4 * s, attack: 0.25, dest: d });
      noise({ type: 'highpass', f0: 2500, dur: 0.05, vol: 0.6 * s, delay: 0.3, dest: d });
      tone({ f0: 70, f1: 30, delay: 0.3, dur: 0.6, vol: 0.6 * s, dest: d });
    },
    time(s, d) { // 時計の音が鳴り、和音が巻き戻るように響く
      for (let i = 0; i < 6; i++) tone({ type: 'square', f0: 2000 + i * 120, dur: 0.02, vol: 0.05, delay: i * 0.07, lp: 5000, dest: d });
      [392, 494, 587, 740].forEach((f, i) => tone({ f0: f * 2, f1: f, dur: 1.4, vol: 0.06 * s, delay: 0.05 + i * 0.05, dest: d }));
      thump(d, s * 0.6, 140, 50, 0.4);
    },
  };

  // ---- 属性ごとの命中音（小さな音） ----
  const HIT = {
    fire(d) { noise({ brown: true, type: 'bandpass', f0: 500, q: 0.8, dur: 0.22, vol: 0.4, am: { freq: 14, depth: 0.5 }, dest: d }); crackles(d, 0.6, 3, 0.2); },
    ice(d) { tone({ f0: rnd(2800, 4200), dur: 0.3, vol: 0.08, dest: d }); noise({ type: 'highpass', f0: 4000, dur: 0.05, vol: 0.2, dest: d }); },
    crystal(d) { tone({ f0: rnd(3000, 5000), dur: 0.3, vol: 0.08, dest: d }); },
    lightning(d) { noise({ type: 'bandpass', f0: rnd(2500, 5000), q: 4, dur: 0.06, vol: 0.35, dist: 8, dest: d }); },
    plasma(d) { tone({ type: 'square', f0: 900, f1: 300, dur: 0.1, vol: 0.07, lp: 2500, dest: d }); },
    metal(d) { tone({ type: 'triangle', f0: 1500, dur: 0.35, vol: 0.1, dest: d }); noise({ type: 'highpass', f0: 3500, dur: 0.03, vol: 0.25, dest: d }); },
    earth(d) { tone({ f0: 180, f1: 60, dur: 0.18, vol: 0.35, dest: d }); },
    acid(d) { noise({ type: 'bandpass', f0: 4000, q: 3, dur: 0.2, vol: 0.15, dest: d }); },
    sound(d) { tone({ f0: 660, dur: 0.4, vol: 0.09, dest: d }); },
  };

  // ---- 属性ごとの素材の音（第22版）。ない属性は、合成した音だけ ----
  // 発動（自分の手元）
  const SCAST = {
    fire() { sample('ignite', { vol: 0.75 }); sample('fire_wind', { offset: 0.75, dur: 1.2, vol: 0.55, rate: 1.1 }); },
    ice() { sample('ice', { offset: 0.45, dur: 1.4, vol: 0.7, rev: 0.25 }); },
    lightning() { sample('thunder', { offset: 0.08, dur: 0.5, vol: 0.7 }); },
    plasma() { sample('thunder', { offset: 0.08, dur: 0.4, vol: 0.6, rate: 0.75 }); },
    light() { sample('cast_holy', { offset: 0.25, dur: 1.5, vol: 0.6, rate: 1.1, rev: 0.3 }); },
    prism() { sample('cast_holy', { offset: 0.25, dur: 1.3, vol: 0.5, rate: 1.35, rev: 0.3 }); },
    arcane() { sample('chant_a', { offset: 0.2, dur: 1.2, vol: 0.55, rate: 1.15, rev: 0.3 }); },
    ether() { sample('chant_b', { offset: 0.1, dur: 1.5, vol: 0.55, rate: 0.9, rev: 0.4 }); },
    time() { sample('chant_b', { offset: 0.1, dur: 1.1, vol: 0.45, rate: 1.25, rev: 0.3 }); },
    crystal() { sample('ice', { offset: 0.45, dur: 1.1, vol: 0.6, rate: 1.35, rev: 0.3 }); },
    steam() { sample('fire_wind', { offset: 0.6, dur: 1.0, vol: 0.45, rate: 1.4 }); },
    wind() { sample('fire_wind', { offset: 0.5, dur: 1.0, vol: 0.4, rate: 1.6, lp: 5000 }); },
    void() { sample('converge', { dur: 1.2, vol: 0.5, rate: 0.7, rev: 0.3 }); },
    vacuum() { sample('converge', { dur: 0.9, vol: 0.45, rate: 1.2 }); },
  };
  // 着弾（s = 大きさ、d = 鳴った場所の出口）
  let fireAlt = 0;
  const SIMPACT = {
    fire(s, d) { sample((fireAlt++ % 2) ? 'fire_a' : 'fire_b', { vol: 0.85 * s, rate: 0.9 + Math.random() * 0.2, dest: d }); },
    ice(s, d) { sample('impact_frost', { offset: 1.15, dur: 2.4, vol: 0.8 * s, dest: d }); },
    crystal(s, d) { sample('impact_frost', { offset: 1.15, dur: 1.8, vol: 0.7 * s, rate: 1.35, dest: d }); },
    lightning(s, d) { sample('thunder', { offset: 0.1, dur: 0.7, vol: 0.8 * s, dest: d }); },
    plasma(s, d) { sample('thunder', { offset: 0.1, dur: 0.55, vol: 0.7 * s, rate: 0.7, dest: d }); },
    light(s, d) { sample('cast_holy', { offset: 0.35, dur: 1.2, vol: 0.55 * s, rate: 1.5, dest: d }); },
    earth(s, d) { sample('impact_epic', { dur: 1.6, vol: 0.6 * s, rate: 0.9, dest: d }); },
    metal(s, d) { sample('impact_epic', { dur: 1.4, vol: 0.5 * s, rate: 1.15, dest: d }); },
    force(s, d) { sample('impact_epic', { dur: 1.7, vol: 0.65 * s, rate: 0.8, dest: d }); },
    void(s, d) { sample('impact_epic', { dur: 2.0, vol: 0.6 * s, rate: 0.65, dest: d }); },
    arcane(s, d) { sample('impact_epic', { dur: 1.2, vol: 0.4 * s, rate: 1.25, dest: d }); },
  };

  const API = {
    unlock,
    get enabled() { return enabled; },
    get state() { return ctx ? ctx.state : 'none'; },
    elements: () => Object.keys(IMPACT),
    vary: () => lastVary,
    info: () => ({ reverb: !!revIn, brownNoise: !!brown, state: ctx ? ctx.state : 'none', samples: Object.keys(samples).length, sampleKeys: Object.keys(samples), voices: sampleVoices }),
    sampleCount: () => Object.keys(samples).length,
    sampleLen: (key) => (samples[key] ? Math.round(samples[key].duration * 100) / 100 : 0),
    playSample: (key, o) => (ready() ? sample(key, o) : false),
    setEnabled(v) {
      enabled = !!v;
      if (master) master.gain.setTargetAtTime(enabled ? 0.9 : 0, ctx.currentTime, 0.05);
    },
    // 素材の音がある属性は、素材を鳴らし、合成した音は小さくして重ねる（素材がまだ読めていなければ、合成した音だけ）
    cast(elem) {
      if (!ready() || !throttle('cast', 40)) return;
      const f = SCAST[elem], withS = !!f && Object.keys(samples).length > 0;
      varied(() => { if (withS) f(); soft(withS ? 0.45 : 1, () => (CAST[elem] || CAST.arcane)()); }, 0.045, 0.1);
    },
    impact(elem, big, ap) {
      if (!ready() || !throttle('impact', 45)) return;
      const s = Math.min(1.6, 0.45 + (big || 1) * 0.15);
      const d = bus(ap, 0.3 + s * 0.15), f = SIMPACT[elem], withS = !!f && Object.keys(samples).length > 0;
      varied(() => { if (withS) f(s, d); soft(withS ? 0.5 : 1, () => (IMPACT[elem] || IMPACT.arcane)(s, d)); }, 0.06, 0.12);
    },
    // 召喚: 詠唱の声と、召喚獣ごとの音（ゴーレムは着地のドスン、精霊は光、獣はうなり声、使い魔は鈴）
    summon(type, elem, ap) {
      if (!ready()) return;
      const d = bus(ap, 0.5);
      sample('chant_b', { vol: 0.6, rate: type === 'wisp' ? 1.5 : 0.95, dur: type === 'wisp' ? 1.0 : 2.2, dest: d });
      if (type === 'golem') {
        sample('impact_epic', { delay: 0.35, vol: 0.7, rate: 0.7, dur: 2.0, dest: d });
        soft(1, () => { thump(d, 1.2, 80, 22, 1.2); debris(d, 0.8, 14, 200, 1200, 0.9); });
      } else if (type === 'spirit') {
        sample('cast_holy', { offset: 0.2, delay: 0.2, vol: 0.5, rate: 1.2, dur: 1.8, dest: d });
        [988, 1319, 1760].forEach((f, i) => tone({ f0: f, dur: 0.9, vol: 0.05, delay: 0.3 + i * 0.07, dest: d }));
      } else if (type === 'beast') {
        sample('fire_wind', { offset: 0.6, delay: 0.25, vol: 0.4, rate: 1.5, dur: 1.0, dest: d });
        tone({ type: 'sawtooth', f0: 95, f1: 70, delay: 0.35, dur: 0.9, vol: 0.18, vib: 28, vibDepth: 14, lp: 700, dist: 4, dest: d });
        noise({ brown: true, type: 'bandpass', f0: 350, q: 1.5, delay: 0.35, dur: 0.8, vol: 0.35, am: { freq: 30, depth: 0.6 }, dest: d });
      } else {
        [1568, 2093, 2637].forEach((f, i) => tone({ f0: f, dur: 0.6, vol: 0.04, delay: 0.1 + i * 0.05, dest: d }));
      }
    },
    // 障壁: 物の壁は地面からせり上がる音、光の壁・ドーム・大盾は光の音
    barrier(elem, shape, ap) {
      if (!ready() || !throttle('barrier', 60)) return;
      const d = bus(ap, 0.4);
      const solid = shape === 'wall' && (elem === 'earth' || elem === 'metal' || elem === 'ice' || elem === 'crystal');
      if (solid) {
        if (elem === 'ice' || elem === 'crystal') sample('ice', { offset: 0.5, dur: 1.2, vol: 0.6, rate: elem === 'crystal' ? 1.3 : 1, dest: d });
        else sample('impact_epic', { vol: 0.45, rate: elem === 'metal' ? 1.3 : 1.1, dur: 1.3, dest: d });
        noise({ brown: true, type: 'lowpass', f0: 500, f1: 120, dur: 0.6, vol: 0.5, attack: 0.08, dest: d });
      } else {
        sample('cast_holy', { offset: 0.2, dur: shape === 'dome' ? 2.2 : 1.0, vol: 0.5, rate: shape === 'dome' ? 0.9 : 1.5, dest: d });
        tone({ type: 'triangle', f0: 220, f1: 330, dur: 0.6, vol: 0.06, attack: 0.1, dest: d });
      }
    },
    hit(elem, ap) {
      if (!ready() || !throttle('hit', 30)) return;
      const d = bus(ap, 0.2);
      varied(() => { if (HIT[elem]) HIT[elem](d); else tone({ type: 'triangle', f0: rnd(600, 750), f1: 300, dur: 0.1, vol: 0.14, dest: d }); }, 0.08, 0.15);
    },
    crackle(ap) { if (!ready() || !throttle('crackle', 90)) return; crackles(bus(ap, 0.15), 0.6, 4, 0.2); },
    // 壁をつらぬいたとき（ズドッ）
    pierce(elem, ap) {
      if (!ready() || !throttle('pierce', 40)) return;
      const d = bus(ap, 0.35);
      pitchK = 0.92 + Math.random() * 0.16;
      thump(d, 0.8, 170, 50, 0.3);
      noise({ brown: true, type: 'lowpass', f0: 2500, f1: 300, dur: 0.3, vol: 0.5, dist: 4, dest: d });
      debris(d, 0.6, 5, 400, 2000, 0.25);
      pitchK = 1;
    },
    blocked(ap) { if (!ready() || !throttle('blocked', 40)) return; const d = bus(ap, 0.3); tone({ type: 'triangle', f0: 420, f1: 260, dur: 0.15, vol: 0.14, dest: d }); noise({ brown: true, type: 'lowpass', f0: 1500, f1: 200, dur: 0.2, vol: 0.35, dest: d }); },
    crumble(ap) { if (!ready() || !throttle('crumble', 80)) return; IMPACT.earth(1.0, bus(ap, 0.4)); },
    // 足音（第27版）。kind: stone（石畳）/ cave（洞窟）/ sand（砂）/ bone（骸骨）/ slime / soft（ローブ）/ heavy（守護者・ゴーレム）/ flap（羽ばたき）
    // ap を渡すと、その場所から聞こえる（敵・召喚獣・友達）。k は大きさ
    step(kind, ap, k) {
      if (!ready() || !throttle(ap ? 'stepE' : 'stepP', ap ? 45 : 110)) return;
      k = k || 1;
      const d = ap ? bus(ap, kind === 'cave' || kind === 'heavy' ? 0.55 : 0.2) : undefined;
      const r = rnd(0.9, 1.1);
      if (kind === 'stone') {
        noise({ type: 'bandpass', f0: 2200 * r, q: 1.4, dur: 0.045, vol: 0.13 * k, attack: 0.002, dest: d });
        tone({ f0: 150 * r, f1: 70, glide: 0.06, dur: 0.07, vol: 0.16 * k, dest: d });
      } else if (kind === 'dirt') {
        noise({ brown: true, type: 'lowpass', f0: 900 * r, dur: 0.07, vol: 0.2 * k, attack: 0.004, dest: d });
        noise({ type: 'bandpass', f0: 2600 * r, q: 1.6, dur: 0.04, vol: 0.05 * k, delay: 0.01, dest: d });
      } else if (kind === 'cave') {
        noise({ brown: true, type: 'lowpass', f0: 1100 * r, dur: 0.08, vol: 0.32 * k, attack: 0.002, dest: d, rev: d ? 0 : 0.35 });
        noise({ type: 'bandpass', f0: 3200 * r, q: 2, dur: 0.03, vol: 0.06 * k, delay: 0.012, dest: d });
        tone({ f0: 110 * r, f1: 55, glide: 0.08, dur: 0.09, vol: 0.18 * k, dest: d });
      } else if (kind === 'sand') {
        noise({ type: 'highpass', f0: 2500 * r, dur: 0.09, vol: 0.08 * k, attack: 0.01, dest: d });
        noise({ brown: true, type: 'lowpass', f0: 600, dur: 0.06, vol: 0.14 * k, dest: d });
      } else if (kind === 'bone') {
        tone({ type: 'triangle', f0: 1150 * r, f1: 900, dur: 0.035, vol: 0.07 * k, dest: d });
        tone({ type: 'triangle', f0: 1600 * r, dur: 0.025, vol: 0.05 * k, delay: 0.03, dest: d });
        noise({ type: 'bandpass', f0: 3000, q: 3, dur: 0.02, vol: 0.08 * k, dest: d });
      } else if (kind === 'slime') {
        tone({ f0: 300 * r, f1: 110, glide: 0.1, dur: 0.13, vol: 0.12 * k, vib: 18, vibDepth: 25, dest: d });
        noise({ brown: true, type: 'lowpass', f0: 700, dur: 0.1, vol: 0.18 * k, dest: d });
      } else if (kind === 'soft') {
        noise({ brown: true, type: 'lowpass', f0: 800 * r, dur: 0.06, vol: 0.12 * k, dest: d });
      } else if (kind === 'heavy') {
        thump(d, 0.55 * k, 75 * r, 28, 0.32);
        noise({ brown: true, type: 'lowpass', f0: 500, dur: 0.2, vol: 0.3 * k, dest: d });
      } else if (kind === 'flap') {
        noise({ type: 'bandpass', f0: 700 * r, f1: 300, q: 0.8, dur: 0.12, vol: 0.09 * k, attack: 0.02, dest: d });
      }
    },
    // 第56版: 灯籠が灯る音。i 番目に灯るほど 1 音ずつ上がる（五音の音階、3 オクターブで一巡）。ふわっと火がつく音も重ねる
    lantern(i, ap) {
      if (!ready() || !throttle('lantern', 25)) return;
      const S = [0, 2, 4, 7, 9], n = Math.max(0, i | 0) % 15, f = 392 * Math.pow(2, (12 * Math.floor(n / 5) + S[n % 5]) / 12), d = bus(ap, 0.55);
      tone({ f0: f, dur: 1.1, vol: 0.13, dest: d }); tone({ type: 'triangle', f0: f * 2, dur: 0.5, vol: 0.035, delay: 0.012, dest: d });
      noise({ brown: true, type: 'lowpass', f0: 900, f1: 250, dur: 0.28, vol: 0.2, attack: 0.02, dest: d });
    },
    lanternOut(ap) { if (!ready() || !throttle('lanternOut', 60)) return; const d = bus(ap, 0.3); tone({ f0: 330, f1: 140, dur: 0.3, vol: 0.06, dest: d }); noise({ type: 'highpass', f0: 2600, f1: 700, dur: 0.35, vol: 0.12, dest: d }); },
    crit() { if (!ready()) return; tone({ f0: 1800, f1: 2600, dur: 0.18, vol: 0.12, rev: 0.4 }); tone({ f0: 2700, dur: 0.25, vol: 0.06, delay: 0.05, rev: 0.4 }); },
    destroy(ap) {
      if (!ready() || !throttle('destroy', 60)) return;
      const d = bus(ap, 0.3);
      noise({ type: 'highpass', f0: 1200, dur: 0.3, vol: 0.35, dest: d });
      debris(d, 0.8, 8, 500, 3000, 0.4);
      [1047, 1319, 1568].forEach((f, i) => tone({ f0: f, dur: 0.35, vol: 0.08, delay: 0.05 + i * 0.06, rev: 0.4 }));
    },
    zap(ap) { if (!ready() || !throttle('zap', 50)) return; noise({ type: 'bandpass', f0: rnd(2000, 5000), q: 4, dur: 0.08, vol: 0.35, dist: 8, dest: bus(ap, 0.25) }); },
    thunder(ap) { if (!ready() || !throttle('thunder', 120)) return; const d = bus(ap, 0.6); sample('thunder', { offset: 0.1, dur: 0.8, vol: 0.8, rate: 0.85 + Math.random() * 0.2, dest: d }); soft(has('thunder') ? 0.6 : 1, () => IMPACT.lightning(1.3, d)); },
    whoosh() { if (!ready() || !throttle('whoosh', 60)) return; noise({ type: 'bandpass', f0: 500, f1: 2200, q: 1.2, dur: 0.3, vol: 0.22, attack: 0.05 }); },
    rumble(dd) { if (!ready()) return; noise({ brown: true, type: 'lowpass', f0: 300, f1: 60, dur: dd || 1.5, vol: 0.6, attack: 0.3, am: { freq: 4, depth: 0.4 } }); tone({ f0: 45, f1: 30, dur: dd || 1.5, vol: 0.4, attack: 0.3 }); },
    charge(dd) { if (!ready()) return; sample('converge', { vol: 0.5, rate: Math.max(0.6, Math.min(1.4, 2.3 / ((dd || 1) * 1.6))), rev: 0.5 }); tone({ type: 'sawtooth', f0: 70, f1: 900, dur: dd || 1, vol: 0.12, lp: 2500, attack: 0.25, rev: 0.5 }); noise({ type: 'bandpass', f0: 200, f1: 5000, q: 2, dur: dd || 1, vol: 0.18, attack: 0.4, rev: 0.5 }); },
    // 隠し魔法の大爆発（映画のような重ね方）
    bigBoom() {
      if (!ready()) return;
      const d = bus(null, 0.7);
      sample('impact_epic', { vol: 1.0, rate: 0.72, dest: d });
      sample('impact_epic', { vol: 0.5, rate: 1.0, delay: 0.04, dest: d });
      thump(d, 1.6, 110, 18, 2.0);
      noise({ brown: true, type: 'lowpass', f0: 3200, f1: 45, sweep: 2.2, dur: 3.2, vol: 1.0, dist: 8, dest: d });
      noise({ type: 'bandpass', f0: 1200, f1: 200, q: 0.5, dur: 1.2, vol: 0.5, dest: d });
      noise({ brown: true, type: 'lowpass', f0: 400, f1: 60, delay: 0.4, dur: 3.0, vol: 0.6, attack: 0.3, am: { freq: 3, depth: 0.5, type: 'triangle' }, dest: d });
      debris(d, 1.2, 30, 300, 2500, 2.5);
      crackles(d, 1, 25, 3);
    },
    // 消滅領域（第22版で壮大に）: 球が生まれると、空間が吸いこまれ（収束）、低い合唱と和音が少しずつ高まって、球が閉じる瞬間に向かう
    eraseStart() {
      if (!ready()) return;
      const d = bus(null, 1.0);
      API.duck(3.6);
      // 素材: 収束（少し低く）と、深く落とした詠唱の声を2つ重ねる
      sample('converge', { vol: 0.95, rate: 0.82, dest: d, rev: 0.6 });
      sample('chant_a', { vol: 0.75, rate: 0.6, fadeIn: 0.35, dest: d, rev: 0.8 });
      sample('chant_b', { vol: 0.5, rate: 0.5, delay: 0.35, fadeIn: 0.5, dest: d, rev: 0.8 });
      // 空気が一気に吸いこまれる
      noise({ brown: true, type: 'lowpass', f0: 100, f1: 3000, sweep: 0.6, dur: 0.8, vol: 0.6, attack: 0.5, dest: d });
      noise({ type: 'bandpass', f0: 6000, f1: 400, sweep: 0.9, q: 1.2, dur: 0.9, vol: 0.3, attack: 0.05, dest: d });
      // 地の底からせり上がる低音（球が閉じる 1.9 秒後に向かって大きくなる）
      tone({ f0: 28, f1: 58, glide: 1.9, dur: 2.0, vol: 0.6, attack: 1.2, dest: d });
      tone({ type: 'sawtooth', f0: 41, f1: 82, glide: 1.9, dur: 2.0, vol: 0.12, attack: 1.4, lp: 300, dest: d });
      // 遠くの合唱のような和音（D・A・D・F・A・E）が、ゆっくり満ちていく
      [146.8, 220, 293.7, 349.2, 440, 659.3].forEach((f, i) => {
        tone({ type: 'sawtooth', f0: f, dur: 2.1, vol: 0.035, attack: 1.1 + i * 0.05, lp: 1400, vib: 5 + i * 0.3, vibDepth: 4, dest: d });
        tone({ type: 'sawtooth', f0: f * 1.004, dur: 2.1, vol: 0.03, attack: 1.2 + i * 0.05, lp: 1100, dest: d });
      });
      // 逆回しのシンバルのような、高まっていくシャーという音
      noise({ type: 'highpass', f0: 2500, f1: 7000, sweep: 1.9, dur: 1.95, vol: 0.32, attack: 1.8, dest: d });
      // 耳鳴りのような高い音
      tone({ f0: 2637, f1: 2793, dur: 1.9, vol: 0.03, attack: 0.5, vib: 5, vibDepth: 12, dest: d });
      tone({ f0: 3951, dur: 1.7, vol: 0.018, attack: 0.6, dest: d });
    },
    // 消滅領域: 球が閉じて、すべてが消える（重い衝撃を2つの高さで重ね、地鳴りと、澄んだ鐘の余韻が長く残る）
    eraseEnd() {
      if (!ready()) return;
      const d = bus(null, 1.0);
      API.duck(4.5);
      sample('impact_epic', { vol: 1.0, rate: 0.62, dest: d, rev: 0.9 });
      sample('impact_epic', { vol: 0.65, rate: 0.95, delay: 0.02, dest: d });
      sample('cast_holy', { offset: 0.3, vol: 0.4, rate: 0.75, delay: 0.5, fadeIn: 0.6, dest: d, rev: 1 });
      noise({ type: 'highpass', f0: 3000, dur: 0.1, vol: 0.6, dest: d });
      thump(d, 1.6, 70, 16, 2.4);
      noise({ brown: true, type: 'lowpass', f0: 2400, f1: 40, sweep: 2.4, dur: 3.2, vol: 0.85, dist: 6, dest: d });
      noise({ brown: true, type: 'lowpass', f0: 300, f1: 50, delay: 0.3, dur: 3.4, vol: 0.5, attack: 0.4, am: { freq: 2.5, depth: 0.5, type: 'triangle' }, dest: d });
      [1568, 2349, 3136, 4699, 6272].forEach((f, i) => tone({ f0: f, dur: 3.6 - i * 0.4, vol: 0.055, delay: 0.05 + i * 0.03, dest: d }));
      [196, 293.7, 392].forEach((f, i) => tone({ type: 'triangle', f0: f, dur: 3.2, vol: 0.05, attack: 0.3, delay: 0.25 + i * 0.08, dest: d }));
    },
    // まわりの音（BGM）を一時的に遠のかせる
    duck(sec, depth) {
      if (!ctx || !bgm.bus) return;
      const t = ctx.currentTime, v = bgm.on && bgm.enabled ? bgm.vol * 0.9 : 0;
      bgm.bus.gain.cancelScheduledValues(t);
      bgm.bus.gain.setTargetAtTime(v * (depth == null ? 0.12 : depth), t, depth != null && depth < 0.05 ? 0.04 : 0.15);
      bgm.bus.gain.setTargetAtTime(v, t + (sec || 1.5), 0.8);
      bgm.ducked = t + (sec || 1.5);
    },
    // ---- 画面操作の音 ----
    click() { if (!ready()) return; tone({ type: 'triangle', f0: 900, f1: 700, dur: 0.06, vol: 0.08 }); },
    addWord(i) { if (!ready()) return; const notes = [523, 659, 784, 1047]; tone({ f0: notes[i % 4], dur: 0.3, vol: 0.12, rev: 0.3 }); tone({ f0: notes[i % 4] * 2, dur: 0.25, vol: 0.04, delay: 0.02 }); },
    removeWord() { if (!ready()) return; tone({ f0: 500, f1: 250, dur: 0.12, vol: 0.1 }); },
    reveal(len) {
      if (!ready() || !throttle('reveal', 120)) return;
      const n = Math.min(10, 4 + (len || 3));
      for (let i = 0; i < n; i++) tone({ f0: rnd(1400, 3600), dur: 0.5, vol: 0.04, delay: i * 0.045, rev: 0.6 });
      tone({ f0: 262, dur: 1.2, vol: 0.08, attack: 0.05, rev: 0.6 }); tone({ f0: 392, dur: 1.2, vol: 0.06, attack: 0.05, rev: 0.6 });
    },
    register() { if (!ready()) return; [523, 659, 784, 1047].forEach((f, i) => tone({ f0: f, dur: 0.7, vol: 0.08, delay: i * 0.05, rev: 0.4 })); },
    secret() {
      if (!ready()) return;
      [392, 523, 659, 784, 1047, 1319].forEach((f, i) => { tone({ f0: f, dur: 1.2, vol: 0.09, delay: i * 0.09, rev: 0.6 }); tone({ type: 'triangle', f0: f / 2, dur: 1.2, vol: 0.05, delay: i * 0.09 }); });
      noise({ type: 'highpass', f0: 6000, dur: 1.4, vol: 0.08, attack: 0.3, rev: 0.6 });
    },
    error() { if (!ready() || !throttle('error', 200)) return; tone({ type: 'square', f0: 140, dur: 0.15, vol: 0.06, lp: 800 }); tone({ type: 'square', f0: 120, dur: 0.15, vol: 0.06, lp: 800, delay: 0.12 }); },
    slot() { if (!ready()) return; tone({ f0: 1200, dur: 0.08, vol: 0.06 }); },
    tick() { if (!ready()) return; tone({ type: 'square', f0: 1000, dur: 0.05, vol: 0.05, lp: 3000 }); },
    // 対戦: 自分が魔法を受けた
    hurt(big) {
      if (!ready() || !throttle('hurt', 90)) return;
      tone({ type: 'sawtooth', f0: big ? 220 : 300, f1: 70, dur: 0.22, vol: big ? 0.14 : 0.09, lp: 1400 });
      noise({ brown: true, type: 'lowpass', f0: 500, dur: 0.18, vol: big ? 0.25 : 0.15 });
    },
    // 対戦: 自分が倒れた
    down() {
      if (!ready()) return;
      [392, 330, 262, 196].forEach((f, i) => tone({ type: 'triangle', f0: f, dur: 0.5, vol: 0.09, delay: i * 0.14, rev: 0.5 }));
      noise({ brown: true, type: 'lowpass', f0: 300, dur: 1.2, vol: 0.2, attack: 0.05 });
    },
    // 対戦: 復活した
    respawn() { if (!ready()) return; [523, 659, 784].forEach((f, i) => tone({ f0: f, dur: 0.5, vol: 0.07, delay: i * 0.07, rev: 0.5 })); },
    // 対戦: 相手を倒した
    killed() { if (!ready()) return; [784, 988, 1319].forEach((f, i) => tone({ type: 'triangle', f0: f, dur: 0.35, vol: 0.1, delay: i * 0.06, rev: 0.3 })); },
    // 対戦: だれかが部屋に入った・出た
    join() { if (!ready()) return; tone({ f0: 660, dur: 0.15, vol: 0.06 }); tone({ f0: 990, dur: 0.2, vol: 0.06, delay: 0.1 }); },
    start() { if (!ready()) return; [523, 784, 1047].forEach((f, i) => tone({ f0: f, dur: 0.4, vol: 0.1, delay: i * 0.12, rev: 0.4 })); },
    finish() { if (!ready()) return; [1047, 784, 659, 1047, 1319].forEach((f, i) => tone({ f0: f, dur: 0.5, vol: 0.1, delay: i * 0.1, rev: 0.4 })); },
    micOn() { if (!ready()) return; tone({ f0: 660, dur: 0.12, vol: 0.08 }); tone({ f0: 990, dur: 0.15, vol: 0.08, delay: 0.08 }); },
    micOff() { if (!ready()) return; tone({ f0: 990, dur: 0.12, vol: 0.08 }); tone({ f0: 660, dur: 0.15, vol: 0.08, delay: 0.08 }); },
    heard() { if (!ready()) return; tone({ f0: 1400, dur: 0.08, vol: 0.05 }); },
  };

  // ---- BGM（第59版で作り直し）: 場所ごとの曲を、その場で作曲しながら演奏する ----
  // 曲は「段落（和音の進み方）」をつないで進む。段落が変わるたびに、楽器の組み合わせとメロディーの動機を選び直すので、同じ演奏はくり返さない。
  // 場面: practice（練習場）・town（村）・dungeon（ダンジョン）・guard（守護者の部屋）・arena（闘技場）・field（夜の草原）・boss（天の魔導王）・dawn（夜明け）
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const chance = (p) => Math.random() < p;
  const irand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const bgm = { on: false, enabled: true, vol: 0.6, mood: 1, bus: null, echo: null, sg: null, se: null, timer: 0, next: 0, bar: 0, notes: 0,
    scene: 'practice', k: 1, opts: {}, song: null, songName: '', S: null, ducked: 0, log: [], secLog: [], meter: null };

  function bgmNodes() {
    if (bgm.bus) return;
    bgm.bus = ctx.createGain(); bgm.bus.gain.value = 0;
    bgm.bus.connect(ambBus);
    // こだま（曲のテンポに合わせて長さを変える）
    const d = ctx.createDelay(2); d.delayTime.value = 0.42;
    const fb = ctx.createGain(); fb.gain.value = 0.36;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    d.connect(lp); lp.connect(fb); fb.connect(d);
    const wet = ctx.createGain(); wet.gain.value = 0.5; lp.connect(wet); wet.connect(bgm.bus);
    bgm.echo = d;
    // 曲全体を残響にも送る
    const rs = ctx.createGain(); rs.gain.value = 0.8; bgm.bus.connect(rs); rs.connect(revIn);
    bgm.meter = ctx.createAnalyser(); bgm.meter.fftSize = 2048; bgm.bus.connect(bgm.meter);
  }
  // 1つの音（オシレーター → フィルター → 音量の形 → 曲の出口）
  function bv(o) {
    const t0 = Math.max(o.t, ctx.currentTime), len = o.len, end = t0 + len;
    const osc = ctx.createOscillator(); osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t0);
    if (o.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f1), t0 + (o.glide || len));
    if (o.detune) osc.detune.value = o.detune;
    if (o.vib) { // ビブラート（少し遅れてかかる）
      const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = o.vib;
      lg.gain.setValueAtTime(0, t0); lg.gain.linearRampToValueAtTime(o.f * (o.vibD || 0.006), t0 + Math.min(len, o.vibIn || 0.4));
      l.connect(lg); lg.connect(osc.frequency); l.start(t0); l.stop(end + 0.1);
    }
    const g = ctx.createGain(), att = Math.min(o.attack || 0.01, len * 0.9), vol = Math.max(0.0002, o.vol);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + att);
    if (o.sustain) g.gain.setValueAtTime(vol, Math.max(t0 + att, end - (o.release || 0.3)));
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    let node = osc;
    if (o.lp) {
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = o.q || 0.6;
      f.frequency.setValueAtTime(o.lp, t0);
      if (o.lpTo) f.frequency.exponentialRampToValueAtTime(o.lpTo, t0 + Math.min(len, o.lpT || len));
      else if (o.lp2) { f.frequency.linearRampToValueAtTime(o.lp2, t0 + len * 0.5); f.frequency.linearRampToValueAtTime(o.lp, end); }
      node.connect(f); node = f;
    }
    if (o.formants) { // 「アー」「ウー」という声のような響き
      const sum = ctx.createGain(); sum.gain.value = 1;
      o.formants.forEach(([fq, q, gn]) => { const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fq; bp.Q.value = q; const gg = ctx.createGain(); gg.gain.value = gn; node.connect(bp); bp.connect(gg); gg.connect(sum); });
      node = sum;
    }
    node.connect(g);
    let out = g;
    if (o.pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan)); g.connect(p); out = p; }
    out.connect(o.dest || bgm.sg || bgm.bus);
    if (o.echo && bgm.se) { const e = ctx.createGain(); e.gain.value = o.echo; out.connect(e); e.connect(bgm.se); }
    osc.start(t0); osc.stop(end + 0.1);
    bgm.notes++;
  }
  // 1つの雑音（打楽器・息の音など）
  function bnz(o) {
    const t0 = Math.max(o.t, ctx.currentTime), end = t0 + o.len, vol = Math.max(0.0002, o.vol), att = Math.min(o.attack || 0.003, o.len * 0.9);
    const src = ctx.createBufferSource(); src.buffer = o.brown ? brown : white; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = o.ft || 'bandpass'; f.frequency.setValueAtTime(o.f, t0);
    if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, end); f.Q.value = o.q || 0.8;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + att);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    src.connect(f); f.connect(g);
    let out = g;
    if (o.pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = o.pan; g.connect(p); out = p; }
    out.connect(o.dest || bgm.sg || bgm.bus);
    src.start(t0, Math.random() * 2); src.stop(end + 0.05);
    bgm.notes++;
  }

  // 楽器（すべてその場で合成）
  const INS = {
    // やわらかな和音（少しずらした 2 つののこぎり波を左右に広げる）
    pad(t, len, ms, o) {
      o = o || {}; const v = o.vol || 0.014, cut = o.cut || 700, att = o.att || 2, rel = o.rel || 2.5;
      ms.forEach((m, i) => {
        const f = mtof(m), s = t + i * (o.stag == null ? 0.1 : o.stag);
        bv({ t: s, len, f, type: 'sawtooth', detune: -7, vol: v, attack: att, sustain: true, release: rel, lp: cut, lp2: o.cut2 || cut * 1.8, pan: -0.35 });
        bv({ t: s, len, f, type: 'sawtooth', detune: 7, vol: v, attack: att, sustain: true, release: rel, lp: cut, lp2: o.cut2 || cut * 1.8, pan: 0.35 });
        if (!o.thin) bv({ t: s, len, f: f * 2, type: 'triangle', vol: v * 0.45, attack: att + 0.5, sustain: true, release: rel });
      });
    },
    // 低音
    sub(t, len, m, v, o) {
      o = o || {};
      bv({ t, len, f: mtof(m), type: 'sine', vol: v, attack: o.att || 0.02, sustain: true, release: o.rel || Math.min(0.3, len * 0.5) });
      if (o.edge) bv({ t, len: Math.min(len, 0.5), f: mtof(m + 12), type: 'triangle', vol: v * 0.35, attack: 0.004, lp: 1100, lpTo: 300 });
    },
    // はじく弦（リュートやハープ）
    pluck(t, m, v, len, pan) {
      const f = mtof(m);
      bv({ t, len: len || 1.4, f, type: 'triangle', vol: v, attack: 0.003, lp: 3600, lpTo: 520, lpT: 0.5, pan });
      bv({ t, len: (len || 1.4) * 0.4, f: f * 2, type: 'sine', vol: v * 0.25, attack: 0.002, pan });
    },
    // 鈴（こだまが残る）
    bell(t, m, v, echo, pan) {
      const f = mtof(m);
      bv({ t, len: 3.2, f, vol: v, attack: 0.006, echo: echo || 0, pan });
      bv({ t, len: 1.6, f: f * 2.756, vol: v * 0.26, attack: 0.004, echo: (echo || 0) * 0.6, pan });
      bv({ t, len: 0.8, f: f * 5.404, vol: v * 0.1, attack: 0.003, pan });
    },
    // 笛（息の音と、遅れてかかるビブラート）
    flute(t, m, len, v, o) {
      o = o || {}; const f = mtof(m);
      bv({ t, len: len + 0.25, f, type: 'sine', vol: v, attack: Math.min(0.09, len * 0.3), sustain: true, release: 0.2, vib: 5.2, vibD: 0.007, vibIn: Math.min(len, 0.6), echo: o.echo == null ? 0.35 : o.echo, pan: o.pan });
      bv({ t, len: len + 0.2, f: f * 2, type: 'sine', vol: v * 0.12, attack: 0.08, sustain: true, release: 0.2, pan: o.pan });
      bnz({ t, len: Math.min(0.18, len), f: f * 2, q: 2, vol: v * 0.3, attack: 0.02, pan: o.pan });
    },
    // 合唱（oo: 「ウー」。ふつうは「アー」）
    choir(t, len, ms, v, o) {
      o = o || {};
      const fm = o.oo ? [[400, 6, 1], [800, 8, 0.4], [2600, 10, 0.12]] : [[700, 6, 1], [1150, 8, 0.6], [2600, 10, 0.25]];
      ms.forEach((m, i) => bv({ t: t + i * 0.06, len, f: mtof(m), type: 'sawtooth', vol: v, attack: o.att || 1.2, sustain: true, release: o.rel || 1.5, vib: 4.6 + i * 0.3, vibD: 0.004, vibIn: 1, formants: fm, pan: i % 2 ? 0.3 : -0.3 }));
    },
    // 弦（刻み・長い音）
    strings(t, len, m, v, o) {
      o = o || {}; const f = mtof(m);
      [-6, 6].forEach((dt, i) => bv({ t, len, f, type: 'sawtooth', detune: dt, vol: v, attack: o.att || 0.01, sustain: !!o.sus, release: o.rel || 0.08, lp: o.cut || 1700, lpTo: o.cutTo, pan: i ? 0.25 : -0.25 }));
    },
    // 金管（フィルターが開いて、ぶわっと鳴る）
    brass(t, len, ms, v) {
      ms.forEach((m) => { const f = mtof(m); [-5, 5].forEach((dt) => bv({ t, len, f, type: 'sawtooth', detune: dt, vol: v, attack: 0.03, sustain: true, release: Math.min(0.4, len * 0.4), lp: 500, lp2: 2600, q: 1.2 })); });
    },
    // 柔らかい鍵盤（長く残る）
    keys(t, m, v, len, pan) {
      const f = mtof(m);
      bv({ t, len: len || 3, f, type: 'sine', vol: v, attack: 0.005, echo: 0.4, pan });
      bv({ t, len: (len || 3) * 0.5, f: f * 2, type: 'triangle', vol: v * 0.18, attack: 0.004, lp: 2000, lpTo: 400, pan });
      bv({ t, len: 0.6, f: f * 3, type: 'sine', vol: v * 0.06, attack: 0.003, pan });
    },
    // どら（金属の、ずれた倍音）
    gong(t, m, v, len) {
      const f = mtof(m), L = len || 5;
      [[1, 1], [2.32, 0.5], [4.25, 0.3], [6.63, 0.18], [9.38, 0.1]].forEach(([r, a], i) => bv({ t, len: L * (1 - i * 0.12), f: f * r, f1: f * r * 0.985, glide: L, vol: v * a, attack: 0.01 + i * 0.002 }));
      bnz({ t, len: 0.3, f: 1200, q: 0.6, vol: v * 0.5, brown: true });
    },
    // 打楽器
    taiko(t, v, pan) { bv({ t, len: 0.7, f: 95, f1: 52, glide: 0.25, vol: v, attack: 0.003, pan }); bnz({ t, len: 0.12, f: 700, ft: 'lowpass', brown: true, vol: v * 0.9, pan }); bnz({ t, len: 0.03, f: 2500, q: 1, vol: v * 0.25, pan }); },
    tom(t, m, v, pan) { bv({ t, len: 0.45, f: mtof(m), f1: mtof(m) * 0.7, glide: 0.3, vol: v, attack: 0.003, pan }); bnz({ t, len: 0.05, f: 1500, ft: 'lowpass', vol: v * 0.3, pan }); },
    snare(t, v) { bnz({ t, len: 0.2, f: 1900, q: 0.6, vol: v, attack: 0.002 }); bv({ t, len: 0.1, f: 210, f1: 150, vol: v * 0.5, attack: 0.002 }); },
    hat(t, v, open, pan) { bnz({ t, len: open ? 0.3 : 0.045, f: 7500, ft: 'highpass', q: 0.7, vol: v, attack: 0.001, pan }); },
    shaker(t, v, pan) { bnz({ t, len: 0.09, f: 6000, q: 1.2, vol: v, attack: 0.02, pan }); },
    frame(t, v, low) { bv({ t, len: 0.3, f: low ? 120 : 190, f1: low ? 80 : 140, glide: 0.1, vol: v, attack: 0.003 }); bnz({ t, len: 0.06, f: low ? 600 : 1400, ft: 'lowpass', vol: v * 0.5 }); },
    roll(t, len, v) { const n = Math.floor(len / 0.06); for (let i = 0; i < n; i++) bv({ t: t + i * 0.06, len: 0.25, f: 70 + Math.random() * 6, f1: 55, glide: 0.2, vol: v * (0.25 + 0.75 * i / n), attack: 0.003 }); },
    sparkle(t, len, v) { bnz({ t, len, f: 5000, f1: 9000, q: 3, vol: v, attack: len * 0.45 }); },
  };

  // ---- メロディーを、その場で作る ----
  function scaleOf(pcs, lo, hi) { const a = []; for (let m = lo; m <= hi; m++) if (pcs.indexOf(((m % 12) + 12) % 12) >= 0) a.push(m); return a; }
  // 1 小節ぶんの動機（拍の位置 p・長さ d・音階の上下 g）
  function newMotif(dens) {
    const grid = dens > 1 ? [0.5, 1, 1.5, 2, 2.5, 3, 3.5] : [1, 1.5, 2, 3];
    const n = irand(2, dens > 1 ? 6 : 4);
    const pos = [0].concat(grid.slice().sort(() => Math.random() - 0.5).slice(0, n - 1)).sort((a, b) => a - b);
    let g = 0;
    return pos.map((p, i) => { const nx = i + 1 < pos.length ? pos[i + 1] : 4; if (i) g += pick([-2, -1, -1, 1, 1, 2, 0, 3, -3]); return { p, d: Math.min(2, nx - p), g }; });
  }
  function mutate(mo) {
    const m = mo.map((x) => Object.assign({}, x)), i = irand(1, Math.max(1, m.length - 1));
    if (m[i]) m[i].g += pick([-2, -1, 1, 2]);
    if (chance(0.3) && m.length > 2) { m.pop(); const l = m[m.length - 1]; l.d = Math.min(2, 4 - l.p); }
    return m;
  }
  function cadence(mo) { const m = mutate(mo), l = m[m.length - 1]; l.d = Math.max(l.d, Math.min(2.5, 4 - l.p)); l.cad = true; return m; }
  // 4 小節で「動機 → 少し変えた動機 → 動機 → 終わりの形」。強拍と終わりの音は和音の音に寄せ、前の音から近い高さを選ぶ
  function melody(t, beat, ch, S, play, center) {
    if (!S.mo) { S.mo = newMotif(S.dens || 1); S.mi = 0; }
    const ph = (S.mi = (S.mi || 0) + 1) % 4;
    const mo = ph === 1 || ph === 3 ? S.mo : ph === 2 ? (S.mv || (S.mv = mutate(S.mo))) : cadence(S.mo);
    if (chance(0.1)) return; // ときどき休む
    const sc = S.scale, ct = ch.p.map((m) => m % 12), isCt = (i) => ct.indexOf(sc[i] % 12) >= 0;
    const near = (m) => { let bi = 0, bd = 1e9; sc.forEach((x, i) => { const d = Math.abs(x - m); if (d < bd) { bd = d; bi = i; } }); return bi; };
    let base = near(S.last ? S.last * 0.6 + center * 0.4 : center);
    for (const o of [0, 1, -1, 2, -2, 3, -3]) { const j = base + o; if (j >= 0 && j < sc.length && isCt(j)) { base = j; break; } }
    mo.forEach((n) => {
      let i = Math.max(0, Math.min(sc.length - 1, base + n.g));
      if ((n.p === 0 || n.p === 2 || n.cad) && !isCt(i)) { if (i + 1 < sc.length && isCt(i + 1)) i++; else if (i > 0) i--; }
      S.last = sc[i];
      play(t + n.p * beat, sc[i], n.d * beat * 0.95);
    });
  }

  // ---- 段落の組み立て ----
  const C = (b, p) => ({ b, p });
  function pickW(list) { let s = 0; list.forEach((x) => (s += x[1])); let r = Math.random() * s; for (const x of list) { r -= x[1]; if (r <= 0) return x[0]; } return list[0][0]; }
  function startSection(song, S, name) {
    const sec = song.sec[name]; S.name = name; S.sec = sec; S.sb = 0; S.len = sec.bars || 8;
    S.lay = new Set(sec.lays ? pick(sec.lays) : []);
    S.pat = null; S.os = null;
    if (!S.mo || chance(0.5)) { S.mo = newMotif(S.dens || 1); S.mv = null; S.mi = 0; }
    bgm.secLog.push(bgm.songName + ':' + name + (S.lay.size ? '[' + Array.from(S.lay).join(',') + ']' : '')); if (bgm.secLog.length > 40) bgm.secLog.shift();
  }
  function nextSection(song, S) {
    const all = song.next[S.name], opts = all.filter((x) => !(x[0] === S.name && S.rep >= 1));
    const nx = pickW(opts.length ? opts : all);
    S.rep = nx === S.name ? (S.rep || 0) + 1 : 0;
    startSection(song, S, nx);
  }

  const SONGS = {};
  // 練習場: 神秘的な Dマイナー（元の曲に、別の和音の段落・笛・鍵盤を足した）
  SONGS.practice = {
    bar: () => 8, scale: [2, 4, 5, 7, 9, 10, 0], range: [62, 81], first: 'A',
    sec: {
      A: { bars: 4, prog: [C(38, [50, 53, 57, 64]), C(34, [46, 50, 53, 57]), C(41, [53, 57, 60, 64]), C(36, [48, 55, 62, 64])], lays: [['pad', 'bass', 'bell'], ['pad', 'bass', 'bell', 'choir'], ['pad', 'bell', 'flute'], ['pad', 'bass', 'flute', 'spark']] },
      B: { bars: 4, prog: [C(43, [50, 55, 58, 65]), C(39, [51, 55, 58, 62]), C(46, [50, 53, 58, 62]), C(45, [52, 57, 61, 64])], lays: [['pad', 'bass', 'bell', 'flute'], ['pad', 'bass', 'choir', 'spark'], ['pad', 'keys', 'bass']] },
      R: { bars: 2, prog: [C(38, [50, 57, 62, 64]), C(38, [50, 57, 62, 65])], lays: [['pad', 'bell'], ['pad', 'spark', 'keys']] },
    },
    next: { A: [['A', 2], ['B', 2], ['R', 1]], B: [['A', 3], ['R', 1]], R: [['A', 2], ['B', 1]] },
    play(t, ch, S, k, mood) {
      const L = S.lay, bright = 1 - mood, B = 8, beat = 2;
      if (L.has('pad')) INS.pad(t, B + 2.5, ch.p, { vol: 0.016, att: 2.6, rel: 3, cut: 520 + bright * 600, cut2: 1100 + bright * 1300, stag: 0.12 });
      if (L.has('bass')) { INS.sub(t, B + 2, ch.b, 0.05, { att: 2, rel: 2.5 }); bv({ t, len: B + 2, f: mtof(ch.b + 12), type: 'triangle', vol: 0.014, attack: 2.5, sustain: true, release: 2.5, lp: 400 }); }
      if (L.has('bell')) {
        const tones = S.scale.filter((m) => m <= 79);
        for (let n = irand(2, 5); n--;) { const m = chance(0.6) ? pick(ch.p) + 12 : pick(tones); INS.bell(t + 0.5 + irand(0, 14) * 0.5, m + (chance(0.2 + bright * 0.3) ? 12 : 0), 0.028, 0.6, (Math.random() - 0.5)); }
      }
      if (L.has('keys')) for (let b = 0; b < 4; b++) if (chance(0.55)) INS.keys(t + b * beat + Math.random() * 0.3, pick(ch.p) + 12, 0.03, 4, Math.random() * 0.8 - 0.4);
      if (L.has('flute')) melody(t, beat, ch, S, (at, m, len) => INS.flute(at, m, len, 0.034, { pan: 0.15, echo: 0.5 }), 72);
      if (L.has('spark')) INS.sparkle(t + 1, 5.5, 0.012);
      if (L.has('choir')) INS.choir(t + 1, B, [ch.p[1], ch.p[3]], 0.03, { att: 3, rel: 3 });
    },
  };
  // 村: Dメジャーののどかな曲（リュートの分散和音・笛・小太鼓。夜は打楽器なしで静かに）
  const D_ = C(38, [50, 54, 57, 62]), A_C = C(37, [49, 52, 57, 61]), Bm = C(47, [50, 54, 59, 62]), G_ = C(43, [50, 55, 59, 62]), D_F = C(42, [50, 54, 57, 62]), Em = C(40, [52, 55, 59, 64]), A_ = C(45, [49, 52, 57, 61]), Fm = C(42, [49, 54, 57, 61]);
  SONGS.town = {
    bar: () => 240 / 88, tempo: 88, dens: 2, scale: [2, 4, 6, 7, 9, 11, 1], range: [66, 86], first: 'I',
    sec: {
      I: { bars: 2, prog: [D_, G_], lays: [['lute', 'pad']] },
      A: { bars: 8, prog: [D_, A_C, Bm, G_], lays: [['lute', 'bass', 'flute'], ['lute', 'bass', 'flute', 'drum'], ['lute', 'bass', 'drum', 'pad'], ['lute', 'pad', 'flute']] },
      B: { bars: 8, prog: [G_, D_F, Em, A_], lays: [['lute', 'bass', 'flute', 'drum'], ['lute', 'bass', 'bell', 'drum'], ['lute', 'bass', 'flute', 'pad']] },
      C: { bars: 4, prog: [Bm, G_, D_, A_], lays: [['lute', 'bass', 'flute'], ['pad', 'bell', 'flute']] },
      R: { bars: 4, prog: [Em, A_, D_, D_], lays: [['pad', 'bell'], ['lute', 'pad']] },
    },
    next: { I: [['A', 1]], A: [['A', 1], ['B', 3], ['C', 1]], B: [['A', 3], ['C', 1], ['R', 1]], C: [['A', 2], ['B', 1]], R: [['A', 2], ['C', 1]] },
    play(t, ch, S, k, mood) {
      const L = S.lay, beat = 60 / 88, night = mood > 0.5, sv = night ? 0.75 : 1;
      if (L.has('lute')) {
        const pat = S.pat || (S.pat = pick([[0, 1, 2, 3, 2, 1, 2, 1], [0, 2, 1, 2, 3, 2, 1, 2], [0, 1, 2, 1, 3, 1, 2, 1], [0, 2, 3, 2, 1, 2, 3, 2]]));
        pat.forEach((ix, i) => { if (night && i % 2 && chance(0.4)) return; INS.pluck(t + i * beat / 2 + Math.random() * 0.012, ch.p[ix] + 12, (i === 0 ? 0.05 : 0.036) * sv, 1.2, ix % 2 ? 0.2 : -0.2); });
      }
      if (L.has('bass')) { INS.sub(t, beat * 1.8, ch.b, 0.06 * sv, { edge: true }); INS.sub(t + 2 * beat, beat * 1.6, ch.b + (chance(0.5) ? 7 : 0), 0.05 * sv, { edge: true }); }
      if (L.has('drum') && !night) {
        INS.frame(t, 0.09, true); INS.frame(t + 1.5 * beat, 0.05); INS.frame(t + 2 * beat, 0.08, true); if (chance(0.5)) INS.frame(t + 3.5 * beat, 0.04);
        for (let i = 0; i < 8; i++) INS.shaker(t + i * beat / 2, i % 2 ? 0.018 : 0.01, 0.3);
      }
      if (L.has('pad')) INS.pad(t, 240 / 88 + 1, ch.p, { vol: 0.008, att: 0.8, rel: 1, cut: night ? 600 : 1000, thin: true, stag: 0.03 });
      if (L.has('flute')) melody(t, beat, ch, S, (at, m, len) => INS.flute(at, m, len, 0.036 * sv, { pan: -0.1 }), 76);
      if (L.has('bell') && chance(0.7)) INS.bell(t + pick([0, 2]) * beat, ch.p[3] + 24, 0.02, 0.5, 0.3);
    },
  };
  // ダンジョン: 暗く、ゆっくり（低い持続音・遠くで鳴る鍵盤・どら・鼓動）。氷の階はどらの代わりに氷の鈴
  SONGS.dungeon = {
    bar: () => 7.5, scale: [9, 10, 0, 2, 4, 5, 7], range: [57, 76], first: 'A',
    sec: {
      A: { bars: 4, prog: [C(33, [45, 48, 52, 57]), C(33, [41, 45, 48, 52]), C(33, [46, 50, 53, 58]), C(33, [45, 48, 52, 55])], lays: [['drone', 'pad', 'keys'], ['drone', 'keys', 'gong'], ['drone', 'pad', 'heart'], ['drone', 'pad', 'keys', 'choir']] },
      B: { bars: 4, prog: [C(38, [50, 53, 57, 62]), C(33, [45, 48, 52, 57]), C(40, [44, 47, 52, 56]), C(33, [45, 48, 52, 57])], lays: [['drone', 'pad', 'keys', 'heart'], ['drone', 'pad', 'gong', 'choir'], ['pad', 'keys']] },
      S: { bars: 2, prog: [C(33, [45, 52, 57]), C(34, [46, 53, 58])], lays: [['drone'], ['drone', 'gong']] },
    },
    next: { A: [['A', 1], ['B', 2], ['S', 1]], B: [['A', 2], ['S', 1]], S: [['A', 2], ['B', 1]] },
    play(t, ch, S, k, mood, o) {
      const L = S.lay, B = 7.5, beat = 1.875, ice = o && o.ice;
      if (L.has('drone')) {
        INS.sub(t, B + 1.5, 33, 0.045, { att: 2, rel: 2 });
        bv({ t, len: B + 1.5, f: mtof(45), type: 'sawtooth', vol: 0.008, attack: 3, sustain: true, release: 2, lp: 220, lp2: 420 });
        bv({ t, len: B + 1.5, f: mtof(40), type: 'triangle', vol: 0.012, attack: 3, sustain: true, release: 2, lp: 300 });
      }
      if (L.has('pad')) INS.pad(t, B + 2, ch.p, { vol: 0.011, att: 2.5, cut: ice ? 900 : 420, cut2: ice ? 1600 : 700 });
      if (L.has('keys')) {
        if (chance(0.45)) melody(t, beat, ch, S, (at, m, len) => INS.keys(at, m, 0.03, Math.max(2.5, len), Math.random() - 0.5), 64);
        else for (let n = irand(1, 3); n--;) INS.keys(t + irand(0, 14) * beat / 2, pick(S.scale.filter((m) => m < 72)), 0.03, 4.5, Math.random() * 1.2 - 0.6);
      }
      if (L.has('gong')) {
        if (ice) for (let n = irand(2, 4); n--;) INS.bell(t + Math.random() * 6, pick(ch.p) + 24 + (chance(0.4) ? 12 : 0), 0.016, 0.7, Math.random() * 1.4 - 0.7);
        else INS.gong(t + Math.random() * 3, 45, 0.04, 6);
      }
      if (L.has('heart')) for (let b = 0; b < 4; b++) { INS.taiko(t + b * beat, 0.08); INS.taiko(t + b * beat + 0.28, 0.045); }
      if (L.has('choir')) INS.choir(t + 0.5, B, [ch.p[0] + 12, ch.p[2] + 12], 0.02, { oo: true, att: 3, rel: 3 });
    },
  };
  // 戦いの曲（天の魔導王・守護者・闘技場で、高さと速さと楽器を変える）。k = 激しさ（1〜3。魔導王の段階）
  function battle(cfg) {
    const r = cfg.root, tri = (x, minor) => [x + 12, x + 12 + (minor ? 3 : 4), x + 19];
    const i = C(r, tri(r, true)), VI = C(r - 4, tri(r - 4)), VII = C(r - 2, tri(r - 2)), V = C(r - 5, tri(r - 5)), iv = C(r + 5, tri(r + 5, true)), III = C(r + 3, tri(r + 3));
    const bpm = () => cfg.bpm * (1 + 0.05 * (Math.min(3, bgm.k) - 1)); // 段階が上がるほど速く
    return {
      bar: () => 240 / bpm(), tempo: cfg.bpm, dens: 2, scale: [0, 2, 3, 5, 7, 8, 10].map((x) => (r + x) % 12), range: [r + 24, r + 43], first: 'A',
      sec: { A: { bars: 4, prog: [i, VI, VII, V] }, B: { bars: 4, prog: [i, iv, VI, V] }, C: { bars: 4, prog: [VI, VII, i, i] }, D: { bars: 2, prog: [i, i] }, E: { bars: 4, prog: [III, VII, VI, V] } },
      next: { A: [['A', 1], ['B', 3], ['E', 1]], B: [['A', 2], ['C', 2], ['D', 1]], C: [['A', 2], ['E', 1], ['D', 1]], D: [['A', 2], ['C', 1]], E: [['B', 2], ['C', 1]] },
      play(t, ch, S, k) {
        const K = Math.min(3, k || 1), beat = 60 / bpm(), br = S.name === 'D', dv = cfg.drum;
        // 太鼓（いつも）。4 小節目の終わりはおかずを入れる
        [[0, 1], [1.5, 0.55], [2, 0.85], [3, 0.6], [3.5, 0.45]].forEach(([b, v]) => INS.taiko(t + b * beat, 0.15 * v * dv, b % 1 ? 0.25 : -0.1));
        if (S.sb % 4 === 3 || br) [3, 3.25, 3.5, 3.75].forEach((b, j) => INS.tom(t + b * beat, 50 - j * 3, 0.07 * dv, j % 2 ? 0.4 : -0.4));
        if (K >= 2 && !br) { INS.snare(t + beat, 0.05 * dv); INS.snare(t + 3 * beat, 0.05 * dv); }
        const hn = K >= 3 ? 16 : K >= 2 ? 8 : 0;
        for (let j = 0; j < hn; j++) INS.hat(t + j * 4 * beat / hn, (j % 2 ? 0.012 : 0.02) * dv, false, 0.35);
        if (S.sb === 0) INS.hat(t, 0.035, true, -0.3);
        if (br) { INS.sub(t, beat * 3.6, ch.b, 0.07, { edge: true }); return; } // ブレイク: 太鼓と低音だけ
        // 刻む弦（8 分音符）
        const os = S.os || (S.os = pick([[0, 0, 7, 0, 12, 0, 7, 0], [0, 12, 0, 7, 0, 12, 7, 12], [0, 0, 12, 0, 0, 7, 0, 3], [0, 7, 12, 7, 0, 7, 12, 15]]));
        os.forEach((x, n) => INS.strings(t + n * beat / 2, beat * 0.42, ch.b + 24 + x, 0.011, { cut: 1400 + K * 450 }));
        // 低音
        if (K >= 2) for (let b = 0; b < 4; b++) INS.sub(t + b * beat, beat * 0.85, ch.b, 0.07, { edge: b === 0 });
        else { INS.sub(t, beat * 1.9, ch.b, 0.075, { edge: true }); INS.sub(t + 2 * beat, beat * 1.9, ch.b, 0.06); }
        // 金管の和音（激しさ 2 から）
        if (K >= 2) { INS.brass(t, beat * 1.3, [ch.p[0], ch.p[1], ch.p[2]], 0.009); if (chance(0.6)) INS.brass(t + 2.5 * beat, beat * 0.7, [ch.p[0], ch.p[2]], 0.008); }
        // 合唱（魔導王の 2 段階目から）
        if (K >= 2 && cfg.choir) INS.choir(t, 4 * beat + 0.4, [ch.p[0] + 12, ch.p[2] + 12], 0.02, { att: 0.4, rel: 0.6 });
        // 高い弦のメロディー（3 段階目と、盛り上がる段落）
        if (K >= 3 || S.name === 'C' || S.name === 'E') melody(t, beat, ch, S, (at, m, len) => INS.strings(at, len, m, 0.014, { sus: true, att: 0.05, rel: 0.15, cut: 3200 }), r + 36);
      },
    };
  }
  SONGS.boss = battle({ root: 38, bpm: 138, choir: true, drum: 1 });
  SONGS.guard = battle({ root: 40, bpm: 124, choir: false, drum: 0.85 });
  SONGS.arena = battle({ root: 33, bpm: 132, choir: false, drum: 0.9 });
  // 夜の草原（ボスが来る前）: とても静か。まわりの音が主役で、ときどき遠くで笛と鈴
  SONGS.field = {
    bar: () => 9, scale: [4, 6, 7, 9, 11, 0, 2], range: [64, 83], first: 'A',
    sec: {
      A: { bars: 4, prog: [C(40, [52, 55, 59, 66]), C(36, [48, 52, 55, 59]), C(43, [50, 55, 59, 62]), C(38, [50, 52, 57, 59])], lays: [['pad'], ['pad', 'flute'], ['pad', 'bell'], ['flute', 'bell']] },
      B: { bars: 4, prog: [C(45, [52, 57, 60, 64]), C(40, [52, 55, 59, 62]), C(36, [52, 55, 60, 64]), C(47, [50, 54, 59, 62])], lays: [['pad', 'flute'], ['pad']] },
    },
    next: { A: [['A', 1], ['B', 1]], B: [['A', 2]] },
    play(t, ch, S) {
      const L = S.lay;
      if (L.has('pad')) INS.pad(t, 11.5, ch.p, { vol: 0.009, att: 3.5, rel: 3.5, cut: 500, cut2: 800 });
      if (L.has('flute') && chance(0.6)) melody(t, 2.25, ch, S, (at, m, len) => INS.flute(at, m, len, 0.026, { echo: 0.55 }), 74);
      if (L.has('bell')) for (let n = irand(1, 3); n--;) INS.bell(t + 0.5 + Math.random() * 7.5, pick(ch.p) + 24, 0.016, 0.7, Math.random() * 1.4 - 0.7);
    },
  };
  // 夜明け（討伐のあと）: はじめは合唱と金管の讃歌、そのあと明るく穏やかな曲になる
  SONGS.dawn = {
    bar: () => 240 / 66, tempo: 66, dens: 1, scale: [2, 4, 6, 7, 9, 11, 1], range: [66, 86], first: 'H',
    sec: {
      H: { bars: 8, prog: [D_, C(38, [50, 55, 59, 62]), A_C, Bm, G_, D_F, Em, A_], lays: [['choir', 'pad', 'bell', 'timp', 'brass']] },
      A: { bars: 8, prog: [D_, G_, Bm, A_], lays: [['pad', 'flute', 'lute'], ['pad', 'bell', 'flute'], ['lute', 'flute', 'bass'], ['pad', 'choir', 'bell']] },
      B: { bars: 8, prog: [G_, A_, Fm, Bm], lays: [['pad', 'flute', 'bass'], ['lute', 'choir'], ['lute', 'bell', 'flute']] },
    },
    next: { H: [['A', 1]], A: [['A', 1], ['B', 2]], B: [['A', 2]] },
    play(t, ch, S) {
      const L = S.lay, beat = 60 / 66, B = beat * 4;
      if (L.has('choir')) INS.choir(t, B + 0.6, [ch.p[1] + 12, ch.p[2] + 12, ch.p[3] + 12], 0.02, { att: 0.6, rel: 0.8 });
      if (L.has('pad')) INS.pad(t, B + 1.2, ch.p, { vol: 0.011, att: 0.8, rel: 1.2, cut: 1200, cut2: 2000 });
      if (L.has('brass')) INS.brass(t, B * 0.9, [ch.p[0], ch.p[2]], 0.009);
      if (L.has('timp')) { if (S.sb === 0) INS.roll(t, B * 0.9, 0.08); else INS.taiko(t, 0.1); }
      if (L.has('bell')) INS.bell(t, ch.p[3] + 24, 0.024, 0.6, 0.2);
      if (L.has('bass')) INS.sub(t, B, ch.b, 0.05, { att: 0.2, rel: 0.6 });
      if (L.has('lute')) [0, 1, 2, 3].forEach((b) => INS.pluck(t + b * beat, ch.p[b % 4] + 12, 0.04, 1.8, b % 2 ? 0.25 : -0.25));
      if (L.has('flute')) melody(t, beat, ch, S, (at, m, len) => INS.flute(at, m, len, 0.034), 76);
    },
  };
  const SCENE_SONG = { practice: 'practice', town: 'town', dungeon: 'dungeon', guard: 'guard', arena: 'arena', field: 'field', boss: 'boss', dawn: 'dawn' };

  // 曲を切りかえる（前の曲は fade 秒で消え、新しい曲は delay 秒後から入る）
  function songStart(name, fade, delay) {
    const song = SONGS[name] || SONGS.practice, t = ctx.currentTime;
    if (bgm.sg) {
      const o = bgm.sg, e = bgm.se;
      [o, e].forEach((g) => { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.setTargetAtTime(0, t, Math.max(0.05, fade / 3)); });
      setTimeout(() => { try { o.disconnect(); e.disconnect(); } catch (er) { /* もう外れている */ } }, (fade + 14) * 1000);
    }
    bgm.sg = ctx.createGain(); bgm.se = ctx.createGain();
    [bgm.sg, bgm.se].forEach((g) => { g.gain.setValueAtTime(0.0001, t); g.gain.setTargetAtTime(1, t + (delay || 0), Math.max(0.05, fade / 4)); });
    bgm.sg.connect(bgm.bus); bgm.se.connect(bgm.echo);
    bgm.echo.delayTime.setTargetAtTime(song.tempo ? Math.min(1.5, 45 / song.tempo) : 0.42, t, 0.1);
    bgm.song = song; bgm.songName = name;
    bgm.S = { scale: scaleOf(song.scale, song.range[0], song.range[1]), dens: song.dens || 1, sb: 0, rep: 0 };
    startSection(song, bgm.S, song.first);
    bgm.next = t + 0.08 + (delay || 0);
  }
  function bgmTick() {
    if (!bgm.on || !ctx) return;
    if (!bgm.song) songStart(SCENE_SONG[bgm.scene] || 'practice', 1.5, 0);
    const now0 = ctx.currentTime;
    if (!bgm.enabled || bgm.vol <= 0.001 || ctx.state !== 'running') { bgm.next = Math.max(bgm.next, now0 + 0.1); return; }
    if (bgm.next < now0 - 0.5) bgm.next = now0 + 0.05; // 裏に回っていた間の分は飛ばす
    let n = 0;
    while (bgm.next < now0 + 1.5 && n++ < 10) {
      const song = bgm.song, S = bgm.S, ch = S.sec.prog[S.sb % S.sec.prog.length];
      song.play(bgm.next, ch, S, bgm.k, bgm.mood, bgm.opts);
      bgm.next += song.bar(); bgm.bar++; S.sb++;
      if (S.sb >= S.len) nextSection(song, S);
    }
  }
  function bgmApplyVolume(fade) {
    if (!bgm.bus) return;
    const v = bgm.on && bgm.enabled ? bgm.vol * 0.9 : 0;
    bgm.bus.gain.cancelScheduledValues(ctx.currentTime);
    bgm.bus.gain.setTargetAtTime(v, ctx.currentTime, fade || 0.6);
  }
  API.bgmStart = function () {
    if (!ctx) return false;
    bgmNodes(); envStart();
    if (!bgm.on) { bgm.on = true; bgm.next = ctx.currentTime + 0.2; bgmTick(); clearInterval(bgm.timer); bgm.timer = setInterval(bgmTick, 250); }
    bgmApplyVolume(1.5);
    return true;
  };
  API.bgmStop = function () { bgm.on = false; clearInterval(bgm.timer); bgmApplyVolume(0.4); };
  API.setBgmVolume = function (v) { bgm.vol = Math.max(0, Math.min(1, +v || 0)); bgmApplyVolume(0.2); };
  API.setBgmEnabled = function (v) { bgm.enabled = !!v; bgmApplyVolume(0.4); };
  API.setMood = function (k) { bgm.mood = Math.max(0, Math.min(1, k)); };
  // 第59版: 場面を決める（ゲームが 0.25 秒ごとに呼ぶ）。場面が変わると曲が入れかわる。k = 激しさ、opts.ice = 氷の階
  API.setScene = function (name, k, opts) {
    if (!SCENE_SONG[name]) name = 'practice';
    opts = opts || {}; bgm.k = k || 1;
    const changed = name !== bgm.scene || !!opts.ice !== !!bgm.opts.ice;
    bgm.opts = opts;
    if (!changed) return false;
    bgm.scene = name; bgm.log.push(name); if (bgm.log.length > 30) bgm.log.shift();
    if (ctx && bgm.on && bgm.bus && SCENE_SONG[name] !== bgm.songName) songStart(SCENE_SONG[name], name === 'boss' ? 0.8 : name === 'dawn' ? 4 : 2.5, name === 'dawn' ? 2.6 : 0);
    return true;
  };
  function level(an) { // 今の音の大きさ（dB。-100 は無音）
    if (!an) return { rms: -100, peak: -100 };
    const a = new Float32Array(an.fftSize); an.getFloatTimeDomainData(a);
    let s = 0, p = 0; for (let i = 0; i < a.length; i++) { s += a[i] * a[i]; p = Math.max(p, Math.abs(a[i])); }
    const db = (x) => (x > 1e-5 ? Math.round(20 * Math.log10(x) * 10) / 10 : -100);
    return { rms: db(Math.sqrt(s / a.length)), peak: db(p) };
  }
  API.meter = (which) => level(which === 'bgm' ? bgm.meter : which === 'env' ? ambi.meter : outMeter);
  API.bgmInfo = () => ({ playing: bgm.on && bgm.enabled, scheduledBars: bgm.bar, notes: bgm.notes, volume: bgm.vol, ambientNoise: false, ducking: !!(ctx && bgm.ducked && ctx.currentTime < bgm.ducked),
    scene: bgm.scene, song: bgm.songName, k: bgm.k, section: bgm.S ? bgm.S.name : '', layers: bgm.S ? Array.from(bgm.S.lay) : [], sections: bgm.secLog.slice(), scenes: bgm.log.slice() });

  // ---- 環境音（第59版）: 場所ごとの風・草・虫・鳥・しずく。ずっと鳴る音（風など）と、ときどき鳴る音 ----
  const ambi = { on: false, vol: 0.6, bus: null, meter: null, timer: 0, gust: 0.6, gustTo: 0.6, wf: 500, count: {} };
  // wind/rustle/rumble = 風・草のそよぎ・低いうなりの大きさ、wf = 風の音の高さ（弱いとき〜強いとき）、ev = 1 秒あたりの回数 [昼, 夜]
  const ENV = {
    practice: { wind: 0.05, rustle: 0.012, rumble: 0, wf: [300, 700], ev: { bird: [0.1, 0], cricket: [0, 0.25], owl: [0, 0.008] } },
    town: { wind: 0.05, rustle: 0.015, rumble: 0, wf: [300, 800], ev: { bird: [0.22, 0], cricket: [0, 0.35], owl: [0, 0.012], chime: [0.02, 0.015] } },
    dungeon: { wind: 0.025, rustle: 0, rumble: 0.09, wf: [180, 420], q: 6, ev: { drip: [0.45, 0.45], creak: [0.025, 0.025], pebble: [0.04, 0.04] } },
    guard: { wind: 0.02, rustle: 0, rumble: 0.14, wf: [150, 300], q: 6, ev: { drip: [0.2, 0.2], pebble: [0.05, 0.05] } },
    ice: { wind: 0.06, rustle: 0, rumble: 0.04, wf: [600, 1400], q: 8, ev: { tinkle: [0.25, 0.25], drip: [0.08, 0.08] } },
    arena: { wind: 0.05, rustle: 0, rumble: 0, wf: [250, 600], ev: {} },
    field: { wind: 0.09, rustle: 0.05, rumble: 0, wf: [250, 900], ev: { cricket: [0.5, 0.5], nightbird: [0.03, 0.03], owl: [0.012, 0.012] } },
    boss: { wind: 0.14, rustle: 0.06, rumble: 0.07, wf: [200, 700], ev: { thunder: [0.025, 0.025] } },
    dawn: { wind: 0.05, rustle: 0.04, rumble: 0, wf: [300, 900], ev: { bird: [0.9, 0.9], lark: [0.12, 0.12] } },
  };
  function envNodes() {
    if (ambi.bus) return;
    ambi.bus = ctx.createGain(); ambi.bus.gain.value = ambi.vol; ambi.bus.connect(ambBus);
    ambi.meter = ctx.createAnalyser(); ambi.meter.fftSize = 2048; ambi.bus.connect(ambi.meter);
    // 第62版: 風の音を作り直した（前は 3 秒のノイズのくり返しで、同じ模様とつなぎ目の音が聞こえて機械のようだった）
    //  つなぎ目のない長いノイズ（ピンク 11.3 秒・白 7.7 秒。長さをずらして、模様がそろわないようにする）を、
    //  2 つの帯の風・低い吹きつけ・草のそよぎに分け、強さ・高さ・左右を 0.2 秒ごとにばらばらに揺らす（envTick）
    const seam = (N, F, gen) => { const d = new Float32Array(N + F); for (let i = 0; i < N + F; i++) d[i] = gen(); const buf = ctx.createBuffer(1, N, ctx.sampleRate), o = buf.getChannelData(0); for (let i = 0; i < N; i++) o[i] = i < F ? d[i] * (i / F) + d[N + i] * (1 - i / F) : d[i]; return buf; };
    const SR = ctx.sampleRate;
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    ambi.pink = seam(Math.round(SR * 11.3), Math.round(SR * 0.5), () => { const w = Math.random() * 2 - 1; b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898; const v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926; return v * 0.2; });
    ambi.white = seam(Math.round(SR * 7.7), Math.round(SR * 0.3), () => Math.random() * 2 - 1);
    const loop = (buf, type, f, q, rate) => {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; src.playbackRate.value = rate || 1;
      const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(fl); fl.connect(g);
      let out = g, pn = null;
      if (ctx.createStereoPanner) { pn = ctx.createStereoPanner(); g.connect(pn); out = pn; }
      out.connect(ambi.bus); src.start(0, Math.random() * buf.duration);
      return { g, f: fl, p: pn };
    };
    ambi.wind = loop(ambi.pink, 'bandpass', 500, 0.7, 0.97);
    ambi.wind2 = loop(ambi.pink, 'bandpass', 900, 1.1, 0.83);
    ambi.low = loop(ambi.pink, 'lowpass', 160, 0.6, 0.71);
    ambi.rustle = loop(ambi.white, 'highpass', 2600, 0.5, 1.0);
    ambi.rumble = loop(ambi.pink, 'lowpass', 120, 0.7, 0.8);
  }
  // ときどき鳴る音の出口（左右の位置・大きさ・響き）
  function envDest(pan, vol, rev) {
    const g = ctx.createGain(); g.gain.value = vol; let out = g;
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; g.connect(p); out = p; }
    out.connect(ambi.bus);
    const w = ctx.createGain(); w.gain.value = (rev || 0.3) * ambi.vol; out.connect(w); w.connect(revIn);
    setTimeout(() => { try { g.disconnect(); out.disconnect(); w.disconnect(); } catch (e) { /* もう外れている */ } }, 8000);
    return g;
  }
  const sp = () => Math.random() * 1.8 - 0.9;
  const ENV_EV = {
    bird() { // 小鳥（3 種類の鳴き方）
      const d = envDest(sp(), 0.3 + Math.random() * 0.5, 0.25), kind = irand(0, 2), base = 2600 + Math.random() * 1600;
      if (kind === 0) { for (let i = 0, n = irand(3, 7); i < n; i++) tone({ f0: base * (0.9 + Math.random() * 0.25), f1: base * (1.2 + Math.random() * 0.3), glide: 0.05, dur: 0.05 + Math.random() * 0.04, vol: 0.05, attack: 0.008, delay: i * (0.09 + Math.random() * 0.05), dest: d }); }
      else if (kind === 1) { tone({ f0: base, f1: base * 0.75, dur: 0.28, vol: 0.045, attack: 0.03, dest: d }); tone({ f0: base * 0.9, f1: base * 0.6, dur: 0.32, vol: 0.04, attack: 0.03, delay: 0.38, dest: d }); }
      else { for (let i = 0, n = irand(8, 14); i < n; i++) tone({ f0: base * 1.2, f1: base, dur: 0.035, vol: 0.035, attack: 0.004, delay: i * 0.05, dest: d }); }
    },
    lark() { const d = envDest(sp(), 0.5, 0.3); for (let i = 0, n = irand(10, 16); i < n; i++) { const f = 3000 + Math.random() * 2500; tone({ f0: f, f1: f * (0.8 + Math.random() * 0.5), dur: 0.06 + Math.random() * 0.05, vol: 0.035, attack: 0.006, delay: i * 0.09, dest: d }); } },
    cricket() { const d = envDest(sp(), 0.2 + Math.random() * 0.4, 0.2), f = 4200 + Math.random() * 700; for (let r = 0, n = irand(2, 4); r < n; r++) for (let i = 0; i < 3; i++) tone({ f0: f, dur: 0.022, vol: 0.02, attack: 0.003, delay: r * 0.42 + i * 0.045, dest: d }); },
    owl() { const d = envDest(sp() * 0.8, 0.5, 0.6); tone({ f0: 370, f1: 340, dur: 0.38, vol: 0.06, attack: 0.08, lp: 900, dest: d }); tone({ f0: 360, f1: 320, dur: 0.6, vol: 0.05, attack: 0.1, delay: 0.62, lp: 900, dest: d }); },
    nightbird() { const d = envDest(sp(), 0.4, 0.5); tone({ f0: 1800, f1: 2500, dur: 0.35, vol: 0.035, attack: 0.05, dest: d }); },
    chime() { const d = envDest(sp() * 0.6, 0.4, 0.5); for (let i = 0, n = irand(2, 4); i < n; i++) tone({ f0: pick([1568, 1760, 2093, 2349, 2637]), dur: 1.6, vol: 0.018, attack: 0.004, delay: i * (0.12 + Math.random() * 0.2), dest: d }); },
    drip() { const d = envDest(sp(), 0.25 + Math.random() * 0.55, 0.9), f = 900 + Math.random() * 1300; tone({ f0: f, f1: f * 1.9, glide: 0.035, dur: 0.07, vol: 0.06, attack: 0.002, dest: d }); },
    creak() { const d = envDest(sp(), 0.5, 0.8); tone({ type: 'sawtooth', f0: 60 + Math.random() * 30, f1: 50 + Math.random() * 20, dur: 0.8 + Math.random() * 0.8, vol: 0.035, attack: 0.3, lp: 300, vib: 7, vibDepth: 5, dest: d }); },
    pebble() { const d = envDest(sp(), 0.4, 0.7); for (let i = irand(2, 5); i--;) noise({ type: 'bandpass', f0: 1200 + Math.random() * 2300, q: 4, dur: 0.03, vol: 0.08, delay: Math.random() * 0.5, dest: d }); },
    tinkle() { const d = envDest(sp(), 0.4, 0.8); for (let i = irand(1, 3); i--;) tone({ f0: 3500 + Math.random() * 3000, dur: 0.4 + Math.random() * 0.6, vol: 0.015, attack: 0.003, delay: Math.random() * 0.4, dest: d }); },
    thunder() { const d = envDest(sp() * 0.7, 0.6, 0.9); noise({ brown: true, type: 'lowpass', f0: 260, f1: 80, dur: 2.5 + Math.random() * 1.5, vol: 0.25, attack: 0.6, am: { freq: 2 + Math.random() * 2, depth: 0.5, type: 'triangle' }, dest: d }); },
  };
  function envScene() { return bgm.scene === 'dungeon' && bgm.opts.ice ? 'ice' : bgm.scene; }
  function envTick() {
    if (!ctx || !ambi.bus || ctx.state !== 'running') return;
    const sc = envScene(), P = ENV[sc] || ENV.practice, t = ctx.currentTime, dt = Math.max(0, Math.min(1, t - (ambi.lastT || t))); // 実際に過ぎた時間（タイマーが遅れても回数が減らない）
    ambi.lastT = t;
    const night = sc === 'field' || sc === 'boss' ? true : sc === 'dawn' ? false : bgm.mood > 0.5;
    // 風: 数秒かけて強まったり、ほとんど止んだり（なぎ）する大きな波に、0.2 秒ごとの小さなゆらぎを重ねる（第62版）
    if (Math.random() < 0.035) ambi.gustTo = Math.random() < 0.25 ? 0.05 + Math.random() * 0.15 : 0.4 + Math.pow(Math.random(), 1.4) * 1.3;
    ambi.gust += (ambi.gustTo - ambi.gust) * (ambi.gustTo > ambi.gust ? 0.07 : 0.04);
    const gk = Math.min(1, ambi.gust / 1.6), r = Math.random;
    ambi.wf += (P.wf[0] + (P.wf[1] - P.wf[0]) * gk - ambi.wf) * 0.08;
    const set = (n, v, tau) => n.g.gain.setTargetAtTime(v, t, tau || 0.6);
    const fl = 0.7 + r() * 0.6; // 小さなゆらぎ（2 つの帯は別々に揺れる）
    set(ambi.wind, P.wind * ambi.gust * fl, 0.35);
    set(ambi.wind2, P.wind * 0.55 * ambi.gust * gk * (0.5 + r() * 1.0), 0.3);
    ambi.wind.f.frequency.setTargetAtTime(ambi.wf * (0.85 + r() * 0.3), t, 0.7); ambi.wind.f.Q.value = (P.q || 0.9) * 0.8;
    ambi.wind2.f.frequency.setTargetAtTime(ambi.wf * (1.6 + r() * 0.6), t, 0.5);
    set(ambi.low, P.wind * 0.9 * ambi.gust * ambi.gust * (0.6 + r() * 0.8), 0.25); // 強い風のときだけ、低く吹きつける
    if (r() < 0.08) { ambi.panTo = (r() * 2 - 1) * 0.6; } // 風の来る向きが、ときどき変わる
    ambi.pan = (ambi.pan || 0) + ((ambi.panTo || 0) - (ambi.pan || 0)) * 0.05;
    [[ambi.wind, 1], [ambi.wind2, -0.7], [ambi.low, 0.4]].forEach(([n, k]) => { if (n.p) n.p.pan.setTargetAtTime(Math.max(-1, Math.min(1, ambi.pan * k)), t, 0.6); });
    // 草のそよぎ: 風が強いときに、さわさわと途切れながら鳴る（ずっと同じシャーではなく）
    set(ambi.rustle, P.rustle * (0.15 + ambi.gust) * (r() < 0.55 ? 0.4 + r() * 1.1 : 0.12), 0.12);
    if (ambi.rustle.p) ambi.rustle.p.pan.setTargetAtTime(r() * 1.4 - 0.7, t, 0.3);
    ambi.rustle.f.frequency.setTargetAtTime(2200 + r() * 1800, t, 0.2);
    set(ambi.rumble, P.rumble);
    if (!enabled || ambi.vol <= 0.001) return;
    Object.keys(P.ev).forEach((k) => { const r = P.ev[k][night ? 1 : 0]; if (r > 0 && Math.random() < 1 - Math.exp(-r * dt)) { ENV_EV[k](); ambi.count[k] = (ambi.count[k] || 0) + 1; } });
  }
  function envStart() { envNodes(); if (!ambi.on) { ambi.on = true; clearInterval(ambi.timer); ambi.timer = setInterval(envTick, 200); } }
  API.setEnvVolume = function (v) { ambi.vol = Math.max(0, Math.min(1, +v || 0)); if (ambi.bus) ambi.bus.gain.setTargetAtTime(ambi.vol, ctx.currentTime, 0.2); };
  API.envInfo = () => ({ on: ambi.on, vol: ambi.vol, scene: envScene(), count: Object.assign({}, ambi.count), wind: ambi.wind ? Math.round(ambi.wind.g.gain.value * 1000) / 1000 : 0, rustle: ambi.rustle ? Math.round(ambi.rustle.g.gain.value * 1000) / 1000 : 0, rumble: ambi.rumble ? Math.round(ambi.rumble.g.gain.value * 1000) / 1000 : 0 });
  API.envSeam = () => { if (!ambi.pink) return null; const j = (b) => { const d = b.getChannelData(0); let m = 0; for (let i = 1; i < 20000; i++) m += Math.abs(d[i] - d[i - 1]); return { len: +(b.duration).toFixed(1), seam: +Math.abs(d[0] - d[d.length - 1]).toFixed(4), avg: +(m / 20000).toFixed(4) }; }; return { pink: j(ambi.pink), white: j(ambi.white) }; }; // 動作確認用: つなぎ目の段差（ふだんの隣どうしの差と比べる）
  API.envPlay = (k) => (ready() && ambi.bus && ENV_EV[k] ? (ENV_EV[k](), true) : false); // 動作確認用

  // ---- 天の魔導王の戦いの音（第59版）。演出の時間割（ため・静止・着弾・段階・討伐）に合わせて鳴らす ----
  const bossLog = [], runeLog = [];
  API.boss = function (ev, ap, k) {
    if (!ready()) return;
    if (ev === 'warn' && !throttle('bossWarn', 250)) return;
    if (ev === 'rune') { // 第61版: 魔法陣が 1 層開く（たくさん開くので、記録は別にして間を空ける）
      if (!throttle('bossRune', 55)) return;
      runeLog.push(k == null ? -1 : k); if (runeLog.length > 60) runeLog.shift();
      const d = bus(ap || null, 0.7), sc = [0, 2, 4, 7, 9, 12, 14, 16, 19], n = Math.max(0, k | 0), f = 587.3 * Math.pow(2, sc[n % sc.length] / 12);
      tone({ f0: f, dur: 0.9, vol: 0.05, attack: 0.004, dest: d }); tone({ f0: f * 2.01, dur: 0.45, vol: 0.018, attack: 0.004, dest: d });
      noise({ type: 'bandpass', f0: 2600 + n * 400, f1: 6500 + n * 400, sweep: 0.18, q: 2, dur: 0.2, vol: 0.05, dest: d });
      return;
    }
    if (ev === 'swing') { // 第61版: 腕を振る・突き出す（衣と光が空気を切る音）。k=1 は大きな振り
      if (!throttle('bossSwing', 90)) return;
      const d = bus(ap || null, 0.5), b = k ? 1 : 0.6;
      noise({ type: 'bandpass', f0: 300, f1: 1500, sweep: 0.22, q: 1.2, dur: 0.3, vol: 0.22 * b, attack: 0.08, dest: d });
      tone({ f0: 90, f1: 55, dur: 0.25, vol: 0.12 * b, attack: 0.03, dest: d });
      return;
    }
    if (ev === 'deflect') { // 第63版: 遠くからの魔法を光の腕が払う（ガラスをはじく高い音）
      if (!throttle('bossDeflect', 300)) return;
      const d = bus(ap || null, 0.6); tone({ f0: 2093, f1: 1568, dur: 0.25, vol: 0.06, attack: 0.003, dest: d }); tone({ f0: 3136, dur: 0.18, vol: 0.03, attack: 0.003, dest: d }); noise({ type: 'highpass', f0: 3000, dur: 0.12, vol: 0.08, dest: d });
      return;
    }
    if (ev === 'slash') { // 第63版: 光刃（シャキン → 空気を裂く音）
      const d = bus(ap || null, 0.6);
      tone({ f0: 2637, f1: 3951, glide: 0.05, dur: 0.35, vol: 0.05, attack: 0.003, dest: d }); tone({ f0: 1319, dur: 0.5, vol: 0.03, attack: 0.003, dest: d });
      noise({ type: 'bandpass', f0: k ? 900 : 1400, f1: k ? 3500 : 5000, sweep: 0.25, q: 1.5, dur: 0.4, vol: 0.3, attack: 0.02, dest: d });
      return;
    }
    if (ev === 'wardHit') { // 第63版: 結界の壁にはじかれた
      if (!throttle('bossWardHit', 300)) return;
      const d = bus(ap || null, 0.6); tone({ f0: 220, f1: 110, dur: 0.3, vol: 0.2, dest: d }); tone({ f0: 1760, dur: 0.4, vol: 0.04, attack: 0.003, dest: d }); noise({ type: 'bandpass', f0: 2000, q: 2, dur: 0.15, vol: 0.15, dest: d });
      return;
    }
    bossLog.push(ev); if (bossLog.length > 40) bossLog.shift();
    const d = bus(ap || null, ev === 'warn' ? 0.6 : 0.8);
    if (ev === 'descend') { // 空から降りてくる（約 4 秒）: 吸いこまれる音・低い合唱・せり上がる低音
      sample('converge', { vol: 0.8, rate: 0.55, dest: d, rev: 0.8 });
      sample('chant_a', { vol: 0.55, rate: 0.55, fadeIn: 1.2, dest: d, rev: 0.9 });
      noise({ brown: true, type: 'lowpass', f0: 80, f1: 900, sweep: 4, dur: 4.3, vol: 0.5, attack: 3.5, dest: d });
      noise({ type: 'highpass', f0: 2000, f1: 8000, sweep: 4, dur: 4.2, vol: 0.16, attack: 4, dest: d });
      tone({ f0: 36.7, f1: 73.4, glide: 4, dur: 4.3, vol: 0.5, attack: 3.5, dest: d });
      [146.8, 220, 293.7, 349.2, 440].forEach((f, i) => tone({ type: 'sawtooth', f0: f, dur: 4.3, vol: 0.028, attack: 3 + i * 0.1, lp: 1300, vib: 5 + i * 0.3, vibDepth: 4, dest: d }));
    } else if (ev === 'land') { // 着地: 重い衝撃と、どらの響き
      sample('impact_epic', { vol: 0.9, rate: 0.7, dest: d, rev: 0.8 });
      thump(d, 1.5, 100, 20, 1.8);
      noise({ brown: true, type: 'lowpass', f0: 2600, f1: 50, sweep: 2, dur: 2.6, vol: 0.8, dist: 6, dest: d });
      [65.4, 151.7, 278, 433.6].forEach((f, i) => tone({ f0: f, f1: f * 0.985, dur: 4.5 - i * 0.6, vol: 0.12 - i * 0.02, attack: 0.01, dest: d }));
    } else if (ev === 'charge') { // 天墜のため（2.75 秒）: 速くなる鼓動と、せり上がる音
      [0, 0.85, 1.5, 1.95, 2.28, 2.5, 2.65].forEach((at) => { tone({ f0: 70, f1: 38, glide: 0.15, dur: 0.35, vol: 0.55, delay: at, dest: d }); });
      tone({ type: 'sawtooth', f0: 55, f1: 440, glide: 2.75, dur: 2.75, vol: 0.09, attack: 2, lp: 1800, dest: d });
      noise({ type: 'highpass', f0: 1000, f1: 9000, sweep: 2.75, dur: 2.75, vol: 0.3, attack: 2.6, dest: d });
      sample('converge', { vol: 0.6, rate: 0.8, dest: d, rev: 0.6 });
      API.duck(2.7, 0.35);
    } else if (ev === 'still') { // 着弾の直前の静けさ: 曲がふっと消え、耳鳴りだけが残る
      API.duck(0.75, 0.02);
      tone({ f0: 3951, dur: 0.4, vol: 0.025, attack: 0.05, dest: d }); tone({ f0: 2637, dur: 0.38, vol: 0.02, attack: 0.05, dest: d });
    } else if (ev === 'judgeHit') { // 天墜の着弾: いちばん大きな衝撃（重低音・ガラスのように砕ける音）
      sample('impact_epic', { vol: 1.0, rate: 0.62, dest: d, rev: 0.9 });
      sample('impact_epic', { vol: 0.55, rate: 0.95, delay: 0.03, dest: d });
      thump(d, 1.7, 90, 16, 2.4);
      noise({ brown: true, type: 'lowpass', f0: 3200, f1: 40, sweep: 2.6, dur: 3.4, vol: 1.0, dist: 8, dest: d });
      for (let i = 0; i < 14; i++) tone({ f0: 2000 + Math.random() * 5000, dur: 0.4 + Math.random() * 0.8, vol: 0.035, delay: 0.05 + Math.random() * 0.5, dest: d });
      debris(d, 1.1, 24, 300, 2500, 2);
    } else if (ev === 'phase') { // 段階が変わる: どら・合唱の一撃・地鳴り。3 段階目は空が割れる音も
      sample('impact_epic', { vol: 0.85, rate: 0.6, dest: d, rev: 0.9 });
      [55, 127.6, 233.8, 364.7, 515.9].forEach((f, i) => tone({ f0: f, f1: f * 0.985, dur: 5 - i * 0.7, vol: 0.13 - i * 0.02, attack: 0.01, dest: d }));
      [146.8, 220, 293.7, 349.2].forEach((f) => tone({ type: 'sawtooth', f0: f, dur: 1.4, vol: 0.03, attack: 0.05, lp: 1600, dest: d }));
      noise({ brown: true, type: 'lowpass', f0: 400, f1: 50, dur: 3, vol: 0.5, attack: 0.2, am: { freq: 3, depth: 0.5, type: 'triangle' }, dest: d });
      if (k >= 3) { noise({ type: 'highpass', f0: 2500, f1: 6000, dur: 1.2, vol: 0.4, delay: 0.75, dist: 3, dest: d }); for (let i = 0; i < 20; i++) tone({ f0: 1800 + Math.random() * 6000, dur: 0.5 + Math.random() * 1.2, vol: 0.03, delay: 0.75 + Math.random() * 0.8, dest: d }); }
    } else if (ev === 'warn') { // 予告の輪が出た: 低い「ドゥン」と、高い警告の音
      tone({ f0: 73, f1: 60, dur: 0.45, vol: 0.3, dest: d }); tone({ f0: 1760, dur: 0.22, vol: 0.035, attack: 0.005, dest: d }); tone({ f0: 1865, dur: 0.22, vol: 0.025, attack: 0.005, delay: 0.11, dest: d });
    } else if (ev === 'break') { // 第63版: 詠唱崩し（核がガラスのように砕け、低い音が下がっていく）
      sample('impact_epic', { vol: 0.6, rate: 1.1, dest: d, rev: 0.7 });
      for (let i = 0; i < 16; i++) tone({ f0: 1500 + Math.random() * 5000, dur: 0.3 + Math.random() * 0.6, vol: 0.035, delay: Math.random() * 0.35, dest: d });
      tone({ type: 'sawtooth', f0: 330, f1: 55, glide: 1.2, dur: 1.3, vol: 0.06, lp: 1400, dest: d });
      debris(d, 0.8, 14, 800, 4000, 0.6);
    } else if (ev === 'ward') { // 第63版: 天の結界の壁が立つ（低い和音と、ぐるりと回る風）
      [110, 165, 220, 330].forEach((f, i) => tone({ f0: f, dur: 2.2 - i * 0.3, vol: 0.08 - i * 0.012, attack: 0.15, dest: d }));
      noise({ type: 'bandpass', f0: 300, f1: 1800, sweep: 0.8, q: 1, dur: 1.0, vol: 0.25, attack: 0.3, dest: d });
    } else if (ev === 'victory') { // 討伐: 長調の和音が高らかに鳴り、鈴がこぼれる（そのあと夜明けの曲へ）
      [146.8, 185, 220, 293.7, 370, 440].forEach((f, i) => { tone({ type: 'sawtooth', f0: f, dur: 3.4, vol: 0.032, attack: 0.08 + i * 0.02, lp: 2400, dest: d }); tone({ type: 'sawtooth', f0: f * 1.004, dur: 3.4, vol: 0.026, attack: 0.1, lp: 1800, dest: d }); });
      for (let i = 0; i < 12; i++) tone({ f0: 60 + Math.random() * 8, f1: 50, dur: 0.3, vol: 0.12 + i * 0.02, delay: i * 0.05, dest: d });
      thump(d, 1.2, 80, 30, 1.5);
      [1175, 1480, 1760, 2349, 2960, 3520].forEach((f, i) => tone({ f0: f, dur: 1.8, vol: 0.04, delay: 0.7 + i * 0.09, dest: d }));
    }
  };
  API.bossLog = () => bossLog.slice();
  API.runeLog = () => runeLog.slice();

  MG.Audio = API;
})();
