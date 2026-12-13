// ゲーム本体: 3D の世界、プレイヤー、的、魔法の発動と当たり判定
(function () {
  'use strict';
  const MG = window.MG, FX = MG.FX, AU = MG.Audio, W = MG.World, H = MG.Haptics, PH = MG.Phys, EF = MG.Efk;
  const rgbOf = (hex) => { const c = new THREE.Color(hex); return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)]; };
  const V3 = THREE.Vector3;
  const G = (MG.Game = {});

  const ARENA = 54;          // 動ける範囲（半径）
  const EYE = 1.65;          // 目の高さ
  // 的は前方に横一列。壊れたら同じ場所に復活する
  const ROW_Z = -2;
  const ROW = [
    { x: -15, type: 'dummy' }, { x: -10, type: 'floater' }, { x: -5, type: 'slider' }, { x: 0, type: 'golem' },
    { x: 5, type: 'slider' }, { x: 10, type: 'floater' }, { x: 15, type: 'dummy' },
    { x: W.LANE.x, z: W.LANE.target, type: 'dummy', lane: true }, // 貫通テスト場の一番奥
  ];
  const TARGET_N = ROW.length;
  const UP = new V3(0, 1, 0);

  let renderer, scene, camera, clockLast = 0;
  let wand, wandGem, wandGlow, wandTip, castCircle, aimMarker, wandInner, wandModel, handGlow, buildGroup;
  const buildRings = [];
  const targets = [], projs = [], fields = [], beams = [], bolts = [], spikes = [], timers = [], specials = [];

  const player = { pos: new V3(0, 0, 16), vy: 0, yaw: 0, pitch: -0.05, onGround: true, walk: 0, kv: new V3() };

  // ---- 対戦 ----
  // 相手のプレイヤーと自分を「的（player 型）」として targets に入れ、すべての魔法の当たり判定をそのまま使う。
  // ダメージは「撃った人の画面で当たった」ときに決まり、相手に送られる（G.onPlayerHit）。受けた側は G.applyHit で HP を減らす。
  // 相手の魔法は、自分の画面では見た目だけ再現する（spec.remote。ダメージは出さない）。
  const PLAYER_HP = 200, RESPAWN_SEC = 4, PROTECT_SEC = 2.5;
  const SPAWNS = [[0, 33, 0], [0, -33, Math.PI], [33, 0, Math.PI / 2], [-33, 0, -Math.PI / 2]]; // 闘技場の復活地点 x, z, 向き（中央を向く）
  // 守り・回復の状態（練習場でも対戦でも使う）: 障壁の残り・時間、守護（ダメージ半減）の時間、じわじわ回復
  // 飛翔（flyT 秒、時間切れのあとは glide でゆっくり降りる）、纏い（auraT 秒、足が速くなり、まわりの的にダメージ）、迅速（hasteT 秒、足が速い）
  const SUP = (G.sup = { shield: 0, shieldMax: 0, shieldT: 0, shieldSpec: null, hitT: 0, guardT: 0, regen: 0, regenT: 0, healed: 0, warps: 0, breaks: 0,
    flyT: 0, flyMax: 0, flySpec: null, glide: false, flights: 0, auraT: 0, auraMax: 0, auraSpec: null, auraTick: 0, auraZap: 0, auraHits: 0, hasteT: 0 });
  const FLY_MAX_H = 32;   // 飛翔で上がれる高さ（地面から）
  const FLY_SPEED = 1.3;  // 飛翔中の横の速さ（倍）
  const HASTE_MUL = 1.35; // 迅速の足の速さ（倍）
  const STAMINA = { max: 100, run: 24, jump: 14, regen: 20, delay: 0.8 }; // スタミナ（第28版）: 走ると 1 秒に 24、ジャンプで 14 減り、休むと 1 秒に 20 戻る
  const JUMP_V = 8.6;     // ジャンプの勢い（約 1.85m 跳べる。木箱・2段の壁・小さめの岩に跳び乗れる）
  const ZAPPY = { lightning: 1, plasma: 1, magnet: 1 }; // 纏いで小さな稲妻が走る属性
  let lastHitFrom = null; // 今受けているダメージを撃った人（障壁の波紋を、その方向から広げるため）
  function resetSup() {
    SUP.shield = 0; SUP.shieldMax = 0; SUP.shieldT = 0; SUP.shieldSpec = null; SUP.shieldShape = null; SUP.guardT = 0; SUP.regen = 0; SUP.regenT = 0;
    SUP.flyT = 0; SUP.flyMax = 0; SUP.flySpec = null; SUP.glide = false; SUP.auraT = 0; SUP.auraMax = 0; SUP.auraSpec = null; SUP.hasteT = 0;
  }
  const M = (G.match = { on: false, myId: null, hp: PLAYER_HP, maxHp: PLAYER_HP, alive: true, deadT: 0, prot: 0, slowT: 0, slowHard: false, vulnT: 0, burnT: 0, burnDps: 0, burnAcc: 0, burnFrom: null, burnSpell: '', lastFrom: null, respawnSec: RESPAWN_SEC, hurtT: 0 });
  const avatars = new Map(); // ID → 相手の的
  // 第39版: パーティー。仲間の姿は avatars に置くが targets には入れない（だから味方の魔法は当たらず、狙いも吸われない）。
  // 通信の中継は部屋主。敵は「受け持ち」（ダンジョンに残っている人の先頭）の画面で動き、ほかの人は写しを見る。
  //   受け持ち → 全員: snap（敵の様子）・edie（倒れた敵と分け前）・atk（攻撃の見た目）・bolt（魔弾）
  //   受け持ち → 狙われた人: hurt ／ ほかの人 → 受け持ち: eh（敵に与えたダメージと状態異常）
  const CO = (G.coop = { on: false, me: 'p0', ids: [], sim: null, n: 1, seq: 0, lastSeq: 0, rev: null, revTo: null, revBlock: false, hook: {} });
  const co = () => CO.on && D.on && !!D.coop;
  const isSim = () => !co() || CO.sim === CO.me;
  const netOn = () => M.on || co();
  const coSend = (msg, opt) => { if (CO.hook.send && co()) { msg.n = D.floor; CO.hook.send(msg, opt); } };
  const emitFx = (f) => { if (M.on) { if (G.onFx) G.onFx(f); } else coSend({ t: 'fx', f }); };
  // 仲間の魔法（見た目だけ）と味方には、押す・引く・凍らせるなどの作用もしない
  const noPush = (t, spec) => CO.on && (t.isSummon || !!(spec && spec.remote));
  let selfT = null;          // 自分の的（見えない）
  let CTX = null;            // 相手の魔法を再現している間だけ: { pos, tip, aim }。発動の位置や向きを、自分ではなく相手のものにする
  const casterPos = () => (CTX ? CTX.pos : player.pos);
  const input = { keys: {}, locked: false, mouseDown: false, touch: false, move: { x: 0, y: 0 } };

  let shakePh = 0; // 画面の揺れの位相（第42版）
  // 第42版: ヒットストップ（大きな一撃が当たった瞬間、ほんの少し世界の動きを止めて重さを出す）。ひとりで遊んでいるときだけ。
  // 止める時間は実際の時間で数え、画面の揺れも実際の時間で収める（止まっている間に揺れが固まらないように）
  let hitStopT = 0, realDt = 1 / 60;
  const ICE_GRIP = 2.2; // 第43版: 氷の床でのふんばり（小さいほど滑る）
  const solo = () => !M.on && !CO.on && !(MG.Net && MG.Net.role);
  function hitStop(sec) {
    if (!solo() || hitStopT > 0) return; // 止まっている間の次の一撃では止め直さない（止まりっぱなしにしない）
    hitStopT = sec;
  }
  // 第42版: 当たったときに、白く光って（前より強く）、ぐっと縮んでから弾んで元に戻る
  const HIT_POP = 0.26;
  function hitPop(t, big) { t.pop = HIT_POP; t.popAmp = big ? 0.3 : 0.18; }
  function applyPop(t, dt) {
    if (!(t.pop > 0)) return;
    t.pop = Math.max(0, t.pop - dt);
    const u = 1 - t.pop / HIT_POP, e = (1 - u) * (1 - u) * Math.cos(u * Math.PI * 2.4) * (t.popAmp || 0.18);
    t.group.scale.x *= 1 + e * 0.6; t.group.scale.z *= 1 + e * 0.6; t.group.scale.y *= 1 - e;
  }
  const flashInt = (t) => 0.9 + Math.max(0, t.flash) * 6; // 当たった直後ほど強く光る
  const st = (G.state = {
    running: false, paused: true, time: 0, score: 0, kills: 0,
    mp: 150, mpMax: 150, mpRegen: 15, stamina: 100, staminaMax: 100, stamT: 0, tired: false, slot: 0, slots: [null, null, null, null], cds: [0, 0, 0, 0, 0], gcd: 0,
    wand: 'novice', slotsByWand: {}, charges: {}, build: { words: [], state: 'idle', t: 0, need: false, progress: 0 },
    combo: 0, comboT: 0, challenge: null, shake: 0, recoil: 0, castGlow: 0, lastCast: null,
  });

  const rand = (a, b) => a + Math.random() * (b - a);
  // 音が鳴った場所 → 左右の位置と音量
  const _ap = new V3(), _right = new V3();
  function ap(p) {
    if (!camera || !p) return null;
    _ap.copy(p).sub(camera.position);
    const d = _ap.length();
    _right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    return { pan: d > 0.5 ? (_ap.dot(_right) / d) * 0.85 : 0, vol: 1 / (1 + d / 22) };
  }
  // 遠いほど揺れを弱くする
  const near = (p) => (camera && p ? Math.max(0.12, 1 - p.distanceTo(camera.position) / 55) : 1);
  const after = (sec, fn) => timers.push({ t: st.time + sec, fn });
  const colorsOf = (spec) => spec.colors || ['#ffffff', '#ffffff'];

  // ======================================================================
  //  世界をつくる
  // ======================================================================
  function buildWorld() { W.build(scene, renderer); }

  // ---- 杖（一人称の手元） ----
  // 障壁の球の見た目: 六角形の網目が光り、ふちが明るい。当たると、当たった所が白く光って波紋が広がる。残りが少ないと、ひびの入ったマスが点滅する
  const WARD_VS = `
    varying vec3 vP; varying vec3 vVN;
    void main() { vP = normalize(position); vVN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const WARD_FS = `
    uniform vec3 uColor; uniform float uTime; uniform float uAlpha; uniform float uHit; uniform vec3 uHitDir; uniform float uLow;
    varying vec3 vP; varying vec3 vVN;
    float hexDist(vec2 p) { p = abs(p); return max(dot(p, vec2(0.5, 0.8660254)), p.x); }
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    void main() {
      float u = atan(vP.z, vP.x) / 6.2831853 + 0.5;
      float v = acos(clamp(vP.y, -1.0, 1.0)) / 3.1415927;
      vec2 p = vec2(u * 26.0, v * 13.0);
      vec2 r = vec2(1.0, 1.7320508); vec2 h = r * 0.5;
      vec2 a = mod(p, r) - h; vec2 b = mod(p - h, r) - h;
      vec2 gv = dot(a, a) < dot(b, b) ? a : b;
      vec2 id = p - gv;
      float edge = smoothstep(0.40, 0.49, hexDist(gv));
      float rim = pow(1.0 - abs(vVN.z), 2.0);
      float ang = acos(clamp(dot(vP, uHitDir), -1.0, 1.0));
      float dd = (ang - (1.0 - uHit) * 2.4) * 5.0;
      float wave = uHit * exp(-dd * dd);
      float spot = uHit * (1.0 - smoothstep(0.0, 0.9, ang));
      float rnd = hash(id);
      float crack = uLow * step(rnd, 0.55) * (0.55 + 0.45 * sin(uTime * 23.0 + rnd * 40.0));
      float pulse = 0.85 + 0.15 * sin(uTime * 3.0 + v * 9.0);
      float al = 0.05 + rim * 0.5 + edge * (0.22 + rim * 0.35) * pulse + wave * 0.9 + spot * edge * 0.8 + crack * edge * 0.9;
      vec3 col = mix(uColor, vec3(1.0), clamp(edge * 0.25 + wave * 0.8 + spot * edge * 0.6 + crack * edge * 0.7, 0.0, 1.0));
      gl_FragColor = vec4(col, clamp(al * uAlpha, 0.0, 1.0));
    }`;
  function makeWardMesh(radius, color) {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 }, uAlpha: { value: 0 }, uHit: { value: 0 }, uHitDir: { value: new V3(0, 0, 1) }, uLow: { value: 0 } },
      vertexShader: WARD_VS, fragmentShader: WARD_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(new THREE.SphereGeometry(radius, 40, 28), mat);
    m.renderOrder = 6;
    return m;
  }
  // 障壁がこわれる: ガラスのような破片が飛び散る
  let shardGeo = null;
  function shatterFx(center, color, radius) {
    if (!shardGeo) shardGeo = new THREE.TetrahedronGeometry(0.09, 0);
    const c1 = new THREE.Color(color), shards = [];
    for (let i = 0; i < 46; i++) {
      const d = new V3(rand(-1, 1), rand(-0.6, 1), rand(-1, 1)).normalize();
      const m = new THREE.Mesh(shardGeo, new THREE.MeshBasicMaterial({ color: c1.clone().lerp(new THREE.Color(0xffffff), rand(0.2, 0.7)), transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.position.copy(center).addScaledVector(d, radius); m.scale.setScalar(rand(0.6, 1.6)); m.rotation.set(rand(0, 6), rand(0, 6), rand(0, 6));
      scene.add(m);
      shards.push({ m, v: d.multiplyScalar(rand(3, 7)).add(new V3(0, rand(1, 3), 0)), s: new V3(rand(-9, 9), rand(-9, 9), rand(-9, 9)) });
    }
    FX.emit(center, { count: 60, c1: color, c2: '#ffffff', speed: 6, life: 0.5, size: 0.25, drag: 3 });
    FX.flash(center, color, 4, 12, 0.25);
    AU.impact('crystal', 3, ap(center));
    let t = 0;
    special((dt) => {
      t += dt;
      const k = Math.max(0, 1 - t / 1.1);
      shards.forEach((s) => { s.v.y -= 9 * dt; s.m.position.addScaledVector(s.v, dt); s.m.rotation.x += s.s.x * dt; s.m.rotation.y += s.s.y * dt; s.m.material.opacity = k; });
      if (t >= 1.1) { shards.forEach((s) => { scene.remove(s.m); s.m.material.dispose(); }); return false; }
      return true;
    }, shards.map((s) => s.m));
  }

  // 杖の形: 杖ごとに、柄の太さ・長さ・色と、先の飾りを大きく変える（色を見なくても区別できるように）
  // 戻り値の Group は柄の向きが +Y。userData に gem（宝石・魔法の色に光る）, glow, tip（魔法が出る点）, base（柄の下端の高さ）, glowK（光の大きさ）
  function makeWandModel(id, gemColor) {
    const g = new THREE.Group();
    const std = (color, o) => new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.6, metalness: 0.1 }, o || {}));
    const add = (geo, mat, x, y, z, rx, ry, rz) => { const m = new THREE.Mesh(geo, mat); m.position.set(x || 0, y || 0, z || 0); m.rotation.set(rx || 0, ry || 0, rz || 0); g.add(m); return m; };
    const ring = (r, t, y, color, o) => add(new THREE.TorusGeometry(r, t, 6, 20), std(color, Object.assign({ metalness: 0.85, roughness: 0.3 }, o)), 0, y, 0, Math.PI / 2);
    const gemMat = new THREE.MeshBasicMaterial({ color: gemColor || 0x7fd8ff });
    let gem, tipY, base = -0.31, glowK = 1;
    if (id === 'destruction') {
      // 破壊の杖: 黒く太い柄、鉄の輪、先に赤いとげ4本と大きな宝石
      add(new THREE.CylinderGeometry(0.027, 0.037, 0.58, 8), std(0x1c1012, { roughness: 0.45, metalness: 0.35 }), 0, -0.02);
      ring(0.036, 0.009, -0.17, 0x55555e); ring(0.031, 0.009, 0.16, 0x55555e);
      add(new THREE.CylinderGeometry(0.055, 0.03, 0.07, 10), std(0x2a2226, { metalness: 0.6, roughness: 0.35 }), 0, 0.3);
      const spikeMat = std(0x9a1414, { metalness: 0.5, roughness: 0.35, emissive: 0x3a0000 });
      for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2 + Math.PI / 4; const s = add(new THREE.ConeGeometry(0.017, 0.17, 6), spikeMat, Math.cos(a) * 0.052, 0.38, Math.sin(a) * 0.052); s.rotation.set(Math.sin(a) * 0.45, 0, -Math.cos(a) * 0.45); }
      gem = add(new THREE.OctahedronGeometry(0.06, 0), gemMat, 0, 0.385); gem.scale.set(1, 1.25, 1);
      tipY = 0.43; base = -0.31; glowK = 1.8;
    } else if (id === 'sage') {
      // 賢者の杖: 長い白木に緑のつるが巻きつき、先に金の輪と葉2枚
      add(new THREE.CylinderGeometry(0.014, 0.023, 0.8, 8), std(0xe0cf9f, { roughness: 0.75 }), 0, -0.05);
      const pts = []; for (let i = 0; i <= 60; i++) { const f = i / 60, a = f * Math.PI * 7; pts.push(new THREE.Vector3(Math.cos(a) * 0.024, -0.4 + f * 0.7, Math.sin(a) * 0.024)); }
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 90, 0.0055, 5), std(0x3f9a4a, { roughness: 0.7 })));
      add(new THREE.TorusGeometry(0.065, 0.008, 6, 28), std(0xf0e2b0, { metalness: 0.8, roughness: 0.25 }), 0, 0.44);
      const leafMat = std(0x4fbf5a, { roughness: 0.6, side: THREE.DoubleSide });
      [-1, 1].forEach((sd) => { const l = add(new THREE.SphereGeometry(1, 10, 6), leafMat, sd * 0.05, 0.35, 0, 0, sd * 0.6, sd * -0.95); l.scale.set(0.026, 0.07, 0.006); });
      gem = add(new THREE.SphereGeometry(0.032, 14, 10), gemMat, 0, 0.44);
      tipY = 0.44; base = -0.45; glowK = 1.25;
    } else if (id === 'gale') {
      // 疾風の杖: 細い柄、先に三日月の飾りと、左右に広がる2枚の羽根
      add(new THREE.CylinderGeometry(0.012, 0.019, 0.6, 8), std(0x56808a, { metalness: 0.3, roughness: 0.4 }), 0, -0.01);
      ring(0.02, 0.005, -0.22, 0xdff6ff); ring(0.019, 0.005, -0.19, 0xdff6ff); ring(0.018, 0.005, -0.16, 0xdff6ff);
      add(new THREE.TorusGeometry(0.06, 0.009, 6, 24, Math.PI * 1.25), std(0xe6fff8, { metalness: 0.7, roughness: 0.25 }), 0, 0.35, 0, 0, 0, -Math.PI * 1.125);
      const fs2 = new THREE.Shape(); fs2.moveTo(0, 0); fs2.quadraticCurveTo(0.05, 0.03, 0.15, 0.12); fs2.quadraticCurveTo(0.06, 0.07, 0, 0.035); fs2.lineTo(0, 0);
      const featherMat = std(0xf2fffb, { roughness: 0.8, side: THREE.DoubleSide, emissive: 0x204840, emissiveIntensity: 0.4 });
      [-1, 1].forEach((sd) => { const f = add(new THREE.ShapeGeometry(fs2), featherMat, sd * 0.012, 0.24, 0); f.scale.set(sd * 1.5, 1.5, 1.5); f.rotation.y = sd * 1.05; });
      gem = add(new THREE.SphereGeometry(0.027, 12, 8), gemMat, 0, 0.35); gem.scale.set(1, 1.35, 1);
      tipY = 0.38; base = -0.31; glowK = 1;
    } else if (id === 'pierce') {
      // 貫きの杖: 紫の金属の柄、銀の輪と鍔、先に槍のような細長い結晶
      add(new THREE.CylinderGeometry(0.014, 0.021, 0.64, 8), std(0x31264f, { metalness: 0.55, roughness: 0.35 }), 0, -0.01);
      ring(0.022, 0.006, -0.2, 0xc8ccdf); ring(0.02, 0.006, 0, 0xc8ccdf); ring(0.019, 0.006, 0.18, 0xc8ccdf);
      add(new THREE.BoxGeometry(0.13, 0.014, 0.024), std(0xc8ccdf, { metalness: 0.9, roughness: 0.25 }), 0, 0.31);
      gem = add(new THREE.OctahedronGeometry(0.034, 0), gemMat, 0, 0.44); gem.scale.set(0.8, 3.8, 0.8);
      tipY = 0.56; base = -0.33; glowK = 1;
    } else {
      // 見習いの杖: 茶色の木、革の持ち手、金の輪、小さな宝石
      add(new THREE.CylinderGeometry(0.016, 0.026, 0.62, 8), std(0x6a3f1e, { roughness: 0.65 }));
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.17, 8), std(0x2b170a, { roughness: 0.9 }), 0, -0.19);
      ring(0.027, 0.008, 0.26, 0xd8b25a);
      gem = add(new THREE.IcosahedronGeometry(0.038, 0), gemMat, 0, 0.34);
      tipY = 0.36; base = -0.31; glowK = 1;
    }
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: FX.glowTex, color: gemColor || 0x7fd8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
    glow.position.copy(gem.position); glow.scale.setScalar(0.25 * glowK); g.add(glow);
    const tip = new THREE.Object3D(); tip.position.y = tipY; g.add(tip);
    g.userData = { id, gem, glow, tip, base, glowK, parts: g.children.length };
    return g;
  }
  function disposeTree(o) { o.traverse((c) => { if (c.geometry) c.geometry.dispose(); if (c.material && c.material.dispose) c.material.dispose(); }); }

  function buildWand() {
    wand = new THREE.Group();
    const inner = new THREE.Group();
    inner.rotation.set(-1.25, 0.1, 0.32);
    wand.add(inner);
    wandInner = inner;
    setWandModel('novice');
    wand.scale.setScalar(0.62);
    wand.position.set(0.3, -0.3, -0.6);
    camera.add(wand);

    // 素手のときに光る手もと
    handGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: FX.glowTex, color: 0xbfe6ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
    handGlow.position.set(0.18, -0.24, -0.6); handGlow.scale.setScalar(0.16); handGlow.visible = false;
    camera.add(handGlow);
    // 詠唱中に組み上がっていく魔法陣（ことば1つごとに輪が1つ増える）
    buildGroup = new THREE.Group(); buildGroup.position.set(0, -0.06, -1.5); buildGroup.visible = false;
    camera.add(buildGroup);
    const core = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.32), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    buildGroup.add(core); buildGroup.userData.core = core;
    [[0.17, 0.195], [0.25, 0.27], [0.33, 0.345], [0.41, 0.425]].forEach(([a, b], i) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(a, b, 64, 1, 0, Math.PI * 2 * (i % 2 ? 0.92 : 1)), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide }));
      const rune = new THREE.Mesh(new THREE.PlaneGeometry(b * 2.25, b * 2.25), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      const g = new THREE.Group(); g.add(ring); g.add(rune); buildGroup.add(g);
      buildRings.push({ g, ring, rune, on: 0 });
    });

    castCircle = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.6), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x7fd8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    castCircle.position.set(0.22, -0.12, -1.1);
    camera.add(castCircle);

    aimMarker = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
    aimMarker.rotation.x = -Math.PI / 2; aimMarker.visible = false;
    scene.add(aimMarker);

  }

  // ======================================================================
  //  的
  // ======================================================================
  const TYPES = {
    dummy:   { hp: 40,  pts: 100, r: 1.05, cy: 1.65, weight: 4, label: '木の的' },
    slider:  { hp: 40,  pts: 150, r: 1.05, cy: 1.9,  weight: 3, label: '台座の的' },
    floater: { hp: 28,  pts: 200, r: 0.95, cy: 0,    weight: 3, label: '浮遊水晶' },
    golem:   { hp: 170, pts: 500, r: 1.75, cy: 1.9,  weight: 1, label: '石像ゴーレム' },
    player:  { hp: PLAYER_HP, pts: 0, r: 0.8, cy: 1.0, weight: 0, label: 'プレイヤー' },
  };
  let targetTex = null;
  function getTargetTex() {
    if (targetTex) return targetTex;
    targetTex = FX.canvasTex(256, 256, (g, w) => {
      const c = w / 2;
      const cols = ['#e9dcc0', '#b0322e', '#e9dcc0', '#b0322e', '#ffd45a'];
      cols.forEach((cl, i) => { g.fillStyle = cl; g.beginPath(); g.arc(c, c, c * (1 - i * 0.2), 0, Math.PI * 2); g.fill(); });
      g.strokeStyle = 'rgba(60,30,10,0.6)'; g.lineWidth = 3;
      for (let i = 0; i < 5; i++) { g.beginPath(); g.arc(c, c, c * (1 - i * 0.2) - 1, 0, Math.PI * 2); g.stroke(); }
    });
    return targetTex;
  }

  function makeTarget(type, home) {
    const T = TYPES[type];
    const g = new THREE.Group();
    const mats = [];
    const std = (o) => { const m = new THREE.MeshStandardMaterial(o); m.userData.baseEmissive = new THREE.Color(o.emissive || 0x000000); m.userData.baseInt = o.emissiveIntensity == null ? 1 : o.emissiveIntensity; mats.push(m); return m; };
    let face = null, floatY = 0;
    if (type === 'dummy' || type === 'slider') {
      const wood = std({ color: 0x7a5232, roughness: 0.85 });
      if (type === 'dummy') {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 1.65, 8), wood); post.position.y = 0.82; g.add(post);
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.6, 0.18, 8), wood); foot.position.y = 0.09; g.add(foot);
      } else {
        const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.05, 0.3, 12), std({ color: 0x2e3a66, emissive: 0x2a7fff, emissiveIntensity: 0.35, roughness: 0.6 }));
        ped.position.y = 0.15; g.add(ped);
        const rune = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x4fa8ff, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }));
        rune.rotation.x = -Math.PI / 2; rune.position.y = 0.32; g.add(rune);
      }
      face = new THREE.Group(); face.position.y = T.cy; g.add(face);
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.16, 32), [wood, std({ map: getTargetTex(), color: 0xffffff, roughness: 0.7 }), std({ map: getTargetTex(), color: 0xffffff, roughness: 0.7 })]);
      disc.rotation.x = Math.PI / 2; face.add(disc);
    } else if (type === 'floater') {
      floatY = rand(3.5, 6.5);
      face = new THREE.Group(); g.add(face);
      const cr = new THREE.Mesh(new THREE.OctahedronGeometry(0.85, 0), std({ color: 0xd9a8ff, emissive: 0x8a3cff, emissiveIntensity: 0.9, flatShading: true, roughness: 0.25, metalness: 0.1 }));
      cr.scale.set(1, 1.4, 1); face.add(cr);
      const gl = FX.glowSprite('#b77bff', 4); face.add(gl);
    } else if (type === 'golem') {
      const stone = std({ color: 0x6d6f86, roughness: 0.95, flatShading: true });
      face = new THREE.Group(); g.add(face);
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.1, 2.0, 1.4), stone); body.position.y = 1.8; face.add(body);
      const head = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.0, 1.0), stone); head.position.y = 3.3; face.add(head);
      const legGeo = new THREE.BoxGeometry(0.7, 0.9, 0.8);
      [-0.55, 0.55].forEach((x) => { const l = new THREE.Mesh(legGeo, stone); l.position.set(x, 0.45, 0); face.add(l); });
      const armGeo = new THREE.BoxGeometry(0.6, 1.7, 0.7);
      [-1.4, 1.4].forEach((x) => { const a = new THREE.Mesh(armGeo, stone); a.position.set(x, 1.7, 0); face.add(a); });
      const eyeMat = new THREE.MeshBasicMaterial({ color: 0xffa040 });
      [-0.25, 0.25].forEach((x) => { const e = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.05), eyeMat); e.position.set(x, 3.38, 0.51); face.add(e); });
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), new THREE.MeshBasicMaterial({ color: 0xff8a30 })); core.position.set(0, 1.95, 0.72); face.add(core);
    }
    // HP バー
    const bc = document.createElement('canvas'); bc.width = 128; bc.height = 16;
    const btex = new THREE.CanvasTexture(bc);
    const bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: btex, depthTest: false, transparent: true }));
    bar.scale.set(1.8, 0.22, 1); bar.renderOrder = 20; bar.visible = false;
    const barY = type === 'golem' ? 4.3 : type === 'floater' ? 1.9 : T.cy + 1.4;
    bar.position.y = barY;
    g.add(bar);
    const t = {
      type, T, group: g, face, mats, hp: T.hp, maxHp: T.hp, r: T.r, pts: T.pts,
      home: home.clone(), pos: home.clone(), center: new V3(), floatY,
      phase: rand(0, 10), moveDir: new V3(1, 0, 0).applyAxisAngle(UP, rand(0, Math.PI * 2)),
      disp: new V3(), dispV: new V3(), mass: type === 'golem' ? 0.35 : 1,
      burnT: 0, burnDps: 0, burnAcc: 0, burnPop: 0, freezeT: 0, frozenHard: false, vulnT: 0, flash: 0,
      alive: true, dead: 0, spawnT: 0, bar, bc, btex, id: Math.random().toString(36).slice(2, 8),
    };
    g.position.copy(home);
    g.scale.setScalar(0.01);
    scene.add(g);
    updateCenter(t);
    return t;
  }

  // 対戦の相手（o.self のときは自分。見た目はなく、相手の魔法が当たる場所としてだけ使う）
  function makePlayerTarget(o) {
    const T = TYPES.player;
    const g = new THREE.Group();
    const mats = [];
    const std = (p) => { const m = new THREE.MeshStandardMaterial(p); m.userData.baseEmissive = new THREE.Color(p.emissive || 0x000000); m.userData.baseInt = p.emissiveIntensity == null ? 1 : p.emissiveIntensity; mats.push(m); return m; };
    const face = new THREE.Group(); g.add(face);
    const t = {
      type: 'player', isPlayer: true, isSelf: !!o.self, pid: o.id, name: o.name || '', color: o.color || '#7fd8ff',
      T, group: g, face, mats, hp: PLAYER_HP, maxHp: PLAYER_HP, r: T.r, pts: 0,
      home: new V3(), pos: new V3(o.x || 0, 0, o.z || 0), center: new V3(), floatY: 0, phase: rand(0, 10), moveDir: new V3(1, 0, 0),
      disp: new V3(), dispV: new V3(), mass: 1, burnT: 0, burnDps: 0, burnAcc: 0, burnPop: 0, freezeT: 0, frozenHard: false, vulnT: 0, flash: 0,
      alive: true, dead: 0, spawnT: 1, id: o.id, netPos: new V3(o.x || 0, 0, o.z || 0), yaw: 0, netYaw: 0, netPitch: 0, castGlow: 0,
      netBurn: false, netFrozen: false, netProt: false, walk: 0,
    };
    const bc = document.createElement('canvas'); bc.width = 128; bc.height = 16;
    t.bc = bc; t.btex = new THREE.CanvasTexture(bc);
    t.bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: t.btex, transparent: true }));
    t.bar.scale.set(1.5, 0.18, 1); t.bar.position.y = 2.55; t.bar.renderOrder = 20; t.bar.visible = false;
    g.add(t.bar);
    if (!o.self) {
      const col = new THREE.Color(t.color);
      const robeMat = std({ color: col.clone().multiplyScalar(0.45), emissive: col, emissiveIntensity: 0.18, roughness: 0.85, flatShading: true });
      const hatMat = std({ color: col.clone().multiplyScalar(0.3), emissive: col, emissiveIntensity: 0.12, roughness: 0.8, flatShading: true });
      const skin = std({ color: 0xf1d2b6, roughness: 0.7 });
      const robe = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.5, 12), robeMat); robe.position.y = 0.75; face.add(robe);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 16, 12), skin); head.position.y = 1.62; face.add(head);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.04, 16), hatMat); brim.position.y = 1.8; face.add(brim);
      const hat = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.62, 12), hatMat); hat.position.set(0, 2.1, 0.04); hat.rotation.x = -0.18; face.add(hat);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.07, 16), std({ color: col, emissive: col, emissiveIntensity: 0.6 })); band.position.y = 1.86; face.add(band);
      // 杖（右手）。相手が持っている杖と同じ形（素手のときは両手が光る）
      const wandG = new THREE.Group(); wandG.position.set(0.42, 1.05, -0.18); wandG.rotation.x = -0.9; face.add(wandG);
      t.wandGroup = wandG;
      t.hands = [-1, 1].map((sd) => { const h = FX.glowSprite(t.color, 0.55); h.position.set(sd * 0.4, 1.0, -0.2); h.visible = false; face.add(h); return h; });
      setAvatarWand(t, 'novice');
      // 名前
      const lc = document.createElement('canvas'); lc.width = 256; lc.height = 48;
      const lg = lc.getContext('2d');
      lg.font = 'bold 28px "Yu Gothic UI", "Meiryo", sans-serif'; lg.textAlign = 'center'; lg.textBaseline = 'middle';
      lg.lineWidth = 6; lg.strokeStyle = 'rgba(5,8,25,0.85)'; lg.strokeText(t.name, 128, 24);
      lg.fillStyle = t.color; lg.fillText(t.name, 128, 24);
      t.labelTex = new THREE.CanvasTexture(lc);
      const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: t.labelTex, transparent: true }));
      label.scale.set(1.9, 0.36, 1); label.position.y = 2.85; label.renderOrder = 21; g.add(label);
      t.label = label;
      // 復活直後の守り
      const sh = new THREE.Mesh(new THREE.SphereGeometry(1.1, 20, 14), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }));
      sh.position.y = 1.1; sh.visible = false; g.add(sh); t.shield = sh;
      // 障壁の魔法（六角形の網目の球）
      const wd = makeWardMesh(1.3, 0x4a8bff);
      wd.position.y = 1.1; wd.visible = false; g.add(wd); t.ward = wd; t.wardA = 0; t.wardHit = 0;
      // 大盾（体の前の、つぶした六角形の網目の盾）
      const fr = makeWardMesh(1, 0x4a8bff); fr.scale.set(1.05, 1.25, 0.3); fr.position.set(0, 1.1, -0.8); fr.visible = false; face.add(fr); t.front = fr;
      // 相手が組んでいる魔法陣（紋章を重ねている・唱えている魔法）
      const cg = new THREE.Group(); cg.position.set(0, 1.3, -1.1); cg.rotation.y = Math.PI; cg.visible = false; face.add(cg);
      const ringM = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      const glyphM = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 2.3), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, fog: false, side: THREE.DoubleSide })); // 後ろや横からも見える（後ろからは左右が逆）
      glyphM.position.z = 0.01; cg.add(ringM); cg.add(glyphM);
      t.circle = { g: cg, ring: ringM, glyph: glyphM, seq: [], key: '', on: 0, state: 'idle', t: 0, tex: null };
      drawBar(t);
    }
    g.position.copy(t.pos);
    scene.add(g);
    updateCenter(t);
    return t;
  }
  // 対戦相手の手の杖を、その杖の形にする（'bare' なら杖を消して両手を光らせる）
  const AV_WAND = 1.55;
  function setAvatarWand(t, id) {
    if (!t.wandGroup || t.netWand === id) return;
    t.netWand = id;
    if (t.wandModel) { t.wandGroup.remove(t.wandModel); disposeTree(t.wandModel); t.wandModel = null; t.wandGlow = null; }
    const bare = id === 'bare';
    t.hands.forEach((h) => (h.visible = bare));
    if (bare) return;
    const m = makeWandModel(id, new THREE.Color(t.color));
    m.scale.setScalar(AV_WAND); m.position.y = -m.userData.base * AV_WAND;
    t.wandGroup.add(m); t.wandModel = m; t.wandGlow = m.userData.glow;
  }
  function updatePlayerTarget(t, dt) {
    if (t.isSelf) {
      t.pos.copy(player.pos); t.alive = M.alive; t.dispV.set(0, 0, 0);
      t.group.position.copy(t.pos); updateCenter(t);
      return;
    }
    const k = Math.min(1, dt * 12);
    const before = t.pos.clone();
    if (t.pos.distanceTo(t.netPos) > 12) t.pos.copy(t.netPos); else t.pos.lerp(t.netPos, k);
    let dy = t.netYaw - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); t.yaw += dy * k;
    const sp = before.distanceTo(t.pos) / Math.max(dt, 1e-4);
    t.walk += dt * Math.min(12, sp) * 1.4;
    if (t.alive) stepSound(t, groundKind(), 0.8, sp > 0.5 && Math.abs(t.pos.y - W.floorAt(t.pos.x, t.pos.z, t.pos.y + 0.4)) < 0.2 ? sp : 0);
    t.group.position.copy(t.pos);
    t.group.visible = t.alive;
    t.face.rotation.y = t.yaw;
    t.face.position.y = sp > 0.5 ? Math.abs(Math.sin(t.walk)) * 0.06 : Math.sin(st.time * 2 + t.phase) * 0.02;
    if (t.wandGroup) t.wandGroup.rotation.x = -0.9 - t.netPitch * 0.6 - t.castGlow * 0.5;
    t.castGlow = Math.max(0, t.castGlow - dt * 3);
    if (t.wandGlow) t.wandGlow.scale.setScalar((0.55 + t.castGlow * 1.1) * (t.wandModel ? t.wandModel.userData.glowK : 1));
    if (t.hands && t.netWand === 'bare') t.hands.forEach((h) => h.scale.setScalar(0.55 + t.castGlow * 0.8 + Math.sin(st.time * 5 + h.position.x) * 0.05));
    if (t.shield) { t.shield.visible = t.netProt && t.alive; t.shield.material.opacity = 0.12 + Math.sin(st.time * 6) * 0.05; }
    if (t.ward) {
      const want = t.netWard && t.alive ? 1 : 0;
      t.wardA += (want - t.wardA) * Math.min(1, dt * (want ? 7 : 5));
      t.wardHit = Math.max(0, t.wardHit - dt * 1.6);
      const shown = t.netWardFront && t.front ? t.front : t.ward;
      t.ward.visible = shown === t.ward && t.wardA > 0.01;
      if (t.front) t.front.visible = shown === t.front && t.wardA > 0.01;
      if (shown.visible) {
        const U = shown.material.uniforms;
        U.uAlpha.value = t.wardA; U.uTime.value = st.time; U.uHit.value = t.wardHit; U.uLow.value = t.netWardLow ? 1 : 0;
        if (shown === t.ward) t.ward.scale.setScalar(0.7 + t.wardA * 0.3);
      }
    }
    if (t.circle) updateAvatarCircle(t, dt);
    updateAvatarFlyAura(t, dt);
    updateCenter(t);
    if (t.flash > 0) t.flash -= dt;
    if (t.netBurn && Math.random() < 0.4) FX.emit(t.center, { count: 1, c1: '#ff6a1a', c2: '#ffd24a', speed: 0.6, up: 2.5, jitter: 0.5, life: 0.6, size: 0.4, drag: 0.5 });
    if (t.netFrozen && Math.random() < 0.2) FX.emit(t.center, { count: 1, c1: '#bff0ff', c2: '#ffffff', speed: 0.3, jitter: 0.7, life: 0.7, size: 0.22 });
    for (const m of t.mats) {
      if (t.flash > 0) { m.emissive.setRGB(1, 1, 1); m.emissiveIntensity = 0.9; }
      else if (t.netFrozen) { m.emissive.setRGB(0.3, 0.75, 1); m.emissiveIntensity = 0.55; }
      else if (t.netBurn) { m.emissive.setRGB(1, 0.35, 0.05); m.emissiveIntensity = 0.35 + Math.random() * 0.25; }
      else { m.emissive.copy(m.userData.baseEmissive); m.emissiveIntensity = m.userData.baseInt; }
    }
  }

  // 相手の飛翔（背中の光の翼）と纏い（体を包む光と小さな稲妻）
  function wingTexture() {
    if (wingTexture.tex) return wingTexture.tex;
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const g = c.getContext('2d');
    const grd = g.createLinearGradient(0, 64, 128, 64); grd.addColorStop(0, 'rgba(255,255,255,0.95)'); grd.addColorStop(1, 'rgba(255,255,255,0.15)');
    g.fillStyle = grd;
    g.beginPath(); g.moveTo(4, 70); g.quadraticCurveTo(50, 0, 124, 8); g.quadraticCurveTo(96, 40, 110, 52); g.quadraticCurveTo(80, 64, 96, 80); g.quadraticCurveTo(60, 90, 70, 108); g.quadraticCurveTo(30, 100, 4, 70); g.fill();
    wingTexture.tex = new THREE.CanvasTexture(c);
    return wingTexture.tex;
  }
  function updateAvatarFlyAura(t, dt) {
    if (!t.face) return;
    const flyOn = !!(t.netFly && t.alive), auraOn = !!(t.netAura && t.alive);
    if (flyOn && !t.wings) {
      const gw = new THREE.Group(); gw.position.set(0, 1.35, 0.22); t.face.add(gw);
      t.wings = { g: gw, el: null, parts: [-1, 1].map((sd) => {
        const pivot = new THREE.Group(); gw.add(pivot);
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), new THREE.MeshBasicMaterial({ map: wingTexture(), color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
        m.position.x = sd * 0.75; if (sd < 0) m.scale.x = -1;
        pivot.add(m); pivot.userData.sd = sd; return pivot;
      }) };
    }
    if (t.wings) {
      t.wings.g.visible = flyOn;
      if (flyOn) {
        if (t.wings.el !== t.netFly) { t.wings.el = t.netFly; t.wings.parts.forEach((p) => p.children[0].material.color.set(MG.ELEMENTS[t.netFly].c1)); }
        const flap = Math.sin(st.time * 7 + t.phase) * 0.45;
        t.wings.parts.forEach((p) => { p.rotation.y = p.userData.sd * (0.5 + flap); });
        if (Math.random() < 0.6) FX.emit(new V3(t.pos.x + rand(-0.4, 0.4), t.pos.y + rand(0, 0.4), t.pos.z + rand(-0.4, 0.4)), { count: 1, c1: MG.ELEMENTS[t.netFly].c1, c2: MG.ELEMENTS[t.netFly].c2, speed: 0.5, up: -1.5, life: 0.7, size: 0.35, drag: 1 });
      }
    }
    if (auraOn && !t.auraGlow) { t.auraGlow = FX.glowSprite('#ffffff', 3.2); t.auraGlow.position.y = 1.1; t.group.add(t.auraGlow); t.auraEl = null; t.auraZap = 0; }
    if (t.auraGlow) {
      t.auraGlow.visible = auraOn;
      if (auraOn) {
        const E = MG.ELEMENTS[t.netAura];
        if (t.auraEl !== t.netAura) { t.auraEl = t.netAura; t.auraGlow.material = FX.glowMaterial(E.c1); }
        t.auraGlow.scale.setScalar(3 + Math.sin(st.time * 18 + t.phase) * 0.35 + Math.random() * 0.3);
        if (Math.random() < 0.5) { const a = rand(0, Math.PI * 2); FX.emit(new V3(t.pos.x + Math.cos(a) * 0.8, t.pos.y + rand(0.1, 1.6), t.pos.z + Math.sin(a) * 0.8), { count: 1, c1: E.c1, c2: E.c2, speed: 0.5, up: 1.6, life: 0.45, size: 0.25, drag: 1 }); }
        t.auraZap -= dt;
        if (ZAPPY[t.netAura] && t.auraZap <= 0) {
          t.auraZap = rand(0.12, 0.25);
          const a = rand(0, Math.PI * 2), b = a + rand(0.8, 1.8);
          lightning(new V3(t.pos.x + Math.cos(a) * 0.9, t.pos.y + rand(0.2, 1.8), t.pos.z + Math.sin(a) * 0.9), new V3(t.pos.x + Math.cos(b) * 0.9, t.pos.y + rand(0.2, 1.8), t.pos.z + Math.sin(b) * 0.9), E.c1, E.c2, { life: 0.12, size: 0.16 });
        }
      }
    }
  }

  function updateCenter(t) {
    t.center.copy(t.pos);
    t.center.y = t.type === 'floater' ? t.pos.y : t.pos.y + t.T.cy;
  }

  function drawBar(t) {
    const g = t.bc.getContext('2d');
    g.clearRect(0, 0, 128, 16);
    g.fillStyle = 'rgba(5,8,25,0.75)'; g.fillRect(0, 0, 128, 16);
    const r = Math.max(0, t.hp / t.maxHp);
    g.fillStyle = t.isEnemy ? (r > 0.3 ? '#ff4a4a' : '#ff9a3a') : r > 0.5 ? '#5dff9a' : r > 0.25 ? '#ffd24a' : '#ff5a5a';
    g.fillRect(2, 2, 124 * r, 12);
    t.btex.needsUpdate = true;
    t.bar.visible = t.isPlayer ? t.alive && !t.isSelf : t.isSummon ? t.alive : t.hp < t.maxHp && t.alive;
  }

  function pickType() {
    const hasGolem = targets.some((t) => t.alive && t.type === 'golem');
    const pool = [];
    for (const k in TYPES) if (!(k === 'golem' && hasGolem)) for (let i = 0; i < TYPES[k].weight; i++) pool.push(k);
    return pool[(Math.random() * pool.length) | 0];
  }

  function freeSlot() {
    for (let i = 0; i < ROW.length; i++) if (!targets.some((t) => t.slot === i && t.alive)) return i;
    return -1;
  }
  function spawnTarget(type, at, slot) {
    if (!at && slot == null) { slot = freeSlot(); if (slot < 0) return null; }
    if (!at && slot != null) { type = ROW[slot].type; at = new V3(ROW[slot].x, 0, ROW[slot].z == null ? ROW_Z : ROW[slot].z); }
    type = type || pickType();
    let home = at ? at.clone() : null;
    if (!home) {
      for (let tries = 0; tries < 30; tries++) {
        const a = rand(0, Math.PI * 2), d = rand(14, 46);
        const p = new V3(Math.cos(a) * d, 0, Math.sin(a) * d);
        if (p.distanceTo(new V3(player.pos.x, 0, player.pos.z)) < 11) continue;
        if (targets.some((t) => t.alive && t.home.distanceTo(p) < 6)) continue;
        home = p; break;
      }
      if (!home) home = new V3(rand(-30, 30), 0, rand(-40, -15));
    }
    const t = makeTarget(type, home);
    t.slot = slot == null ? -1 : slot;
    if (type === 'floater') { t.floatY = 4; t.pos.y = t.floatY; t.home.y = 0; }
    targets.push(t);
    FX.emit(new V3(home.x, 0.3, home.z), { count: 25, c1: '#7fd8ff', c2: '#c08bff', speed: 3, up: 3, life: 0.8, size: 0.35, drag: 2 });
    return t;
  }

  function removeTargetObj(t) {
    scene.remove(t.pivot || t.group);
    if (t.body) { PH.remove(t.body); t.body = null; }
    disposeTarget(t);
  }
  function updateTargets(dt0) {
    for (let i = targets.length - 1; i >= 0; i--) {
      const t = targets[i];
      const dt = dilations.length && t.alive && !t.isPlayer && !t.puppet ? dt0 * timeK(t.center, targetOwner(t)) : dt0;
      if (t.isPlayer) { updatePlayerTarget(t, dt); continue; }
      if (t.isSummon) { if (updateSummon(t, dt)) { const j = targets.indexOf(t); removeTargetObj(t); if (j >= 0) targets.splice(j, 1); } continue; }
      if (t.isEnemy) { if (updateEnemy(t, dt)) { const j = targets.indexOf(t); removeTargetObj(t); if (j >= 0) targets.splice(j, 1); } continue; }
      if (!t.alive && t.pivot) {
        // 物理で吹き飛んだ的: しばらく転がってから小さくなって消える
        t.dead += dt;
        if (t.dead > 2.4) t.pivot.scale.setScalar(Math.max(0.001, 1 - (t.dead - 2.4) / 0.4));
        if (t.dead > 2.8) { removeTargetObj(t); targets.splice(i, 1); }
        continue;
      }
      if (!t.alive) {
        t.dead += dt;
        const k = Math.max(0.001, 1 - t.dead / 0.35);
        t.group.scale.setScalar(k);
        if (t.eraseTo) t.group.position.lerp(t.eraseTo, Math.min(1, dt * 6));
        else t.group.position.y += dt * 2;
        if (t.dead > 0.35) { removeTargetObj(t); targets.splice(i, 1); }
        continue;
      }
      t.spawnT = Math.min(1, t.spawnT + dt * 3);
      const pop = t.spawnT < 1 ? 1 - Math.pow(1 - t.spawnT, 3) * Math.cos(t.spawnT * 6) : 1;
      t.group.scale.setScalar(Math.max(0.01, pop));
      applyPop(t, dt);

      const slow = t.still ? 0 : t.freezeT > 0 ? (t.frozenHard ? 0 : 0.35) : 1;
      t.phase += dt * slow;
      // 的はその場から動かない（浮遊水晶だけ上下にゆれる）
      const off = new V3();
      if (t.type === 'floater') off.set(0, t.floatY + Math.sin(t.phase * 1.6) * 0.35, 0);

      // 吹き飛ばし・引き寄せ（ばねで元の位置に戻る）
      t.dispV.addScaledVector(t.disp, -5 * dt);
      t.dispV.multiplyScalar(Math.max(0, 1 - 2.8 * dt));
      t.disp.addScaledVector(t.dispV, dt);
      if (t.disp.length() > 14) t.disp.setLength(14);
      t.pos.copy(t.home).add(off).add(t.disp);
      const gy = W.heightAt(t.pos.x, t.pos.z);
      if (t.type !== 'floater') t.pos.y = gy + Math.max(0, t.disp.y);
      else t.pos.y = Math.max(1.2, t.pos.y);
      const flat = Math.hypot(t.pos.x, t.pos.z);
      if (flat > ARENA + 4) { t.pos.x *= (ARENA + 4) / flat; t.pos.z *= (ARENA + 4) / flat; }
      t.group.position.copy(t.pos);
      updateCenter(t);

      // 向き
      if (t.type === 'floater') t.face.rotation.y += dt * (slow * 1.5 + 0.1);
      else if (t.type === 'golem') {
        t.face.rotation.y = Math.atan2(player.pos.x - t.pos.x, player.pos.z - t.pos.z);
        t.face.position.y = Math.sin(t.phase * 1.5) * 0.05 * slow;
      } else {
        t.face.rotation.y = Math.atan2(player.pos.x - t.pos.x, player.pos.z - t.pos.z);
      }

      // 状態異常
      if (t.burnT > 0) {
        t.burnT -= dt;
        t.burnAcc += t.burnDps * dt;
        if (Math.random() < 0.5) FX.emit(t.center, { count: 1, c1: '#ff6a1a', c2: '#ffd24a', speed: 0.6, up: 2.5, jitter: t.r * 0.7, life: 0.6, size: 0.45, drag: 0.5 });
        if (t.burnAcc >= 4) { const d = Math.floor(t.burnAcc); t.burnAcc -= d; const dd = damage(t, d, '#ff9a4a', false); if (t.burnRec) t.burnRec.add(dd); AU.crackle(ap(t.center)); }
      }
      if (t.freezeT > 0) {
        t.freezeT -= dt;
        if (Math.random() < 0.25) FX.emit(t.center, { count: 1, c1: '#bff0ff', c2: '#ffffff', speed: 0.3, jitter: t.r, life: 0.7, size: 0.25 });
        if (t.freezeT <= 0) t.frozenHard = false;
      }
      if (t.vulnT > 0) t.vulnT -= dt;
      if (t.flash > 0) t.flash -= dt;

      // 色（ヒット時の白・凍結の水色・燃焼のオレンジ）
      for (const m of t.mats) {
        if (t.flash > 0) { m.emissive.setRGB(1, 1, 1); m.emissiveIntensity = flashInt(t); }
        else if (t.freezeT > 0) { m.emissive.setRGB(0.3, 0.75, 1); m.emissiveIntensity = 0.55; }
        else if (t.burnT > 0) { m.emissive.setRGB(1, 0.35, 0.05); m.emissiveIntensity = 0.35 + Math.random() * 0.25; }
        else if (t.goldT > 0) { m.emissive.setRGB(1, 0.7, 0.1); m.emissiveIntensity = 0.55; }
        else if (t.vulnT > 0) { m.emissive.setRGB(0.4, 1, 0.2); m.emissiveIntensity = 0.3; }
        else { m.emissive.copy(m.userData.baseEmissive); m.emissiveIntensity = m.userData.baseInt; }
      }
      if (t.goldT > 0) t.goldT -= dt;
    }
  }

  function disposeTarget(t) {
    t.group.traverse((o) => { if (o.geometry && !o.isSprite) o.geometry.dispose(); });
    t.btex.dispose(); t.bar.material.dispose();
    t.mats.forEach((m) => m.dispose());
    if (t.labelTex) { t.labelTex.dispose(); t.label.material.dispose(); }
  }

  // ダメージの数字
  const popLayer = () => document.getElementById('popups');
  let popCount = 0;
  function popup(worldPos, text, cls) {
    const layer = popLayer(); if (!layer || popCount > 40) return;
    const v = worldPos.clone().project(camera);
    if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) return;
    const el = document.createElement('div');
    el.className = 'pop ' + (cls || '');
    el.textContent = text;
    el.style.left = ((v.x + 1) / 2) * 100 + '%';
    el.style.top = ((1 - v.y) / 2) * 100 + '%';
    el.style.setProperty('--dx', rand(-30, 30).toFixed(0) + 'px');
    layer.appendChild(el); popCount++;
    setTimeout(() => { el.remove(); popCount--; }, 900);
  }

  function damage(t, d, color, crit, by, tag) {
    if (!t.alive) return 0;
    if (t.skInv > 0) { if (st.time - (t.invPop || 0) > 0.5) { t.invPop = st.time; popup(t.center.clone().add(new V3(0, t.r, 0)), '無効', 'pvp'); } return 0; } // 第52版: 魔導王の登場・段階が変わる間
    if (t.isEnemy && t.kind && MG.UI && MG.UI.onMeet) MG.UI.onMeet(t.kind); // 第43版: 戦ったモンスターは図鑑に載る
    d = Math.max(1, Math.round(d));
    t.flash = 0.16;
    if (t.group) hitPop(t, crit || d >= 80);
    if (crit || d >= 120 || (t.E && t.E.boss && d >= 50)) hitStop(d >= 200 ? 0.13 : 0.08);
    if (t.isEnemy && co()) {
      if (!isSim()) {
        // 受け持ちでない画面: 数字だけ出して、受け持ちへ送る（HP は受け持ちから届く）
        const o = enemyOut(t); o.d += d;
        const q = t.center.clone(); q.x += rand(-0.4, 0.4); q.y += t.r * 0.6;
        popup(q, crit ? d + '!' : String(d), (crit ? 'crit ' : '') + (tag || ''));
        return d;
      }
      const who = by || CO.me;
      t.dealt[who] = (t.dealt[who] || 0) + Math.min(d, Math.max(0, t.hp));
      t.killer = who; t.hitBy = who;
    }
    t.hp -= d;
    const p = t.center.clone(); p.x += rand(-0.4, 0.4); p.y += t.r * 0.6;
    popup(p, crit ? d + '!' : String(d), (crit ? 'crit ' : '') + (tag || '')); // 第43版: 弱点は黄色（weak）、耐性は灰色（resist）
    drawBar(t);
    if (t.hp <= 0) killTarget(t);
    return d;
  }

  // 的に魔法が当たったとき
  function hitTarget(t, dmg, spec, o) {
    if (!t || !t.alive) return 0;
    o = o || {};
    if (spec && spec.casterT && t === spec.casterT) return 0; // 自分の魔法は自分に当たらない
    if (t.isSummon && friendly(t, spec)) return 0;             // 自分の召喚獣にも当たらない
    if (t.isSummon && t.puppet) return hitPuppet(t, dmg, spec, o); // 相手の召喚獣: ダメージを持ち主に送る
    if (t.isPlayer) return hitPlayer(t, dmg, spec, o);
    if (spec && spec.remote) return 0;                          // 相手の魔法は見た目だけ
    if (t.isEnemy && t.E && t.E.boss && wardBlocks(player.pos, t.pos)) { if (!t.wardPop || st.time - t.wardPop > 0.6) { t.wardPop = st.time; popup(t.center.clone().add(new V3(0, t.r, 0)), '結界', 'resist'); } return 0; } // 第43版
    if (o.dir) t.lastDir = o.dir.clone();
    let d = dmg * ((spec && spec.mult) || 1);
    if (t.vulnT > 0 || t.netVul) d *= 1.35;
    if (t.kind === 'skylord') d *= skyHitMul(t, d); // 第63版: 遠くからは払われる・近くなら詠唱の核を削る・よろめき中は 1.5 倍
    let crit = false;
    if (spec && spec.crit && !o.noCrit && Math.random() < spec.crit) { d *= 2.5; crit = true; }
    // 第43版: モンスターの弱点（1.5 倍）と耐性（0.5 倍）
    let tag = '';
    if (t.isEnemy && spec && MG.RPG.affinity) { const a = MG.RPG.affinity(t.kind, spec.element); if (a !== 1) { d *= a; tag = a > 1 ? 'weak' : 'resist'; } }
    if (spec && !o.noStatus) {
      if (spec.burn > 0) { t.burnT = Math.max(t.burnT, 1.5 + spec.burn * 1.2); t.burnDps = Math.max(t.burnDps, (3 + spec.burn * 3) * (spec.mult || 1)); t.burnRec = spec.rec || null; t.burnBy = CO.me; }
      if (spec.freeze > 0) { t.freezeT = Math.max(t.freezeT, 0.8 + spec.freeze); if (spec.freeze >= 2) t.frozenHard = true; }
      if (spec.corrode > 0) t.vulnT = Math.max(t.vulnT, 3 + spec.corrode * 2);
      if (spec.knock > 0 && o.dir) {
        const k = o.dir.clone(); k.y = 0; if (k.lengthSq() < 1e-4) k.set(0, 0, -1); k.normalize();
        t.dispV.addScaledVector(k, spec.knock * 6 * t.mass); t.dispV.y += spec.knock * 1.6 * t.mass;
      }
      if (spec.rewind > 0 && !o.isPulse && !o.isRewind) {
        for (let k = 1; k <= Math.round(spec.rewind); k++) after(0.6 * k, () => {
          if (!t.alive) return;
          FX.ring(t.center.clone(), '#a8a2ff', 2.6, 0.4, 0.4, { vertical: true, lookAt: camera.position.clone() });
          FX.emit(t.center, { count: 22, c1: '#a8a2ff', c2: '#7af0e0', speed: -5, jitter: 2, life: 0.4, size: 0.35, drag: 0 });
          popup(t.center.clone().add(new V3(0, 1.4, 0)), '回帰', 'pierce');
          hitTarget(t, dmg, spec, { isRewind: true, noStatus: true, noCrit: true });
        });
      }
      if (spec.pulses > 0 && !o.isPulse) {
        const n = Math.round(spec.pulses);
        for (let k = 1; k <= n; k++) after(0.3 * k, () => {
          if (!t.alive) return;
          FX.emit(t.center, { count: 18, c1: colorsOf(spec)[0], c2: colorsOf(spec)[1], speed: 5, life: 0.35, size: 0.3, drag: 4 });
          FX.ring(t.center.clone().setY(Math.max(0.1, t.pos.y + 0.1)), colorsOf(spec)[0], 0.5, 3, 0.35);
          hitTarget(t, dmg * 0.3, spec, { isPulse: true, noStatus: true, noCrit: true });
        });
      }
    }
    if (crit) AU.crit(); else AU.hit(spec && spec.element, ap(t.center));
    const dealt = damage(t, d, null, crit, undefined, tag);
    if (spec && spec.rec) spec.rec.add(dealt);
    return dealt;
  }

  // 対戦の相手に自分の魔法が当たった: ダメージと状態異常を計算して、相手に送る
  function hitPlayer(t, dmg, spec, o) {
    if (t.isSelf && spec && spec.reflected && !spec.remote && M.on && M.alive) return hitSelfReflected(dmg, spec);
    if (!spec || spec.remote || t.isSelf || !M.on || !t.alive || t.netProt) return 0;
    if (t.netWard && t.ward) { const hd = o.dir ? o.dir.clone().negate() : camera.position.clone().sub(t.center); wardRipple(t, hd); }
    let d = dmg * (spec.mult || 1);
    if (spec.secret && MG.SECRET_PVP[spec.secret]) d *= MG.SECRET_PVP[spec.secret]; // 強い隠し魔法は、相手プレイヤーへのダメージを下げる
    if (spec.form === 'beam' && !spec.secret && meissnerOf(targetOwner(t))) d *= 0.5;  // 完全反磁性は光線を半分防ぐ
    let crit = false;
    if (spec.crit && !o.noCrit && Math.random() < spec.crit) { d *= 2.5; crit = true; }
    d = Math.max(1, Math.round(d));
    const h = { d, c: crit ? 1 : 0, e: spec.element, n: spec.name ? spec.name.kanji : '' };
    if (!o.noStatus) {
      if (spec.burn > 0) h.burn = [1.5 + spec.burn * 1.2, (3 + spec.burn * 3) * (spec.mult || 1)];
      if (spec.freeze > 0) h.frz = [0.8 + spec.freeze, spec.freeze >= 2 ? 1 : 0];
      if (spec.corrode > 0) h.vul = 3 + spec.corrode * 2;
      if (spec.knock > 0 && o.dir) {
        const k = o.dir.clone(); k.y = 0; if (k.lengthSq() < 1e-4) k.set(0, 0, -1); k.normalize();
        h.kb = [k.x * spec.knock * 6, spec.knock * 1.6, k.z * spec.knock * 6];
      }
      if (spec.rewind > 0 && !o.isPulse && !o.isRewind) for (let k = 1; k <= Math.round(spec.rewind); k++) after(0.6 * k, () => { if (t.alive) { popup(t.center.clone().add(new V3(0, 1.4, 0)), '回帰', 'pierce'); hitPlayer(t, dmg, spec, { isRewind: true, noStatus: true, noCrit: true }); } });
      if (spec.pulses > 0 && !o.isPulse) for (let k = 1; k <= Math.round(spec.pulses); k++) after(0.3 * k, () => { if (t.alive) hitPlayer(t, dmg * 0.3, spec, { isPulse: true, noStatus: true, noCrit: true }); });
    }
    t.flash = 0.12;
    const p = t.center.clone(); p.x += rand(-0.3, 0.3); p.y += 0.6;
    popup(p, crit ? d + '!' : String(d), crit ? 'crit' : 'pvp');
    if (crit) AU.crit(); else AU.hit(spec.element, ap(t.center));
    if (spec.rec) spec.rec.add(d);
    if (G.onPlayerHit) G.onPlayerHit(t.pid, h);
    if (spec.drain > 0 && M.on && M.alive) {
      const heal = Math.round(d * spec.drain);
      if (heal > 0) { M.hp = Math.min(M.maxHp, M.hp + heal); SUP.healed += heal; popup(ahead(2.4, -0.4), '+' + heal, 'heal'); }
    }
    return d;
  }

  // 相手の完全反磁性ではね返された自分の弾が、自分に当たった（自分の画面で決まる）
  function hitSelfReflected(dmg, spec) {
    let d = dmg * (spec.mult || 1);
    if (spec.secret && MG.SECRET_PVP[spec.secret]) d *= MG.SECRET_PVP[spec.secret];
    d = Math.max(1, Math.round(d));
    popup(ahead(2.4, 0.3), '反射 ' + d, 'pvp');
    G.applyHit(spec.reflectBy || null, { d, e: spec.element, n: '反射' });
    return d;
  }
  function killTarget(t, opt) {
    opt = opt || {};
    if (!t.alive || t.isPlayer) return;
    if (t.isSummon) { summonDie(t, false); return; }
    if (t.isEnemy) { if (isSim()) enemyDie(t); else enemyOut(t).k = 1; return; }
    t.alive = false; t.dead = 0; t.bar.visible = false;
    st.kills++;
    st.combo = st.comboT > 0 ? st.combo + 1 : 1;
    st.comboT = 3;
    const mul = 1 + Math.min(st.combo - 1, 10) * 0.1;
    const pts = Math.round(t.pts * mul * (t.golden ? 2 : 1));
    st.score += pts;
    const c = t.center.clone();
    popup(c.clone().add(new V3(0, 1.2, 0)), '+' + pts + (st.combo > 1 ? ' ×' + mul.toFixed(1) : '') + (t.golden ? ' 黄金×2' : ''), 'score');
    const cols = t.golden ? ['#ffd24a', '#fff3b8'] : { dummy: ['#c8925a', '#ffd88a'], slider: ['#4fa8ff', '#ffd88a'], floater: ['#c08bff', '#ffffff'], golem: ['#9a9cb4', '#ff9a40'] }[t.type];
    if (t.golden) t.mats.forEach((m) => { if (m.color) m.color.set('#ffcf4a'); m.emissive.set('#ff9a10'); m.emissiveIntensity = 0.7; m.metalness = 0.9; m.roughness = 0.25; });
    if (opt.quiet) {
      t.eraseTo = opt.to ? opt.to.clone() : null;
      FX.emit(c, { count: 30, c1: '#dff6ff', c2: '#8fb8ff', speed: 1.5, life: 0.5, size: 0.4, drag: 2 });
    } else {
      FX.emit(c, { count: t.type === 'golem' ? 90 : 50, c1: cols[0], c2: cols[1], speed: 7, up: 3, gravity: 12, drag: 0.8, life: 1.2, size: 0.4 });
      FX.emit(c, { count: 30, c1: '#ffffff', c2: cols[1], speed: 3, life: 0.4, size: 1, drag: 3 });
      FX.flash(c, cols[1], 5, 14, 0.3);
      AU.destroy(ap(c));
      if (W.phys) {
        const piv = new THREE.Group(); piv.position.copy(t.center); scene.add(piv);
        t.group.position.sub(t.center); piv.add(t.group);
        const hs = { dummy: [1, 1.3, 0.3], slider: [1, 1.1, 0.35], floater: [0.65, 0.95, 0.65], golem: [1.7, 1.9, 0.8] }[t.type];
        t.body = PH.box(piv.position, null, hs[0], hs[1], hs[2], { mesh: piv, fast: true, friction: 0.6, restitution: 0.25 });
        const dir = (t.lastDir || new V3(t.pos.x - player.pos.x, 0, t.pos.z - player.pos.z)).clone(); dir.y = 0;
        if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1); dir.normalize();
        const k = t.type === 'golem' ? 4 : 7;
        PH.kick(t.body, { x: dir.x * k, y: 5 + Math.random() * 2, z: dir.z * k }, { x: rand(-7, 7), y: rand(-5, 5), z: rand(-7, 7) });
        t.pivot = piv;
      }
    }
    if (MG.UI) MG.UI.onKill(t, pts);
    const slot = t.slot;
    if (st.running) after(2.2, () => { if (G.noRespawn) return; if (slot >= 0 && !targets.some((x) => x.alive && x.slot === slot)) spawnTarget(null, null, slot); });
  }

  function aliveTargets() { return targets.filter((t) => t.alive); }
  function nearestTarget(p, maxD, exclude, filter, spec) {
    let best = null, bd = maxD;
    for (const t of targets) {
      if (!t.alive || (exclude && exclude.has(t)) || (filter && !filter(t)) || (spec && friendly(t, spec))) continue;
      const d = t.center.distanceTo(p);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  // ======================================================================
  //  ねらい
  // ======================================================================
  const _dir = new V3();
  function getAim(range) {
    range = range || 70;
    camera.getWorldDirection(_dir);
    const origin = camera.position.clone();
    const dir = _dir.clone();
    let best = null, bestT = range, ground = false;
    for (const t of targets) {
      if (!t.alive || t.isSelf || (t.isSummon && (CO.on || t.ownerKey === 'me'))) continue;
      const oc = t.center.clone().sub(origin);
      const tca = oc.dot(dir); if (tca < 0) continue;
      const d2 = oc.lengthSq() - tca * tca, r = t.r * 1.15;
      if (d2 > r * r) continue;
      const tt = tca - Math.sqrt(r * r - d2);
      if (tt < bestT) { bestT = tt; best = t; }
    }
    const pt = W.raycast(origin, dir, bestT, 'me'); // 相手の魔法の壁にも、狙いが止まる
    if (pt != null) { bestT = pt; best = null; }
    if (!best && pt == null && dir.y < -0.001) { const tg = -origin.y / dir.y; if (tg < bestT) { bestT = tg; ground = true; } }
    const point = origin.clone().addScaledVector(dir, bestT);
    return { origin, dir, point, target: best, dist: bestT, ground, range };
  }
  const range0 = (aim) => (aim.range || 70) - 0.5;
  function groundPointOf(aim, maxD) {
    let p = aim.target ? aim.target.pos.clone() : aim.point.clone();
    if (!aim.target && !aim.ground && aim.dist >= range0(aim)) {
      // 空を狙ったときは、視線の先の地面（最大距離）
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      p = new V3(casterPos().x, 0, casterPos().z).addScaledVector(f, Math.min(maxD || 35, 35));
    }
    p.y = 0;
    const base = new V3(casterPos().x, 0, casterPos().z);
    if (p.distanceTo(base) > (maxD || 55)) p.sub(base).setLength(maxD || 55).add(base);
    return p;
  }
  function getTip() { if (CTX) return CTX.tip.clone(); const p = new V3(); wandTip.getWorldPosition(p); return p; }
  function nearestToRay(aim, maxAngle, range) {
    let best = null, bestA = maxAngle;
    for (const t of targets) {
      if (!t.alive || (CTX ? t === CTX.casterT : t.isSelf) || (CO.on && t.isSummon) || (t.isSummon && t.ownerKey === (CTX ? String(CTX.casterT.pid) : 'me'))) continue;
      const v = t.center.clone().sub(aim.origin); const d = v.length(); if (d > range) continue;
      const a = v.normalize().angleTo(aim.dir);
      if (a < bestA) { bestA = a; best = t; }
    }
    return best;
  }

  // ======================================================================
  //  魔法の部品
  // ======================================================================
  function trailOf(spec, p, s, n) {
    const [c1, c2] = colorsOf(spec);
    FX.emit(p, { count: n || 2, c1, c2, speed: 0.6, life: 0.35, size: s, drag: 2, rainbow: spec.rainbow });
    if (spec.element === 'fire' && Math.random() < 0.5) FX.emit(p, { count: 1, c1: '#ff6a1a', c2: '#ffd24a', speed: 1, up: 2, life: 0.6, size: s * 0.6 });
    if ((spec.element === 'lightning' || spec.element === 'plasma') && Math.random() < 0.3) FX.emit(p, { count: 3, c1: '#ffffff', c2: c1, speed: 6, life: 0.12, size: s * 0.4, drag: 6 });
  }

  function smallBurst(p, spec, s) {
    const [c1, c2] = colorsOf(spec);
    FX.emit(p, { count: 14, c1, c2, speed: 5 * (s || 1), life: 0.35, size: 0.35 * (s || 1), drag: 4, rainbow: spec.rainbow });
    FX.flash(p, c1, 2.5, 8, 0.15);
  }

  // 第52版: 草原では、地面の近くの爆発に草が反応する（火・雷は焦がす、氷は凍らせる、風などはなぎ倒す）
  function grassReact(p, radius, e) {
    if (!W.fieldMark || p.y - W.heightAt(p.x, p.z) > radius + 1.5) return;
    const r = Math.min(9, 0.8 + radius * 1.1);
    if (e === 'fire' || e === 'plasma' || e === 'lightning') { W.fieldMark(p, r, 'burn', 1); W.fieldMark(p, r * 1.2, 'flat', 0.5); }
    else if (e === 'ice' || e === 'crystal') W.fieldMark(p, r * 1.15, 'frost', 1);
    else if (e === 'wind' || e === 'force' || e === 'sound' || e === 'vacuum' || e === 'magnet') W.fieldMark(p, r * 1.4, 'flat', 1);
    else W.fieldMark(p, r, 'flat', 0.6);
  }
  function explode(p, radius, dmg, spec, direct, o) {
    if (W.blastIcePillars && !(spec && spec.remote)) W.blastIcePillars(p, radius, dmg); // 第43版: 爆発は氷の柱も壊す
    o = o || {};
    const [c1, c2] = colorsOf(spec);
    const pp = p.clone(); if (pp.y < 0.2) pp.y = 0.2;
    FX.emit(pp, { count: Math.min(260, 30 + radius * 14), c1, c2, speed: radius * 3.2, life: 0.6, size: 0.55 + radius * 0.12, drag: 3, rainbow: spec.rainbow });
    FX.emit(pp, { count: Math.min(80, 10 + radius * 4), c1: '#ffffff', c2, speed: radius * 1.4, life: 0.3, size: 1.1 + radius * 0.25, drag: 4 });
    const e = spec.element;
    if (W.stage === 'field') { grassReact(p, radius, e); W.fieldLight({ x: p.x, z: p.z, r: Math.min(30, 6 + radius * 3), c: c1, k: 0.8, life: 0.6, mode: 'flash' }); lanternHit(p, radius, spec); } // 第56版: 着弾の光と、灯籠を灯す
    if (e === 'fire' || e === 'plasma') FX.emit(pp, { count: 24, c1: '#ff7a2a', c2: '#ffd24a', speed: 6, up: 4, gravity: 7, life: 1.3, size: 0.22 });
    if (e === 'ice' || e === 'crystal') FX.emit(pp, { count: 30, c1: '#dff8ff', c2: c1, speed: 7, up: 3, gravity: 14, drag: 0.5, life: 1, size: 0.25 });
    if (e === 'earth' || e === 'metal') FX.emit(pp, { count: 30, c1: '#8a6a4a', c2: '#d0b090', speed: 8, up: 5, gravity: 18, drag: 0.4, life: 1.2, size: 0.3 });
    if (e === 'steam' || e === 'acid') FX.emit(pp, { count: 20, c1, c2, speed: 1.5, up: 1.5, life: 1.8, size: 1.6, drag: 1, alpha: 0.35 });
    FX.ring(new V3(pp.x, 0.08, pp.z), c1, 0.3, radius * 1.15, 0.45);
    if (radius > 3) FX.ring(new V3(pp.x, 0.1, pp.z), c2, 0.3, radius * 0.8, 0.6);
    FX.flash(pp, c1, 3 + radius * 0.8, radius * 4 + 6, 0.35);
    const dist = pp.distanceTo(camera.position);
    st.shake = Math.max(st.shake, Math.min(0.9, (radius * 0.06) * Math.max(0.15, 1 - dist / 60)));
    if (!o.silent) AU.impact(e, radius, ap(pp));
    H.feel(e, Math.min(1.3, 0.12 + radius * 0.07) * near(pp), 0.25 + radius * 0.04, Math.min(1, 0.2 + radius * 0.08) * near(pp));
    for (const t of targets) {
      if (!t.alive) continue;
      const d = t.center.distanceTo(pp) - t.r;
      let dd = 0;
      if (t === direct) dd = dmg;
      else if (d < radius) dd = dmg * (1 - 0.5 * Math.max(0, d) / radius);
      if (dd > 0) hitTarget(t, dd, spec, { dir: t.center.clone().sub(pp) });
    }
    if (spec.pull > 0) pullAt(pp, radius * 2.5, spec.pull, spec);
    if (!o.noBarrier) W.barriersNear(pp, radius).forEach((wb) => { if (wb.game) damageBarrier(wb.game, dmg * 0.8, pp, spec); }); // 爆風は魔法の壁にも当たる
    if (spec.destroy) W.blast(pp, radius, dmg * 1.2);
    if (!o.noEfk) EF.impact(e, pp, radius);
  }

  function pullAt(p, radius, power, spec) {
    for (const t of targets) {
      if (!t.alive || noPush(t, spec)) continue;
      const v = p.clone().sub(t.center); const d = v.length();
      if (d > radius || d < 0.3) continue;
      v.normalize();
      t.dispV.addScaledVector(v, power * 5 * t.mass * Math.min(1, d / 3));
    }
    FX.emit(p, { count: 20, c1: '#c08bff', c2: '#ffffff', speed: -6, life: 0.4, size: 0.4, drag: 0, jitter: 3 });
  }

  // 稲妻の見た目
  function lightning(a, b, c1, c2, opts) {
    opts = opts || {};
    const group = new THREE.Group();
    const lines = [];
    for (let k = 0; k < 3; k++) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(14 * 3), 3));
      const m = new THREE.LineBasicMaterial({ color: k === 0 ? 0xffffff : k === 1 ? c1 : c2, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
      const l = new THREE.Line(g, m); l.frustumCulled = false; group.add(l); lines.push(l);
    }
    scene.add(group);
    const bolt = { group, lines, a: a.clone(), b: b.clone(), t: 0, life: opts.life || 0.38, jt: 0 };
    jitterBolt(bolt);
    bolts.push(bolt);
    FX.emitLine(a, b, { count: Math.min(90, 10 + a.distanceTo(b) * 2.5), c1, c2, speed: 0.8, life: 0.4, size: opts.size || 0.5, drag: 3 });
    beamVisual(a, b, c1, c2, 0.07, 0.22, true);
    FX.emit(b, { count: 16, c1: '#ffffff', c2: c1, speed: 7, life: 0.25, size: 0.35, drag: 5 });
    FX.flash(b, c1, 4, 14, 0.2);
  }
  function jitterBolt(bolt) {
    const d = bolt.b.clone().sub(bolt.a), len = d.length();
    const side = new V3().crossVectors(d, UP); if (side.lengthSq() < 1e-4) side.set(1, 0, 0); side.normalize();
    const up2 = new V3().crossVectors(side, d).normalize();
    bolt.lines.forEach((l, k) => {
      const arr = l.geometry.attributes.position.array;
      for (let i = 0; i < 14; i++) {
        const f = i / 13;
        const amp = i === 0 || i === 13 ? 0 : len * 0.06 * (k === 0 ? 0.6 : 1.1);
        const p = bolt.a.clone().addScaledVector(d, f).addScaledVector(side, rand(-amp, amp)).addScaledVector(up2, rand(-amp, amp));
        arr[i * 3] = p.x; arr[i * 3 + 1] = p.y; arr[i * 3 + 2] = p.z;
      }
      l.geometry.attributes.position.needsUpdate = true;
    });
  }

  // 光線の見た目
  const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
  function beamVisual(a, b, c1, c2, width, life, noParticles) {
    const len = a.distanceTo(b);
    const dir = b.clone().sub(a).normalize();
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);
    const outer = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: c1, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }));
    const inner = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
    [outer, inner].forEach((m, i) => { m.position.copy(mid); m.quaternion.copy(q); m.scale.set(width * (i ? 0.35 : 1), len, width * (i ? 0.35 : 1)); m.renderOrder = 7; scene.add(m); });
    beams.push({ meshes: [outer, inner], t: 0, life: life || 0.4, width });
    if (!noParticles) FX.emitLine(a, b, { count: Math.min(120, len * 2), c1, c2, speed: 1.2, life: 0.5, size: width * 1.6, drag: 2 });
  }

  // 地面から突き出す柱
  const coneGeo = new THREE.ConeGeometry(1, 1, 6);
  const spikeMats = {};
  function spikeMat(c) { if (!spikeMats[c]) spikeMats[c] = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.55, flatShading: true, roughness: 0.35, metalness: 0.2, transparent: true }); return spikeMats[c]; }
  function spawnSpike(p, spec, hitSet, scale) {
    const [c1, c2] = colorsOf(spec);
    const s = (scale || 1) * Math.max(0.6, Math.min(2.4, spec.size || 1));
    const gy0 = W.heightAt(p.x, p.z);
    const group = new THREE.Group(); group.position.set(p.x, gy0, p.z);
    const parts = [[0, 0, 0, 1], [0.5, 0.3, 0.6, 0.6], [-0.5, -0.4, -0.5, 0.55]];
    parts.forEach(([x, z, tilt, k]) => {
      const m = new THREE.Mesh(coneGeo, spikeMat(k === 1 ? c1 : c2));
      const h = 3.2 * s * k, r = 0.55 * s * k;
      m.scale.set(r, h, r); m.position.set(x * s, h / 2, z * s); m.rotation.z = tilt * 0.4; m.rotation.x = tilt * 0.3;
      group.add(m);
    });
    group.position.y = -3.4 * s;
    scene.add(group);
    spikes.push({ group, t: 0, life: 0.95, h: 3.4 * s, y0: gy0 });
    FX.emit(new V3(p.x, 0.2, p.z), { count: 22, c1: '#8a7a6a', c2: c1, speed: 5, up: 4, gravity: 16, life: 0.8, size: 0.3 });
    FX.ring(new V3(p.x, 0.06, p.z), c1, 0.3, spec.radius * 1.2, 0.35);
    AU.impact(spec.element, 0.6, ap(p));
    EF.impact(spec.element, new V3(p.x, gy0 + 0.3, p.z), 1.6);
    H.feel(spec.element, 0.25 * near(p), 0.22, 0.3 * near(p));
    const R = spec.radius * (scale || 1);
    if (spec.destroy) W.blast(new V3(p.x, W.heightAt(p.x, p.z) + 0.5, p.z), R * 1.1, spec.dmg, { craterR: 1.1 * (scale || 1) });
    for (const t of targets) {
      if (!t.alive || hitSet.has(t) || (t.isPlayer && meissnerOf(targetOwner(t)))) continue;
      const dx = t.center.x - p.x, dz = t.center.z - p.z;
      if (Math.hypot(dx, dz) < R + t.r * 0.5 && t.center.y < 3.6 * s + t.r) {
        hitSet.add(t);
        hitTarget(t, spec.dmg, spec, { dir: new V3(dx, 0, dz) });
        if (!noPush(t, spec)) t.dispV.y += 3 * t.mass;
        extras(t, spec, spec.dmg, t.center.clone(), null);
      }
    }
  }

  // ======================================================================
  //  弾
  // ======================================================================
  function spawnProj(spec, origin, dir, o) {
    o = o || {};
    const [c1] = colorsOf(spec);
    const size = o.size || spec.size;
    const glow = FX.glowSprite(spec.rainbow ? '#ffffff' : c1, size * 5);
    const core = FX.glowSprite('#ffffff', size * 1.8);
    glow.position.copy(origin); core.position.copy(origin);
    scene.add(glow); scene.add(core);
    let rock = null;
    if (o.kind === 'meteor') {
      // 流星: 燃えながら落ちる岩（属性の色に光る）
      rock = new THREE.Mesh(new THREE.IcosahedronGeometry(size * 0.85, 0), new THREE.MeshStandardMaterial({ color: new THREE.Color(c1).multiplyScalar(0.35), emissive: c1, emissiveIntensity: 0.8, flatShading: true, roughness: 0.6 }));
      rock.position.copy(origin); scene.add(rock);
    }
    const p = {
      rock, spin: new V3(rand(-4, 4), rand(-4, 4), rand(-4, 4)),
      pos: origin.clone(), vel: o.vel ? o.vel.clone() : dir.clone().normalize().multiplyScalar((spec.speed || 40) * (o.speedMul || 1)),
      spec, life: o.life || spec.life || 2, size, gravity: o.gravity || 0, homing: o.homing == null ? spec.homing : o.homing,
      pierce: o.pierce == null ? spec.pierce : o.pierce, bounce: o.bounce == null ? spec.bounce : o.bounce,
      hit: new Set((o.hit || []).concat(spec.casterT ? [spec.casterT] : [])), dmg: o.dmg || spec.dmg, explodeR: o.radius == null ? spec.radius : o.radius,
      kind: o.kind || 'bolt', isShard: !!o.isShard, glow, core, age: 0,
      wallPierce: o.isShard ? 0 : (spec.penetrate || 0), passed: new Set(), pierced: 0,
    };
    projs.push(p);
    return p;
  }

  // 相手の完全反磁性に入った弾: 撃った人のほうへはね返す（撃った人の画面では、撃った人に当たる）
  function reflectProj(p) {
    if (CO.on) return false; // パーティーの完全反磁性は、味方の弾をはね返さない
    const own = okey(ownerKey(p.spec));
    for (const m of meissners) {
      if (!m.alive || m.owner === own) continue;
      const mp = meissnerPos(m); if (!mp || p.pos.distanceTo(mp) > m.R) continue;
      const shooter = p.spec.casterT;
      const back = shooter && shooter.alive ? shooter.center.clone().sub(p.pos) : p.vel.clone().negate();
      if (back.lengthSq() < 1e-4) back.set(0, 1, 0);
      p.vel.copy(back.normalize().multiplyScalar(Math.max(30, p.vel.length())));
      p.reflected = true; p.homing = 0; p.gravity = 0;
      p.spec = Object.assign({}, p.spec, { reflected: true, reflectBy: m.owner === 'me' ? (M.myId || null) : m.owner, casterT: m.who || null });
      p.hit = new Set(m.who ? [m.who] : []);
      FX.flash(p.pos, '#9fe4ff', 3, 10, 0.2);
      FX.ring(p.pos.clone(), '#bff0ff', 0.2, 1.6, 0.25, { vertical: true, lookAt: camera.position.clone() });
      FX.emit(p.pos, { count: 16, c1: '#dff8ff', c2: '#7fd8ff', speed: 5, life: 0.3, size: 0.25, drag: 4 });
      AU.blocked(ap(p.pos));
      return true;
    }
    return false;
  }
  function removeProj(i) {
    const p = projs[i];
    scene.remove(p.glow); scene.remove(p.core);
    if (p.rock) { scene.remove(p.rock); p.rock.geometry.dispose(); p.rock.material.dispose(); }
    projs.splice(i, 1);
  }

  const EXPLOSIVE = { lob: 1, orb: 1, rain: 1, meteor: 1 };
  function projHit(p, t) {
    p.hit.add(t);
    const dir = p.vel.clone().normalize();
    if (EXPLOSIVE[p.kind]) explode(p.pos, p.explodeR, p.dmg, p.spec, t);
    else {
      hitTarget(t, p.dmg, p.spec, { dir });
      smallBurst(p.pos, p.spec, p.isShard ? 0.6 : 1);
      if (p.explodeR > 0.5) for (const o of targets) if (o !== t && o.alive && o.center.distanceTo(p.pos) < p.explodeR + o.r) hitTarget(o, p.dmg * 0.4, p.spec, { dir, noStatus: true });
    }
    extras(t, p.spec, p.dmg, p.pos.clone(), p);
    if (p.pierce > 0) { p.pierce--; return false; }
    if (p.bounce > 0) {
      const next = nearestTarget(p.pos, 26, p.hit, null, p.spec);
      if (next) {
        p.bounce--;
        const sp = Math.max(25, p.vel.length());
        p.vel.copy(next.center).sub(p.pos).normalize().multiplyScalar(sp);
        p.gravity = 0; p.life = Math.max(p.life, 1.5);
        AU.zap();
        return false;
      }
    }
    return true;
  }

  // 壁をつらぬいたとき
  function pierceFx(pos, spec, n, prop) {
    W.scratch(prop, pos);
    const [c1, c2] = colorsOf(spec);
    FX.emit(pos, { count: 26, c1, c2, speed: 7, life: 0.35, size: 0.35, drag: 4, rainbow: spec.rainbow });
    FX.ring(pos.clone(), c1, 0.3, 2.4, 0.3, { vertical: true, lookAt: pos.clone().add(new V3(0, 0, 1)) });
    popup(pos.clone().add(new V3(0, 0.6, 0)), `貫通 ${n}`, 'pierce');
    AU.pierce(spec.element, ap(pos));
    H.feel(spec.element, 0.2 * near(pos), 0.15, 0.35);
    if (spec.rec) spec.rec.setPierce(n);
  }

  // 当たったときの追加効果（連鎖・分裂・引力）
  function extras(t, spec, dmg, pos, p) {
    if (spec.chainHit > 0 && spec.form !== 'chain' && !(p && p.isShard)) chainRun(t.center.clone(), null, Math.round(spec.chainHit), 18, dmg * 0.6, spec, new Set([t]), t);
    if (spec.split > 0 && !(p && p.isShard)) {
      for (let k = 0; k < spec.split; k++) {
        const a = (k / spec.split) * Math.PI * 2 + rand(-0.3, 0.3);
        const d = new V3(Math.cos(a), rand(0.1, 0.5), Math.sin(a));
        spawnProj(spec, pos, d, { speedMul: 0.6, life: 0.6, size: Math.max(0.15, spec.size * 0.6), dmg: dmg * 0.4, isShard: true, homing: 0, pierce: 0, bounce: 0, radius: 0.8, kind: 'shard', hit: [t] });
      }
    }
    if (spec.pull > 0 && !(p && EXPLOSIVE[p.kind])) pullAt(pos, 9, spec.pull, spec);
  }

  function updateProjs(dt0) {
    for (let i = projs.length - 1; i >= 0; i--) {
      const p = projs[i];
      const dt = dilations.length ? dt0 * timeK(p.pos, okey(ownerKey(p.spec))) : dt0;
      if (meissners.length && !p.reflected && p.kind !== 'meteor') reflectProj(p);
      p.age += dt; p.life -= dt;
      if (p.homing > 0) {
        const sp = p.vel.length();
        const fwd = p.vel.clone().normalize();
        const tg = nearestTarget(p.pos, 50, p.hit, (t) => t.center.clone().sub(p.pos).normalize().dot(fwd) > 0.2, p.spec);
        if (tg) {
          const want = tg.center.clone().sub(p.pos).normalize();
          fwd.lerp(want, Math.min(1, p.homing * dt * 2)).normalize();
          p.vel.copy(fwd).multiplyScalar(sp);
        }
      }
      p.vel.y -= p.gravity * dt;
      const prevPos = p.pos.clone();
      p.pos.addScaledVector(p.vel, dt);
      p.glow.position.copy(p.pos); p.core.position.copy(p.pos);
      if (p.kind === 'orb') { const s = p.size * (5 + Math.sin(p.age * 12) * 0.6); p.glow.scale.setScalar(s); }
      if (p.rock) {
        p.rock.position.copy(p.pos); p.rock.rotation.x += p.spin.x * dt; p.rock.rotation.y += p.spin.y * dt; p.rock.rotation.z += p.spin.z * dt;
        FX.emit(p.pos, { count: 2, c1: '#ffb060', c2: colorsOf(p.spec)[0], speed: 1.2, life: 0.6, size: p.size * 1.6, drag: 1.5, alpha: 0.6 });
        if (Math.random() < 0.5) FX.emit(p.pos, { count: 1, c1: '#3a3440', c2: '#6a6070', speed: 0.6, up: 0.5, life: 1.1, size: p.size * 2, drag: 1, alpha: 0.35 });
      }
      if (p.spec.rainbow) p.glow.material = FX.glowMaterial('#' + new THREE.Color().setHSL((p.age * 1.5) % 1, 1, 0.6).getHexString());
      trailOf(p.spec, p.pos, p.size * (p.kind === 'orb' ? 2.4 : 2.2), p.kind === 'orb' ? 4 : 2);

      let remove = false;
      // 相手の魔法の壁・ドーム（動いた分の線分で調べ、すり抜けないようにする）
      const bh = W.barrierOnSegment(prevPos, p.pos, p.size * 0.5, ownerKey(p.spec));
      if (bh) {
        const dv = p.pos.clone().sub(prevPos); if (dv.lengthSq() > 1e-8) dv.normalize();
        p.pos.copy(prevPos).addScaledVector(dv, Math.max(0, bh.t - 0.05));
        if (EXPLOSIVE[p.kind]) explode(p.pos, p.explodeR, p.dmg, p.spec, null, { noBarrier: true });
        else smallBurst(p.pos, p.spec, p.isShard ? 0.5 : 0.8);
        if (bh.barrier.game) damageBarrier(bh.barrier.game, p.dmg, p.pos.clone(), p.spec);
        AU.blocked(ap(p.pos));
        remove = true;
      }
      if (!remove) for (const t of targets) {
        if (!t.alive || p.hit.has(t) || friendly(t, p.spec)) continue;
        if (p.pos.distanceTo(t.center) < t.r + p.size) { if (projHit(p, t)) { remove = true; break; } }
      }
      if (!remove) {
        const hitProp = W.collide(p.pos, p.size, p.passed);
        if (hitProp && p.wallPierce > 0 && !hitProp.solid) {
          // 壁をつらぬく
          p.wallPierce--; p.passed.add(hitProp); p.pierced++;
          if (W.isLaneSlab(hitProp) && hitProp.index === W.LANE.slabs.length) W.setPierceBoard(p.pierced, p.spec.name.kanji);
          pierceFx(p.pos, p.spec, p.pierced, hitProp);
          if (p.spec.destroy) W.damageProp(hitProp, p.dmg * 0.6, p.pos.clone());
        } else if (hitProp) {
          if (hitProp.icePillar && !p.spec.remote && !EXPLOSIVE[p.kind]) W.hitIcePillar(hitProp.icePillar, p.dmg); // 第43版: 氷の柱は魔法で壊せる
          if (EXPLOSIVE[p.kind]) explode(p.pos, p.explodeR, p.dmg, p.spec, null);
          else { smallBurst(p.pos, p.spec, p.isShard ? 0.5 : 0.8); AU.blocked(ap(p.pos)); }
          if (p.pierced > 0) popup(p.pos.clone().add(new V3(0, 1, 0)), `${p.pierced}枚で停止`, 'pierce-end');
          if (W.isLaneSlab(hitProp)) W.setPierceBoard(p.pierced, p.spec.name.kanji);
          remove = true;
        }
      }
      const gyP = W.heightAt(p.pos.x, p.pos.z);
      if (!remove && p.pos.y <= gyP + 0.05) {
        p.pos.y = gyP + 0.05;
        if (EXPLOSIVE[p.kind]) explode(p.pos, p.explodeR, p.dmg, p.spec, null);
        else { smallBurst(p.pos, p.spec, p.isShard ? 0.5 : 0.8); if (W.stage === 'field') { grassReact(p.pos, p.isShard ? 0.6 : 1.2, p.spec.element); lanternHit(p.pos, p.isShard ? 0.6 : 1.2, p.spec); } } // 第52版: 魔弾が落ちたところの草も反応する
        remove = true;
      }
      if (!remove && p.life <= 0) {
        if (EXPLOSIVE[p.kind]) explode(p.pos, p.explodeR, p.dmg, p.spec, null);
        else FX.emit(p.pos, { count: 6, c1: colorsOf(p.spec)[0], c2: colorsOf(p.spec)[1], speed: 1.5, life: 0.3, size: p.size * 2 });
        remove = true;
      }
      if (!remove && p.pos.lengthSq() > 200 * 200) remove = true;
      if (remove) removeProj(i);
    }
  }

  // ======================================================================
  //  連鎖（稲妻のはね移り）
  // ======================================================================
  function chainRun(fromPos, first, jumps, jumpRange, dmg, spec, hitSet, origin, colorFn) {
    hitSet = hitSet || new Set();
    if (spec.casterT) hitSet.add(spec.casterT);
    const [c1, c2] = colorsOf(spec);
    const step = (k, from, t) => {
      if (!t || !t.alive) return;
      const cc = colorFn ? colorFn(k) : [c1, c2];
      lightning(from, t.center, cc[0], cc[1]);
      AU.zap();
      hitSet.add(t);
      hitTarget(t, dmg * (k === 0 ? 1 : 0.88), spec, { dir: t.center.clone().sub(from) });
      EF.impact(spec.element, t.center, 1.4);
      if (spec.split > 0 && spec.form === 'chain') extras(t, Object.assign({}, spec, { chainHit: 0, pull: 0 }), dmg, t.center.clone(), null);
      if (spec.pull > 0) pullAt(t.center.clone(), 7, spec.pull, spec);
      if (k < jumps) {
        const next = nearestTarget(t.center, jumpRange, hitSet, null, spec);
        if (next) after(0.08, () => step(k + 1, t.center.clone(), next));
      }
    };
    if (first) step(0, fromPos, first);
    else if (origin) {
      const next = nearestTarget(origin.center, jumpRange, hitSet, null, spec);
      if (next) after(0.06, () => step(1, origin.center.clone(), next));
    }
  }

  // ======================================================================
  //  形ごとの発動
  // ======================================================================
  // 自分の目の前の位置（数字を出す場所など）
  function ahead(d, dy) { const f = new V3(); camera.getWorldDirection(f); return camera.position.clone().addScaledVector(f, d).add(new V3(0, dy || 0, 0)); }
  // 転移の行き先: 狙った場所（遠すぎるときは最大距離）。壁・柱・岩の手前で止まり、動ける範囲の外には出ない
  function warpDest(from, aim, range) {
    let tx, tz;
    if (aim.target || aim.ground || aim.dist < range0(aim)) { tx = aim.point.x; tz = aim.point.z; }
    else { tx = from.x + aim.dir.x * range; tz = from.z + aim.dir.z * range; }
    const v = new V3(tx - from.x, 0, tz - from.z);
    let L = v.length();
    if (L < 0.5) { v.set(aim.dir.x, 0, aim.dir.z); if (v.lengthSq() < 1e-4) v.set(0, 0, -1); L = 3; }
    v.normalize();
    L = Math.min(L, range);
    const hit = W.raycast(new V3(from.x, from.y + 1, from.z), v, L);
    if (hit != null) L = Math.max(0, hit - 1);
    if (aim.target && !aim.target.isSelf) L = Math.max(0, Math.min(L, Math.hypot(aim.target.pos.x - from.x, aim.target.pos.z - from.z) - 1.6)); // 相手の目の前に降りる
    const d = new V3(from.x + v.x * L, 0, from.z + v.z * L);
    const b = W.bound(), r = Math.hypot(d.x, d.z);
    if (r > b) { d.x *= b / r; d.z *= b / r; }
    W.pushOut(d, 0.45);
    d.y = W.heightAt(d.x, d.z);
    return d;
  }
  // 障壁がこわれた: まわりに属性の衝撃を放つ
  function breakShield() {
    const spec = SUP.shieldSpec;
    SUP.shield = 0; SUP.shieldT = 0; SUP.shieldSpec = null; SUP.shieldShape = null;
    if (!spec) return;
    const p = new V3(player.pos.x, player.pos.y + 1, player.pos.z);
    SUP.breaks++;
    shatterFx(p, colorsOf(spec)[0], 1.3);
    explode(p, spec.radius, spec.dmg * 0.35, Object.assign({}, spec, { casterT: selfT }));
    popup(ahead(2.4, 0.25), '障壁がこわれた', 'ward');
    if (netOn()) emitFx({ k: 'wardBreak', p: arr(p), e: spec.element, r: spec.radius });
  }
  // 受けるダメージ: 守護で半分、障壁で吸い取る。戻り値は HP から引く分
  function absorb(d) {
    if (SUP.guardT > 0) d *= 0.5;
    if (MOTH.shield > 0 && MOTH.until > st.time && d > 0) { MOTH.shield--; d *= 0.5; MOTH.blocked++; popup(ahead(2.2, 0.3), '灯蛾の盾', 'ward'); } // 第57版: 灯蛾乱舞の盾の蛾（8 回まで約半分）
    // 大盾は、撃った人が自分の前にいるときだけ吸い取る
    if (SUP.shield > 0 && d > 0 && (SUP.shieldShape !== 'front' || fromFront())) {
      const a = Math.min(SUP.shield, d);
      SUP.shield -= a; d -= a; SUP.hitT = 0.3;
      if (M.on && lastHitFrom) emitFx({ k: 'wardHit', from: lastHitFrom }); // ほかの人の画面でも、当たった所から波紋が広がる
      if (SUP.shield <= 0.5) breakShield();
    }
    return d;
  }
  function updateSupport(dt) {
    if (SUP.shieldT > 0) { SUP.shieldT -= dt; if (SUP.shieldT <= 0) { SUP.shield = 0; SUP.shieldT = 0; SUP.shieldSpec = null; SUP.shieldShape = null; } }
    if (SUP.guardT > 0) SUP.guardT = Math.max(0, SUP.guardT - dt);
    if (SUP.regenT > 0) { const k = Math.min(dt, SUP.regenT); SUP.regenT -= dt; if (M.on && M.alive) M.hp = Math.min(M.maxHp, M.hp + SUP.regen * k); else if (D.on && D.alive) D.hp = Math.min(D.maxHp, D.hp + SUP.regen * k); }
    SUP.hitT = Math.max(0, SUP.hitT - dt);
    if (SUP.hasteT > 0) SUP.hasteT = Math.max(0, SUP.hasteT - dt);
    if (SUP.flyT > 0) {
      SUP.flyT = Math.max(0, SUP.flyT - dt);
      const spec = SUP.flySpec;
      if (spec) {
        // 足もとから属性の光の粒が尾を引く
        const [c1, c2] = colorsOf(spec);
        if (!player.onGround) FX.emit(new V3(player.pos.x + rand(-0.4, 0.4), player.pos.y + rand(-0.1, 0.3), player.pos.z + rand(-0.4, 0.4)), { count: 1, c1, c2, speed: 0.6, up: -1.5, life: 0.7, size: 0.35, drag: 1, rainbow: spec.rainbow });
      }
      if (SUP.flyT === 0) { SUP.flySpec = null; SUP.glide = !player.onGround; if (SUP.glide) popup(ahead(2.4, 0.3), '飛翔が切れた（ゆっくり降りる）', 'ward'); }
    }
    if (SUP.auraT > 0) {
      SUP.auraT = Math.max(0, SUP.auraT - dt);
      const spec = SUP.auraSpec;
      if (spec && (!M.on || M.alive)) {
        const [c1, c2] = colorsOf(spec);
        const c = new V3(player.pos.x, player.pos.y + 1, player.pos.z);
        // 体のまわりに属性の粒（見下ろすと見える）
        for (let k = 0; k < 2; k++) {
          const a = rand(0, Math.PI * 2), r = rand(0.6, 1.1);
          FX.emit(new V3(c.x + Math.cos(a) * r, player.pos.y + rand(0.05, 1.2), c.z + Math.sin(a) * r), { count: 1, c1, c2, speed: 0.5, up: 1.6, life: 0.45, size: 0.22, drag: 1, rainbow: spec.rainbow });
        }
        // 雷などの属性は、体のまわりに小さな稲妻が走る
        SUP.auraZap -= dt;
        if (ZAPPY[spec.element] && SUP.auraZap <= 0) {
          SUP.auraZap = rand(0.16, 0.3);
          const a = rand(0, Math.PI * 2), b = a + rand(0.8, 1.8);
          lightning(new V3(c.x + Math.cos(a) * 1.1, player.pos.y + rand(0.1, 0.8), c.z + Math.sin(a) * 1.1), new V3(c.x + Math.cos(b) * 1.1, player.pos.y + rand(0.1, 0.9), c.z + Math.sin(b) * 1.1), c1, c2, { life: 0.14, size: 0.18 });
        }
        // まわりの的に、少しずつダメージ
        SUP.auraTick -= dt;
        if (SUP.auraTick <= 0) {
          SUP.auraTick = spec.tick || 0.5;
          for (const t of targets) {
            if (!t.alive || t.isSelf || t === spec.casterT) continue;
            if (t.center.distanceTo(c) < (spec.radius || 3) + t.r) {
              const dealt = hitTarget(t, spec.dmg, spec, { dir: t.center.clone().sub(c), noCrit: true });
              if (dealt > 0) SUP.auraHits++;
              if (ZAPPY[spec.element]) lightning(c.clone(), t.center.clone(), c1, c2, { life: 0.18, size: 0.25 });
              else FX.emit(t.center, { count: 10, c1, c2, speed: 4, life: 0.3, size: 0.3, drag: 4, rainbow: spec.rainbow });
            }
          }
        }
      }
      if (SUP.auraT === 0) SUP.auraSpec = null;
    }
  }
  // 足の速さの倍率（纏い・迅速・飛翔）
  function moveBoost() {
    let k = 1;
    if (SUP.auraT > 0 && SUP.auraSpec) k *= SUP.auraSpec.moveMul || 1.3;
    if (SUP.hasteT > 0) k *= HASTE_MUL;
    if (SUP.flyT > 0) k *= FLY_SPEED;
    return k;
  }
  G.moveBoost = moveBoost;
  // 障壁の残りが少ない（ひびが入る）: 残り 35% 未満か、残り時間 1.2 秒未満
  const wardLow = () => SUP.shield > 0 && (SUP.shield / Math.max(1, SUP.shieldMax) < 0.35 || SUP.shieldT < 1.2);
  G.wardLow = wardLow;

  // ======================================================================
  //  障壁の形（第22版）: 壁・城壁・ドームは、その場に残る「魔法の壁」（W.addBarrier で当たり判定に入る）。
  //  大盾（体の前）と球（体のまわり）は、今までどおり SUP.shield で受けるダメージを吸い取る
  // ======================================================================
  const barrierList = [];   // 立っている魔法の壁・ドーム
  const barrierSeq = {};    // 同じ魔法から立てた壁の数（相手の画面と同じ番号をつけるため）
  let castSerial = 0;       // 自分が放った魔法の通し番号（相手の画面で、同じ壁を指すため）
  let castN = 0;            // いま発動している魔法の通し番号（相手の魔法を再現しているときは、相手の番号）
  const ownerKey = (spec) => (spec && spec.remote) || 'me'; // 魔法を放った人（自分は 'me'、相手はその ID）
  const SOLID_EL = { earth: 1, metal: 1, ice: 1, crystal: 1 }; // 見た目が「物」の壁になる属性（それ以外は光の網目の壁）
  let hexTexC = null;
  function hexTexture() {
    if (hexTexC) return hexTexC;
    // とがった頂点が上下の六角形を並べた模様（横 2 つ・縦 4 段で、端がつながる）
    hexTexC = FX.canvasTex(128, 222, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      g.strokeStyle = '#ffffff'; g.lineWidth = 4;
      const R = 37;
      for (let j = -1; j <= 4; j++) for (let i = -1; i <= 2; i++) {
        const cx = i * 64 + (j % 2 ? 32 : 0), cy = j * 55.5;
        g.beginPath();
        for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + (k * Math.PI) / 3; const x = cx + R * Math.cos(a) * 0.86, y = cy + R * Math.sin(a) * 0.86; if (k) g.lineTo(x, y); else g.moveTo(x, y); }
        g.closePath(); g.stroke();
      }
    });
    hexTexC.wrapS = hexTexC.wrapT = THREE.RepeatWrapping;
    return hexTexC;
  }
  // 壁の見た目: 岩・鋼・氷・晶は「物」の壁、ほかの属性は六角形の網目が光る壁
  function makeWallMesh(w, h, t, spec) {
    const [c1, c2] = colorsOf(spec), e = spec.element, base = new THREE.Color(c1);
    const g = new THREE.Group(); const mats = [];
    if (SOLID_EL[e]) {
      const geo = new THREE.BoxGeometry(w, h, t, Math.max(2, Math.round(w * 1.6)), Math.max(2, Math.round(h * 1.6)), 1);
      if (e === 'earth') { const pa = geo.attributes.position; for (let i = 0; i < pa.count; i++) { const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i); pa.setXYZ(i, x + rand(-0.05, 0.05), y + rand(-0.05, 0.05), z * (0.75 + Math.random() * 0.5)); } geo.computeVertexNormals(); }
      const mat = e === 'earth' ? new THREE.MeshStandardMaterial({ color: new THREE.Color('#6e5238').lerp(base, 0.25), roughness: 0.95, flatShading: true, emissive: base, emissiveIntensity: 0.06 })
        : e === 'metal' ? new THREE.MeshStandardMaterial({ color: 0xa8b2c2, metalness: 0.85, roughness: 0.32, emissive: base, emissiveIntensity: 0.06 })
        : e === 'ice' ? new THREE.MeshStandardMaterial({ color: 0x8fd8ff, roughness: 0.05, metalness: 0.3, emissive: 0x2a8cff, emissiveIntensity: 0.45 })
        : new THREE.MeshStandardMaterial({ color: base, roughness: 0.2, metalness: 0.2, emissive: base, emissiveIntensity: 0.45, flatShading: true });
      mat.transparent = true; mat.opacity = e === 'ice' ? 0.72 : e === 'crystal' ? 0.85 : 1;
      mats.push(mat); g.add(new THREE.Mesh(geo, mat));
      // 氷と晶は、ふちが白く光る（透きとおった板に見えるように）
      if (e === 'ice' || e === 'crystal') {
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, t)), new THREE.LineBasicMaterial({ color: e === 'ice' ? 0xe8fbff : c2, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
        g.add(edge); mats.push(edge.material);
        const frost = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.96, h * 0.96), new THREE.MeshBasicMaterial({ map: hexTexture(), color: e === 'ice' ? 0xbff0ff : c1, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
        frost.position.z = t * 0.52; g.add(frost); mats.push(frost.material);
      }
    } else {
      const tex = hexTexture().clone(); tex.needsUpdate = true; tex.repeat.set(w / 1.4, h / 1.25);
      const net = new THREE.MeshBasicMaterial({ map: tex, color: c1, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const fill = new THREE.MeshBasicMaterial({ color: c1, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      g.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, t), fill));
      [-1, 1].forEach((sd) => { const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), net); p.position.z = sd * t * 0.51; g.add(p); });
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, t)), new THREE.LineBasicMaterial({ color: c2, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
      g.add(edge);
      mats.push(net, fill, edge.material);
    }
    mats.forEach((m) => { m.userData.op0 = m.opacity; m.userData.ei0 = m.emissiveIntensity || 0; });
    g.userData.mats = mats;
    return g;
  }
  // o: { shape: 'wall' | 'dome', x, z, yaw, w, h, t, R, spec, hp, dur, owner, id }
  function spawnBarrier(o) {
    const gy = W.heightAt(o.x, o.z);
    const [c1, c2] = colorsOf(o.spec);
    let mesh, half = null;
    if (o.shape === 'wall') {
      mesh = makeWallMesh(o.w, o.h, o.t, o.spec);
      mesh.rotation.y = o.yaw; mesh.scale.y = 0.05; mesh.position.set(o.x, gy + o.h * 0.025, o.z);
      half = [o.w / 2, o.h / 2, o.t / 2];
      const solid = SOLID_EL[o.spec.element];
      FX.emit(new V3(o.x, gy + 0.2, o.z), { count: 34, c1: solid ? '#8a7a68' : c1, c2: solid ? c1 : c2, speed: 4, up: 4, gravity: 10, life: 0.8, size: 0.35, jitter: o.w * 0.4 });
    } else {
      mesh = makeWardMesh(o.R, c1);
      mesh.material.uniforms.uAlpha.value = 0;
      mesh.position.set(o.x, gy, o.z); mesh.scale.setScalar(0.3);
      FX.ring(new V3(o.x, gy + 0.08, o.z), c1, 0.5, o.R, 0.5);
    }
    const wb = W.addBarrier({ shape: o.shape, mesh, half, R: o.R, owner: o.owner });
    const b = { wb, shape: o.shape, spec: o.spec, hp: o.hp, maxHp: o.hp, t: 0, dur: o.dur, id: o.id, owner: o.owner, hitT: 0, gy, h: o.h || 0 };
    wb.game = b;
    barrierList.push(b);
    if (AU.barrier) AU.barrier(o.spec.element, o.shape, ap(mesh.position));
    return b;
  }
  function removeBarrier(b) {
    W.removeBarrier(b.wb); disposeTree(b.wb.mesh);
    const i = barrierList.indexOf(b); if (i >= 0) barrierList.splice(i, 1);
  }
  // 魔法の壁にダメージ（立てた人の魔法は当たらない）。こわれると、属性の衝撃を放つ
  function damageBarrier(b, d, from, spec) {
    if (!b || b.dead || ownerKey(spec) === b.owner) return 0;
    d = Math.max(1, Math.round(d * ((spec && spec.mult) || 1)));
    b.hp -= d; b.hitT = 1;
    if (b.shape === 'dome' && from) { const U = b.wb.mesh.material.uniforms; U.uHitDir.value.copy(from).sub(b.wb.mesh.position).normalize(); }
    if (from) popup(from.clone().add(new V3(0, 0.5, 0)), String(d), 'ward');
    if (b.hp <= 0) breakBarrier(b, true);
    return d;
  }
  function breakBarrier(b, shock) {
    if (b.dead) return; b.dead = true;
    const c = b.wb.mesh.position.clone(); if (b.shape === 'dome') c.y += b.wb.R * 0.45;
    const [c1] = colorsOf(b.spec);
    shatterFx(c, c1, b.shape === 'dome' ? b.wb.R * 0.6 : 1.4);
    if (b.shape === 'wall' && SOLID_EL[b.spec.element]) FX.emit(c, { count: 40, c1: '#7a7468', c2: c1, speed: 6, up: 4, gravity: 14, life: 1.1, size: 0.35, jitter: b.wb.half[0] * 0.8 });
    if (shock) explode(c, Math.min(6, b.spec.radius || 4), (b.spec.dmg || 0) * 0.3, Object.assign({}, b.spec, b.owner === 'me' ? { casterT: selfT } : { remote: b.owner }), null, { noBarrier: true });
    if (b.owner === 'me' && netOn()) emitFx({ k: 'barBreak', id: String(b.id).split(':').slice(1).join(':') });
    removeBarrier(b);
  }
  function updateBarriers(dt) {
    for (let i = barrierList.length - 1; i >= 0; i--) {
      const b = barrierList[i], m = b.wb.mesh;
      b.t += dt; b.hitT = Math.max(0, b.hitT - dt * 2.5);
      const rise = Math.min(1, b.t / 0.28), ease = 1 - Math.pow(1 - rise, 3);
      const fade = b.t > b.dur - 0.5 ? Math.max(0, (b.dur - b.t) / 0.5) : 1;
      const low = b.hp / b.maxHp < 0.35 || b.dur - b.t < 1.2;
      if (b.shape === 'wall') {
        m.scale.y = Math.max(0.05, ease); m.position.y = b.gy + b.h * m.scale.y / 2;
        const flick = low ? 0.55 + 0.45 * Math.abs(Math.sin(st.time * 18 + i)) : 1;
        m.userData.mats.forEach((mat) => { mat.opacity = mat.userData.op0 * fade * flick; if (mat.emissive) mat.emissiveIntensity = mat.userData.ei0 + b.hitT * 0.9; });
      } else {
        const U = m.material.uniforms;
        U.uTime.value = st.time; U.uAlpha.value = Math.min(1, rise * 1.3) * fade * 0.9; U.uHit.value = b.hitT; U.uLow.value = low ? 1 : 0;
        m.scale.setScalar(0.3 + 0.7 * ease);
      }
      if (b.t >= b.dur) {
        FX.emit(m.position.clone().add(new V3(0, b.shape === 'dome' ? b.wb.R * 0.4 : 0, 0)), { count: 24, c1: colorsOf(b.spec)[0], c2: '#ffffff', speed: 2, up: 1.5, life: 0.6, size: 0.3, drag: 2 });
        removeBarrier(b);
      }
    }
  }
  function clearBarriers() { barrierList.slice().forEach((b) => removeBarrier(b)); W.clearBarriers(); for (const k in barrierSeq) delete barrierSeq[k]; }
  // 大盾: 撃った人が自分の前（左右 75° 以内）にいるときだけ吸い取る
  function fromFront() {
    const src = lastHitPos ? { pos: lastHitPos } : lastHitFrom ? avatars.get(lastHitFrom) : null;
    if (!src) return false;
    const v = new V3(src.pos.x - player.pos.x, 0, src.pos.z - player.pos.z); if (v.lengthSq() < 1e-4) return true;
    v.normalize();
    return v.x * -Math.sin(player.yaw) + v.z * -Math.cos(player.yaw) > 0.26;
  }

  // ======================================================================
  //  召喚獣（第22版）: 的と同じ一覧（targets）に入れ、弾・爆発・光線の当たり判定をそのまま使う。
  //  自分の召喚獣は自分の画面で動かし、位置と HP を相手に送る。相手の召喚獣は、届いた位置に置くだけ（puppet）。
  //  召喚獣の攻撃のダメージも「撃った人（召喚した人）の画面」で決まる。相手の召喚獣に当てたダメージは、その持ち主に送る
  // ======================================================================
  const SUMMON_MAX = 3;
  const SUMMON_TYPES = ['golem', 'spirit', 'beast', 'wisp', 'titan'];
  let summonSerial = 0;
  const friendly = (t, spec) => !!(t && t.isSummon && (CO.on || t.ownerKey === ownerKey(spec))); // 自分の召喚獣（自分の魔法は当たらない）
  function makeSummonModel(type, c1, c2, mats) {
    const g = new THREE.Group(), parts = {};
    const std = (o) => { const m = new THREE.MeshStandardMaterial(o); m.userData.baseEmissive = new THREE.Color(o.emissive || 0); m.userData.baseInt = o.emissiveIntensity == null ? 1 : o.emissiveIntensity; mats.push(m); return m; };
    const C1 = new THREE.Color(c1), C2 = new THREE.Color(c2);
    const box = (w, h, d, mat, x, y, z, parent) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x || 0, y || 0, z || 0); (parent || g).add(m); return m; };
    const pivot = (x, y, z, parent) => { const p = new THREE.Group(); p.position.set(x, y, z); (parent || g).add(p); return p; };
    if (type === 'golem') {
      // 岩の巨人: 太い腕と脚、胸に属性の色の核、光る目
      const stone = std({ color: new THREE.Color('#403d48').lerp(C1, 0.22), roughness: 0.9, flatShading: true, emissive: C1, emissiveIntensity: 0.1 });
      const glow = std({ color: C2, emissive: C1, emissiveIntensity: 1.3, flatShading: true });
      box(1.7, 1.45, 1.1, stone, 0, 1.75, 0);
      box(1.2, 0.5, 0.9, stone, 0, 1.0, 0);
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), glow); core.position.set(0, 1.85, 0.6); g.add(core); parts.core = core;
      const head = pivot(0, 2.5, 0.1); box(0.85, 0.7, 0.8, stone, 0, 0.35, 0, head);
      [-0.2, 0.2].forEach((x) => box(0.17, 0.09, 0.05, glow, x, 0.4, 0.41, head));
      [-1, 1].forEach((sd) => { const r = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 0), stone); r.position.set(sd * 0.95, 2.45, 0); g.add(r); });
      parts.legs = [-0.45, 0.45].map((x) => { const p = pivot(x, 0.95, 0); box(0.58, 0.95, 0.68, stone, 0, -0.47, 0, p); return p; });
      parts.arms = [-1, 1].map((sd) => { const p = pivot(sd * 1.15, 2.3, 0); box(0.52, 1.35, 0.58, stone, 0, -0.65, 0, p); box(0.72, 0.6, 0.72, stone, 0, -1.45, 0.05, p); return p; });
      parts.glow = FX.glowSprite(c1, 1.4); parts.glow.position.copy(core.position); g.add(parts.glow);
      // 体に走る、属性の色の光る筋（練習場の石像と見分けやすいように）
      [[-0.5, 1.75, 0.56, 0.07, 0.9], [0.5, 1.75, 0.56, 0.07, 0.9], [0, 1.25, 0.56, 0.9, 0.06], [0, 2.3, 0.56, 1.2, 0.06]].forEach(([x, y, z, w, h]) => box(w, h, 0.03, glow, x, y, z));
      parts.arms.forEach((a) => box(0.6, 0.08, 0.62, glow, 0, -1.05, 0, a));
    } else if (type === 'beast') {
      // 四つ足の獣: 背中に属性の色のたてがみ、光る目
      const fur = std({ color: new THREE.Color('#2a2630').lerp(C1, 0.45), roughness: 0.75, flatShading: true, emissive: C1, emissiveIntensity: 0.15 });
      const glow = std({ color: C2, emissive: C1, emissiveIntensity: 1.4, flatShading: true });
      box(0.66, 0.58, 1.45, fur, 0, 0.88, -0.05);
      box(0.74, 0.7, 0.55, fur, 0, 0.98, 0.5);
      const head = pivot(0, 1.12, 0.88); parts.head = head;
      box(0.48, 0.44, 0.52, fur, 0, 0, 0.1, head); box(0.3, 0.24, 0.36, fur, 0, -0.07, 0.46, head);
      [-0.13, 0.13].forEach((x) => box(0.08, 0.06, 0.04, glow, x, 0.07, 0.37, head));
      [-1, 1].forEach((sd) => { const ear = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.28, 4), fur); ear.position.set(sd * 0.16, 0.3, 0); head.add(ear); });
      for (let k = 0; k < 5; k++) { const sp = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.34, 4), glow); sp.position.set(0, 1.25, 0.45 - k * 0.3); sp.rotation.x = -0.5; g.add(sp); }
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.8, 5), glow); tail.position.set(0, 1.02, -0.95); tail.rotation.x = -2.1; g.add(tail); parts.tail = tail;
      parts.legs = [[-0.24, 0.5], [0.24, 0.5], [-0.24, -0.55], [0.24, -0.55]].map(([x, z]) => { const p = pivot(x, 0.72, z); box(0.17, 0.74, 0.2, fur, 0, -0.36, 0, p); return p; });
    } else if (type === 'spirit') {
      // 精霊: 宙に浮かぶ光の核と、まわりを回るかけら。下に光の尾
      const core = std({ color: C2, emissive: C1, emissiveIntensity: 1.6, flatShading: true });
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 0), core); g.add(m); parts.core = m;
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.1, 8, 1, true), new THREE.MeshBasicMaterial({ color: c1, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false }));
      tail.rotation.x = Math.PI; tail.position.y = -0.75; g.add(tail);
      parts.glow = FX.glowSprite(c1, 3.2); g.add(parts.glow);
      const orbit = new THREE.Group(); g.add(orbit); parts.orbit = orbit;
      for (let k = 0; k < 3; k++) { const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.15, 0), core); const a = (k / 3) * Math.PI * 2; s.position.set(Math.cos(a) * 0.85, Math.sin(a * 2) * 0.15, Math.sin(a) * 0.85); orbit.add(s); }
    } else if (type === 'titan') {
      // 巨神（高さ約 8m）: 黒い鎧に金のふち、属性の色に光る目・胸の核・腕の紋、背中の光輪、後ろへ反った角
      const armor = std({ color: new THREE.Color('#14151d').lerp(C1, 0.05), roughness: 0.5, metalness: 0.3, flatShading: true, emissive: new THREE.Color('#06060c'), emissiveIntensity: 1 });
      const gold = std({ color: 0xe8a422, roughness: 0.35, metalness: 0.4, flatShading: true, emissive: 0x8a5200, emissiveIntensity: 0.6 });
      const glow = std({ color: C2, emissive: C1, emissiveIntensity: 1.9, flatShading: true });
      box(2.2, 0.7, 1.4, armor, 0, 3.1, 0);           // 腰
      box(2.4, 0.16, 1.5, gold, 0, 3.47, 0);          // 帯
      box(2.0, 1.0, 1.3, armor, 0, 3.95, 0);          // 腹
      box(3.3, 1.7, 1.8, armor, 0, 5.15, 0);          // 胸
      box(3.45, 0.16, 1.9, gold, 0, 4.35, 0);         // 胸の下のふち
      [-1, 1].forEach((sd) => { const pec = box(1.55, 0.95, 0.3, armor, sd * 0.78, 5.35, 0.86); pec.rotation.z = sd * 0.22; pec.rotation.y = -sd * 0.12; }); // 胸板（逆三角に見えるように）
      box(1.5, 1.0, 0.22, gold, 0, 5.2, 0.98);        // 胸当て
      [-1, 1].forEach((sd) => box(0.1, 1.2, 0.04, glow, sd * 1.25, 5.1, 1.02));
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), glow); core.position.set(0, 5.25, 1.16); g.add(core); parts.core = core;
      // 肩鎧（金のふちと角）
      [-1, 1].forEach((sd) => {
        const sp = pivot(sd * 2.05, 5.75, 0);
        const pad = new THREE.Mesh(new THREE.SphereGeometry(0.95, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), armor); pad.scale.set(1.2, 0.85, 1.05); sp.add(pad);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.08, 6, 18), gold); rim.rotation.x = Math.PI / 2; rim.scale.set(1.2, 1.05, 1); sp.add(rim);
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.95, 5), gold); spike.position.set(sd * 0.4, 0.8, 0); spike.rotation.z = -sd * 0.55; sp.add(spike);
      });
      // 兜: 光る目のすき間、鼻当て、とさか、後ろへ反った2本の角
      const head = pivot(0, 6.15, 0.1); parts.head = head;
      box(0.95, 0.95, 1.0, armor, 0, 0.5, 0, head);
      box(1.05, 0.14, 1.08, gold, 0, 0.84, 0, head);
      box(0.78, 0.1, 0.06, glow, 0, 0.52, 0.51, head);
      box(0.12, 0.42, 0.06, gold, 0, 0.24, 0.53, head);
      box(0.12, 0.42, 0.95, gold, 0, 1.08, -0.05, head);
      [-1, 1].forEach((sd) => { const h = new THREE.Mesh(new THREE.ConeGeometry(0.13, 1.35, 6), gold); h.position.set(sd * 0.52, 1.1, -0.15); h.rotation.z = -sd * 0.5; h.rotation.x = -0.55; head.add(h); });
      // 背中の赤いマント（歩くとゆれる）
      const capeGeo = new THREE.PlaneGeometry(3.0, 5.0, 1, 8); capeGeo.translate(0, -2.5, 0);
      const cp = capeGeo.attributes.position; for (let i = 0; i < cp.count; i++) { const y = cp.getY(i); cp.setX(i, cp.getX(i) * (1 + -y * 0.08)); cp.setZ(i, -Math.pow(-y / 5, 1.6) * 0.9); }
      capeGeo.computeVertexNormals();
      const cape = new THREE.Mesh(capeGeo, std({ color: 0x7a0f1e, roughness: 0.8, emissive: 0x2a0408, emissiveIntensity: 1, side: THREE.DoubleSide }));
      cape.position.set(0, 5.95, -1.0); g.add(cape); parts.cape = cape;
      box(3.2, 0.2, 0.3, gold, 0, 5.95, -0.95); // マントの留め金
      // 背中の光輪と紋様
      const halo = new THREE.Mesh(new THREE.TorusGeometry(1.4, 0.07, 8, 48), glow); halo.position.set(0, 6.75, -0.8); g.add(halo); parts.halo = halo;
      const rune = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 2.7), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: c1, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      rune.position.set(0, 6.75, -0.82); g.add(rune); parts.rune = rune;
      // 腕（上腕・光る紋・籠手・大きな拳）
      parts.arms = [-1, 1].map((sd) => {
        const p = pivot(sd * 2.2, 5.5, 0);
        box(0.78, 1.5, 0.82, armor, 0, -0.8, 0, p);
        box(0.86, 0.14, 0.9, glow, 0, -1.48, 0, p);
        box(1.0, 1.35, 1.0, armor, 0, -2.25, 0.05, p);
        box(1.06, 0.18, 1.06, gold, 0, -1.66, 0.05, p);
        box(1.12, 0.9, 1.12, gold, 0, -3.28, 0.08, p);
        return p;
      });
      // 脚（太もも・金の膝当て・すね・足）
      parts.legs = [-0.68, 0.68].map((x) => {
        const p = pivot(x, 2.92, 0);
        box(0.98, 1.5, 1.02, armor, 0, -0.75, 0, p);
        box(0.72, 0.5, 0.4, gold, 0, -1.5, 0.52, p);
        box(0.88, 1.4, 0.96, armor, 0, -2.2, 0, p);
        box(0.08, 1.0, 0.03, glow, 0, -2.15, 0.5, p);
        box(1.02, 0.36, 1.5, armor, 0, -2.74, 0.2, p);
        return p;
      });
      // 体のまわりを回る、光る紋のかけら
      const orbit = new THREE.Group(); orbit.position.y = 4.6; g.add(orbit); parts.orbit = orbit;
      for (let k = 0; k < 5; k++) { const sh = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), glow); const a = (k / 5) * Math.PI * 2; sh.position.set(Math.cos(a) * 3.3, Math.sin(a * 2) * 0.5, Math.sin(a) * 3.3); sh.scale.y = 1.7; orbit.add(sh); }
      parts.glow = FX.glowSprite(c1, 3.4); parts.glow.position.copy(core.position); g.add(parts.glow);
    } else {
      // 使い魔: 小さな光の玉
      const core = std({ color: C2, emissive: C1, emissiveIntensity: 1.8 });
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), core));
      parts.glow = FX.glowSprite(c1, 1.5); g.add(parts.glow);
    }
    // 足もとの召喚紋（属性の色の魔法陣。自分や相手の召喚獣だとひと目でわかるように）
    if (type === 'golem' || type === 'beast' || type === 'titan') {
      const rs = type === 'titan' ? 7.5 : type === 'golem' ? 3 : 2.2;
      const ring = new THREE.Mesh(new THREE.PlaneGeometry(rs, rs), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: c1, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; g.add(ring); parts.ring = ring;
    }
    return { g, parts };
  }
  const SUM_CY = { golem: 1.6, beast: 0.85, spirit: 0, wisp: 0, titan: 4.2 };
  const SUM_R = { golem: 1.15, beast: 0.75, spirit: 0.65, wisp: 0.35, titan: 2.4 };
  const SUM_BAR = { golem: 3.5, beast: 1.75, spirit: 1.1, wisp: 0.6, titan: 9.0 };
  // o: { type, spec, owner, puppet, sid, pos, yaw, scale, hp, life, spd }
  function makeSummon(o) {
    const S = MG.SUMMONS[o.type], [c1, c2] = colorsOf(o.spec), sc = o.scale || 1;
    const mats = [];
    const { g: model, parts } = makeSummonModel(o.type, c1, c2, mats);
    model.scale.setScalar(sc * (o.type === 'golem' ? 0.88 : 1));
    if (o.type === 'titan') model.position.y = 0.05;
    const g = new THREE.Group(); g.add(model);
    const bc = document.createElement('canvas'); bc.width = 128; bc.height = 16;
    const btex = new THREE.CanvasTexture(bc);
    const bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: btex, depthTest: false, transparent: true }));
    bar.scale.set(o.type === 'wisp' ? 0.8 : o.type === 'titan' ? 3 : 1.5, o.type === 'titan' ? 0.26 : 0.16, 1); bar.renderOrder = 20; bar.position.y = SUM_BAR[o.type] * sc; g.add(bar);
    const T = { cy: SUM_CY[o.type] * sc, r: SUM_R[o.type] * sc };
    const t = {
      type: 'summon', isSummon: true, kind: o.type, S, T, spec: o.spec, ownerKey: o.owner, puppet: !!o.puppet, sid: o.sid,
      group: g, face: model, parts, mats, hp: o.hp, maxHp: o.hp, r: T.r, pts: 0, home: o.pos.clone(), pos: o.pos.clone(), center: new V3(),
      floatY: 0, phase: rand(0, 10), moveDir: new V3(1, 0, 0), disp: new V3(), dispV: new V3(), mass: { golem: 0.3, beast: 0.8, spirit: 0.6, wisp: 0.5, titan: 0.06 }[o.type],
      burnT: 0, burnDps: 0, burnAcc: 0, burnPop: 0, freezeT: 0, frozenHard: false, vulnT: 0, flash: 0, alive: true, dead: 0, spawnT: 0,
      bar, bc, btex, id: 's' + Math.random().toString(36).slice(2, 7), slot: -1,
      life: o.life || 15, yaw: o.yaw || 0, netPos: o.pos.clone(), netYaw: o.yaw || 0, netSeen: 0, atkT: 0.7, animT: 0, walk: 0, tgt: null, retarget: 0,
      born: st.time, scale: sc, vy: 0, lunge: 0, spd: o.spd || 1, slotSide: 2.4,
    };
    g.position.copy(t.pos); g.scale.setScalar(0.01);
    scene.add(g);
    updateCenter(t); drawBar(t);
    targets.push(t);
    return t;
  }
  // 召喚の魔法陣（足もとに光の輪が回り、光の柱が立つ）
  function summonCircleFx(p, spec) {
    const [c1, c2] = colorsOf(spec);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: c1, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.set(p.x, p.y + 0.06, p.z); scene.add(m);
    FX.emitLine(new V3(p.x, p.y + 0.2, p.z), new V3(p.x, p.y + 6, p.z), { count: 40, c1, c2, speed: 0.4, up: 2, life: 0.8, size: 0.4, drag: 1, rainbow: spec.rainbow });
    FX.flash(new V3(p.x, p.y + 1, p.z), c1, 4, 14, 0.4);
    let t = 0;
    special((dt) => {
      t += dt;
      m.material.opacity = (t < 0.3 ? t / 0.3 : Math.max(0, 1 - (t - 0.3) / 0.9)) * 0.9;
      m.rotation.z += dt * 3; m.scale.setScalar(0.6 + Math.min(1, t / 0.3) * 0.5);
      if (Math.random() < 0.6) FX.emit(new V3(p.x + rand(-1.4, 1.4), p.y + 0.1, p.z + rand(-1.4, 1.4)), { count: 1, c1, c2, speed: 0.3, up: 3, life: 0.6, size: 0.3, drag: 0.5 });
      if (t >= 1.2) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); return false; }
      return true;
    }, [m]);
  }
  // 自分の召喚獣を呼び出す（type: 'golem' | 'spirit' | 'beast' | 'wisp'）
  function spawnSummon(type, spec, at) {
    const S = MG.SUMMONS[type];
    const sc = type === 'wisp' || type === 'titan' ? 1 : Math.max(0.75, Math.min(1.7, spec.size || 1));
    // 数の上限: 召喚獣は3体、使い魔と巨神は1体ずつ（古いものから消える）
    const cat = (k) => (k === 'wisp' || k === 'titan' ? k : 'normal');
    const mine = targets.filter((t) => t.isSummon && !t.puppet && t.alive && cat(t.kind) === cat(type)).sort((a, b) => a.born - b.born);
    while (mine.length >= (cat(type) === 'normal' ? SUMMON_MAX : 1)) summonDie(mine.shift(), true);
    const spd = 1 + 0.35 * (spec.mods || []).filter((m) => m === 'speed').length;
    const t = makeSummon({ type, spec, owner: 'me', sid: ++summonSerial, pos: at, yaw: player.yaw + Math.PI, scale: sc, hp: Math.round(S.hp * sc), life: type === 'wisp' ? 10 : type === 'titan' ? 25 : Math.max(4, spec.dur || 15), spd });
    if (type === 'titan') t.slotSide = 5.5;
    if (AU.summon) AU.summon(type, spec.element, ap(at));
    return t;
  }
  // 召喚獣の敵: いちばん近い、自分の側でない的・相手・相手の召喚獣
  function summonEnemy(t) {
    let best = null, bd = 32;
    for (const o of targets) {
      if (!o.alive || o === t || o.isSelf || friendly(o, t.spec) || (o.isPlayer && o.netProt)) continue;
      if (t.spec.casterT && o === t.spec.casterT) continue;
      const d = o.center.distanceTo(t.center);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }
  function boltSpecOf(t) {
    if (t.boltSpec) return t.boltSpec;
    const spec = t.spec, wisp = t.kind === 'wisp';
    t.boltSpec = Object.assign({}, spec, { form: 'bolt', dmg: wisp ? 6 : spec.dmg * t.S.dmgMul, speed: wisp ? 42 : 36, size: wisp ? 0.18 : 0.3 * t.scale, radius: wisp ? 0.6 : 1.2, homing: 1.1,
      pierce: 0, bounce: 0, split: 0, pull: 0, penetrate: 0, echo: 0, destroy: false, life: 1.4, pulses: Math.min(spec.pulses || 0, 1), rewind: 0, chainHit: wisp ? 0 : spec.chainHit });
    return t.boltSpec;
  }
  // 召喚獣の攻撃（visualOnly: 相手の召喚獣の動きを見せるだけ）
  function summonAttack(t, e, visualOnly) {
    const S = t.S, spec = t.spec, [c1, c2] = colorsOf(spec);
    t.animT = 0.45;
    const dn = e.center.clone().sub(t.center); dn.y = 0; if (dn.lengthSq() < 1e-4) dn.set(0, 0, 1); dn.normalize();
    if (t.kind === 'titan') {
      t.animT = 0.9;
      after(0.62, () => {
        if (!t.alive) return;
        const p = t.pos.clone().addScaledVector(dn, 3.4); p.y = W.heightAt(p.x, p.z);
        FX.ring(new V3(p.x, p.y + 0.1, p.z), c1, 0.5, S.slamR * 1.3, 0.45);
        FX.ring(new V3(p.x, p.y + 0.12, p.z), '#ffffff', 0.5, S.slamR * 0.9, 0.3);
        FX.emit(new V3(p.x, p.y + 0.3, p.z), { count: 70, c1: '#8a6a4a', c2: c1, speed: 9, up: 6, gravity: 16, life: 1, size: 0.45, rainbow: spec.rainbow });
        EF.impact('earth', p, 3); EF.impact(spec.element, p, 2);
        st.shake = Math.max(st.shake, 0.45 * near(p));
        AU.impact('earth', 3.5, ap(p)); H.feel('earth', 0.6 * near(p), 0.3, 0.7 * near(p));
        if (visualOnly) return;
        W.blast(new V3(p.x, p.y + 0.5, p.z), 3, 90, { crater: false });
        for (const o of targets) {
          if (!o.alive || o === t || o.isSelf || friendly(o, spec) || (o.isPlayer && o.netProt) || (spec.casterT && o === spec.casterT)) continue;
          if (Math.hypot(o.center.x - p.x, o.center.z - p.z) < S.slamR + o.r * 0.5 && o.center.y - p.y < 7) hitTarget(o, S.slam, spec, { dir: o.center.clone().sub(p) });
        }
      });
    } else if (t.kind === 'golem' || t.kind === 'beast') {
      if (t.kind === 'beast') t.lunge = 0.16;
      after(t.kind === 'golem' ? 0.24 : 0.12, () => {
        if (!t.alive) return;
        const p = e.alive ? e.center.clone() : t.center.clone().addScaledVector(dn, 2);
        FX.emit(p, { count: t.kind === 'golem' ? 30 : 16, c1, c2, speed: t.kind === 'golem' ? 7 : 4, life: 0.35, size: 0.4, drag: 4, rainbow: spec.rainbow });
        if (t.kind === 'golem') {
          FX.ring(new V3(p.x, W.heightAt(p.x, p.z) + 0.08, p.z), c1, 0.3, 2.6, 0.3);
          st.shake = Math.max(st.shake, 0.14 * near(p));
          AU.impact(spec.element, 1.4, ap(p)); EF.impact(spec.element, p, 1.3);
        } else AU.hit(spec.element, ap(p));
        if (!visualOnly && e.alive && e.center.distanceTo(t.center) < (S.range * t.scale + e.r) * 1.4) hitTarget(e, spec.dmg * S.dmgMul, spec, { dir: dn });
      });
    } else {
      const from = t.center.clone();
      spawnProj(boltSpecOf(t), from, e.center.clone().sub(from), { kind: 'bolt', life: 1.4 });
      FX.emit(from, { count: 10, c1, c2, speed: 3, life: 0.25, size: 0.25, drag: 4 });
      if (t.kind === 'spirit') AU.cast(spec.element);
    }
    if (!visualOnly && !t.puppet && netOn()) emitFx({ k: 'sumAtk', id: t.sid, tp: arr(e.center) });
  }
  function summonDie(t, expired) {
    if (!t.alive) return;
    t.alive = false; t.dead = 0; t.bar.visible = false;
    const [c1, c2] = colorsOf(t.spec), c = t.center.clone();
    FX.emit(c, { count: t.kind === 'golem' ? 70 : 36, c1, c2, speed: 5, up: 2, life: 0.7, size: 0.4, drag: 2, rainbow: t.spec.rainbow });
    if (t.kind === 'golem' || t.kind === 'titan') { FX.emit(c, { count: t.kind === 'titan' ? 90 : 30, c1: '#7a7468', c2: t.kind === 'titan' ? '#d9a84a' : '#c8c0b0', speed: t.kind === 'titan' ? 10 : 6, up: 4, gravity: 14, life: 1.2, size: 0.45 }); AU.crumble(ap(c)); }
    FX.flash(c, c1, 3, 10, 0.25);
    if (!expired && !t.puppet) popup(c.clone().add(new V3(0, 1, 0)), MG.SUMMONS[t.kind].label + 'が倒された', 'ward');
    if (!t.puppet && netOn()) emitFx({ k: 'sumDie', id: t.sid });
  }
  // 召喚獣の動きの見た目（歩く・浮かぶ・殴る・飛びかかる）
  function animateSummon(t, dt, speed) {
    const P = t.parts, k = t.animT > 0 ? t.animT / (t.kind === 'titan' ? 0.9 : 0.45) : 0;
    t.animT = Math.max(0, t.animT - dt);
    t.walk += dt * Math.min(10, speed) * (t.kind === 'beast' ? 1.6 : t.kind === 'titan' ? 0.55 : 1.1);
    if (t.kind === 'golem' || t.kind === 'titan' || t.kind === 'beast') stepSound(t, t.kind === 'beast' ? 'soft' : 'heavy', t.kind === 'titan' ? 1.8 : t.kind === 'golem' ? 0.9 : 0.8, speed);
    const sw = speed > 0.3 ? Math.sin(t.walk) : 0;
    t.face.rotation.y = t.yaw;
    if (t.kind === 'golem') {
      P.legs[0].rotation.x = sw * 0.5; P.legs[1].rotation.x = -sw * 0.5;
      const punch = k > 0 ? Math.sin((1 - k) * Math.PI) : 0;
      P.arms[0].rotation.x = -sw * 0.4 - punch * 1.9; P.arms[1].rotation.x = sw * 0.4 - punch * 1.6;
      t.face.position.y = Math.abs(sw) * 0.06;
      P.core.rotation.y += dt * 2;
      P.ring.rotation.z += dt * 0.8;
    } else if (t.kind === 'titan') {
      P.legs[0].rotation.x = sw * 0.35; P.legs[1].rotation.x = -sw * 0.35;
      // 両腕を振り上げて（0.5 秒）、一気にたたきつける（0.4 秒）
      const lift = k > 0 ? (k > 0.45 ? (1 - k) / 0.55 : k / 0.45) : 0;
      P.arms[0].rotation.x = -sw * 0.3 - lift * 2.7; P.arms[1].rotation.x = sw * 0.3 - lift * 2.7;
      P.head.rotation.x = -lift * 0.25;
      t.face.position.y = Math.abs(sw) * 0.1;
      P.cape.rotation.x = -0.08 - Math.abs(sw) * 0.12 - lift * 0.25 + Math.sin(st.time * 1.7 + t.phase) * 0.04;
      P.core.rotation.y += dt * 1.5; P.halo.rotation.z += dt * 0.6; P.rune.rotation.z -= dt * 0.4; P.orbit.rotation.y += dt * 0.9; P.ring.rotation.z += dt * 0.5;
      P.glow.scale.setScalar(3.4 + Math.sin(st.time * 3 + t.phase) * 0.3 + lift * 1.5);
    } else if (t.kind === 'beast') {
      P.legs.forEach((l, i) => (l.rotation.x = (i === 0 || i === 3 ? sw : -sw) * 0.7));
      P.head.rotation.x = k > 0 ? -Math.sin((1 - k) * Math.PI) * 0.6 : Math.sin(st.time * 2 + t.phase) * 0.05;
      P.tail.rotation.z = Math.sin(st.time * 6 + t.phase) * 0.4;
      t.face.position.y = Math.abs(sw) * 0.08 + (t.lunge > 0 ? 0.25 : 0);
      P.ring.rotation.z += dt * 1.2; P.ring.position.y = 0.05 - t.face.position.y / t.scale;
    } else if (t.kind === 'spirit') {
      P.orbit.rotation.y += dt * (2 + (k > 0 ? 6 : 0));
      P.core.rotation.x += dt * 1.3; P.core.rotation.y += dt * 1.9;
      P.glow.scale.setScalar(3.2 + Math.sin(st.time * 5 + t.phase) * 0.3 + k * 1.5);
    } else {
      P.glow.scale.setScalar(1.5 + Math.sin(st.time * 7 + t.phase) * 0.2 + k * 0.8);
    }
  }
  // 戻り値 true: 消え終わったので一覧から外す
  function updateSummon(t, dt) {
    if (!t.alive) {
      t.dead += dt;
      t.group.scale.setScalar(Math.max(0.001, 1 - t.dead / 0.45));
      t.group.position.y += dt * (t.kind === 'golem' ? -1.2 : 1.2);
      return t.dead > 0.45;
    }
    t.spawnT = Math.min(1, t.spawnT + dt * 2.5);
    t.group.scale.setScalar(Math.max(0.01, t.spawnT < 1 ? 1 - Math.pow(1 - t.spawnT, 3) : 1));
    if (t.flash > 0) t.flash -= dt;
    const [c1, c2] = colorsOf(t.spec);
    let speed = 0;
    if (t.puppet) {
      const k = Math.min(1, dt * 10), before = t.pos.clone();
      if (t.pos.distanceTo(t.netPos) > 10) t.pos.copy(t.netPos); else t.pos.lerp(t.netPos, k);
      let dy = t.netYaw - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); t.yaw += dy * k;
      speed = before.distanceTo(t.pos) / Math.max(dt, 1e-4);
      t.netSeen += dt;
      if (t.netSeen > 2) summonDie(t, true); // 持ち主から状態が届かなくなった
    } else {
      t.life -= dt;
      if (t.life <= 0) { summonDie(t, true); return false; }
      // 燃焼・凍結
      if (t.burnT > 0) { t.burnT -= dt; t.burnAcc += t.burnDps * dt; if (t.burnAcc >= 4) { const d = Math.floor(t.burnAcc); t.burnAcc -= d; damage(t, d, null, false); if (!t.alive) return false; } }
      if (t.freezeT > 0) { t.freezeT -= dt; if (t.freezeT <= 0) t.frozenHard = false; }
      if (t.vulnT > 0) t.vulnT -= dt;
      const slow = t.freezeT > 0 ? (t.frozenHard ? 0.15 : 0.5) : 1;
      t.retarget -= dt;
      if (t.retarget <= 0 || !t.tgt || !t.tgt.alive) { t.tgt = summonEnemy(t); t.retarget = 0.4; }
      const S = t.S, e = t.tgt, spd = S.speed * t.spd * slow;
      const ow = player.pos;
      if (t.kind === 'wisp') {
        // 主の肩のあたりを回る
        const a = st.time * 1.7 + t.phase;
        const goal = new V3(ow.x + Math.cos(a) * 1.3, ow.y + 2.15 + Math.sin(a * 2) * 0.15, ow.z + Math.sin(a) * 1.3);
        const before = t.pos.clone();
        t.pos.lerp(goal, Math.min(1, dt * 6));
        speed = before.distanceTo(t.pos) / Math.max(dt, 1e-4);
        if (e) t.yaw = Math.atan2(e.center.x - t.pos.x, e.center.z - t.pos.z);
      } else {
        let goal, want = 0;
        if (e) {
          goal = e.center;
          const dist = Math.hypot(goal.x - t.pos.x, goal.z - t.pos.z);
          if (t.kind === 'spirit') want = dist > 14 ? 1 : dist < 7 ? -0.6 : 0;
          else want = dist > S.range * t.scale + e.r * 0.8 ? 1 : 0;
        } else {
          // 敵がいないときは、主の横（少し後ろ）に控える
          const sx = Math.cos(player.yaw), sz = -Math.sin(player.yaw);
          goal = new V3(ow.x + sx * t.slotSide + Math.sin(player.yaw) * 1.6, ow.y, ow.z + sz * t.slotSide + Math.cos(player.yaw) * 1.6);
          want = Math.hypot(goal.x - t.pos.x, goal.z - t.pos.z) > 1.3 ? 1 : 0;
        }
        const dir = new V3(goal.x - t.pos.x, 0, goal.z - t.pos.z), L = dir.length();
        const before = t.pos.clone();
        let stepLen = 0;
        if (L > 0.05) {
          dir.multiplyScalar(1 / L);
          // 岩や壁にぶつかって進めないときは、しばらく横へ回りこむ
          if (t.detourT > 0) dir.applyAxisAngle(UP, t.detourSign * 1.25);
          let dy = Math.atan2(dir.x, dir.z) - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          t.yaw += Math.sign(dy) * Math.min(Math.abs(dy), dt * 7);
          if (want) {
            const v = spd * (t.lunge > 0 ? 3.2 : 1) * (e && !t.lunge && want > 0 && L > 20 ? 1.3 : 1);
            stepLen = Math.min(v * dt, want > 0 ? L : v * dt);
            t.pos.addScaledVector(dir, stepLen * Math.sign(want));
            speed = v;
          }
        }
        t.detourT = Math.max(0, (t.detourT || 0) - dt);
        if (t.dispV.lengthSq() > 1e-3) { t.pos.addScaledVector(t.dispV, dt); t.dispV.multiplyScalar(Math.exp(-4 * dt)); }
        const b = W.bound(), r = Math.hypot(t.pos.x, t.pos.z); if (r > b) { t.pos.x *= b / r; t.pos.z *= b / r; }
        if (t.kind === 'spirit') {
          const fy = W.floorAt(t.pos.x, t.pos.z, t.pos.y + 3) + 2.4 + Math.sin(st.time * 2 + t.phase) * 0.25;
          t.pos.y += (fy - t.pos.y) * Math.min(1, dt * 4);
        } else {
          W.pushOut(t.pos, t.r * 0.8);
          // 進もうとしたのに、ほとんど進めなかった（地形に押し戻された）
          if (stepLen > 0.01 && Math.hypot(t.pos.x - before.x, t.pos.z - before.z) < stepLen * 0.35) {
            t.stuck = (t.stuck || 0) + dt;
            if (t.stuck > 0.25 && !(t.detourT > 0)) { t.detourT = 1.0; t.detourSign = t.detourSign || (Math.random() < 0.5 ? -1 : 1); t.stuck = 0; }
          } else t.stuck = 0;
          const fl = W.floorAt(t.pos.x, t.pos.z, t.pos.y + (t.kind === 'beast' ? 0.6 : 0.3));
          t.vy -= 20 * dt; t.pos.y += t.vy * dt;
          if (t.pos.y <= fl) { t.pos.y = fl; t.vy = 0; }
        }
      }
      t.lunge = Math.max(0, t.lunge - dt);
      t.atkT -= dt * slow;
      if (e && e.alive && t.atkT <= 0) {
        const reach = t.kind === 'spirit' || t.kind === 'wisp' ? S.range : S.range * t.scale + e.r;
        // 巨神は体の中心が高いので、横の距離で測る
        const ed = t.kind === 'titan' ? Math.hypot(e.center.x - t.center.x, e.center.z - t.center.z) : e.center.distanceTo(t.center);
        if (ed <= reach) { summonAttack(t, e, false); t.atkT = S.atkCd / t.spd; }
      }
    }
    animateSummon(t, dt, speed);
    t.group.position.copy(t.pos);
    updateCenter(t);
    if ((t.kind === 'spirit' || t.kind === 'wisp') && Math.random() < 0.5) FX.emit(t.center, { count: 1, c1, c2, speed: 0.4, up: -0.6, jitter: t.r * 0.5, life: 0.5, size: t.kind === 'wisp' ? 0.15 : 0.3, drag: 1, rainbow: t.spec.rainbow });
    if (t.burnT > 0 && Math.random() < 0.4) FX.emit(t.center, { count: 1, c1: '#ff6a1a', c2: '#ffd24a', speed: 0.6, up: 2.5, jitter: t.r * 0.7, life: 0.6, size: 0.4, drag: 0.5 });
    for (const m of t.mats) {
      if (t.flash > 0) { m.emissive.setRGB(1, 1, 1); m.emissiveIntensity = 0.9; }
      else if (t.freezeT > 0) { m.emissive.setRGB(0.3, 0.75, 1); m.emissiveIntensity = 0.55; }
      else if (t.burnT > 0) { m.emissive.setRGB(1, 0.35, 0.05); m.emissiveIntensity = 0.35 + Math.random() * 0.25; }
      else { m.emissive.copy(m.userData.baseEmissive); m.emissiveIntensity = m.userData.baseInt; }
    }
    return false;
  }
  // 相手の召喚獣に自分の魔法が当たった: ダメージを計算して、持ち主に送る
  function hitPuppet(t, dmg, spec, o) {
    if (!spec || spec.remote || !M.on || !t.alive) return 0;
    let d = dmg * (spec.mult || 1), crit = false;
    if (spec.crit && !o.noCrit && Math.random() < spec.crit) { d *= 2.5; crit = true; }
    d = Math.max(1, Math.round(d));
    const h = { id: t.sid, d, e: spec.element };
    if (!o.noStatus) {
      if (spec.burn > 0) h.burn = [1.5 + spec.burn * 1.2, (3 + spec.burn * 3) * (spec.mult || 1)];
      if (spec.freeze > 0) h.frz = [0.8 + spec.freeze, spec.freeze >= 2 ? 1 : 0];
      if (spec.corrode > 0) h.vul = 3 + spec.corrode * 2;
      if (spec.knock > 0 && o.dir) { const k = o.dir.clone(); k.y = 0; if (k.lengthSq() < 1e-4) k.set(0, 0, -1); k.normalize(); h.kb = [k.x * spec.knock * 6, 0, k.z * spec.knock * 6]; }
    }
    t.flash = 0.12;
    const p = t.center.clone(); p.x += rand(-0.3, 0.3); p.y += t.r * 0.6;
    popup(p, crit ? d + '!' : String(d), crit ? 'crit' : 'pvp');
    if (crit) AU.crit(); else AU.hit(spec.element, ap(t.center));
    if (spec.rec) spec.rec.add(d);
    if (G.onSummonHit) G.onSummonHit(t.ownerKey, h);
    return d;
  }
  // 自分の召喚獣の状態（相手に送る）: [番号, 種類, 属性, x, y, z, 向き, HP, 最大HP, 大きさ]
  function summonStateList() {
    return targets.filter((t) => t.isSummon && !t.puppet && t.alive).slice(0, 5)
      .map((t) => [t.sid, SUMMON_TYPES.indexOf(t.kind), t.spec.element].concat(arr(t.pos), [Math.round(t.yaw * 100) / 100, Math.max(0, Math.round(t.hp)), Math.round(t.maxHp), Math.round(t.scale * 100) / 100]));
  }
  // 相手から届いた召喚獣の状態で、相手の召喚獣を出す・動かす・消す
  function syncPuppets(pid, list) {
    const seen = new Set();
    (Array.isArray(list) ? list.slice(0, 5) : []).forEach((e) => {
      if (!Array.isArray(e) || e.length < 10) return;
      const sid = Math.round(+e[0]) || 0, kind = SUMMON_TYPES[Math.round(+e[1])], el = MG.ELEMENTS[e[2]] ? e[2] : null;
      const p = vec([e[3], e[4], e[5]]);
      if (!kind || !el || !p) return;
      seen.add(sid);
      let t = targets.find((o) => o.isSummon && o.puppet && o.ownerKey === pid && o.sid === sid);
      if (t && !t.alive) return;
      p.set(clamp(p.x, -80, 80), clamp(p.y, -20, 60), clamp(p.z, -80, 80));
      if (!t) {
        const E = MG.ELEMENTS[el];
        const spec = { element: el, colors: [E.c1, E.c2], rainbow: !!E.rainbow, remote: pid, casterT: avatars.get(pid) || null, dmg: 0, size: 1, mods: [], pulses: 0, chainHit: 0, name: { kanji: '' } };
        t = makeSummon({ type: kind, spec, owner: pid, puppet: true, sid, pos: p, scale: clamp(e[9], 0.5, 2), hp: clamp(e[8], 1, 999), life: 999 });
        summonCircleFx(new V3(p.x, W.heightAt(p.x, p.z), p.z), spec);
      }
      t.netPos.copy(p); t.netYaw = clamp(e[6], -1e4, 1e4); t.netSeen = 0;
      const hp = clamp(e[7], 0, 999), mx = clamp(e[8], 1, 999);
      if (hp !== t.hp || mx !== t.maxHp) { t.hp = hp; t.maxHp = mx; drawBar(t); }
    });
    targets.forEach((t) => { if (t.isSummon && t.puppet && t.ownerKey === pid && t.alive && !seen.has(t.sid)) summonDie(t, true); });
  }

  const FORM = {
    // ---- 守り・回復・移動 ----
    ward(spec, aim) {
      const c = casterPos(), [c1, c2] = colorsOf(spec);
      const shape = spec.shape || 'sphere';
      FX.ring(new V3(c.x, c.y + 0.08, c.z), c1, 0.4, 3.4, 0.5);
      FX.emit(new V3(c.x, c.y + 1.1, c.z), { count: 44, c1, c2, speed: -3, jitter: 1.7, life: 0.5, size: 0.3, drag: 0, rainbow: spec.rainbow });
      if (shape === 'sphere' || shape === 'front') {
        if (CTX) return; // 相手の障壁・大盾は、相手から届く状態で表示する
        const amount = Math.max(1, Math.round(spec.dmg * (spec.mult || 1) * (shape === 'front' ? 1.6 : 1)));
        SUP.shield = SUP.shieldMax = amount; SUP.shieldT = spec.dur; SUP.shieldSpec = spec; SUP.shieldShape = shape; SUP.hitT = 0.4;
        popup(ahead(2.5, 0.1), (shape === 'front' ? '大盾 ' : '障壁 ') + amount, 'ward');
        if (AU.barrier) AU.barrier(spec.element, shape, null);
        return;
      }
      // 壁・城壁・ドーム: その場に残る魔法の壁を立てる（相手の画面でも同じ場所に立つ）
      const owner = CTX ? String(CTX.casterT.pid) : 'me';
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const yaw = Math.atan2(f.x, f.z);
      const amount = spec.dmg * (spec.mult || 1), sc = spec.wardScale || 1;
      const key = owner + ':' + castN;
      const mk = (o) => { barrierSeq[key] = (barrierSeq[key] || 0) + 1; return spawnBarrier(Object.assign({ spec, owner, id: key + ':' + barrierSeq[key] }, o)); };
      if (shape === 'wall') {
        mk({ shape: 'wall', x: c.x + f.x * 3.2, z: c.z + f.z * 3.2, yaw, w: 5 * sc, h: Math.min(4.2, 2.8 * Math.sqrt(sc)), t: 0.7, hp: Math.round(amount * 1.5), dur: spec.dur * 1.35 });
      } else if (shape === 'fort') {
        [-1, 0, 1].forEach((sd) => {
          const a = sd * 0.95, dir = f.clone().applyAxisAngle(UP, a), d = sd ? 2.7 : 3.1;
          mk({ shape: 'wall', x: c.x + dir.x * d, z: c.z + dir.z * d, yaw: yaw + a, w: 3.4 * sc, h: Math.min(3.8, 2.4 * Math.sqrt(sc)), t: 0.6, hp: Math.round(amount), dur: spec.dur * 1.35 });
        });
      } else {
        mk({ shape: 'dome', x: c.x, z: c.z, R: 4.5 * sc, hp: Math.round(amount * 2), dur: spec.dur * 1.2 });
      }
      if (!CTX) popup(ahead(2.5, 0.1), MG.WARD_SHAPES[shape].label, 'ward');
    },
    summon(spec, aim) {
      const c = casterPos();
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const n = spec.summonCount || 1, type = spec.summonType || 'spirit';
      for (let i = 0; i < n; i++) {
        const side = n > 1 ? (i - (n - 1) / 2) * 2.8 : 0;
        const p = new V3(c.x + f.x * 3 + f.z * side, 0, c.z + f.z * 3 - f.x * side);
        const b = W.bound(), r = Math.hypot(p.x, p.z); if (r > b - 1) { p.x *= (b - 1) / r; p.z *= (b - 1) / r; }
        p.y = W.floorAt(p.x, p.z, c.y + 1);
        summonCircleFx(p, spec);
        // 相手の召喚獣は、相手から届く状態で出す
        if (!CTX) after(0.35, () => { if (!st.running) return; const t = spawnSummon(type, spec, p); t.slotSide = (i % 2 ? -1 : 1) * (2.2 + i * 0.8); });
      }
      if (!CTX) popup(ahead(2.5, 0.1), MG.SUMMONS[type].label + (n > 1 ? ` ×${n}` : '') + 'を召喚', 'ward');
    },
    heal(spec) {
      const c = casterPos(), [c1] = colorsOf(spec);
      FX.ring(new V3(c.x, c.y + 0.08, c.z), c1, 0.3, 2.8, 0.6);
      FX.emit(new V3(c.x, c.y + 1, c.z), { count: 54, c1: '#9dffb0', c2: c1, speed: 1.2, up: 3.5, jitter: 0.8, life: 1.1, size: 0.3, drag: 0.6 });
      if (CTX) return;
      const amount = Math.max(1, Math.round(spec.dmg * (spec.mult || 1)));
      const now = Math.round(amount * 0.6);
      SUP.regenT = Math.max(0.5, spec.dur || 3); SUP.regen = (amount - now) / SUP.regenT;
      if (M.on && M.alive) { M.hp = Math.min(M.maxHp, M.hp + now); M.burnT = 0; M.slowT = 0; M.slowHard = false; M.vulnT = 0; }
      else if (D.on && D.alive) D.hp = Math.min(D.maxHp, D.hp + now);
      SUP.healed += amount;
      popup(ahead(2.5, -0.3), '+' + amount, 'heal');
      whiteFlash('#9dffb0', 0.22);
    },
    warp(spec, aim) {
      const from = casterPos().clone();
      const dest = warpDest(from, aim, spec.range || 24);
      const [c1, c2] = colorsOf(spec);
      FX.emit(new V3(from.x, from.y + 1, from.z), { count: 50, c1, c2, speed: -4, jitter: 1.2, life: 0.4, size: 0.35, drag: 0, rainbow: spec.rainbow });
      FX.ring(new V3(from.x, from.y + 0.08, from.z), c1, 1.6, 0.2, 0.35);
      FX.emitLine(new V3(from.x, from.y + 1, from.z), new V3(dest.x, dest.y + 1, dest.z), { count: 40, c1, c2, speed: 0.5, life: 0.35, size: 0.25, drag: 3 });
      if (!CTX) { player.pos.copy(dest); player.vy = 0; player.kv.set(0, 0, 0); st.shake = Math.max(st.shake, 0.15); whiteFlash(c2, 0.28); SUP.warps++; }
      explode(new V3(dest.x, dest.y + 0.6, dest.z), spec.radius, spec.dmg, spec);
    },
    fly(spec) {
      const c = casterPos(), [c1, c2] = colorsOf(spec);
      FX.ring(new V3(c.x, c.y + 0.08, c.z), c1, 0.4, 3.8, 0.5);
      FX.emit(new V3(c.x, c.y + 0.3, c.z), { count: 56, c1, c2, speed: 4, up: 6, jitter: 1, life: 0.7, size: 0.35, drag: 2, rainbow: spec.rainbow });
      // 両側に翼のような光の筋
      [-1, 1].forEach((sd) => FX.emitLine(new V3(c.x, c.y + 1.3, c.z), new V3(c.x + sd * 2.2, c.y + 2.2, c.z), { count: 18, c1, c2, speed: 0.6, life: 0.5, size: 0.3, drag: 2 }));
      AU.whoosh();
      if (CTX) return; // 相手の翼は、相手から届く状態で表示する
      const sec = Math.round(spec.dur * Math.min(1.5, spec.mult || 1) * 10) / 10;
      SUP.flyT = SUP.flyMax = sec; SUP.flySpec = spec; SUP.glide = false; SUP.flights++;
      player.vy = Math.max(player.vy, 9); player.onGround = false;
      popup(ahead(2.5, 0.1), '飛翔 ' + sec + '秒', 'ward');
    },
    aura(spec) {
      const c = casterPos(), [c1, c2] = colorsOf(spec);
      FX.ring(new V3(c.x, c.y + 0.08, c.z), c1, 3.2, 0.3, 0.45);
      FX.emit(new V3(c.x, c.y + 1, c.z), { count: 60, c1, c2, speed: -3.5, jitter: 1.8, life: 0.45, size: 0.3, drag: 0, rainbow: spec.rainbow });
      // 空から自分に、属性の力が落ちてくる（雷なら稲妻）
      if (ZAPPY[spec.element]) { lightning(new V3(c.x + rand(-1, 1), c.y + 20, c.z + rand(-1, 1)), new V3(c.x, c.y + 1, c.z), c1, c2, { life: 0.35 }); AU.zap(); }
      else FX.emitLine(new V3(c.x, c.y + 14, c.z), new V3(c.x, c.y + 0.5, c.z), { count: 40, c1, c2, speed: 0.5, life: 0.4, size: 0.4, drag: 2 });
      if (CTX) return; // 相手の纏いは、相手から届く状態で表示する
      SUP.auraT = SUP.auraMax = spec.dur; SUP.auraSpec = spec; SUP.auraTick = 0.15; SUP.auraZap = 0;
      popup(ahead(2.5, 0.1), `纏い 速さ ×${spec.moveMul}`, 'ward');
      whiteFlash(c1, 0.25);
      st.shake = Math.max(st.shake, 0.18);
    },
    meteor(spec, aim) {
      const c = groundPointOf(aim, 55);
      c.y = W.heightAt(c.x, c.z);
      const [c1, c2] = colorsOf(spec);
      const area = spec.area, n = Math.max(1, Math.round(spec.count));
      const sky = new V3(c.x, c.y + 26, c.z);
      const delay = 0.8, dur = Math.max(0.3, spec.dur);
      // 上空の魔法陣（下から見上げて見えるように両面）
      const mk = (col, s) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: col, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
        m.rotation.x = -Math.PI / 2; m.position.copy(sky); scene.add(m); return m;
      };
      const outer = mk(c1, area * 3.2), inner = mk(c2, area * 2);
      inner.position.y -= 0.3;
      const glow = FX.glowSprite(c1, area * 3); glow.material = glow.material.clone(); glow.position.copy(sky); glow.material.opacity = 0; scene.add(glow); // 色ごとに共有している材質なので、写してから薄くする
      meteorCircles++;
      FX.ring(new V3(c.x, c.y + 0.06, c.z), c1, area * 0.95, area * 1.05, delay + dur + 0.6);
      FX.flash(sky, c1, 4, 40, 0.5);
      let t = 0;
      const total = delay + dur + 0.9;
      special((dt) => {
        t += dt;
        const k = t < 0.35 ? t / 0.35 : t > total - 0.5 ? Math.max(0, (total - t) / 0.5) : 1;
        outer.material.opacity = k * 0.95; inner.material.opacity = k * 0.8; glow.material.opacity = k * 0.5;
        const s = 0.6 + Math.min(1, t / 0.35) * 0.4;
        outer.scale.setScalar(s); inner.scale.setScalar(s);
        outer.rotation.z += dt * 0.8; inner.rotation.z -= dt * 1.6;
        // 輪のふちから、光の粒がこぼれ落ちる
        const a = rand(0, Math.PI * 2);
        FX.emit(new V3(sky.x + Math.cos(a) * area * 1.4, sky.y - 0.2, sky.z + Math.sin(a) * area * 1.4), { count: 1, c1, c2, speed: 0.5, up: -4, life: 0.8, size: 0.4, drag: 0.5, rainbow: spec.rainbow });
        if (t >= total) {
          [outer, inner, glow].forEach((o) => { scene.remove(o); if (o.isMesh) o.geometry.dispose(); o.material.dispose(); });
          meteorCircles--;
          return false;
        }
        return true;
      }, [outer, inner, glow]);
      for (let i = 0; i < n; i++) {
        after(delay + (n > 1 ? (i * dur) / (n - 1) : 0), () => {
          const a = rand(0, Math.PI * 2), r = i === 0 ? 0 : Math.sqrt(Math.random()) * area * 0.85;
          const tgt = new V3(c.x + Math.cos(a) * r, c.y, c.z + Math.sin(a) * r);
          const start = sky.clone().add(new V3(rand(-1, 1) * area * 0.4, -0.6, rand(-1, 1) * area * 0.4));
          spawnProj(spec, start, tgt.clone().sub(start), { kind: 'meteor', life: 3 });
          FX.flash(start, c1, 3, 20, 0.2);
          AU.whoosh();
        });
      }
    },
    bolt(spec, aim, tip) {
      const base = aim.point.clone().sub(tip).normalize();
      const n = Math.round(spec.count);
      for (let i = 0; i < n; i++) {
        const ang = n > 1 ? (i - (n - 1) / 2) * 0.06 : 0;
        spawnProj(spec, tip, base.clone().applyAxisAngle(UP, ang), { kind: 'bolt' });
      }
    },
    spray(spec, aim, tip) {
      const base = aim.point.clone().sub(tip).normalize();
      const n = Math.round(spec.count), half = (spec.spreadDeg * Math.PI) / 360;
      for (let i = 0; i < n; i++) {
        const ang = n > 1 ? -half + (2 * half * i) / (n - 1) : 0;
        const d = base.clone().applyAxisAngle(UP, ang); d.y += rand(-0.03, 0.03);
        spawnProj(spec, tip, d, { kind: 'spray' });
      }
      AU.whoosh();
    },
    volley(spec, aim, tip) {
      const n = Math.round(spec.count);
      const ctx = CTX;
      for (let i = 0; i < n; i++) {
        after(i * 0.1, () => {
          const a = ctx ? ctx.aim : getAim(), tp = ctx ? ctx.tip.clone() : getTip();
          const d = a.point.clone().sub(tp).normalize(); d.x += rand(-0.03, 0.03); d.y += rand(-0.02, 0.02);
          spawnProj(spec, tp, d, { kind: 'bolt' });
          if (!ctx) st.recoil = Math.max(st.recoil, 0.6);
          if (i) AU.cast(spec.element);
        });
      }
    },
    lob(spec, aim, tip) {
      const n = Math.round(spec.count), g = 22;
      for (let i = 0; i < n; i++) {
        const tgt = aim.target ? aim.target.center.clone() : groundPointOf(aim, 50);
        if (n > 1) tgt.add(new V3(2.6, 0, 0).applyAxisAngle(UP, (i / n) * Math.PI * 2));
        const delta = tgt.clone().sub(tip);
        const T = Math.max(0.45, Math.min(2.4, delta.length() / Math.max(8, spec.speed)));
        const vel = delta.multiplyScalar(1 / T); vel.y += 0.5 * g * T;
        spawnProj(spec, tip, vel, { kind: 'lob', vel, gravity: g, life: T + 0.6 });
      }
    },
    orb(spec, aim, tip) {
      const base = aim.point.clone().sub(tip).normalize();
      const n = Math.round(spec.count);
      for (let i = 0; i < n; i++) spawnProj(spec, tip, base.clone().applyAxisAngle(UP, n > 1 ? (i - (n - 1) / 2) * 0.25 : 0), { kind: 'orb' });
    },
    beam(spec, aim, tip) {
      const dir = aim.point.clone().sub(tip).normalize();
      let len = spec.range;
      if (dir.y < -0.001) len = Math.min(len, -tip.y / dir.y);
      let end = tip.clone().addScaledVector(dir, len);
      const walls = W.propsOnSegment(tip, end, ownerKey(spec));
      let allow = spec.penetrate || 0;
      const bi = walls.findIndex((w) => w.barrier || w.solid);
      if (bi >= 0 && bi < allow) allow = bi; // 魔法の壁と、村やダンジョンの固い壁は、光線でもつらぬけない
      const passed = walls.slice(0, allow);
      if (walls.length > allow) {
        len = walls[allow].t; end = tip.clone().addScaledVector(dir, len); AU.blocked(ap(end));
        if (walls[allow].barrier && walls[allow].prop.game) damageBarrier(walls[allow].prop.game, spec.dmg, end.clone(), spec);
      }
      const [c1, c2] = colorsOf(spec);
      const width = Math.max(0.12, spec.size) * 1.1;
      passed.forEach((w, i) => after(0.02 * i, () => pierceFx(tip.clone().addScaledVector(dir, w.t), spec, i + 1, w.prop)));
      if (passed.length && walls.length > allow) after(0.02 * passed.length, () => popup(end.clone().add(new V3(0, 1, 0)), `${passed.length}枚で停止`, 'pierce-end'));
      if (walls.some((w) => W.isLaneSlab(w.prop))) W.setPierceBoard(passed.filter((w) => W.isLaneSlab(w.prop)).length, spec.name.kanji);
      const hits = [];
      for (const t of targets) {
        if (!t.alive) continue;
        const v = t.center.clone().sub(tip); const along = v.dot(dir);
        if (along < 0 || along > len + t.r) continue;
        const perp = v.addScaledVector(dir, -along).length();
        if (perp < t.r + width * 1.5 + spec.radius * 0.5) hits.push({ t, along });
      }
      hits.sort((a, b) => a.along - b.along);
      beamVisual(tip, end, c1, c2, width, 0.4);
      EF.impact(spec.element, end, 1.8);
      FX.flash(end, c1, 4, 16, 0.3);
      smallBurst(end, spec, 1.4);
      if (spec.radius > 1.5) explode(end, spec.radius, spec.dmg * 0.5, spec, null, { silent: true });
      hits.forEach((h, i) => {
        hitTarget(h.t, spec.dmg, spec, { dir });
        extras(h.t, spec, spec.dmg, h.t.center.clone(), null);
        FX.emit(h.t.center, { count: 20, c1, c2, speed: 6, life: 0.35, size: 0.4, drag: 4 });
      });
      st.shake = Math.max(st.shake, 0.12);
    },
    chain(spec, aim, tip) {
      const first = aim.target || nearestToRay(aim, 0.22, spec.range);
      const [c1, c2] = colorsOf(spec);
      if (!first) {
        const end = aim.point.clone();
        if (aim.dist > spec.range) end.copy(aim.origin).addScaledVector(aim.dir, spec.range);
        lightning(tip, end, c1, c2);
        AU.zap();
        if (end.y < 0.5) smallBurst(end, spec, 1.2);
        return;
      }
      chainRun(tip, first, Math.round(spec.jumps + spec.bounce + spec.chainHit), spec.jumpRange, spec.dmg, spec, new Set());
    },
    rain(spec, aim, tip) {
      const c = groundPointOf(aim, 50);
      const n = Math.round(spec.count);
      const area = spec.area;
      FX.ring(new V3(c.x, 0.06, c.z), colorsOf(spec)[0], area * 0.95, area * 1.05, spec.dur + 0.5);
      for (let i = 0; i < n; i++) {
        after((i * spec.dur) / n + rand(0, 0.05), () => {
          const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * area;
          const tgt = new V3(c.x + Math.cos(a) * r, 0, c.z + Math.sin(a) * r);
          const start = tgt.clone().add(new V3(rand(-3, 3), 24, rand(-3, 3)));
          spawnProj(spec, start, tgt.clone().sub(start), { kind: 'rain', life: 3 });
        });
      }
    },
    pillar(spec, aim, tip) {
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const start = new V3(casterPos().x, 0, casterPos().z).addScaledVector(f, 2.5);
      let end = groundPointOf(aim, 38);
      if (end.distanceTo(start) < 8) end = start.clone().addScaledVector(f, 8);
      const n = Math.round(spec.count);
      const hitSet = new Set();
      for (let i = 0; i < n; i++) {
        const p = start.clone().lerp(end, n > 1 ? i / (n - 1) : 1);
        after(i * 0.07, () => spawnSpike(p, spec, hitSet, i === n - 1 ? 1.25 : 1));
      }
    },
    mist(spec, aim) {
      const c = groundPointOf(aim, 45);
      fields.push({ kind: 'mist', pos: c, radius: spec.radius, t: 0, dur: spec.dur, tickT: 0, spec });
      FX.ring(new V3(c.x, 0.06, c.z), colorsOf(spec)[0], 0.5, spec.radius, 0.5);
      AU.whoosh();
    },
    vortex(spec, aim) {
      const c = groundPointOf(aim, 45);
      fields.push({ kind: 'vortex', pos: c, radius: spec.radius, t: 0, dur: spec.dur, tickT: 0, spec, ang: 0 });
      EF.play('Tornado', c, { scale: spec.radius * 0.32, color: rgbOf(colorsOf(spec)[0]) });
      FX.ring(new V3(c.x, 0.06, c.z), colorsOf(spec)[0], spec.radius * 1.3, 0.5, 0.6);
    },
    nova(spec) {
      const c = new V3(casterPos().x, 0.25, casterPos().z);
      const [c1, c2] = colorsOf(spec);
      fields.push({ kind: 'nova', pos: c, r: 0.5, maxR: spec.radius, speed: spec.speed, hit: new Set(), spec, t: 0 });
      EF.play('SonicBoom', c, { scale: spec.radius * 0.16, color: rgbOf(c1) });
      FX.ring(new V3(c.x, 0.08, c.z), c1, 0.5, spec.radius, spec.radius / spec.speed + 0.15);
      FX.ring(new V3(c.x, 0.1, c.z), c2, 0.5, spec.radius * 0.85, spec.radius / spec.speed + 0.3);
      FX.flash(c.clone().setY(1.5), c1, 6, spec.radius * 2, 0.4);
      st.shake = Math.max(st.shake, 0.2);
    },
  };

  function updateFields(dt) {
    for (let i = fields.length - 1; i >= 0; i--) {
      const f = fields[i];
      const spec = f.spec, [c1, c2] = colorsOf(spec);
      f.t += dt;
      if (f.kind === 'mist') {
        const n = 6;
        for (let k = 0; k < n; k++) {
          const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * f.radius;
          FX.emit(new V3(f.pos.x + Math.cos(a) * r, rand(0.2, 1.5), f.pos.z + Math.sin(a) * r), { count: 1, c1, c2, speed: 0.4, up: 0.6, life: 1.3, size: rand(1.4, 2.6), drag: 1, alpha: 0.32, rainbow: spec.rainbow });
        }
        f.tickT -= dt;
        if (f.tickT <= 0) {
          f.tickT = spec.tick;
          for (const t of targets) {
            if (!t.alive) continue;
            if (Math.hypot(t.center.x - f.pos.x, t.center.z - f.pos.z) < f.radius + t.r * 0.5 && t.center.y < f.radius + 2.5) {
              hitTarget(t, spec.dmg, spec, { noCrit: false });
              if (spec.pull > 0 && !noPush(t, spec)) t.dispV.addScaledVector(f.pos.clone().sub(t.center).setY(0).normalize(), spec.pull * 1.5 * t.mass);
            }
          }
        }
        if (f.t >= f.dur) fields.splice(i, 1);
      } else if (f.kind === 'vortex') {
        f.ang += dt * 6;
        for (let k = 0; k < 8; k++) {
          const a = rand(0, Math.PI * 2), r = rand(0.5, f.radius);
          const p = new V3(f.pos.x + Math.cos(a) * r, rand(0.1, 2.5) + (f.radius - r) * 0.4, f.pos.z + Math.sin(a) * r);
          const tang = new V3(-Math.sin(a), 0.35, Math.cos(a)).addScaledVector(new V3(-Math.cos(a), 0, -Math.sin(a)), 0.7).normalize();
          FX.emit(p, { count: 1, dir: tang, spread: 0, speed: 7, speedVar: 0.2, c1, c2, life: 0.55, size: 0.45, drag: 0.5, rainbow: spec.rainbow });
        }
        for (const t of targets) {
          if (!t.alive) continue;
          const v = f.pos.clone().sub(t.center); v.y = (f.pos.y + 1.5) - t.center.y; const d = v.length();
          if (d < f.radius * 1.6 && !noPush(t, spec)) t.dispV.addScaledVector(v.normalize(), dt * 22 * t.mass * (1 + spec.pull * 0.5));
        }
        f.tickT -= dt;
        if (f.tickT <= 0) {
          f.tickT = spec.tick;
          for (const t of targets) if (t.alive && t.center.distanceTo(f.pos) < f.radius + t.r) hitTarget(t, spec.dmg, spec, { noStatus: true });
          AU.whoosh();
        }
        if (f.t >= f.dur) { explode(f.pos.clone().setY(1), f.radius * 0.8, spec.burst, spec, null); fields.splice(i, 1); }
      } else if (f.kind === 'nova') {
        f.r = Math.min(f.maxR, f.r + f.speed * dt);
        for (let k = 0; k < 24; k++) {
          const a = rand(0, Math.PI * 2);
          FX.emit(new V3(f.pos.x + Math.cos(a) * f.r, rand(0.2, 1.4), f.pos.z + Math.sin(a) * f.r), { count: 1, c1, c2, speed: 1, up: 1, life: 0.4, size: 0.5, drag: 2, rainbow: spec.rainbow });
        }
        for (const t of targets) {
          if (!t.alive || f.hit.has(t)) continue;
          const d = Math.hypot(t.center.x - f.pos.x, t.center.z - f.pos.z);
          if (d - t.r <= f.r && Math.abs(t.center.y - f.pos.y) < 8) {
            f.hit.add(t);
            const dir = t.center.clone().sub(f.pos);
            hitTarget(t, spec.dmg, spec, { dir });
            extras(t, spec, spec.dmg, t.center.clone(), null);
            FX.emit(t.center, { count: 16, c1, c2, speed: 5, life: 0.3, size: 0.4 });
          }
        }
        if (f.r >= f.maxR) fields.splice(i, 1);
      } else if (f.kind === 'special') {
        if (f.update(dt) === false) fields.splice(i, 1);
      }
    }
  }

  // ======================================================================
  //  隠し魔法
  // ======================================================================
  function whiteFlash(color, strength) {
    const el = document.getElementById('flash'); if (!el) return;
    el.style.background = color || '#fff';
    el.style.transition = 'none'; el.style.opacity = String(strength || 0.8);
    requestAnimationFrame(() => { el.style.transition = 'opacity 0.9s ease-out'; el.style.opacity = '0'; });
  }
  // ---- 第24版の隠し魔法で使う、しばらく残る場（時間遅延の球・完全反磁性）----
  // どちらも、放った人の画面でも相手の画面でも同じように置く（相手の画面では spec.remote の人のもの）
  const dilations = []; // { owner, c, R, alive }
  const meissners = []; // { owner, who（その人の的。練習場の自分は null）, R, alive }
  const okey = (v) => (v == null ? null : String(v));
  // そのものの持ち主（自分 'me'・相手の ID・練習用の的は null）
  const targetOwner = (t) => (t.isSummon ? okey(t.ownerKey) : t.isSelf ? 'me' : t.isPlayer ? okey(t.pid) : null);
  // 時間遅延の球の中では、球を張った人以外の時間が 1/5 になる
  function timeK(p, owner) {
    if (!dilations.length) return 1;
    if (CO.on && owner !== 'enemy' && owner != null) return 1; // 仲間の時間遅延は、味方を遅らせない
    for (const d of dilations) if (d.alive && d.owner !== owner && p.distanceTo(d.c) < d.R) return 0.2;
    return 1;
  }
  function meissnerOf(owner) { return meissners.find((m) => m.alive && m.owner === owner) || null; }
  function meissnerPos(m) {
    if (m.owner === 'me') return new V3(player.pos.x, player.pos.y + 1, player.pos.z);
    return m.who && m.who.alive ? m.who.center.clone() : null;
  }
  // 地面に立っているか（大地震が当たる。浮遊水晶・精霊・使い魔・跳んでいる人・反磁性で浮いている人には当たらない）
  function grounded(t) {
    if (t.type === 'floater' || (t.isSummon && (t.kind === 'spirit' || t.kind === 'wisp'))) return false;
    if (t.isPlayer) {
      if (meissnerOf(targetOwner(t))) return false;
      const p = t.isSelf ? player.pos : t.pos;
      return p.y - W.floorAt(p.x, p.z, p.y + 0.5) < 0.35;
    }
    return true;
  }
  // 隠し魔法の当たり方をそろえる（並べたことばの効果は乗せない）
  const MOTH = { shield: 0, until: 0, blocked: 0 }; // 第57版: 灯蛾乱舞の盾（自分の分だけ）
  // 第60版: 灯蛾乱舞の蛾の形（胴体と左右の羽）。羽の絵はその場で描く（前羽・後羽・波の帯・翅脈・目玉模様）。ふちと目玉模様だけが自分で光る
  let mothKitC = null;
  function mothKit() {
    if (mothKitC) return mothKitC;
    const S = 256, cv = (fn) => { const c = document.createElement('canvas'); c.width = c.height = S; fn(c.getContext('2d')); const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t; };
    // 羽の形（左端が付け根・上が頭の向き）
    const fore = (g) => { g.beginPath(); g.moveTo(4, 96); g.bezierCurveTo(60, 50, 160, 22, 246, 30); g.bezierCurveTo(250, 60, 232, 110, 200, 134); g.bezierCurveTo(140, 146, 70, 146, 4, 140); g.closePath(); };
    const hind = (g) => { g.beginPath(); g.moveTo(4, 130); g.bezierCurveTo(80, 128, 160, 136, 172, 170); g.bezierCurveTo(180, 206, 132, 232, 80, 228); g.bezierCurveTo(36, 222, 10, 196, 4, 166); g.closePath(); };
    // 本物の蛾の模様: 付け根から外へ暗くなる黄土色のまだら・波打つ横すじ 2 本・小さな三日月の斑点・ふちの暗い帯と縁毛の市松。光るのは付け根の近くと翅脈だけ
    const wings = (g, glow) => {
      g.clearRect(0, 0, S, S);
      const wavy = (x0, x1, y0, y1, amp, seed) => { g.beginPath(); for (let k = 0; k <= 30; k++) { const u = k / 30, x = x0 + (x1 - x0) * u + Math.sin(u * 23 + seed) * amp * (k % 2 ? 1 : 0.4) + (Math.random() - 0.5) * 3, y = y0 + (y1 - y0) * u; k ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }; // 少しぎざぎざの不規則な線
      [hind, fore].forEach((shape, w) => {
        g.save(); shape(g); g.clip();
        if (!glow) {
          const gr = g.createLinearGradient(0, 0, S, 0);
          if (w) { gr.addColorStop(0, '#5a3e24'); gr.addColorStop(0.3, '#9c7346'); gr.addColorStop(0.62, '#b88f5c'); gr.addColorStop(0.85, '#7d5a36'); gr.addColorStop(1, '#4a321c'); }
          else { gr.addColorStop(0, '#6a4c30'); gr.addColorStop(0.5, '#c4a274'); gr.addColorStop(0.85, '#94704a'); gr.addColorStop(1, '#5a4028'); }
          g.fillStyle = gr; g.fillRect(0, 0, S, S);
          for (let k = 0; k < 1800; k++) { const r = Math.random(); g.fillStyle = r < 0.5 ? 'rgba(255,235,200,0.07)' : 'rgba(45,28,12,0.12)'; g.fillRect(Math.random() * S, Math.random() * S, 1 + Math.random() * 3, 1 + Math.random() * 2); } // 鱗粉のまだら
          g.filter = 'blur(0.8px)'; g.strokeStyle = 'rgba(55,35,18,0.2)'; g.lineWidth = 1; // 翅脈（かすかに）
          for (let k = 0; k < 8; k++) { g.beginPath(); g.moveTo(6, w ? 112 : 150); g.quadraticCurveTo(80, (w ? 70 : 165) + k * (w ? 7 : 9), 250, (w ? 30 : 140) + k * (w ? 14 : 15)); g.stroke(); }
          if (w) { // 前羽の横すじ（内側と外側）と三日月の斑点
            g.strokeStyle = 'rgba(48,30,14,0.6)'; g.lineWidth = 2; wavy(70, 92, 40, 140, 5, 1); wavy(150, 176, 24, 136, 6, 3);
            g.strokeStyle = 'rgba(240,215,170,0.3)'; g.lineWidth = 1.5; wavy(155, 181, 24, 136, 6, 3);
            g.fillStyle = 'rgba(40,24,10,0.7)'; g.beginPath(); g.ellipse(122, 86, 5, 8, 0.3, 0, 6.283); g.fill();
            g.fillStyle = 'rgba(200,170,120,0.6)'; g.beginPath(); g.ellipse(123.5, 84.5, 2, 5, 0.3, 0, 6.283); g.fill();
            g.filter = 'blur(6px)'; g.fillStyle = 'rgba(235,215,180,0.3)'; g.beginPath(); g.ellipse(218, 52, 22, 12, -0.3, 0, 6.283); g.fill(); g.filter = 'blur(0.8px)'; // 羽の先の明るい所
          } else { // 後羽: 淡いすじ 1 本と小さな点
            g.strokeStyle = 'rgba(60,38,18,0.45)'; g.lineWidth = 2.5; wavy(120, 140, 140, 240, 4, 2);
            g.fillStyle = 'rgba(50,30,12,0.55)'; g.beginPath(); g.arc(88, 178, 5, 0, 6.283); g.fill();
          }
          g.filter = 'blur(3px)'; g.lineWidth = 18; g.strokeStyle = 'rgba(50,32,16,0.5)'; shape(g); g.stroke(); g.filter = 'none'; // ふちの暗い帯
          g.setLineDash([3, 5, 2, 6]); g.lineWidth = 3; g.strokeStyle = 'rgba(215,190,150,0.35)'; shape(g); g.stroke(); g.setLineDash([]); // 縁毛（ふちの細かい毛）
        } else {
          g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
          const rg = g.createRadialGradient(0, w ? 110 : 150, 4, 0, w ? 110 : 150, 120); rg.addColorStop(0, 'rgba(255,190,90,0.9)'); rg.addColorStop(1, 'rgba(255,150,40,0)'); // 付け根の近くがぼんやり光る
          g.fillStyle = rg; g.fillRect(0, 0, S, S);
          g.strokeStyle = 'rgba(255,170,70,0.18)'; g.lineWidth = 2; // 翅脈がかすかに光る
          for (let k = 0; k < 8; k++) { g.beginPath(); g.moveTo(6, w ? 112 : 150); g.quadraticCurveTo(80, (w ? 70 : 165) + k * (w ? 7 : 9), 250, (w ? 30 : 140) + k * (w ? 14 : 15)); g.stroke(); }
        }
        g.restore();
      });
    };
    const map = cv((g) => wings(g, false)), glow = cv((g) => wings(g, true));
    const wingGeo = (side) => { const ge = new THREE.PlaneGeometry(0.14, 0.14); ge.rotateX(-Math.PI / 2); ge.translate(0.07, 0, 0); if (side < 0) ge.scale(-1, 1, 1); return ge; };
    const wingMat = new THREE.MeshLambertMaterial({ map, emissiveMap: glow, emissive: new THREE.Color('#ffb060'), emissiveIntensity: 0.8, alphaTest: 0.5, side: THREE.DoubleSide });
    const bodyGeo = new THREE.SphereGeometry(1, 8, 6); bodyGeo.scale(0.016, 0.016, 0.06); bodyGeo.translate(0, 0, 0.012);
    const bodyMat = new THREE.MeshLambertMaterial({ color: '#7a5a3a', emissive: new THREE.Color('#ffa040'), emissiveIntensity: 0.6 });
    mothKitC = { wR: wingGeo(1), wL: wingGeo(-1), wingMat, bodyGeo, bodyMat };
    return mothKitC;
  }
  const cleanSpec = (spec, o) => Object.assign({}, spec, { burn: 0, freeze: 0, corrode: 0, knock: 0, rewind: 0, pulses: 0, pull: 0, chainHit: 0, split: 0, crit: 0, drain: 0 }, o || {});
  // 木や鳥など、いくつもの部品でできた物を片づける（光の玉の材質は色ごとに共有しているので消さない）
  function disposeObj(o) {
    scene.remove(o);
    o.traverse((m) => { if (m.isMesh || m.isPoints) { if (m.geometry) m.geometry.dispose(); if (m.material) m.material.dispose(); } }); // 第40版: 光の粒（Points）も片づける
  }
  // 大地震のひび割れ模様
  let crackTexC = null;
  function crackTex() {
    if (crackTexC) return crackTexC;
    const c = document.createElement('canvas'); c.width = c.height = 1024;
    const g = c.getContext('2d');
    g.lineCap = 'round'; g.lineJoin = 'round';
    const branch = (x, y, a, len, w, depth) => {
      const pts = [[x, y]];
      let px = x, py = y;
      const n = 6 + depth * 2;
      for (let i = 0; i < n; i++) { a += rand(-0.45, 0.45); px += Math.cos(a) * len / n; py += Math.sin(a) * len / n; pts.push([px, py]); }
      const line = (lw, col) => { g.lineWidth = lw; g.strokeStyle = col; g.beginPath(); pts.forEach(([qx, qy], i) => (i ? g.lineTo(qx, qy) : g.moveTo(qx, qy))); g.stroke(); };
      line(w, `rgba(28,16,8,${0.9 - depth * 0.15})`);
      line(Math.max(1, w * 0.35), `rgba(255,${120 + depth * 25},40,${0.9 - depth * 0.15})`);
      if (depth < 3) for (let k = 0; k < 2; k++) if (Math.random() < 0.75) branch(px, py, a + rand(-0.9, 0.9), len * 0.55, w * 0.6, depth + 1);
    };
    for (let i = 0; i < 11; i++) branch(512, 512, (i / 11) * Math.PI * 2 + rand(-0.2, 0.2), rand(300, 470), 5, 0);
    crackTexC = new THREE.CanvasTexture(c); crackTexC.anisotropy = 4;
    return crackTexC;
  }
  // 縁が光る半透明の球（時間遅延）
  function rimSphereMat(color) {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { uT: { value: 0 }, uA: { value: 0 }, uC: { value: new THREE.Color(color) } },
      vertexShader: 'varying vec3 vN; varying vec3 vV; varying vec3 vP; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vP = position; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }',
      fragmentShader: `uniform float uT; uniform float uA; uniform vec3 uC; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){
          float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
          float rings = smoothstep(0.92, 1.0, sin(vP.y * 18.0 - uT * 1.2) * 0.5 + 0.5) * 0.35;
          gl_FragColor = vec4(mix(uC, vec3(1.0), f * 0.5), (0.03 + f * 0.55 + rings * 0.25) * uA);
        }`,
    });
  }
  // ---- 第40版: 世界樹と不死鳥の見た目を作り直した（参考: ゲーム素材/ユグドラシル.jpg・フェニックス.webp・フェニックス２.jpg。絵そのものはゲームに入れない） ----
  // 色の数値を、画面で見える色として扱う（そのままだと白っぽく薄く出る）
  const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
  // 先細りの管（太さ r0 → r1）。曲線の点を通る
  function taperTube(pts, r0, r1, seg, radial) {
    const curve = new THREE.CatmullRomCurve3(pts), geo = new THREE.TubeGeometry(curve, seg, 1, radial, false);
    const pa = geo.attributes.position, P = new V3(), v = new V3();
    for (let i = 0; i <= seg; i++) {
      curve.getPointAt(i / seg, P); const r = r0 + (r1 - r0) * (i / seg);
      for (let j = 0; j <= radial; j++) { const k = i * (radial + 1) + j; v.fromBufferAttribute(pa, k).sub(P).multiplyScalar(r).add(P); pa.setXYZ(k, v.x, v.y, v.z); }
    }
    geo.computeVertexNormals();
    return geo;
  }
  // 光の粒の雲（加算で光る点）。make(i) が [x, y, z, 色] を返す
  function glowPoints(n, size, opacity, make) {
    const pos = [], col = [], c = new THREE.Color();
    for (let i = 0; i < n; i++) { const [x, y, z, hex] = make(i); pos.push(x, y, z); c.set(hex).convertSRGBToLinear(); col.push(c.r, c.g, c.b); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return new THREE.Points(geo, new THREE.PointsMaterial({ size, map: FX.glowTex, vertexColors: true, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  }
  // 世界樹（高さ 20m）。チェック項目: 何本もの筋がねじれ合った幹／四方へ這う根と、地面に光る細い根／
  // 上で大きく広がり、先へ行くほど金色に光る枝／樹冠の中の金の渦（輪と結び目）／てっぺんの金の花のつぼみ／
  // 樹冠の金の光の粒／木を取り巻く青緑の光の渦（左右に広がる帯）
  function makeYggdrasil() {
    const g = new THREE.Group();
    const bark = new THREE.MeshStandardMaterial({ color: lin(0x5c3c24), roughness: 0.85, emissive: lin(0x3a1c08), emissiveIntensity: 1.0 });
    const goldB = new THREE.MeshStandardMaterial({ color: lin(0xd8a040), emissive: lin(0xd08418), emissiveIntensity: 1.1, roughness: 0.45, metalness: 0.3 });
    const goldG = new THREE.MeshBasicMaterial({ color: lin(0xffb040), toneMapped: false, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
    const put = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); if (x != null) m.position.set(x, y, z); g.add(m); return m; };
    // 幹: 中の芯と、ねじれ合う 7 本の筋（2 本は金色に光る）
    put(taperTube([new V3(0, 0, 0), new V3(0, 4, 0), new V3(0, 8, 0), new V3(0, 11.5, 0)], 1.25, 0.75, 8, 9), bark);
    for (let k = 0; k < 7; k++) {
      const a0 = (k / 7) * Math.PI * 2, pts = [];
      for (let i = 0; i <= 12; i++) { const y = i * 0.95, a = a0 + y * 0.32, rr = 1.55 - Math.sin(Math.min(1, y / 11) * Math.PI) * 0.75 + (y > 8 ? (y - 8) * 0.18 : 0); pts.push(new V3(Math.cos(a) * rr, y, Math.sin(a) * rr)); }
      put(taperTube(pts, 0.62, 0.38, 40, 6), k % 3 === 1 ? goldB : bark);
    }
    // 根: 四方へ這う太い根と、地面を光って走る細い根
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + rand(-0.15, 0.15), c = Math.cos(a), s = Math.sin(a), L = rand(5, 7);
      put(taperTube([new V3(c * 1.1, 1.6, s * 1.1), new V3(c * 2.4, 0.7, s * 2.4), new V3(c * L * 0.7, 0.15, s * L * 0.7), new V3(c * L, -0.25, s * L)], 0.7, 0.08, 16, 6), bark);
      for (let j = 0; j < 2; j++) {
        const b = a + (j ? 1 : -1) * rand(0.2, 0.45), L2 = L + rand(1.5, 4);
        put(taperTube([new V3(c * L * 0.5, 0.25, s * L * 0.5), new V3(Math.cos(b) * L2 * 0.75, 0.08, Math.sin(b) * L2 * 0.75), new V3(Math.cos(b) * L2, 0.05, Math.sin(b) * L2)], 0.09, 0.02, 10, 4), goldG);
      }
    }
    // 枝: 幹の上から 8 本。2 本ずつに分かれながら広がり、先ほど金色に光る
    const branch = (p0, dir, len, r, depth) => {
      const mid = p0.clone().addScaledVector(dir, len * 0.5).add(new V3(rand(-0.5, 0.5), rand(0, 0.6), rand(-0.5, 0.5)));
      const end = p0.clone().addScaledVector(dir, len); end.y += len * 0.15;
      put(taperTube([p0, mid, end], r, r * 0.62, 8, depth < 2 ? 6 : 4), depth < 1 ? bark : depth < 2 ? goldB : goldG);
      if (depth >= 3) return;
      const n = depth === 0 ? 3 : 2;
      for (let k = 0; k < n; k++) {
        const d = dir.clone().applyAxisAngle(new V3(0, 1, 0), (k - (n - 1) / 2) * rand(0.5, 0.8)); d.y += rand(0.0, 0.22); d.normalize();
        branch(end, d, len * rand(0.55, 0.7), r * 0.6, depth + 1);
      }
    };
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + rand(-0.2, 0.2), el = rand(0.25, 0.55);
      branch(new V3(Math.cos(a) * 0.9, 10.2 + (k % 3) * 0.7, Math.sin(a) * 0.9), new V3(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)), rand(4.6, 5.6), 0.5, 0);
    }
    // 樹冠の金の渦（傾いた輪と、まん中の結び目）と、てっぺんの金のつぼみ
    const spin = [];
    for (let k = 0; k < 9; k++) { const m = put(new THREE.TorusGeometry(rand(1.2, 3.2), 0.08, 6, 40), goldB, rand(-1.5, 1.5), 12.8 + k * 0.6, rand(-1.5, 1.5)); m.rotation.set(rand(-1.2, 1.2), rand(0, 6), rand(-1.2, 1.2)); }
    for (let k = 0; k < 16; k++) { // 渦巻きの金の糸
      const a = rand(0, Math.PI * 2), r = rand(2.5, 7), cx = Math.cos(a) * r, cz = Math.sin(a) * r, cy = rand(12, 17.5), rr = rand(0.5, 1.1), pts = [];
      for (let i = 0; i <= 14; i++) { const u = i / 14, b = u * Math.PI * 3.2; pts.push(new V3(cx + Math.cos(b + a) * rr * (1 - u * 0.5), cy + u * 1.4, cz + Math.sin(b + a) * rr * (1 - u * 0.5))); }
      put(taperTube(pts, 0.07, 0.02, 28, 4), k % 2 ? goldB : goldG);
    }
    const knot2 = put(new THREE.TorusKnotGeometry(2.6, 0.08, 160, 5, 3, 5), goldG, 0, 13.6, 0); knot2.rotation.x = Math.PI / 2; spin.push(knot2);
    const knot = put(new THREE.TorusKnotGeometry(1.5, 0.12, 140, 6, 2, 3), goldB, 0, 15.6, 0); spin.push(knot);
    const bud = new THREE.Group(); bud.position.set(0, 20.2, 0); bud.scale.setScalar(1.35); g.add(bud);
    const budCore = new THREE.Mesh(new THREE.SphereGeometry(1.0, 16, 12), goldB); budCore.scale.set(1, 1.25, 1); bud.add(budCore);
    for (let k = 0; k < 14; k++) { const a = (k / 14) * Math.PI * 2, row = k % 2, p = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.5, 6), goldB); p.position.set(Math.cos(a) * 0.75, -0.2 + row * 0.55, Math.sin(a) * 0.75); p.rotation.set(Math.sin(a) * (0.7 - row * 0.25), 0, -Math.cos(a) * (0.7 - row * 0.25)); bud.add(p); }
    const budGlow = FX.glowSprite('#ffe6a0', 7); bud.add(budGlow);
    // 樹冠の金の光の粒
    const crownPts = glowPoints(520, 0.55, 0.9, () => { const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * 8, y = 12 + rand(0, 7.5) * (1 - r / 12); return [Math.cos(a) * r, y, Math.sin(a) * r, Math.random() < 0.7 ? (Math.random() < 0.5 ? '#ffb030' : '#ffd070') : '#fff0c0']; });
    g.add(crownPts); spin.push(crownPts);
    // 木を取り巻く青緑の光の渦: 傾けた 2 本の帯（それぞれ回る）
    [-1, 1].forEach((sd) => {
      const tilt = new THREE.Group(); tilt.position.y = 11; tilt.rotation.set(sd * 0.32, 0, sd * 0.22); g.add(tilt);
      const band = glowPoints(700, 0.85, 0.4, (i) => { const a = (i / 700) * Math.PI * 2 * 3 + rand(-0.05, 0.05), r = 9.5 + Math.sin(a * 2.5) * 1.2 + rand(-1, 1); return [Math.cos(a) * r, rand(-1.4, 1.4) + Math.sin(a * 1.5) * 1.2, Math.sin(a) * r, ['#14d8a0', '#28f088', '#18b0e0', '#60ffd8'][i % 4]]; });
      tilt.add(band); spin.push(band);
    });
    const crown = FX.glowSprite('#c88a28', 13); crown.position.y = 15; g.add(crown);
    const aura = FX.glowSprite('#0c8a78', 24); aura.position.y = 11; g.add(aura);
    const base = FX.glowSprite('#fff3b8', 7); base.position.y = 1.5; g.add(base);
    // 足もとの輪（つるが届く範囲 12m）
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x9dff6a, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06; g.add(ring);
    // 同じ材質の部品をまとめて、描く回数を減らす（回す部品と、つぼみ・輪は残す）
    if (MG.Monsters && MG.Monsters.util && MG.Monsters.util.bake) MG.Monsters.util.bake(g, { spin, bud, ring });
    return { g, blobs: spin, ring };
  }
  // 羽根 1 枚の形（+Y へ長さ L・幅 w。先がとがり、curl だけ横に曲がる）
  function featherGeo(L, w, curl) {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.quadraticCurveTo(w * 0.62, L * 0.28, w * 0.42 + curl * 0.3, L * 0.7);
    s.quadraticCurveTo(w * 0.22 + curl * 0.65, L * 0.93, curl, L);
    s.quadraticCurveTo(-w * 0.18 + curl * 0.5, L * 0.86, -w * 0.4 + curl * 0.2, L * 0.64);
    s.quadraticCurveTo(-w * 0.58, L * 0.28, 0, 0);
    return new THREE.ShapeGeometry(s, 5);
  }
  // 羽根を 1 つの形にまとめる。羽根ごとに、根元 → まん中 → 先 の 3 色で色を変える
  function featherSet(list) {
    const pos = [], col = [], v = new V3(), c = new THREE.Color();
    list.forEach(({ L, w, curl, m, cols }) => {
      const geo = featherGeo(L, w, curl || 0).toNonIndexed(), p = geo.attributes.position;
      const C = cols.map((h) => lin(h));
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i); const t = Math.max(0, Math.min(1, v.y / L));
        if (t < 0.5) c.copy(C[0]).lerp(C[1], t * 2); else c.copy(C[1]).lerp(C[2], (t - 0.5) * 2);
        v.applyMatrix4(m); pos.push(v.x, v.y, v.z); col.push(c.r, c.g, c.b);
      }
      geo.dispose();
    });
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return out;
  }
  // 羽根の置き方: 根元 (x, y, z)、翼の面（XZ）の中で向き phi（0 = 後ろ、-π/2 = 外）。lift は面からの持ち上げ
  const featherAt = (x, y, z, phi, lift) => new THREE.Matrix4().makeTranslation(x, y, z)
    .multiply(new THREE.Matrix4().makeRotationY(phi)).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2 + (lift || 0)));
  // 不死鳥（+Z が前）。チェック項目: 大きく広げた翼／根元は赤く、先へ行くほど金色に光る何層もの羽根（雨覆・次列風切・初列風切）／
  // 金色の胸と、炎のような冠羽・曲がったくちばし・光る目／長く流れる尾羽と、先の金の目玉模様／たたんだ足の爪／まわりの光
  function makePhoenix() {
    const g = new THREE.Group();
    const bm = (hex) => new THREE.MeshBasicMaterial({ color: lin(hex), toneMapped: false });
    const featherMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false });
    const add = (geo, mat, x, y, z, parent) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); (parent || g).add(m); return m; };
    // 翼（右の翼を作り、左は鏡に映す）。外へ +X
    const lerp2 = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    const F = [];
    const S = [0, 0.1], Wr = [2.7, 0.25], Tip = [3.5, -0.1];
    for (let i = 0; i < 10; i++) { const u = i / 9, p = lerp2(Wr, Tip, u); F.push({ L: 1.9 + u * 0.55, w: 0.38, curl: 0.12, m: featherAt(p[0], 0, p[1], -0.75 - u * (Math.PI / 2 - 0.65)), cols: ['#c41a0a', '#ff7a12', '#ffe680'] }); } // 初列風切（先の羽根ほど外を向いて長い）
    for (let i = 0; i < 9; i++) { const u = i / 8, p = lerp2(S, Wr, u); F.push({ L: 1.75 + u * 0.25, w: 0.42, curl: 0.06, m: featherAt(p[0] + 0.2, 0.012, p[1] - 0.05, -0.05 - u * 0.55), cols: ['#b0120a', '#ff5a10', '#ffc040'] }); } // 次列風切
    for (let i = 0; i < 13; i++) { const u = i / 12, p = lerp2(S, [3.3, 0.05], u); F.push({ L: 0.95 + u * 0.25, w: 0.34, m: featherAt(p[0] + 0.1, 0.03, p[1], -0.15 - u * 1.1), cols: ['#a01208', '#ff4a10', '#ffb030'] }); } // 雨覆
    for (let i = 0; i < 11; i++) { const u = i / 10, p = lerp2(S, Wr, u); F.push({ L: 0.55, w: 0.28, m: featherAt(p[0] + 0.1, 0.05, p[1] + 0.12, -0.3 - u * 0.5), cols: ['#ff7a1a', '#ffc040', '#fff2a8'] }); } // 前のふちの小さな羽根
    const wingGeo = featherSet(F);
    const wings = [-1, 1].map((sd) => {
      const p = new THREE.Group(); p.position.set(sd * 0.32, 0.12, 0.15); g.add(p);
      const w = new THREE.Mesh(wingGeo, featherMat); w.scale.x = sd; p.add(w);
      [[1.4, -0.7, 2.2], [2.9, -0.9, 2.6], [4.2, -0.8, 2]].forEach(([x, z, s]) => { const gl = FX.glowSprite('#ff8a20', s); gl.position.set(sd * x, 0.05, z); p.add(gl); });
      return p;
    });
    // 胴・金色の胸・首・頭
    add(new THREE.SphereGeometry(0.5, 16, 12), bm(0xff5a10), 0, 0, 0).scale.set(0.62, 0.6, 1.3);
    add(new THREE.SphereGeometry(0.42, 14, 10), bm(0xffb838), 0, -0.06, 0.38).scale.set(0.82, 0.88, 1);
    add(new THREE.CylinderGeometry(0.2, 0.3, 0.65, 10), bm(0xff8a20), 0, 0.32, 0.86).rotation.x = 0.95;
    const bodyF = [];
    for (let row = 0; row < 5; row++) {
      const z = 0.55 - row * 0.3, sc = Math.sqrt(Math.max(0.05, 1 - (z / 0.66) * (z / 0.66)));
      for (let k = -3; k <= 3; k++) {
        const th = k * 0.5 + (row % 2) * 0.25;
        const m = new THREE.Matrix4().makeTranslation(Math.sin(th) * 0.33 * sc, Math.cos(th) * 0.31 * sc, z).multiply(new THREE.Matrix4().makeRotationZ(-th)).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2 + 0.12));
        bodyF.push({ L: 0.5, w: 0.3, m, cols: ['#e8380c', '#ff8a20', '#ffd050'] });
      }
    }
    g.add(new THREE.Mesh(featherSet(bodyF), featherMat));
    const head = new THREE.Group(); head.position.set(0, 0.62, 1.16); g.add(head);
    add(new THREE.SphereGeometry(0.3, 14, 10), bm(0xffa830), 0, 0, 0, head).scale.set(0.9, 0.95, 1.15);
    add(new THREE.ConeGeometry(0.1, 0.42, 8), bm(0xffe080), 0, -0.06, 0.36, head).rotation.x = Math.PI / 2;
    add(new THREE.ConeGeometry(0.05, 0.16, 6), bm(0xffd060), 0, -0.14, 0.53, head).rotation.x = Math.PI;
    [-1, 1].forEach((sd) => { add(new THREE.SphereGeometry(0.055, 8, 6), bm(0xfff6c0), sd * 0.16, 0.06, 0.16, head); add(new THREE.SphereGeometry(0.03, 6, 4), bm(0x3a0800), sd * 0.18, 0.06, 0.2, head); });
    // 冠羽: 頭の後ろへ流れる炎のような羽根（横から見える向き）
    const crestF = [];
    for (let k = 0; k < 6; k++) {
      const m = new THREE.Matrix4().makeTranslation(0, 0.18, -0.05).multiply(new THREE.Matrix4().makeRotationZ((k - 2.5) * 0.12)).multiply(new THREE.Matrix4().makeRotationX(-0.55 - k * 0.12)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2));
      crestF.push({ L: 0.9 + (k % 3) * 0.3, w: 0.26, curl: -0.12, m, cols: ['#ff5a10', '#ffb030', '#fff2a8'] });
    }
    head.add(new THREE.Mesh(featherSet(crestF), featherMat));
    // 長い尾羽（1 本ずつ揺れる）と、先の金の目玉模様
    const tails = [], eyeO = bm(0xffd24a), eyeI = bm(0xc8200a);
    for (let k = -3; k <= 3; k++) {
      const piv = new THREE.Group(); piv.position.set(k * 0.07, -0.05, -0.85); piv.rotation.set(-0.1 - Math.abs(k) * 0.03, k * 0.17, 0); g.add(piv);
      const L = 4.0 - Math.abs(k) * 0.35;
      const t = new THREE.Mesh(featherSet([{ L, w: 0.34, curl: (k % 2 ? 0.35 : -0.35), m: new THREE.Matrix4().makeRotationX(-Math.PI / 2), cols: ['#d8200a', '#ff7a12', '#ffd050'] }]), featherMat); t.rotation.z = (k % 2 ? 1 : -1) * (0.5 + Math.abs(k) * 0.12); piv.add(t);
      const e1 = add(new THREE.CircleGeometry(0.17, 16), eyeO, (k % 2 ? 0.35 : -0.35) * 0.85, 0.02, -L * 0.9, t); e1.rotation.x = -Math.PI / 2; e1.material.side = THREE.DoubleSide;
      const e2 = add(new THREE.CircleGeometry(0.08, 12), eyeI, (k % 2 ? 0.35 : -0.35) * 0.85, 0.03, -L * 0.9, t); e2.rotation.x = -Math.PI / 2; e2.material.side = THREE.DoubleSide;
      tails.push(t);
    }
    // たたんだ足と爪
    const claw = bm(0x6a3008);
    [-1, 1].forEach((sd) => {
      const leg = new THREE.Group(); leg.position.set(sd * 0.16, -0.35, -0.15); leg.rotation.x = 0.9; g.add(leg);
      add(new THREE.CylinderGeometry(0.04, 0.05, 0.45, 6), bm(0xc86a10), 0, -0.22, 0, leg);
      for (let j = -1; j <= 1; j++) add(new THREE.ConeGeometry(0.025, 0.16, 5), claw, j * 0.05, -0.48, 0.05, leg).rotation.x = 2.4;
    });
    const glow = FX.glowSprite('#ff5a10', 6); g.add(glow);
    const core = FX.glowSprite('#ffd070', 2); core.position.z = 0.4; g.add(core);
    const hg = FX.glowSprite('#ffb040', 1.2); hg.position.set(0, 0.62, 1.16); g.add(hg);
    g.scale.setScalar(1.35);
    return { g, wings, tails };
  }
  const bez = (a, b, c, d, u) => {
    const v = 1 - u;
    return a.clone().multiplyScalar(v * v * v).addScaledVector(b, 3 * v * v * u).addScaledVector(c, 3 * v * u * u).addScaledVector(d, u * u * u);
  };
  // 千刃の門の武器（剣・槍・斧）と魔法陣の形。形と材質は、すべての武器で使い回す
  let bladeKitC = null;
  function bladeKit() {
    if (bladeKitC) return bladeKitC;
    const steel = new THREE.MeshStandardMaterial({ color: 0xe4eaf4, emissive: 0x5a7aa8, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.5, flatShading: true });
    const gold = new THREE.MeshStandardMaterial({ color: 0xe8a422, emissive: 0x8a5200, emissiveIntensity: 0.6, roughness: 0.35, metalness: 0.4, flatShading: true });
    const grip = new THREE.MeshStandardMaterial({ color: 0x3a2a40, emissive: 0x1a1020, emissiveIntensity: 1, roughness: 0.7 });
    const glow = new THREE.MeshBasicMaterial({ color: 0xcfe0ff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    // どれも +Y が切っ先（飛んでいく向き）
    const tip = new THREE.ConeGeometry(0.075, 0.32, 4);
    const sword = [[new THREE.BoxGeometry(0.15, 1.5, 0.035), steel, 0.25], [tip, steel, 1.16], [new THREE.BoxGeometry(0.03, 1.3, 0.05), glow, 0.2], [new THREE.BoxGeometry(0.55, 0.09, 0.12), gold, -0.55], [new THREE.BoxGeometry(0.07, 0.4, 0.07), grip, -0.8], [new THREE.OctahedronGeometry(0.07, 0), gold, -1.03]];
    const spear = [[new THREE.CylinderGeometry(0.035, 0.035, 2.3, 6), grip, -0.35], [new THREE.ConeGeometry(0.1, 0.6, 4), steel, 1.1], [new THREE.BoxGeometry(0.3, 0.06, 0.06), gold, 0.78], [new THREE.BoxGeometry(0.02, 0.5, 0.11), glow, 1.05]];
    const axe = [[new THREE.CylinderGeometry(0.04, 0.04, 1.6, 6), grip, -0.2], [new THREE.BoxGeometry(0.55, 0.42, 0.04), steel, 0.5], [new THREE.BoxGeometry(0.1, 0.5, 0.06), gold, 0.5], [new THREE.ConeGeometry(0.06, 0.3, 4), steel, 0.75]];
    axe[1][0].translate(0.3, 0, 0);
    bladeKitC = { parts: [sword, spear, axe], portalGeo: new THREE.PlaneGeometry(1.9, 1.9), coreGeo: new THREE.CircleGeometry(0.55, 24) };
    return bladeKitC;
  }
  // 自分の HP（練習場では MP）を回復する（世界樹・不死鳥）
  function healSelf(hp, mp, at) {
    if (D.on && D.alive) {
      const h = Math.min(hp, D.maxHp - D.hp);
      if (h > 0) { D.hp += h; popup(at || ahead(2.4, -0.4), '+' + Math.round(h), 'heal'); }
    } else if (M.on) {
      if (!M.alive) return;
      const h = Math.min(hp, M.maxHp - M.hp);
      if (h > 0) { M.hp += h; SUP.healed += h; popup(at || ahead(2.4, -0.4), '+' + Math.round(h), 'heal'); }
    } else {
      const h = Math.min(mp, st.mpMax - st.mp);
      if (h > 0) { st.mp += h; popup(at || ahead(2.4, -0.4), 'MP +' + Math.round(h), 'heal'); }
    }
  }

  // objs: 途中で片づける（対戦の開始・終了やチャレンジの開始）ときに、場面から消す物体
  function special(update, objs) {
    (objs || []).forEach((o) => { if (o) o.userData.special = true; });
    fields.push({ kind: 'special', update, objs: objs || [], spec: { colors: ['#fff', '#fff'] } });
  }
  // 効果の場（霧・竜巻・特殊演出）をすべて片づける。演出の物体を残すと、上空に魔法陣や球が残ったままになる
  function clearFields() {
    for (const f of fields) {
      if (f.kind !== 'special') continue;
      for (const o of f.objs) { if (!o) continue; scene.remove(o); if (o.isMesh && o.geometry) o.geometry.dispose(); if (o.material && !o.isSprite) o.material.dispose(); }
    }
    fields.length = 0; meteorCircles = 0;
    dilations.length = 0; meissners.length = 0;
  }
  let meteorCircles = 0; // 上空に出ている流星の魔法陣の数（動作確認用）

  const SECRET = {
    redox(spec, aim, tip) {
      const first = aim.target || nearestToRay(aim, 0.12, 60);
      const cols = (k) => (k % 2 ? ['#4a8bff', '#bfe0ff'] : ['#ff4a4a', '#ffc0a0']);
      if (!first) { lightning(tip, aim.point, '#ff4a4a', '#4a8bff'); lightning(tip, aim.point, '#4a8bff', '#ff4a4a'); return; }
      chainRun(tip, first, 8, 34, 34, Object.assign({}, spec, { chainHit: 0, split: 0, pull: 0, crit: 0.15 }), new Set(), null, cols);
    },
    cumulo(spec, aim) {
      const c = groundPointOf(aim, 50);
      let t = 0, strikeT = 0.6;
      AU.rumble(4.6);
      special((dt) => {
        t += dt;
        for (let k = 0; k < 5; k++) {
          const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * 10;
          FX.emit(new V3(c.x + Math.cos(a) * r, rand(15, 18), c.z + Math.sin(a) * r), { count: 1, c1: '#4a5280', c2: '#8f9ac8', speed: 0.5, life: 1.6, size: rand(4, 7), alpha: 0.28, drag: 1 });
        }
        strikeT -= dt;
        if (strikeT <= 0 && t < 4.4) {
          strikeT = 0.32;
          const cands = targets.filter((x) => x.alive && x !== spec.casterT && !friendly(x, spec) && Math.hypot(x.center.x - c.x, x.center.z - c.z) < 24);
          const tg = cands.length ? cands[(Math.random() * cands.length) | 0] : null;
          const end = tg ? tg.center.clone() : new V3(c.x + rand(-9, 9), 0.1, c.z + rand(-9, 9));
          const top = new V3(end.x + rand(-2, 2), 17, end.z + rand(-2, 2));
          lightning(top, end, '#ffe94a', '#9fd0ff', { life: 0.3, size: 0.7 });
          EF.impact('lightning', end, 3);
          FX.ring(new V3(end.x, 0.08, end.z), '#ffe94a', 0.5, 3.5, 0.35);
          FX.flash(new V3(end.x, 6, end.z), '#cfe6ff', 10, 40, 0.25);
          AU.thunder(ap(end));
          H.feel('lightning', 0.35 * near(end), 0.3, 0.6);
          st.shake = Math.max(st.shake, 0.18);
          if (tg) hitTarget(tg, 30, spec, { dir: new V3(0, -1, 0) });
          else explode(end, 2.5, 22, spec, null, { silent: true });
        }
        return t < 4.8;
      });
    },
    supernova(spec, aim) {
      const p = aim.target ? aim.target.center.clone() : aim.point.clone();
      if (p.y < 2) p.y = 2;
      const star = FX.glowSprite('#fff4d0', 1); star.position.copy(p); scene.add(star);
      const star2 = FX.glowSprite('#ff7a2a', 1); star2.position.copy(p); scene.add(star2);
      let t = 0;
      AU.charge(1.1);
      special((dt) => {
        t += dt;
        const k = Math.min(1, t / 1.1);
        star.scale.setScalar(1 + k * 6 + Math.sin(t * 40) * 0.3); star2.scale.setScalar(2 + k * 12);
        for (let i = 0; i < 8; i++) {
          const d = new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
          const from = p.clone().addScaledVector(d, rand(7, 11));
          FX.emit(from, { count: 1, dir: d.clone().negate(), spread: 0, speed: 10, speedVar: 0.1, drag: 0, c1: '#ffd24a', c2: '#ff5a1f', life: 0.85, size: 0.5 });
        }
        if (t >= 1.1) {
          scene.remove(star); scene.remove(star2);
          explode(p, 19, 230, spec, null, { silent: true }); // 第41版: 4 語になったので、半径 15 → 19m・ダメージ 170 → 230
          FX.emit(p, { count: 500, c1: '#ffffff', c2: '#ffb84a', speed: 36, life: 1.3, size: 1.6, drag: 2.5 });
          FX.ring(new V3(p.x, 0.1, p.z), '#ffd24a', 1, 42, 1.3);
          FX.ring(p.clone(), '#ffffff', 1, 32, 1.0, { vertical: true, lookAt: camera.position.clone() });
          FX.flash(p, '#ffe0a0', 14, 90, 1.0);
          whiteFlash('#fff4d6', 0.9);
          st.shake = 1.1;
          AU.bigBoom();
          return false;
        }
        return true;
      }, [star, star2]);
    },
    horizon(spec, aim) {
      const p = groundPointOf(aim, 45); p.y = 3;
      const hole = new THREE.Mesh(new THREE.SphereGeometry(1.3, 24, 16), new THREE.MeshBasicMaterial({ color: 0x000000 }));
      hole.position.copy(p); scene.add(hole);
      const disk = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshBasicMaterial({ map: FX.ringTex, color: 0xb06bff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      disk.position.copy(p); disk.rotation.x = -Math.PI / 2 + 0.35; scene.add(disk);
      const halo = FX.glowSprite('#7a3cff', 10); halo.position.copy(p); scene.add(halo);
      EF.play('Phantasm', p, { scale: 1.1 });
      let t = 0, tick = 0;
      AU.rumble(3.8); AU.charge(3.5);
      special((dt) => {
        t += dt;
        const grow = Math.min(1, t / 0.5);
        hole.scale.setScalar(grow); disk.scale.setScalar(grow * (1 + Math.sin(t * 5) * 0.05)); disk.rotation.z += dt * 3;
        for (let i = 0; i < 10; i++) {
          const a = rand(0, Math.PI * 2), r = rand(6, 13);
          const from = new V3(p.x + Math.cos(a) * r, p.y + rand(-1.5, 1.5), p.z + Math.sin(a) * r);
          const dir = new V3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(0.8).add(p.clone().sub(from).normalize()).normalize();
          FX.emit(from, { count: 1, dir, spread: 0, speed: 11, drag: 0.3, c1: '#9b5bff', c2: '#ff5ab4', life: 0.8, size: 0.45 });
        }
        for (const tg of targets) {
          if (!tg.alive) continue;
          const v = p.clone().sub(tg.center); const d = v.length();
          if (d < 22 && d > 0.5 && !noPush(tg, spec)) tg.dispV.addScaledVector(v.normalize(), dt * 34 * tg.mass);
        }
        tick -= dt;
        if (tick <= 0) { tick = 0.25; for (const tg of targets) if (tg.alive && tg.center.distanceTo(p) < 6) hitTarget(tg, 9, spec, { noStatus: true, noCrit: true }); }
        st.shake = Math.max(st.shake, 0.06);
        if (t >= 3.6) {
          scene.remove(hole); scene.remove(disk); scene.remove(halo);
          hole.geometry.dispose(); hole.material.dispose(); disk.material.dispose();
          explode(p, 11, 95, spec, null, { silent: true });
          FX.emit(p, { count: 250, c1: '#ffffff', c2: '#b06bff', speed: 22, life: 1, size: 1, drag: 2.5 });
          whiteFlash('#d8c0ff', 0.6);
          AU.bigBoom();
          st.shake = 0.8;
          return false;
        }
        return true;
      }, [hole, disk, halo]);
    },
    aurora(spec, aim) {
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const side = new V3().crossVectors(f, UP).normalize();
      const cp = casterPos().clone();
      const center = new V3(cp.x, 0, cp.z).addScaledVector(f, 22);
      let t = 0;
      AU.secret();
      special((dt) => {
        t += dt;
        for (let i = 0; i < 26; i++) {
          const s = rand(-34, 34);
          const wave = Math.sin(s * 0.15 + t * 1.5) * 5;
          const p = center.clone().addScaledVector(side, s).addScaledVector(f, wave);
          p.y = rand(16, 28);
          const hue = 0.38 + Math.sin(s * 0.05 + t) * 0.12 + (p.y - 16) * 0.012;
          const col = '#' + new THREE.Color().setHSL(hue, 1, 0.55).getHexString();
          FX.emit(p, { count: 1, c1: col, c2: col, speed: 0.3, up: -0.8, life: 1.4, size: rand(1.5, 2.8), alpha: 0.4, drag: 1 });
        }
        return t < 3.2;
      });
      const list = aliveTargets().filter((x) => x !== spec.casterT && x.center.distanceTo(cp) < 50).sort((a, b) => a.center.distanceTo(cp) - b.center.distanceTo(cp));
      const pts = list.length ? list.map((x) => x) : [];
      const n = Math.max(pts.length, 6);
      for (let i = 0; i < n; i++) {
        after(0.6 + i * 0.16, () => {
          const tg = pts[i];
          const end = tg && tg.alive ? tg.center.clone() : new V3(center.x + rand(-18, 18), 0.1, center.z + rand(-10, 10));
          const top = end.clone(); top.y = 30;
          const col = '#' + new THREE.Color().setHSL(0.35 + Math.random() * 0.5, 1, 0.6).getHexString();
          beamVisual(top, end, col, '#ffffff', 0.7, 0.5);
          EF.impact('light', end, 2.5);
          FX.ring(new V3(end.x, 0.08, end.z), col, 0.5, 4, 0.4);
          FX.flash(end, col, 6, 20, 0.3);
          AU.cast('light');
          if (tg && tg.alive) hitTarget(tg, 70, spec, { dir: new V3(0, -1, 0) });
        });
      }
    },
    zero(spec) {
      const c = new V3(casterPos().x, 0.1, casterPos().z);
      FX.ring(c.clone(), '#bff0ff', 1, 32, 0.9);
      EF.impact('ice', c, 8);
      FX.ring(c.clone().setY(0.12), '#ffffff', 1, 26, 1.1);
      whiteFlash('#9fe4ff', 0.45);
      AU.cast('ice'); AU.cast('crystal');
      for (let i = 0; i < 200; i++) {
        const a = rand(0, Math.PI * 2), r = rand(2, 30);
        FX.emit(new V3(c.x + Math.cos(a) * r, rand(0.1, 3), c.z + Math.sin(a) * r), { count: 1, c1: '#dff8ff', c2: '#7fd8ff', speed: 0.5, up: 1.2, life: rand(1, 2.2), size: rand(0.2, 0.5), drag: 1 });
      }
      for (const t of aliveTargets()) {
        if (t === spec.casterT) continue;
        const d = Math.hypot(t.center.x - c.x, t.center.z - c.z);
        if (d > 32) continue;
        after(d / 36, () => {
          if (!t.alive) return;
          if (!noPush(t, spec)) { t.freezeT = 6; t.frozenHard = true; }
          spawnSpike(t.pos.clone(), Object.assign({}, spec, { radius: 0.1, colors: ['#bff0ff', '#ffffff'], size: 1.2 }), new Set(aliveTargets()), 1);
          if (t.isPlayer) hitTarget(t, 42, Object.assign({}, spec, { freeze: 5.2, burn: 0, knock: 0, corrode: 0, rewind: 0, pulses: 0 }), {});
          else hitTarget(t, 42, spec, { noStatus: true });
        });
      }
      st.shake = Math.max(st.shake, 0.3);
    },
    // 消滅領域: 少し離れた場所に透明な球体を生み、その内部を跡形なく消し去る
    erase(spec, aim) {
      const R = 5.5;
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const base = new V3(casterPos().x, 0, casterPos().z);
      let c = aim.target ? aim.target.pos.clone() : aim.point.clone();
      c.y = 0;
      const dist = c.distanceTo(base);
      const aimedSomething = aim.target || aim.ground || aim.dist < (aim.range || 70) - 1;
      if (!aimedSomething || dist < 8 || dist > 26) c = base.clone().addScaledVector(f, 14);
      c.y = W.heightAt(c.x, c.z) + R * 0.45;
      G.lastErase = { x: c.x, y: c.y, z: c.z, r: R };
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        uniforms: { uT: { value: 0 }, uA: { value: 0 } },
        vertexShader: 'varying vec3 vN; varying vec3 vV; varying vec3 vP; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vP = position; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }',
        fragmentShader: `uniform float uT; uniform float uA; varying vec3 vN; varying vec3 vV; varying vec3 vP;
          void main(){
            float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.4);
            float band = 0.5 + 0.5 * sin(vP.y * 7.0 + uT * 3.0) * sin(vP.x * 5.0 - uT * 2.0);
            vec3 col = mix(vec3(0.72, 0.88, 1.0), vec3(1.0), f);
            gl_FragColor = vec4(col, (0.04 + f * 0.8 + band * 0.04) * uA);
          }`,
      });
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), mat);
      sphere.position.copy(c); sphere.scale.setScalar(0.01); sphere.renderOrder = 8;
      scene.add(sphere);
      const core = FX.glowSprite('#dff6ff', 0.1); core.position.copy(c); scene.add(core);
      FX.ring(new V3(c.x, W.heightAt(c.x, c.z) + 0.08, c.z), '#dff6ff', R * 1.4, R, 0.5);
      AU.eraseStart();
      let t = 0, erased = false, closing = false;
      const swallow = () => {
        let n = 0;
        for (const tg of targets) {
          if (!tg.alive) continue;
          if (tg.isPlayer) {
            // 対戦: 球の中にいた相手は消滅（倒れる）
            if (tg !== spec.casterT && tg.center.distanceTo(c) < R + tg.r * 0.3 && hitTarget(tg, 9999, spec, { noStatus: true, noCrit: true }) > 0) { popup(tg.center.clone().add(new V3(0, 1, 0)), '消滅', 'pierce'); n++; }
            continue;
          }
          if (tg.center.distanceTo(c) < R + tg.r * 0.3) {
            if (noPush(tg, spec) || tg.skInv > 0) continue;
            if (spec.rec) spec.rec.add(Math.max(0, tg.hp));
            popup(tg.center.clone().add(new V3(0, 1, 0)), '消滅', 'pierce');
            tg.hp = 0; drawBar(tg);
            killTarget(tg, { quiet: true, to: c });
            n++;
          }
        }
        // 球の中を飛んでいる弾も消える
        for (let i = projs.length - 1; i >= 0; i--) if (projs[i].pos.distanceTo(c) < R && (!CO.on || ownerKey(projs[i].spec) === ownerKey(spec))) removeProj(i);
        return n;
      };
      special((dt) => {
        t += dt;
        mat.uniforms.uT.value = t;
        if (t < 0.5) {
          const k = t / 0.5, e = 1 - Math.pow(1 - k, 3);
          sphere.scale.setScalar(Math.max(0.01, R * e)); mat.uniforms.uA.value = k;
          for (let i = 0; i < 10; i++) {
            const d = new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
            FX.emit(c.clone().addScaledVector(d, R * e + 2), { count: 1, dir: d.clone().negate(), spread: 0, speed: 8, drag: 0, c1: '#dff6ff', c2: '#8fb8ff', life: 0.3, size: 0.25 });
          }
        } else if (!closing) {
          if (!erased) {
            erased = true;
            swallow();
            W.erase(c, R);
            H.feel('vacuum', 0.5 * near(c), 0.6, 0.6);
            FX.flash(c, '#dff6ff', 4, 30, 0.6);
          }
          sphere.scale.setScalar(R * (1 + Math.sin(t * 9) * 0.008));
          core.scale.setScalar(0.6 + Math.sin(t * 13) * 0.2);
          // 内部のものが中心へ吸いこまれていく
          for (let i = 0; i < 8; i++) {
            const d = new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
            FX.emit(c.clone().addScaledVector(d, rand(1, R * 0.95)), { count: 1, dir: d.clone().negate(), spread: 0, speed: 5, drag: 0, c1: '#ffffff', c2: '#8fb8ff', life: 0.45, size: 0.18 });
          }
          if (t >= 1.7) { closing = true; t = 1.7; }
        } else {
          const k = Math.min(1, (t - 1.7) / 0.22);
          sphere.scale.setScalar(Math.max(0.01, R * (1 - k * k)));
          if (k >= 1) {
            swallow();
            scene.remove(sphere); scene.remove(core);
            sphere.geometry.dispose(); mat.dispose();
            AU.eraseEnd();
            EF.play('SonicBoom', c, { scale: 2.4, color: [230, 245, 255] });
            FX.ring(c.clone(), '#ffffff', 0.5, R * 2.2, 0.5, { vertical: true, lookAt: camera.position.clone() });
            FX.ring(new V3(c.x, W.heightAt(c.x, c.z) + 0.1, c.z), '#dff6ff', 0.5, R * 1.8, 0.6);
            FX.emit(c, { count: 120, c1: '#ffffff', c2: '#8fb8ff', speed: 10, life: 0.5, size: 0.3, drag: 3 });
            FX.flash(c, '#ffffff', 8, 40, 0.4);
            whiteFlash('#e8f6ff', 0.35);
            H.feel('vacuum', 0.8 * near(c), 0.5, 0.9);
            return false;
          }
        }
        return true;
      }, [sphere, core]);
    },
    fusion(spec, aim) {
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const start = new V3(casterPos().x, 11, casterPos().z).addScaledVector(f, 22);
      const target = aim.target ? aim.target.center.clone() : groundPointOf(aim, 45).setY(1);
      const sun = FX.glowSprite('#ffd27a', 1), corona = FX.glowSprite('#ff6a1a', 2);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: 0xfff6d8, fog: false, toneMapped: false }));
      [sun, corona, ball].forEach((o) => { o.position.copy(start); scene.add(o); });
      let t = 0;
      AU.charge(1.5);
      special((dt) => {
        t += dt;
        let pos;
        if (t < 1.4) {
          const k = t / 1.4;
          pos = start;
          ball.scale.setScalar(0.3 + k * 2.7); sun.scale.setScalar(4 + k * 16); corona.scale.setScalar(8 + k * 26 + Math.sin(t * 20));
          for (let i = 0; i < 10; i++) {
            const d = new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
            FX.emit(start.clone().addScaledVector(d, 3 + k * 3), { count: 1, dir: d, spread: 0.2, speed: 4, c1: '#ffd24a', c2: '#ff5a1f', life: 0.6, size: 0.7 });
          }
          FX.flash(start, '#ffcf80', 2.5 * k, 35, 0.1);
        } else {
          const k = Math.min(1, (t - 1.4) / 0.7);
          pos = start.clone().lerp(target, k * k);
          trailOf({ colors: ['#ff7a1a', '#ffd24a'], element: 'fire' }, pos, 3, 10);
          if (k >= 1) {
            [sun, corona, ball].forEach((o) => scene.remove(o));
            ball.geometry.dispose(); ball.material.dispose();
            explode(target, 17, 230, Object.assign({}, spec, { burn: Math.max(spec.burn, 2) }), null, { silent: true });
            FX.emit(target, { count: 500, c1: '#ffffff', c2: '#ff9a2a', speed: 34, life: 1.4, size: 1.6, drag: 2.2 });
            FX.ring(new V3(target.x, 0.1, target.z), '#ffb84a', 1, 40, 1.4);
            FX.flash(target, '#ffd8a0', 16, 100, 1.2);
            whiteFlash('#fff1cc', 1);
            st.shake = 1.3;
            AU.bigBoom();
            return false;
          }
        }
        [sun, corona, ball].forEach((o) => o.position.copy(pos));
        return true;
      }, [sun, corona, ball]);
    },
    // ======================== 第24版 ========================
    // 電磁加速砲: 磁場のリングで 0.6 秒ためて、壁も的もすべてつらぬく閃光を一直線に撃つ
    railgun(spec, aim, tip) {
      const t0 = tip.clone();
      const dir = aim.point.clone().sub(t0); if (dir.lengthSq() < 1e-4) dir.copy(aim.dir); dir.normalize();
      const C1 = '#ff4a5a', C2 = '#4a8bff';
      const rings = [0, 1, 2].map((i) => {
        const m = new THREE.Mesh(new THREE.TorusGeometry(0.32 + i * 0.1, 0.03, 6, 36), new THREE.MeshBasicMaterial({ color: i % 2 ? C2 : C1, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
        m.position.copy(t0).addScaledVector(dir, 0.5 + i * 0.5);
        m.quaternion.setFromUnitVectors(new V3(0, 0, 1), dir);
        scene.add(m); return m;
      });
      const S = cleanSpec(spec);
      const rem = !!CTX; // 相手の魔法の再現か（あとで動く処理の中では CTX は使えないので、ここで覚えておく）
      AU.charge(0.6);
      let t = 0, fired = false;
      const fire = () => {
        let len = 100;
        if (dir.y < -0.001) len = Math.min(len, Math.max(2, -t0.y / dir.y));
        const hs = W.solidOnSegment(t0, t0.clone().addScaledVector(dir, len)); if (hs != null) len = Math.max(0.5, hs); // 固い壁では止まる
        const end = t0.clone().addScaledVector(dir, len);
        // 壁・岩・木箱・石柱・魔法の壁: すべてつらぬいて壊す
        W.propsOnSegment(t0, end, ownerKey(spec)).forEach((w) => {
          const p = t0.clone().addScaledVector(dir, w.t);
          if (w.barrier) { if (w.prop.game) damageBarrier(w.prop.game, 400, p, spec); }
          else W.blast(p, 1.6, 400, { crater: false });
          FX.emit(p, { count: 26, c1: '#ffffff', c2: C2, speed: 8, life: 0.4, size: 0.35, drag: 4 });
        });
        // 線の近くにいる的すべて
        for (const tg of targets) {
          if (!tg.alive || tg === spec.casterT) continue;
          const v = tg.center.clone().sub(t0), along = v.dot(dir);
          if (along < 0 || along > len + tg.r) continue;
          if (v.addScaledVector(dir, -along).length() < tg.r + 0.9) hitTarget(tg, 160, S, { dir: dir.clone() });
        }
        beamVisual(t0, end, C1, '#ffffff', 0.95, 0.7);
        beamVisual(t0, end, C2, '#ffffff', 0.4, 0.95, true);
        for (let k = 3, i = 0; k < len; k += 6, i++) { const p = t0.clone().addScaledVector(dir, k); after(k / 400, () => FX.ring(p, i % 2 ? C2 : C1, 0.3, 1.9, 0.35, { vertical: true, lookAt: p.clone().add(dir) })); }
        explode(end, 3, 40, Object.assign({}, S, { destroy: true }), null, { silent: true });
        FX.flash(t0, C1, 6, 22, 0.3); FX.flash(end, '#ffffff', 8, 30, 0.4);
        AU.thunder(ap(t0)); AU.impact('lightning', 4, ap(end));
        H.feel('lightning', 0.9 * near(t0), 0.3, 0.9 * near(t0));
        if (!rem) { whiteFlash('#ffd6dc', 0.3); st.shake = Math.max(st.shake, 0.6); player.kv.addScaledVector(new V3(dir.x, 0, dir.z), -7); }
        else st.shake = Math.max(st.shake, 0.25 * near(t0));
      };
      special((dt) => {
        t += dt;
        rings.forEach((m, i) => {
          m.material.opacity = fired ? Math.max(0, 1 - (t - 0.6) / 0.3) : Math.min(0.95, t / 0.35);
          m.rotation.z += dt * (9 + i * 5) * (i % 2 ? -1 : 1);
          m.scale.setScalar(fired ? 1 + (t - 0.6) * 5 : 1 - 0.18 * Math.sin(t * 34 + i));
        });
        if (!fired) {
          const c = t0.clone().addScaledVector(dir, 0.9);
          FX.emit(c, { count: 3, c1: '#ffffff', c2: Math.random() < 0.5 ? C1 : C2, speed: -3, jitter: 0.9, life: 0.18, size: 0.14, drag: 0 });
          if (t >= 0.6) { fired = true; fire(); }
        }
        if (t >= 0.95) { rings.forEach((m) => { scene.remove(m); m.geometry.dispose(); m.material.dispose(); }); return false; }
        return true;
      }, rings);
    },
    // 大地震: 自分のまわり 25m の大地を3秒揺らし、地面にいる的を 0.5 秒ごとに打つ（合計 120）
    quake(spec) {
      const base = casterPos();
      const c = new V3(base.x, W.heightAt(base.x, base.z), base.z);
      const R = 25, S = cleanSpec(spec);
      const crack = new THREE.Mesh(new THREE.PlaneGeometry(R * 2.1, R * 2.1), new THREE.MeshBasicMaterial({ map: crackTex(), transparent: true, opacity: 0, depthWrite: false }));
      crack.rotation.x = -Math.PI / 2; crack.rotation.z = rand(0, 6); crack.position.set(c.x, c.y + 0.07, c.z);
      scene.add(crack);
      AU.rumble(3.4); AU.impact('earth', 4, ap(c));
      EF.impact('earth', c, 6);
      let t = 0, tick = 0, n = 0;
      special((dt) => {
        t += dt;
        crack.material.opacity = Math.min(1, t / 0.25) * (t > 3 ? Math.max(0, 1 - (t - 3) / 0.6) : 1);
        if (t < 3) {
          // 揺れ: 震源に近いほど強い（相手の大地震でも揺れる）
          const dl = Math.hypot(player.pos.x - c.x, player.pos.z - c.z);
          if (dl < R + 12) st.shake = Math.max(st.shake, 0.32 * Math.max(0.2, 1 - dl / (R + 12)));
          for (let i = 0; i < 7; i++) {
            const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * R;
            const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
            FX.emit(new V3(x, W.heightAt(x, z) + 0.15, z), { count: 1, c1: '#8a6a4a', c2: '#d0b090', speed: 1.5, up: 3, gravity: 9, life: 0.8, size: rand(0.25, 0.6), drag: 0.6 });
          }
        }
        tick -= dt;
        if (tick <= 0 && n < 6) {
          tick = 0.5; n++;
          FX.ring(new V3(c.x, c.y + 0.1, c.z), '#d08a45', 1, R, 0.5);
          FX.ring(new V3(c.x, c.y + 0.12, c.z), '#ffd08a', 1, R * 0.6, 0.4);
          if (n === 1 || n === 4) W.blast(new V3(c.x, c.y + 0.5, c.z), R, 110, { crater: false });
          for (const tg of targets) {
            if (!tg.alive || tg === spec.casterT) continue;
            if (Math.hypot(tg.center.x - c.x, tg.center.z - c.z) > R + tg.r || !grounded(tg)) continue;
            hitTarget(tg, 20, S, { noCrit: true, dir: new V3(0, 1, 0) });
            if (!tg.isPlayer && !noPush(tg, spec)) tg.dispV.y += 2.2 * tg.mass;
          }
          AU.impact('earth', 2.5, ap(c));
        }
        if (t >= 3.6) { scene.remove(crack); crack.geometry.dispose(); crack.material.dispose(); return false; }
        return true;
      }, [crack]);
    },
    // 世界樹: 狙った場所に高さ 20m の大樹。20 秒のあいだ、まわり 12m の的をつるで打ち、近くにいる自分を回復する
    yggdrasil(spec, aim) {
      const p = groundPointOf(aim, 40); p.y = W.heightAt(p.x, p.z);
      const tree = makeYggdrasil();
      tree.g.position.copy(p); tree.g.scale.setScalar(0.01); scene.add(tree.g);
      const S = cleanSpec(spec);
      const DUR = 20, VR = 12, HR = 10;
      FX.ring(new V3(p.x, p.y + 0.08, p.z), '#9dff6a', 0.5, VR, 0.8);
      FX.emit(new V3(p.x, p.y + 0.5, p.z), { count: 80, c1: '#9dff6a', c2: '#fff3b8', speed: 4, up: 6, life: 1.2, size: 0.5, drag: 1 });
      if (AU.summon) AU.summon('spirit', 'light', ap(p));
      AU.rumble(1.2);
      let t = 0, tick = 1.2, healT = 1;
      special((dt) => {
        t += dt;
        const grow = Math.min(1, t / 1.4), e = 1 - Math.pow(1 - grow, 3);
        const fade = t > DUR ? Math.max(0, 1 - (t - DUR) / 1) : 1;
        tree.g.scale.setScalar(Math.max(0.01, e * fade));
        tree.g.rotation.y += dt * 0.03;
        tree.blobs.forEach((b, i) => { b.rotation.y += dt * (0.1 + (i % 3) * 0.05); });
        tree.ring.rotation.z -= dt * 0.15;
        if (grow < 1 && Math.random() < 0.8) FX.emit(new V3(p.x + rand(-2, 2), p.y + 0.3, p.z + rand(-2, 2)), { count: 2, c1: '#8a6a4a', c2: '#9dff6a', speed: 3, up: 4, gravity: 10, life: 0.8, size: 0.35 });
        // 光の葉が舞い落ちる
        if (t < DUR && Math.random() < 0.9) {
          const a = rand(0, Math.PI * 2), r = rand(1, 7);
          FX.emit(new V3(p.x + Math.cos(a) * r, p.y + rand(12, 18) * e, p.z + Math.sin(a) * r), { count: 1, c1: '#c8ff8a', c2: '#fff3b8', speed: 0.3, up: -1.6, life: 2.4, size: rand(0.2, 0.4), drag: 0.3 });
        }
        if (t < DUR && grow >= 1) {
          tick -= dt;
          if (tick <= 0) {
            tick = 1;
            const foes = targets.filter((x) => x.alive && x !== spec.casterT && !friendly(x, spec) && !(x.isPlayer && x.netProt) && Math.hypot(x.center.x - p.x, x.center.z - p.z) < VR + x.r)
              .sort((a, b) => a.center.distanceToSquared(p) - b.center.distanceToSquared(p)).slice(0, 4);
            foes.forEach((x) => {
              const from = new V3(p.x + rand(-1.2, 1.2), p.y + rand(0.4, 2), p.z + rand(-1.2, 1.2));
              lightning(from, x.center.clone(), '#7dff6a', '#ffe680', { life: 0.35, size: 0.35 });
              hitTarget(x, 15, S, { noCrit: true, dir: x.center.clone().sub(p) });
            });
          }
          // 回復: 自分の木の近く（10m）にいるとき
          healT -= dt;
          if (healT <= 0) {
            healT = 1;
            if (!spec.remote && Math.hypot(player.pos.x - p.x, player.pos.z - p.z) < HR) {
              healSelf(6, 8);
              FX.emit(new V3(player.pos.x, player.pos.y + 0.3, player.pos.z), { count: 10, c1: '#9dffb0', c2: '#fff3b8', speed: 0.6, up: 2.5, jitter: 0.7, life: 0.8, size: 0.2, drag: 0.6 });
            }
          }
        }
        if (t >= DUR + 1) { disposeObj(tree.g); return false; }
        return true;
      }, [tree.g]);
    },
    // 巨神像: 目の前に大きな召喚陣を描き、天から光の柱を落として巨神を呼ぶ
    titan(spec, aim) {
      const c = casterPos();
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const p = new V3(c.x + f.x * 5, 0, c.z + f.z * 5);
      const b = W.bound(), r = Math.hypot(p.x, p.z); if (r > b - 3) { p.x *= (b - 3) / r; p.z *= (b - 3) / r; }
      p.y = W.floorAt(p.x, p.z, c.y + 1);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(11, 11), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffcf6a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.rotation.x = -Math.PI / 2; m.position.set(p.x, p.y + 0.07, p.z); scene.add(m);
      const rem = !!CTX;
      AU.charge(0.6);
      let t = 0, spawned = false;
      special((dt) => {
        t += dt;
        m.material.opacity = Math.min(0.95, t / 0.4) * (t > 1.6 ? Math.max(0, 1 - (t - 1.6) / 0.6) : 1);
        m.rotation.z += dt * 1.4; m.scale.setScalar(0.5 + Math.min(1, t / 0.5) * 0.5);
        if (!spawned) FX.emit(new V3(p.x + rand(-4, 4), p.y + 0.2, p.z + rand(-4, 4)), { count: 2, c1: '#ffcf6a', c2: '#ffffff', speed: 0.4, up: 5, life: 0.7, size: 0.35, drag: 0.5 });
        if (!spawned && t >= 0.6) {
          spawned = true;
          beamVisual(new V3(p.x, p.y + 45, p.z), new V3(p.x, p.y, p.z), '#ffcf6a', '#ffffff', 2.6, 0.9);
          FX.flash(new V3(p.x, p.y + 3, p.z), '#ffcf6a', 8, 40, 0.5);
          FX.ring(new V3(p.x, p.y + 0.1, p.z), '#ffcf6a', 0.5, 9, 0.6);
          FX.emit(new V3(p.x, p.y + 0.5, p.z), { count: 70, c1: '#8a6a4a', c2: '#ffcf6a', speed: 8, up: 5, gravity: 14, life: 1, size: 0.45 });
          st.shake = Math.max(st.shake, 0.35 * near(p));
          if (AU.summon) AU.summon('golem', spec.element, ap(p));
          if (!rem && st.running) spawnSummon('titan', spec, p); // 相手の巨神は、相手から届く状態で出す
        }
        if (t >= 2.2) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); return false; }
        return true;
      }, [m]);
      if (!CTX) popup(ahead(2.5, 0.1), '巨神を召喚', 'ward');
    },
    // 不死鳥: 前へ飛び立ち、大きく旋回して戻ってくる。通り道の的を焼き、戻ったら回復
    phoenix(spec, aim) {
      const c0 = casterPos().clone();
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const side = new V3(-f.z, 0, f.x);
      const start = new V3(c0.x, c0.y + 2.2, c0.z).addScaledVector(f, 1.5);
      // 狙った方向へまっすぐ 36m 飛び（1.3 秒）、大きく旋回して戻ってくる（1.9 秒）
      const F = start.clone().addScaledVector(f, 36);
      const Q1 = F.clone().addScaledVector(f, 14).addScaledVector(side, 13); Q1.y += 1.5;
      const Q2 = start.clone().addScaledVector(f, 10).addScaledVector(side, 18); Q2.y += 1.5;
      const bird = makePhoenix(); bird.g.position.copy(start); scene.add(bird.g);
      const S = cleanSpec(spec, { burn: 2 });
      const hit = new Set(spec.casterT ? [spec.casterT] : []);
      const caster = CTX ? CTX.casterT : null, rem = !!CTX;
      const back = () => (rem ? (caster && caster.alive ? caster.center.clone() : c0.clone().setY(c0.y + 1)) : new V3(player.pos.x, player.pos.y + 1.2, player.pos.z));
      const T1 = 1.3, DUR = 3.2;
      const at = (tt) => {
        if (tt <= T1) { const u = tt / T1; return start.clone().lerp(F, u * (2 - u) * 0.15 + u * 0.85); }
        return bez(F, Q1, Q2, back(), Math.min(1, (tt - T1) / (DUR - T1)));
      };
      AU.cast('fire'); AU.playSample('fire_wind', { vol: 0.6, rate: 0.8, dur: 1.6 });
      let t = 0;
      special((dt) => {
        t += dt;
        const u = Math.min(1, t / DUR), P3 = back();
        const pos = at(t), nxt = at(Math.min(DUR, t + 0.06));
        bird.g.position.copy(pos);
        if (nxt.distanceToSquared(pos) > 1e-4) bird.g.lookAt(nxt);
        const flap = 0.45 + Math.sin(t * 11) * 0.6; // V 字に持ち上げて羽ばたく（後ろから見ても翼の形がわかる）
        bird.wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * flap; });
        bird.tails.forEach((tl, i) => { tl.rotation.y = Math.sin(t * 9 + i) * 0.15; });
        FX.emit(pos, { count: 3, c1: '#ff4a10', c2: '#ffb030', speed: 1.2, up: 0.5, jitter: 0.8, life: 0.5, size: 0.45, drag: 1.5 });
        if (Math.random() < 0.5) FX.emit(pos, { count: 1, c1: '#fff0b0', c2: '#ff7a1a', speed: 2, up: 1.5, life: 0.9, size: 0.25, gravity: 3 });
        for (const tg of targets) {
          if (!tg.alive || hit.has(tg) || friendly(tg, spec)) continue;
          if (Math.hypot(tg.center.x - pos.x, tg.center.z - pos.z) < 2.4 + tg.r && Math.abs(tg.center.y - pos.y) < 3.5) {
            hit.add(tg);
            hitTarget(tg, 50, S, { dir: nxt.clone().sub(pos) });
            FX.emit(tg.center, { count: 30, c1: '#ff6a1a', c2: '#ffd24a', speed: 6, up: 2, life: 0.5, size: 0.5, drag: 3 });
            AU.impact('fire', 2, ap(tg.center));
          }
        }
        if (u >= 1) {
          disposeObj(bird.g);
          FX.ring(new V3(P3.x, P3.y - 1.1, P3.z), '#ff9a3a', 0.4, 4, 0.5);
          FX.emit(P3, { count: 60, c1: '#ff6a1a', c2: '#fff0b0', speed: 3, up: 3, jitter: 0.8, life: 0.9, size: 0.4, drag: 1.2 });
          FX.flash(P3, '#ffb040', 4, 12, 0.35);
          if (!spec.remote) { healSelf(60, 40, ahead(2.5, -0.2)); whiteFlash('#ffb060', 0.2); }
          return false;
        }
        return true;
      }, [bird.g]);
    },
    // 第57版: 灯蛾乱舞。光る蛾の群れを放つ（「蛾とランタン」の群れの考え方。コードは使っていない）
    //  蛾は 1 匹ずつ役目を持ち、その場所へ向かう: 盾（自分のまわりを回る。受けるダメージを 8 回まで約半分にする）／ まとわりつく（狙った場所の近くの敵を 8 秒削る）／ 灯す（草原で敵がいなければ、消えた灯籠へ飛んでいって灯す）
    moths(spec, aim) {
      const c0 = casterPos().clone(), rem = !!CTX, caster = CTX ? CTX.casterT : null;
      const goal = groundPointOf(aim, 30); goal.y = W.heightAt(goal.x, goal.z) + 1.4;
      const N = 260, NS = 70, DUR = 9, S = cleanSpec(spec, {});
      const G = W.makeGlowPoints(N); scene.add(G.pts);
      // 第60版: 1 匹ずつ胴体と左右の羽を持つ（羽ばたき・飛ぶ向き・傾き）。光の点は腹の灯りとして小さく、ゆっくり明滅する
      const K = mothKit(), body = new THREE.InstancedMesh(K.bodyGeo, K.bodyMat, N), wR = new THREE.InstancedMesh(K.wR, K.wingMat, N), wL = new THREE.InstancedMesh(K.wL, K.wingMat, N), mg = new THREE.Group();
      [body, wR, wL].forEach((m) => { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mg.add(m); });
      const tint = new THREE.Color();
      for (let i = 0; i < N; i++) { tint.setHSL(0.07 + Math.random() * 0.06, 0.25, 0.82 + Math.random() * 0.16); wR.setColorAt(i, tint); wL.setColorAt(i, tint); }
      scene.add(mg);
      const D3 = new THREE.Object3D(), flap = new Float32Array(N), fq = new Float32Array(N), yaw = new Float32Array(N), jit = new Float32Array(N * 3), jitT = new Float32Array(N);
      const P = G.pos, V = new Float32Array(N * 3), ph = new Float32Array(N), tgt = new Array(N).fill(null), gone = new Uint8Array(N);
      const f = aim.dir.clone().normalize();
      for (let i = 0; i < N; i++) {
        ph[i] = Math.random() * 6.283; flap[i] = Math.random() * 6.283; fq[i] = 9 + Math.random() * 5; yaw[i] = Math.atan2(-f.x, -f.z);
        P.set([c0.x + f.x * 0.8 + rand(-0.3, 0.3), c0.y + 1.3 + rand(-0.3, 0.3), c0.z + f.z * 0.8 + rand(-0.3, 0.3)], i * 3);
        const s = rand(8, 20); V.set([f.x * s + rand(-5, 5), f.y * s + rand(-1, 5), f.z * s + rand(-5, 5)], i * 3);
      }
      const center = () => (rem ? (caster && caster.alive ? caster.center : new V3(c0.x, c0.y + 1.1, c0.z)) : new V3(player.pos.x, player.pos.y + 1.1, player.pos.z));
      if (!rem) { MOTH.shield = 8; MOTH.until = st.time + DUR; }
      let foes = [], reT = 0, tickT = 0.5, t = 0, lantern = -1;
      const pick = () => {
        foes = targets.filter((tg) => tg.alive && tg !== spec.casterT && !friendly(tg, spec) && !tg.isProp && Math.hypot(tg.center.x - goal.x, tg.center.z - goal.z) < 30)
          .sort((a, b) => Math.hypot(a.center.x - goal.x, a.center.z - goal.z) - Math.hypot(b.center.x - goal.x, b.center.z - goal.z)).slice(0, 6);
        for (let i = NS; i < N; i++) tgt[i] = foes.length ? foes[i % foes.length] : null;
        lantern = -1;
        if (!foes.length && W.stage === 'field' && W.lanterns) { let bd = 30; W.lanterns().forEach((q, j) => { const d = Math.hypot(q.x - goal.x, q.z - goal.z); if (!q.lit && d < bd) { bd = d; lantern = j; } }); }
      };
      pick();
      AU.cast('light'); AU.playSample('converge', { vol: 0.35, rate: 1.4 });
      FX.flash(new V3(c0.x, c0.y + 1.3, c0.z).addScaledVector(f, 1), '#ffe0a0', 4, 10, 0.25);
      special((dt) => {
        t += dt; reT -= dt; tickT -= dt;
        if (reT <= 0) { reT = 0.6; pick(); }
        const cc = center(), end = t > DUR - 0.8, fade = end ? Math.max(0, (DUR - t) / 0.8) : Math.min(1, t / 0.25);
        const shieldN = rem ? NS : Math.round((NS * Math.max(0, MOTH.shield)) / 8);
        const L = lantern >= 0 ? W.lanterns()[lantern] : null;
        let atLantern = 0;
        for (let i = 0; i < N; i++) {
          const j = i * 3, a = ph[i] + t * (i % 2 ? 2.6 : -2.6);
          let tx = P[j], ty = P[j + 1], tz = P[j + 2], k = 0, dmp = 1.5;
          if (i < NS && i >= shieldN && !gone[i]) { gone[i] = 1; V[j] += rand(-8, 8); V[j + 1] += rand(2, 7); V[j + 2] += rand(-8, 8); } // 盾が 1 回防ぐごとに、何匹か散っていく
          if (end || gone[i]) { V[j + 1] += 3 * dt; dmp = 0.8; }
          else if (i < NS) { const r = 1.5 + (i % 5) * 0.2; tx = cc.x + Math.cos(a) * r; tz = cc.z + Math.sin(a) * r; ty = cc.y - 0.9 + ((i * 7) % 10) * 0.12 + Math.sin(t * 3 + ph[i]) * 0.15; k = 16; dmp = 5; }
          else if (tgt[i] && tgt[i].alive) { const tg = tgt[i], r = tg.r + 0.45 + (i % 4) * 0.22, b = ph[i] + t * 4.5; tx = tg.center.x + Math.cos(b) * r; tz = tg.center.z + Math.sin(b) * r; ty = tg.center.y + Math.sin(ph[i] * 3 + t * 4) * Math.max(0.5, tg.r * 0.8); k = 8; dmp = 2.6; }
          else if (L) { const b = ph[i] + t * 3; tx = L.x + Math.cos(b) * 0.8; ty = L.y + Math.sin(b * 1.7) * 0.4; tz = L.z + Math.sin(b) * 0.8; k = 5; dmp = 2.2; if (Math.hypot(P[j] - L.x, P[j + 2] - L.z) < 1.5) atLantern++; }
          else { const r = 1.5 + (i % 7) * 0.35, b = ph[i] + t * 2; tx = goal.x + Math.cos(b) * r; tz = goal.z + Math.sin(b) * r; ty = goal.y + Math.sin(b * 1.3) * 0.8; k = 4; dmp = 2; }
          // 蛾らしく、細かくジグザグにふらつく（0.15〜0.35 秒ごとに向きが変わる）
          if ((jitT[i] -= dt) <= 0) { jitT[i] = rand(0.15, 0.35); jit[j] = rand(-1, 1); jit[j + 1] = rand(-0.7, 1); jit[j + 2] = rand(-1, 1); }
          const jk = gone[i] || end ? 4 : 9;
          V[j] += ((tx - P[j]) * k - V[j] * dmp + jit[j] * jk) * dt; V[j + 1] += ((ty - P[j + 1]) * k - V[j + 1] * dmp + jit[j + 1] * jk) * dt; V[j + 2] += ((tz - P[j + 2]) * k - V[j + 2] * dmp + jit[j + 2] * jk) * dt;
          P[j] += V[j] * dt; P[j + 1] += V[j + 1] * dt; P[j + 2] += V[j + 2] * dt;
          const al = fade * (gone[i] ? Math.max(0, 1 - V[j + 1] * 0.05) : 1);
          // 腹の灯り（ゆっくり明滅）
          G.size[i] = (0.07 + 0.035 * Math.sin(t * 2.2 + ph[i] * 5)) * (i < NS ? 1.1 : 1);
          // 羽ばたき・飛ぶ向き（ゆっくり向きを変える）・上り下りの傾き
          const sp2 = Math.hypot(V[j], V[j + 2]);
          if (sp2 > 0.3) { let dy = Math.atan2(-V[j], -V[j + 2]) - yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); yaw[i] += dy * Math.min(1, dt * 9); }
          flap[i] += dt * fq[i] * 6.283 * (V[j + 1] > 1 ? 1.25 : 1);
          const fa = 0.3 + 0.8 * Math.sin(flap[i]), sc = Math.max(0.02, al) * (i < NS ? 0.8 : 1);
          D3.position.set(P[j], P[j + 1], P[j + 2]); D3.rotation.set(Math.max(-0.7, Math.min(0.7, Math.atan2(V[j + 1], sp2 + 0.5))), yaw[i], Math.sin(flap[i] * 0.5) * 0.08, 'YXZ'); D3.scale.setScalar(sc);
          D3.updateMatrix(); body.setMatrixAt(i, D3.matrix);
          D3.rotation.z += fa; D3.updateMatrix(); wR.setMatrixAt(i, D3.matrix);
          D3.rotation.z -= fa * 2; D3.updateMatrix(); wL.setMatrixAt(i, D3.matrix);
          if (Math.random() < 0.0025 * fade) FX.emit(new V3(P[j], P[j + 1], P[j + 2]), { count: 2, c1: '#ffe0a0', c2: '#fff6d0', speed: 0.3, life: 1.0, size: 0.07, drag: 2.5, gravity: -1.2 }); // 鱗粉がこぼれる
          if (i % 3 === 0) { G.col[j] = 0.85 * al; G.col[j + 1] = 1.0 * al; G.col[j + 2] = 0.75 * al; } else { G.col[j] = 1.0 * al; G.col[j + 1] = 0.82 * al; G.col[j + 2] = 0.5 * al; }
        }
        // 灯籠に十分集まったら、灯す（自分の魔法のときだけ。仲間の画面には 'lan' で届く）
        if (L && !rem && atLantern > 20) { lanternHit(new V3(L.x, L.y, L.z), 1, spec); lantern = -1; reT = 0; }
        // まとわりついた蛾の数に合わせて、0.5 秒ごとに削る
        if (tickT <= 0 && !end) {
          tickT = 0.5;
          foes.forEach((tg) => {
            if (!tg.alive) return;
            let n = 0; for (let i = NS; i < N; i++) if (tgt[i] === tg && Math.hypot(P[i * 3] - tg.center.x, P[i * 3 + 1] - tg.center.y, P[i * 3 + 2] - tg.center.z) < tg.r + 1.8) n++;
            if (n < 4) return;
            hitTarget(tg, 5 + 7 * Math.min(1, n / 30), S, { noCrit: true });
            if (Math.random() < 0.5) FX.emit(tg.center, { count: 6, c1: '#ffe0a0', c2: '#fff6d0', speed: 2, life: 0.4, size: 0.25 });
          });
        }
        G.mat.uniforms.uScale.value = W.pointScale(); G.flush();
        [body, wR, wL].forEach((m) => { m.instanceMatrix.needsUpdate = true; });
        if (t >= DUR) { scene.remove(G.pts); G.pts.geometry.dispose(); G.mat.dispose(); scene.remove(mg); [body, wR, wL].forEach((m) => m.dispose()); if (!rem && MOTH.until <= st.time + 0.05) MOTH.shield = 0; return false; }
        return true;
      }, [G.pts, mg]);
    },
    // 時間遅延: 狙った場所に半径 10m の時の球を 8 秒張る（中では、張った人以外の時間が 1/5）
    dilation(spec, aim) {
      const c = groundPointOf(aim, 40); c.y = W.heightAt(c.x, c.z) + 1.2;
      const R = 10, DUR = 8;
      const d = { owner: okey(ownerKey(spec)), c: c.clone(), R, alive: true };
      dilations.push(d);
      const mat = rimSphereMat('#a8a2ff');
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 28), mat); sphere.position.copy(c); sphere.scale.setScalar(0.01); sphere.renderOrder = 8;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(R * 2, R * 2), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x7af0e0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      face.rotation.x = -Math.PI / 2; face.position.set(c.x, c.y - 1.12, c.z);
      // 時計の針（長針と短針）
      const hands = new THREE.Group(); hands.position.set(c.x, c.y - 1.1, c.z);
      const handMat = new THREE.MeshBasicMaterial({ color: 0xdff8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.04, R * 0.85), handMat); hl.position.z = R * 0.42; const hlP = new THREE.Group(); hlP.add(hl); hands.add(hlP);
      const hs = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.04, R * 0.5), handMat); hs.position.z = R * 0.25; const hsP = new THREE.Group(); hsP.add(hs); hands.add(hsP);
      const rings = [0, 1, 2].map((i) => {
        const m = new THREE.Mesh(new THREE.TorusGeometry(R * 0.985, 0.05, 6, 80), new THREE.MeshBasicMaterial({ color: i === 1 ? 0x7af0e0 : 0xa8a2ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
        m.position.copy(c); m.rotation.set(i * 1.05, i * 0.7, 0); return m;
      });
      [sphere, face, hands, ...rings].forEach((o) => scene.add(o));
      AU.cast('time'); AU.playSample('chant_b', { vol: 0.55, rate: 0.55, dur: 2.2 }); AU.playSample('converge', { vol: 0.4, rate: 0.6 });
      let t = 0;
      special((dt) => {
        t += dt;
        const k = t < 0.5 ? t / 0.5 : t > DUR ? Math.max(0, 1 - (t - DUR) / 0.5) : 1;
        sphere.scale.setScalar(Math.max(0.01, R * (t < 0.5 ? 1 - Math.pow(1 - k, 3) : 1)));
        mat.uniforms.uT.value = t; mat.uniforms.uA.value = k;
        face.material.opacity = k * 0.45; handMat.opacity = k * 0.7; face.rotation.z -= dt * 0.05;
        hlP.rotation.y -= dt * 0.9; hsP.rotation.y -= dt * 0.08;
        rings.forEach((m, i) => { m.material.opacity = k * 0.6; m.rotation.y += dt * 0.12 * (i % 2 ? -1 : 1); m.rotation.x += dt * 0.05; });
        // ゆっくり漂う光の粒
        if (t < DUR && Math.random() < 0.8) {
          const v = new V3(rand(-1, 1), rand(-0.5, 1), rand(-1, 1)).normalize().multiplyScalar(rand(1, R * 0.95));
          FX.emit(c.clone().add(v), { count: 1, c1: '#a8a2ff', c2: '#7af0e0', speed: 0.15, life: 1.8, size: rand(0.15, 0.35), drag: 0.2 });
        }
        d.alive = t < DUR;
        if (t >= DUR + 0.5) {
          d.alive = false; const i = dilations.indexOf(d); if (i >= 0) dilations.splice(i, 1);
          [sphere, face, ...rings].forEach((o) => { scene.remove(o); o.geometry.dispose(); o.material.dispose(); });
          disposeObj(hands);
          return false;
        }
        return true;
      }, [sphere, face, hands, ...rings]);
    },
    // 完全反磁性: 15 秒のあいだ少し浮かび、まわり 3m に入った相手の弾をはね返し、近づいた敵を押し返す
    meissner(spec) {
      const owner = okey(ownerKey(spec)), isMe = owner === 'me';
      const who = CTX ? CTX.casterT : selfT;
      meissners.forEach((x) => { if (x.owner === owner) x.alive = false; }); // かけ直したら、前のものは消える
      const m = { owner, who, R: 3, alive: true };
      meissners.push(m);
      const S = cleanSpec(spec, { knock: 1.2 });
      const g = new THREE.Group(); scene.add(g);
      const ring = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 6.4), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x9fe4ff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = -1.5; g.add(ring);
      const iceMat = new THREE.MeshStandardMaterial({ color: 0xdff8ff, emissive: 0x7fd8ff, emissiveIntensity: 0.9, flatShading: true, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.9 });
      const orbit = new THREE.Group(); g.add(orbit);
      for (let k = 0; k < 6; k++) { const s = new THREE.Mesh(new THREE.OctahedronGeometry(isMe ? 0.09 : 0.16, 0), iceMat); const a = (k / 6) * Math.PI * 2; s.position.set(Math.cos(a) * (isMe ? 1.0 : 1.35), isMe ? -1.0 : 0, Math.sin(a) * (isMe ? 1.0 : 1.35)); s.scale.y = 1.6; orbit.add(s); }
      let shell = null;
      const lines = [];
      if (!isMe) {
        shell = makeWardMesh(1.7, 0xbff0ff); g.add(shell);
        [0xff4a5a, 0x4a8bff].forEach((col, i) => { const l = new THREE.Mesh(new THREE.TorusGeometry(m.R, 0.035, 6, 60), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })); l.rotation.y = i * Math.PI / 2; g.add(l); lines.push(l); });
      }
      AU.cast('ice'); if (AU.barrier) AU.barrier('ice', 'sphere', null);
      if (isMe) popup(ahead(2.5, 0.1), '完全反磁性 15秒', 'ward');
      let t = 0, tick = 0.3;
      special((dt) => {
        t += dt;
        const pos = meissnerPos(m);
        if (!m.alive || t >= 15 || !pos) { m.alive = false; const i = meissners.indexOf(m); if (i >= 0) meissners.splice(i, 1); disposeObj(g); return false; }
        g.position.copy(pos);
        const blink = t > 13 ? 0.5 + 0.5 * Math.sin(t * 20) : 1;
        orbit.rotation.y += dt * 2.2; ring.rotation.z += dt * 1.5; ring.material.opacity = 0.55 * blink;
        if (shell) { shell.material.uniforms.uTime.value = t; shell.material.uniforms.uAlpha.value = 0.75 * blink; }
        lines.forEach((l, i) => { l.rotation.x += dt * (1.2 + i * 0.4); l.material.opacity = 0.5 * blink; });
        if (Math.random() < 0.5) FX.emit(pos.clone().add(new V3(rand(-1, 1), -1.2, rand(-1, 1))), { count: 1, c1: '#dff8ff', c2: '#7fd8ff', speed: 0.3, up: 0.8, life: 0.8, size: 0.15, drag: 1 });
        // 近づいた敵を押し返す（練習場の的・召喚獣・相手）
        tick -= dt;
        if (tick <= 0) {
          tick = 0.5;
          for (const tg of targets) {
            if (!tg.alive || tg === who || targetOwner(tg) === owner || friendly(tg, spec) || (tg.isPlayer && tg.netProt)) continue;
            const v = tg.center.clone().sub(pos); v.y = 0; const dd = v.length();
            if (dd < m.R + tg.r) {
              if (dd > 1e-3) v.multiplyScalar(1 / dd); else v.set(1, 0, 0);
              hitTarget(tg, 8, S, { dir: v, noCrit: true });
              beamVisual(pos.clone().addScaledVector(v, 1.2), tg.center.clone(), '#7fd8ff', '#ffffff', 0.06, 0.18, true);
            }
          }
        }
        return true;
      }, [g]);
    },
    // 千刃の門: 背後から左右の空中に鋼の魔法陣を 14 個開き、剣・槍・斧を 2.6 秒のあいだ撃ち続ける
    blades(spec, aim) {
      const rem = !!CTX, owner = okey(ownerKey(spec));
      const base = casterPos().clone();
      const f = aim.dir.clone(); f.y = 0; if (f.lengthSq() < 1e-4) f.set(0, 0, -1); f.normalize();
      const side = new V3(-f.z, 0, f.x);
      // ねらい: ねらった相手（いなければ視線の近くの相手）を追う。いなければ、ねらった地面
      const focus = aim.target || nearestToRay(aim, 0.3, 80);
      const fixed = aim.target ? aim.target.center.clone() : groundPointOf(aim, 60).setY(0.8);
      const S = cleanSpec(spec);
      const root = new THREE.Group(); scene.add(root);
      const gm = bladeKit();
      // 魔法陣: 背中側から左右へ、扇のように並べる
      const portalMat = new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xcfe0ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const coreMat = new THREE.MeshBasicMaterial({ color: 0xfff1c0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const portals = [];
      const N = 14;
      for (let i = 0; i < N; i++) {
        const u = N > 1 ? i / (N - 1) : 0.5;
        const lat = (u - 0.5) * 13 + rand(-0.4, 0.4);
        const back = 1.6 - Math.abs(u - 0.5) * 3.2 + rand(-0.3, 0.3); // まん中ほど後ろ、はしほど横
        const up = 2.6 + (i % 3) * 1.25 + rand(-0.3, 0.3);
        const p = base.clone().addScaledVector(f, -back).addScaledVector(side, lat); p.y = base.y + up;
        const g = new THREE.Group(); g.position.copy(p); root.add(g);
        const ring = new THREE.Mesh(gm.portalGeo, portalMat); g.add(ring);
        const core = new THREE.Mesh(gm.coreGeo, coreMat); core.position.z = 0.02; g.add(core);
        g.lookAt(p.clone().addScaledVector(f, 10));
        g.scale.setScalar(0.01);
        portals.push({ g, ring, open: 0.05 + i * 0.025 + rand(0, 0.06) });
      }
      const weapons = [];
      const launch = () => {
        const pt = portals[(Math.random() * portals.length) | 0];
        const from = pt.g.position.clone();
        const dest = (focus && focus.alive ? focus.center.clone() : fixed.clone()).add(new V3(rand(-1.3, 1.3), rand(-0.5, 0.8), rand(-1.3, 1.3)));
        const dir = dest.sub(from).normalize();
        const kind = (Math.random() * 3) | 0;
        const m = new THREE.Group();
        gm.parts[kind].forEach(([geo, mat, y]) => { const mm = new THREE.Mesh(geo, mat); mm.position.y = y; m.add(mm); });
        m.position.copy(from); m.quaternion.setFromUnitVectors(UP, dir); m.scale.setScalar(1.4);
        root.add(m);
        weapons.push({ m, pos: from.clone(), vel: dir.multiplyScalar(62), life: 2.2, stuck: 0, hit: new Set(spec.casterT ? [spec.casterT] : []) });
        FX.emit(from, { count: 10, c1: '#ffffff', c2: '#cfe0ff', speed: 4, life: 0.25, size: 0.25, drag: 4 });
        AU.whoosh();
      };
      if (!rem) popup(ahead(2.5, 0.2), '千刃の門', 'ward');
      AU.charge(0.5); AU.playSample('cast_holy', { vol: 0.5, rate: 0.7, dur: 1.6 });
      const FIRE0 = 0.45, FIRE1 = 3.05;
      let t = 0, shotT = 0;
      special((dt) => {
        t += dt;
        // 魔法陣が順に開き、最後にまとめて閉じる
        const close = t > FIRE1 ? Math.max(0, 1 - (t - FIRE1) / 0.4) : 1;
        portals.forEach((p, i) => {
          const k = Math.min(1, Math.max(0, (t - p.open) / 0.22));
          p.g.scale.setScalar(Math.max(0.01, (1 - Math.pow(1 - k, 3)) * close));
          p.ring.rotation.z += dt * (i % 2 ? 2.2 : -2.2);
        });
        portalMat.opacity = 0.95 * close; coreMat.opacity = 0.55 * close;
        // 連射（1 秒に約 12 本）
        if (t >= FIRE0 && t < FIRE1) { shotT -= dt; while (shotT <= 0) { shotT += 0.085; launch(); } }
        for (let i = weapons.length - 1; i >= 0; i--) {
          const w = weapons[i];
          if (w.stuck > 0) {
            // 刺さった武器は、少しして光になって消える
            w.stuck += dt;
            if (w.stuck > 1.2) { const k = Math.max(0.001, 1 - (w.stuck - 1.2) / 0.3); w.m.scale.setScalar(1.4 * k); if (k <= 0.002) { root.remove(w.m); weapons.splice(i, 1); } }
            continue;
          }
          w.life -= dt;
          const prev = w.pos.clone();
          w.pos.addScaledVector(w.vel, dt);
          let stop = null;
          // 的・相手・召喚獣
          for (const tg of targets) {
            if (!tg.alive || w.hit.has(tg) || friendly(tg, spec) || targetOwner(tg) === owner) continue;
            const seg = w.pos.clone().sub(prev), L2 = seg.lengthSq();
            const k = L2 > 0 ? Math.max(0, Math.min(1, tg.center.clone().sub(prev).dot(seg) / L2)) : 0;
            if (prev.clone().addScaledVector(seg, k).distanceTo(tg.center) < tg.r + 0.55) {
              w.hit.add(tg);
              hitTarget(tg, 14, S, { dir: w.vel.clone().normalize() });
              FX.emit(tg.center, { count: 14, c1: '#ffffff', c2: '#cfe0ff', speed: 6, life: 0.25, size: 0.25, drag: 4 });
              AU.impact('metal', 1, ap(tg.center));
              stop = 'hit'; break;
            }
          }
          // 魔法の壁・地形・地面には突き刺さる
          if (!stop) {
            const bh = W.barrierOnSegment(prev, w.pos, 0.2, owner);
            if (bh) { if (bh.barrier.game) damageBarrier(bh.barrier.game, 14, w.pos.clone(), spec); stop = 'hit'; }
            else if (W.collide(w.pos, 0.15)) stop = 'stick';
            else if (w.pos.y <= W.heightAt(w.pos.x, w.pos.z) + 0.15) { w.pos.y = W.heightAt(w.pos.x, w.pos.z) + 0.15; stop = 'stick'; }
          }
          if (stop === 'stick') {
            w.stuck = 0.001; w.m.position.copy(w.pos).addScaledVector(w.vel.clone().normalize(), 0.5);
            FX.emit(w.pos, { count: 12, c1: '#8a7a6a', c2: '#d8d0c0', speed: 4, up: 2, gravity: 12, life: 0.6, size: 0.22 });
            AU.impact('metal', 0.6, ap(w.pos));
            continue;
          }
          if (stop === 'hit' || w.life <= 0) { root.remove(w.m); weapons.splice(i, 1); continue; }
          w.m.position.copy(w.pos);
          if (Math.random() < 0.5) FX.emit(w.pos, { count: 1, c1: '#ffffff', c2: '#cfe0ff', speed: 0.3, life: 0.18, size: 0.18, drag: 2 });
        }
        if (t >= FIRE1 + 0.4 && !weapons.length) { scene.remove(root); portalMat.dispose(); coreMat.dispose(); return false; }
        return true;
      }, [root]);
    },
    // 賢者の石: 狙った場所に赤い石を生み、まわり 9m を黄金に変える
    philosopher(spec, aim) {
      const c = groundPointOf(aim, 40); c.y = W.heightAt(c.x, c.z);
      const R = 9;
      const circle = new THREE.Mesh(new THREE.PlaneGeometry(R * 2.2, R * 2.2), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffcf4a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      circle.rotation.x = -Math.PI / 2; circle.position.set(c.x, c.y + 0.07, c.z);
      const stone = new THREE.Mesh(new THREE.OctahedronGeometry(0.6, 0), new THREE.MeshStandardMaterial({ color: 0xc8102a, emissive: 0xff2a3a, emissiveIntensity: 1.2, flatShading: true, roughness: 0.15, metalness: 0.5 }));
      stone.scale.y = 1.4; stone.position.set(c.x, c.y + 2.4, c.z);
      const glow = FX.glowSprite('#ff3a4a', 4); glow.position.copy(stone.position);
      [circle, stone, glow].forEach((o) => scene.add(o));
      const rem = !!CTX;
      AU.secret(); AU.charge(1);
      let t = 0, done = false;
      const transmute = () => {
        FX.ring(new V3(c.x, c.y + 0.1, c.z), '#ffd24a', 0.5, R * 1.1, 0.6);
        FX.ring(new V3(c.x, c.y + 1.5, c.z), '#fff3b8', 0.5, R, 0.5, { vertical: true, lookAt: camera.position.clone() });
        FX.emit(new V3(c.x, c.y + 2, c.z), { count: 220, c1: '#ffd24a', c2: '#fff3b8', speed: 11, up: 5, gravity: 12, drag: 0.6, life: 1.4, size: 0.3 });
        FX.flash(new V3(c.x, c.y + 2, c.z), '#ffd24a', 10, 40, 0.6);
        if (!rem) whiteFlash('#ffe9a0', 0.3);
        AU.impact('metal', 4, ap(c)); AU.playSample('cast_holy', { vol: 0.6, rate: 0.8, dur: 2 });
        const S = cleanSpec(spec, { freeze: 1.2 });
        for (const tg of aliveTargets()) {
          if (tg === spec.casterT || friendly(tg, spec)) continue;
          if (Math.hypot(tg.center.x - c.x, tg.center.z - c.z) > R + tg.r * 0.5) continue;
          if (tg.isPlayer || (tg.isSummon && tg.puppet)) { hitTarget(tg, 120, S, { noCrit: true }); continue; }
          if (spec.remote) continue;
          tg.goldT = 4;
          if (tg.hp <= 150 && !tg.isSummon) {
            // 弱い的は黄金に変わって砕ける（得点 2 倍）
            if (spec.rec) spec.rec.add(Math.max(0, tg.hp));
            tg.golden = true;
            popup(tg.center.clone().add(new V3(0, 1, 0)), '黄金化', 'pierce');
            tg.hp = 0; drawBar(tg);
            killTarget(tg);
          } else hitTarget(tg, 120, S, { noCrit: true });
        }
      };
      special((dt) => {
        t += dt;
        circle.material.opacity = Math.min(0.9, t / 0.5 * 0.9) * (t > 1.4 ? Math.max(0, 1 - (t - 1.4) / 0.6) : 1);
        circle.rotation.z += dt * (done ? 0.6 : 2.4);
        stone.rotation.y += dt * 3; stone.position.y = c.y + 2.4 + Math.sin(t * 4) * 0.12;
        const sk = done ? Math.max(0.01, 1 - (t - 1) / 0.3) : 0.3 + Math.min(1, t) * 0.7;
        stone.scale.set(sk, sk * 1.4, sk); glow.scale.setScalar(4 * sk + (done ? 0 : Math.sin(t * 20) * 0.3));
        if (!done) {
          const a = rand(0, Math.PI * 2), r = rand(3, R);
          FX.emit(new V3(c.x + Math.cos(a) * r, c.y + 0.3, c.z + Math.sin(a) * r), { count: 1, c1: '#ffd24a', c2: '#fff3b8', speed: 0.5, up: 2, life: 0.7, size: 0.25, drag: 0.5 });
          if (t >= 1) { done = true; transmute(); }
        }
        if (t >= 2) { [circle, stone].forEach((o) => { scene.remove(o); o.geometry.dispose(); o.material.dispose(); }); scene.remove(glow); return false; }
        return true;
      }, [circle, stone, glow]);
    },
  };

  // ======================================================================
  //  発動
  // ======================================================================
  function castSpell(spec0, aim, rec) {
    const spec = rec ? Object.assign({}, spec0, { rec }) : spec0;
    const tip = getTip();
    AU.cast(spec.element);
    const [c1] = colorsOf(spec);
    if (!CTX) {
      H.feel(spec.element, 0.1, 0.14, 0.18);
      castCircle.material.color.set(c1);
      st.castGlow = 1;
      st.recoil = 1;
    }
    FX.emit(tip, { count: 14, c1, c2: colorsOf(spec)[1], speed: 2.5, life: 0.3, size: 0.12, drag: 3, rainbow: spec.rainbow });
    if (spec.secret) SECRET[spec.secret](spec, aim, tip);
    else FORM[spec.form](spec, aim, tip);
  }

  // 魔法を放つ（スロットからも、声で唱えたときも、ここを通る）
  // 杖と放ち方による補正（mode: 'slot' = 無詠唱 / 'chant' = 杖を持って詠唱 / 'bare' = 素手で詠唱）
  G.castMods = function (mode) {
    const m = baseMods(mode);
    m.dmg *= DER.power; m.cd *= DER.cdMul; // レベルで上がった威力と、短くなった待ち時間
    return m;
  };
  function baseMods(mode) {
    const w = MG.WAND_MAP[st.wand] || MG.WANDS[0];
    if (mode === 'bare' || st.wand === 'bare') return { mode: 'bare', dmg: MG.BARE.dmg, cost: MG.BARE.cost, cd: 1, pen: 0, speed: 1 };
    if (mode === 'chant') return { mode: 'chant', dmg: w.dmg * MG.CHANT_WAND_MUL, cost: w.cost, cd: w.cd, pen: w.pen, speed: w.speed };
    if (mode === 'draw') return { mode: 'draw', dmg: w.dmg, cost: w.cost, cd: w.cd, pen: w.pen, speed: w.speed }; // 描いて唱える: 効果はそのまま
    return { mode: 'slot', dmg: w.dmg, cost: w.cost, cd: w.cd, pen: w.pen, speed: w.speed };
  }
  G.costFor = function (spec, mode) { return Math.max(1, Math.round(spec.cost * G.castMods(mode).cost)); };
  function applyMods(spec, m) {
    return Object.assign({}, spec, { mult: m.dmg, cost: Math.max(1, Math.round(spec.cost * m.cost)), cd: spec.cd * m.cd, penetrate: (spec.penetrate || 0) + m.pen, speed: (spec.speed || 0) * m.speed, castMode: m.mode });
  }
  // スロットの残り回数（杖ごと・スロットごと。時間で1回ずつ戻る）。隠し魔法のスロットは1回まで
  G.chargeMax = function (i, wandId) {
    const sp = (st.slotsByWand[wandId || st.wand] || [])[i];
    return sp && sp.secret ? MG.SECRET_CHARGES : MG.SLOT_CHARGES;
  };
  G.charge = function (i, wandId) {
    const k = (wandId || st.wand) + ':' + i;
    const max = G.chargeMax(i, wandId);
    if (!st.charges[k]) st.charges[k] = { n: max, t: 0, max };
    const c = st.charges[k];
    c.max = max; if (c.n > max) c.n = max;
    return c;
  };
  function release(spec0, via, mods) {
    const spec = applyMods(spec0, mods || G.castMods('slot'));
    if (M.on) { spec.casterT = selfT; M.prot = 0; }
    st.mp -= spec.cost;
    st.gcd = 0.12;
    st.lastCast = spec;
    const rec = {
      key: spec.seq.join('|'), dmg: 0, pierce: 0,
      add(d) { this.dmg += d; if (MG.UI && MG.UI.onCastDamage) MG.UI.onCastDamage(this); },
      setPierce(n) { if (n > this.pierce) { this.pierce = n; if (MG.UI && MG.UI.onCastPierce) MG.UI.onCastPierce(this); } },
    };
    const aim = getAim(spec.range || 70);
    castN = ++castSerial; const n = castN;
    castSpell(spec, aim, rec);
    if (M.on && G.onLocalCast) G.onLocalCast(packCast(spec0, mods || G.castMods('slot'), aim));
    else if (co()) coSend({ t: 'cast', c: packCast(spec0, mods || G.castMods('slot'), aim) });
    // 使い魔: 小さな光の玉が現れて、しばらくそばで戦う
    if (spec.familiar > 0) after(0.25, () => { if (st.running && (!M.on || M.alive)) spawnSummon('wisp', Object.assign({}, spec, { rec }), player.pos.clone().add(new V3(0, 2.2, 0))); });
    if (spec.guard > 0) { SUP.guardT = Math.max(SUP.guardT, spec.guard); popup(ahead(2.4, 0.35), '守護', 'ward'); }
    if (spec.haste > 0) { SUP.hasteT = Math.max(SUP.hasteT, spec.haste); popup(ahead(2.4, 0.5), '迅速', 'ward'); }
    if (spec.leap > 0) { player.vy = Math.max(player.vy, 9 + (spec.leap - 1) * 2); player.onGround = false; }
    if (spec.blink > 0) {
      // 瞬身: 狙いと反対へ跳び退く
      const back = aim.dir.clone().negate();
      const from = player.pos.clone();
      const to = warpDest(from, { dir: back, dist: 1e9, range: spec.blink + 1, ground: false, target: null, point: from }, spec.blink);
      FX.emitLine(new V3(from.x, from.y + 1, from.z), new V3(to.x, to.y + 1, to.z), { count: 24, c1: colorsOf(spec)[0], c2: '#ffffff', speed: 0.4, life: 0.3, size: 0.2, drag: 3 });
      player.pos.copy(to); player.kv.set(0, 0, 0);
    }
    if (spec.refund > 0) after(0.35, () => { st.mp = Math.min(st.mpMax, st.mp + spec.cost * spec.refund); FX.emit(getTip(), { count: 10, c1: '#7fd8ff', c2: '#ffffff', speed: 1.5, life: 0.4, size: 0.1 }); });
    for (let k = 1; k <= spec.echo; k++) after(0.38 * k, () => { if (st.running) { castN = n; castSpell(spec, getAim(spec.range || 70), rec); } });
    if (MG.UI) MG.UI.onCast(spec0, via, rec, spec);
    return rec;
  }

  G.castSlot = function (i) {
    if (!st.running || st.paused) return false;
    if (M.on && !M.alive) return false;
    if (st.wand === 'bare') { if (MG.UI) MG.UI.toast('素手のときは、詠唱（V キーで名前を唱える）か紋章（右クリックで描いて左クリック）で魔法を放ちます'); AU.error(); return false; }
    if (i >= st.slots.length) return false;
    const spec = st.slots[i];
    if (!spec) { if (MG.UI) MG.UI.toast('このスロットは空です。E キーの魔法工房で作りましょう'); AU.error(); return false; }
    if (st.cds[i] > 0 || st.gcd > 0) return false;
    if (D.on && (!D.alive || CO.rev)) return false;
    if (inTown()) return false;
    if (spec.seq.length > DER.chain) { if (!st.sealWarnT || st.time > st.sealWarnT) { sealedMsg(spec.seq.length); st.sealWarnT = st.time + 1; } return false; }
    const ch = G.charge(i);
    if (ch.n <= 0) { if (MG.UI) MG.UI.toast(`このスロットは使い切りました（あと ${Math.ceil(MG.RECHARGE_SEC - ch.t)} 秒で1回分戻ります）。詠唱なら放てます`); AU.error(); return false; }
    const m = G.castMods('slot');
    const cost = Math.max(1, Math.round(spec.cost * m.cost));
    if (st.mp < cost) { if (MG.UI) MG.UI.toast('MP が足りません'); AU.error(); if (MG.UI) MG.UI.flashMp(); return false; }
    st.cds[i] = spec.cd * m.cd;
    ch.n--;
    release(spec, i, m);
    return true;
  };

  // 声で唱えた並びを放つ。戻り値: 'ok' | 'paused' | 'cooldown' | 'mp' | 'invalid'
  st.vcd = {};
  // mode: 'draw' = 紋章を描いて名前を唱えた（省略すると、声だけの詠唱）
  // 村の中では魔法を使えない（第27版）
  function inTown() {
    if (W.stage !== 'town' || M.on) return false;
    if (!st.townWarnT || st.time > st.townWarnT) { if (MG.UI) MG.UI.toast('村の中では魔法を使えません（練習場やダンジョンで使えます）'); AU.error(); st.townWarnT = st.time + 1.2; }
    return true;
  }
  G.inTown = () => W.stage === 'town' && !M.on;
  G.castSeq = function (seq, how) {
    if (!st.running || st.paused) return 'paused';
    if (inTown()) return 'town';
    if (M.on && !M.alive) return 'paused';
    const spec = MG.buildSpell(seq);
    if (!spec) return 'invalid';
    if (seq.length > DER.chain) { sealedMsg(seq.length); return 'sealed'; }
    if (D.on && (!D.alive || CO.rev)) return 'paused';
    const key = seq.join('|');
    if ((st.vcd[key] || 0) > st.time || st.gcd > 0) return 'cooldown';
    const m = G.castMods(st.wand === 'bare' ? 'bare' : how === 'draw' ? 'draw' : 'chant');
    const cost = Math.max(1, Math.round(spec.cost * m.cost));
    if (st.mp < cost) { AU.error(); if (MG.UI) MG.UI.flashMp(); return 'mp'; }
    st.vcd[key] = st.time + spec.cd * m.cd;
    release(spec, how === 'draw' ? 'draw' : 'voice', m);
    return 'ok';
  };

  // 重ねた紋章の魔法を放つ（紋章があるときの左クリック）。戻り値: castSeq と同じ、または 'few' / 'invalid'
  G.castDrawn = function () {
    if (!MG.Draw) return 'none';
    const seq = MG.Draw.seq();
    const UI = MG.UI;
    if (seq.length < 2) { AU.error(); if (UI) UI.toast('紋章をもう1つ以上重ねてから、左クリックで放ちます'); return 'few'; }
    const spec = MG.buildSpell(seq);
    if (!spec) { AU.error(); MG.Draw.clear('fail'); if (UI) UI.toast('この紋章の組み合わせでは魔法になりません'); return 'invalid'; }
    const res = G.castSeq(seq, 'draw');
    if (res === 'ok') { MG.Draw.finish(); G.chantBuild({ state: 'done' }); }
    else if (res === 'mp') { if (UI) UI.toast('MP が足りません'); }
    else if (res === 'cooldown') { if (UI) UI.toast('まだ放てません（待ち時間）'); }
    if (UI && UI.onDrawCast) UI.onDrawCast(seq, res);
    return res;
  };

  G.selectSlot = function (i) {
    st.slot = Math.max(0, Math.min(i, Math.max(0, st.slots.length - 1)));
    const spec = st.slots[st.slot];
    const col = spec ? colorsOf(spec)[0] : (MG.WAND_MAP[st.wand].gem || '#bfe6ff');
    wandGem.material.color.set(col); wandGlow.material.color.set(col);
    AU.slot();
    if (MG.UI) MG.UI.onSelect(i);
  };

  function slotsOf(id) {
    const w = MG.WAND_MAP[id];
    if (!st.slotsByWand[id]) st.slotsByWand[id] = new Array(w.slots).fill(null);
    return st.slotsByWand[id];
  }
  G.setSlot = function (i, seq, wandId) {
    const id = wandId || st.wand;
    const arr = slotsOf(id);
    if (i >= arr.length) return false;
    arr[i] = seq ? MG.buildSpell(seq) : null;
    const ch = G.charge(i, id); ch.n = ch.max; ch.t = 0; // 入れ直すと回数は満タン
    if (id === st.wand && i === st.slot) G.selectSlot(i);
    return true;
  };
  // 杖を持ちかえる（'bare' で素手）
  G.setWand = function (id) {
    const w = MG.WAND_MAP[id]; if (!w) return false;
    if (!G.ownsWand(id)) return false;
    st.wand = id;
    st.slots = slotsOf(id);
    applyWandLook(w);
    G.selectSlot(0);
    if (MG.UI && MG.UI.onWand) MG.UI.onWand(id);
    return true;
  };
  function setWandModel(id) {
    const col = wandGem ? wandGem.material.color.clone() : new THREE.Color(0x7fd8ff);
    if (wandModel) { wandInner.remove(wandModel); disposeTree(wandModel); }
    wandModel = makeWandModel(id, col);
    wandInner.add(wandModel);
    wandGem = wandModel.userData.gem; wandGlow = wandModel.userData.glow; wandTip = wandModel.userData.tip;
  }
  function applyWandLook(w) {
    const bare = w.id === 'bare';
    wand.visible = !bare; handGlow.visible = bare;
    if (bare) return;
    if (!wandModel || wandModel.userData.id !== w.id) setWandModel(w.id);
  }
  // 詠唱中の魔法陣（UI から呼ぶ）: { words: [単語id], need: 名前待ち, progress: 制限時間の進み 0〜1, state: 'build' | 'done' | 'fail' | 'idle' }
  let circleKey = '';
  function tellCircle(words, state) {
    const key = state + ':' + words.join('|');
    if (key === circleKey) return;
    circleKey = key;
    if (M.on && G.onCircle) G.onCircle(words, state);
    else coSend({ t: 'circle', g: words.slice(0, 4), k: state });
  }
  G.chantBuild = function (o) {
    const b = st.build;
    if (o.state === 'done' || o.state === 'fail') { b.state = o.state; b.t = 0; tellCircle([], o.state); return; }
    if (o.state === 'idle') { if (b.state === 'build') { b.state = 'idle'; } tellCircle([], 'idle'); return; }
    b.state = 'build'; b.words = (o.words || []).slice(0, 4); b.need = !!o.need; b.progress = o.progress || 0;
    tellCircle(b.words, 'build');
  };
  // ---- 相手の魔法陣（相手の目の前に、重ねた紋章が見える） ----
  function circleTexture(seq) {
    const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
    const g = cv.getContext('2d');
    g.lineCap = 'round'; g.lineJoin = 'round';
    const R = S * 0.3;
    // 明るい地面の上でも読めるように、うすい暗い円を敷く
    const bg = g.createRadialGradient(S / 2, S / 2, R * 0.2, S / 2, S / 2, S * 0.49);
    bg.addColorStop(0, 'rgba(8,6,28,0.55)'); bg.addColorStop(0.85, 'rgba(8,6,28,0.4)'); bg.addColorStop(1, 'rgba(8,6,28,0)');
    g.fillStyle = bg; g.beginPath(); g.arc(S / 2, S / 2, S * 0.49, 0, Math.PI * 2); g.fill();
    const col = (i) => { const w = MG.WORD_MAP[seq[i]], w0 = MG.WORD_MAP[seq[0]]; return i === 0 ? MG.ELEMENTS[w.elem].c1 : i === 1 ? MG.ELEMENTS[w0.elem].c2 : '#ffd36b'; };
    seq.forEach((id, i) => { g.strokeStyle = col(i); g.shadowColor = col(i); g.shadowBlur = 10; g.lineWidth = 4; g.beginPath(); g.arc(S / 2, S / 2, R * (1.25 + i * 0.1), 0, Math.PI * 2); g.stroke(); });
    seq.forEach((id, i) => {
      const gl = MG.Draw && MG.Draw.GLYPHS[id]; if (!gl) return;
      const size = R * 1.5 * (1 - i * 0.04), rot = i * 0.12, c = Math.cos(rot), s = Math.sin(rot);
      const path = () => { g.beginPath(); gl.pts.forEach(([x, y], k) => { const px = (x - 0.5) * size, py = (y - 0.5) * size; const qx = px * c - py * s, qy = px * s + py * c; if (k) g.lineTo(S / 2 + qx, S / 2 + qy); else g.moveTo(S / 2 + qx, S / 2 + qy); }); };
      g.strokeStyle = col(i); g.shadowColor = col(i); g.shadowBlur = 14; g.lineWidth = 10; path(); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.85)'; g.shadowBlur = 0; g.lineWidth = 3; path(); g.stroke();
    });
    const tex = new THREE.CanvasTexture(cv); tex.encoding = THREE.sRGBEncoding;
    return tex;
  }
  G.avatarCircle = function (pid, seq, state) {
    const t = avatars.get(pid); if (!t || !t.circle) return false;
    const C = t.circle;
    seq = (Array.isArray(seq) ? seq : []).map(String).filter((id) => MG.WORD_MAP[id]).slice(0, 4);
    if (seq.length) {
      const key = seq.join('|');
      if (key !== C.key) {
        if (C.tex) C.tex.dispose();
        C.tex = circleTexture(seq); C.glyph.material.map = C.tex; C.glyph.material.needsUpdate = true; C.key = key;
        const w0 = MG.WORD_MAP[seq[0]]; C.ring.material.color.set(MG.ELEMENTS[w0.elem].c1);
      }
      C.state = 'build'; C.seq = seq;
    } else { C.state = state === 'done' ? 'done' : 'fade'; C.t = 0; }
    return true;
  };
  function updateAvatarCircle(t, dt) {
    const C = t.circle;
    if (C.state === 'build') C.on = Math.min(1, C.on + dt * 5);
    else C.on = Math.max(0, C.on - dt * (C.state === 'done' ? 2.2 : 3));
    C.g.visible = C.on > 0.01 && t.alive && !!C.key;
    if (!C.g.visible) return;
    const big = C.state === 'done' ? 1 + (1 - C.on) * 1.2 : 0.7 + C.on * 0.3;
    C.g.scale.setScalar(big);
    C.ring.rotation.z += dt * 0.8;
    C.ring.material.opacity = C.on * 0.55;
    C.glyph.material.opacity = C.on * 0.95;
  }
  function updateBuild(dt) {
    const b = st.build;
    b.t += dt;
    const show = b.state !== 'idle' || buildRings.some((r) => r.on > 0.01);
    buildGroup.visible = show;
    if (!show) return;
    const words = b.words.map((id) => MG.WORD_MAP[id]).filter(Boolean);
    const core = buildGroup.userData.core;
    if (b.state === 'done') {
      const k = Math.min(1, b.t / 0.45);
      buildGroup.scale.setScalar(1 + k * 1.6);
      buildRings.forEach((r) => { r.ring.material.opacity = r.on * (1 - k); r.rune.material.opacity = r.on * 0.5 * (1 - k); });
      core.material.opacity = 1 - k;
      if (k >= 1) { b.state = 'idle'; b.words = []; buildRings.forEach((r) => (r.on = 0)); buildGroup.scale.setScalar(1); core.material.opacity = 0; }
      return;
    }
    if (b.state === 'fail') {
      const k = Math.min(1, b.t / 0.35);
      if (b.t < dt * 1.5) buildRings.forEach((r) => { if (r.on > 0.1) { const p = new V3(); r.g.getWorldPosition(p); FX.emit(p, { count: 18, c1: '#ff6b6b', c2: '#ffffff', speed: 2, life: 0.4, size: 0.05, drag: 2, jitter: 0.25 }); } });
      buildRings.forEach((r) => { r.ring.material.color.set('#ff6b6b'); r.ring.material.opacity = r.on * (1 - k); r.rune.material.opacity = 0; });
      core.material.opacity = 0;
      buildGroup.rotation.z += dt * 8;
      if (k >= 1) { b.state = 'idle'; b.words = []; buildRings.forEach((r) => (r.on = 0)); buildGroup.rotation.z = 0; }
      return;
    }
    buildGroup.scale.setScalar(1);
    buildRings.forEach((r, i) => {
      const target = i < words.length && b.state === 'build' ? 1 : 0;
      r.on += (target - r.on) * Math.min(1, dt * 8);
      const w = words[i];
      const col = !w ? '#ffffff' : i === 0 ? MG.ELEMENTS[w.elem].c1 : i === 1 ? MG.ELEMENTS[words[0].elem].c2 : '#ffd36b';
      r.ring.material.color.set(col); r.rune.material.color.set(col);
      r.ring.material.opacity = r.on * 0.9; r.rune.material.opacity = r.on * 0.45;
      r.g.rotation.z += dt * (i % 2 ? -1 : 1) * (0.6 + i * 0.35);
      r.g.scale.setScalar(0.6 + r.on * 0.4);
    });
    core.material.color.set(b.need ? '#ffd36b' : words[0] ? MG.ELEMENTS[words[0].elem].c2 : '#ffffff');
    core.material.opacity = words.length ? (b.need ? 0.6 + Math.sin(st.time * 10) * 0.3 : 0.5) : 0.15;
    core.rotation.z -= dt * 1.5;
  }

  // ======================================================================
  //  入力
  // ======================================================================
  function setupInput(canvas) {
    window.addEventListener('keydown', (e) => {
      input.keys[e.code] = true;
      if (!st.running) return;
      if (MG.UI && MG.UI.handleKey(e)) return;
      if (st.paused) return;
      if (e.code.startsWith('Digit')) { const n = +e.code.slice(5) - 1; if (n >= 0 && n < st.slots.length) G.selectSlot(n); }
      if (e.code === 'Space') {
        e.preventDefault();
        if (player.onGround && SUP.flyT <= 0) {
          if (st.stamina < STAMINA.jump) { if (MG.UI) MG.UI.toast('スタミナが足りなくて跳べない'); }
          else { player.vy = JUMP_V; player.onGround = false; st.stamina -= STAMINA.jump; st.stamT = STAMINA.delay; }
        } else if (player.onGround) { player.vy = JUMP_V; player.onGround = false; }
      }
      if (e.code === 'KeyF' || e.code === 'KeyQ') G.castSlot(st.slot);
    });
    window.addEventListener('keyup', (e) => { input.keys[e.code] = false; });
    window.addEventListener('blur', () => { input.keys = {}; input.mouseDown = false; if (MG.Draw) MG.Draw.cancelStroke(); });

    canvas.addEventListener('mousedown', (e) => {
      if (!st.running || st.paused || input.touch) return;
      if (e.button === 2) { if (input.locked && MG.Draw) MG.Draw.begin(); return; } // 右クリックを押しながら紋章を描く
      if (e.button !== 0) return;
      if (input.locked && MG.Draw && MG.Draw.count() > 0 && !MG.Draw.drawing()) { G.castDrawn(); return; } // 紋章を重ねているときは、紋章の魔法を放つ
      if (!input.locked) { G.lockPointer(); return; }
      input.mouseDown = true;
      G.castSlot(st.slot);
    });
    window.addEventListener('mouseup', (e) => { if (e.button === 0) input.mouseDown = false; if (e.button === 2 && MG.Draw && MG.Draw.drawing()) MG.Draw.end(); });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('contextmenu', (e) => { if (st.running && !st.paused) e.preventDefault(); });
    document.addEventListener('mousemove', (e) => {
      if (!input.locked || st.paused) return;
      if (MG.Draw && MG.Draw.drawing()) { MG.Draw.move(e.movementX || 0, e.movementY || 0); return; } // 描いている間は視点を動かさない
      look(e.movementX || 0, e.movementY || 0, 0.0022 * (MG.UI ? MG.UI.sens() : 1));
    });
    canvas.addEventListener('wheel', (e) => {
      if (!st.running || st.paused) return;
      const n = Math.max(1, st.slots.length);
      G.selectSlot((st.slot + (e.deltaY > 0 ? 1 : n - 1)) % n);
    }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      const was = input.locked;
      input.locked = document.pointerLockElement === canvas;
      if (was && !input.locked && st.running && !st.paused && MG.UI) MG.UI.onUnlock();
    });

    // タッチ操作
    let lookId = null, lookLast = null, moveId = null, moveStart = null;
    canvas.addEventListener('touchstart', (e) => {
      input.touch = true;
      for (const tc of e.changedTouches) {
        if (tc.clientX < window.innerWidth * 0.45 && moveId === null) { moveId = tc.identifier; moveStart = { x: tc.clientX, y: tc.clientY }; MG.UI && MG.UI.showStick(moveStart, { x: 0, y: 0 }); }
        else if (lookId === null) { lookId = tc.identifier; lookLast = { x: tc.clientX, y: tc.clientY }; }
      }
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      for (const tc of e.changedTouches) {
        if (tc.identifier === lookId) { look(tc.clientX - lookLast.x, tc.clientY - lookLast.y, 0.005); lookLast = { x: tc.clientX, y: tc.clientY }; }
        if (tc.identifier === moveId) {
          let dx = (tc.clientX - moveStart.x) / 50, dy = (tc.clientY - moveStart.y) / 50;
          const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
          input.move.x = dx; input.move.y = dy;
          MG.UI && MG.UI.showStick(moveStart, { x: dx, y: dy });
        }
      }
      e.preventDefault();
    }, { passive: false });
    const end = (e) => {
      for (const tc of e.changedTouches) {
        if (tc.identifier === lookId) lookId = null;
        if (tc.identifier === moveId) { moveId = null; input.move.x = input.move.y = 0; MG.UI && MG.UI.showStick(null); }
      }
    };
    canvas.addEventListener('touchend', end); canvas.addEventListener('touchcancel', end);
  }

  function look(dx, dy, s) {
    player.yaw -= dx * s;
    player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - dy * s));
  }

  G.lockPointer = function () {
    const c = renderer && renderer.domElement;
    if (!c || !c.requestPointerLock || input.touch) return;
    try { const p = c.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 使えない環境では何もしない */ }
  };
  G.unlockPointer = function () { if (document.pointerLockElement) document.exitPointerLock(); };
  G.isLocked = () => input.locked;
  G.isTouch = () => input.touch;
  G.setTouch = (v) => { input.touch = !!v; };
  G.setMouseDown = (v) => { input.mouseDown = !!v; };

  // ======================================================================
  //  毎フレームの更新
  // ======================================================================
  const groundKind = () => (W.stage === 'dungeon' ? 'cave' : W.stage === 'field' ? 'dirt' : W.stage === 'arena' ? 'sand' : W.stage === 'town' ? 'dirt' : 'stone');
  // 歩く動き（walk）が半周進むたびに足音を鳴らす（敵・召喚獣・友達）
  function stepSound(t, kind, k, speed) {
    const ph = Math.floor(t.walk / Math.PI);
    if (ph === t.stepPh) return;
    t.stepPh = ph;
    if (!(speed > 0.2)) return;
    const a = ap(t.center);
    if (a && a.vol > 0.22) AU.step(kind, a, k);
  }
  function updatePlayer(dt) {
    const k = input.keys;
    const dead = (M.on && !M.alive) || (D.on && !D.alive);
    let fx = 0, fz = 0;
    if (!dead && !st.paused && !CO.rev) {
      if (k.KeyW || k.ArrowUp) fz -= 1;
      if (k.KeyS || k.ArrowDown) fz += 1;
      if (k.KeyA || k.ArrowLeft) fx -= 1;
      if (k.KeyD || k.ArrowRight) fx += 1;
      fx += input.move.x; fz += input.move.y;
    }
    const l = Math.hypot(fx, fz);
    const moving = l > 0.05;
    if (l > 1) { fx /= l; fz /= l; }
    // 歩く 5.2m/秒、走る 8m/秒（第28版）。走るとスタミナが減り、なくなると走れない
    const wantRun = (k.ShiftLeft || k.ShiftRight) && moving && !dead && SUP.flyT <= 0;
    const running = wantRun && !st.tired && st.stamina > 0;
    if (running) { st.stamina = Math.max(0, st.stamina - STAMINA.run * dt); st.stamT = STAMINA.delay; if (st.stamina <= 0) { st.tired = true; if (MG.UI) MG.UI.toast('息が切れた…（少し休むとまた走れる）'); } }
    else { st.stamT = Math.max(0, st.stamT - dt); if (st.stamT <= 0) st.stamina = Math.min(STAMINA.max, st.stamina + STAMINA.regen * dt); if (st.tired && st.stamina >= STAMINA.max * 0.35) st.tired = false; }
    let speed = running ? 8 : 5.2;
    if (M.on && M.slowT > 0) speed *= M.slowHard ? 0.3 : 0.55; // 凍結・氷で動きが遅くなる
    if (dilations.length && timeK(player.pos, 'me') < 1) speed *= 0.3;    // 相手の時間遅延の球の中
    if (!dead) speed *= moveBoost();                             // 纏い・迅速・飛翔で速くなる
    speed *= DER.speed;                                          // レベルで上がった足の速さ
    const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
    // 第43版: 氷の床の上では、動きに勢いが残って滑る（止まるのも曲がるのも遅れる）
    const wvx = (fx * cos + fz * sin) * speed, wvz = (-fx * sin + fz * cos) * speed;
    if (!player.iv) player.iv = new V3();
    if (D.on && W.onIce && W.onIce(player.pos.x, player.pos.z) && !dead) { const k = 1 - Math.exp(-ICE_GRIP * dt); player.iv.x += (wvx - player.iv.x) * k; player.iv.z += (wvz - player.iv.z) * k; }
    else player.iv.set(wvx, 0, wvz);
    player.pos.x += player.iv.x * dt;
    player.pos.z += player.iv.z * dt;
    // 吹き飛ばされた勢い
    if (player.kv.lengthSq() > 1e-4) { player.pos.addScaledVector(player.kv, dt); player.kv.multiplyScalar(Math.exp(-4 * dt)); }
    const r = Math.hypot(player.pos.x, player.pos.z);
    const bound = W.bound();
    if (r > bound) { player.pos.x *= bound / r; player.pos.z *= bound / r; }
    W.pushOut(player.pos, 0.45);
    // 足もとの面: 地面のほか、岩・木箱・壁・石柱・魔法の壁の上にも立てる
    const floor = W.floorAt(player.pos.x, player.pos.z, player.pos.y) + (meissnerOf('me') ? 0.55 : 0); // 完全反磁性: 少し浮く
    player.floor = floor;
    if (SUP.flyT > 0 && !dead) {
      // 飛翔: Space で上昇、C で下降、どちらも押さなければその高さにとどまる
      const want = st.paused ? 0 : ((k.Space ? 1 : 0) - (k.KeyC ? 1 : 0)) * 8;
      player.vy += (want - player.vy) * Math.min(1, dt * (want ? 6 : 10));
      player.pos.y += player.vy * dt;
      const flyMax = W.stage === 'dungeon' ? 3.2 : FLY_MAX_H; // ダンジョンでは壁より高く飛べない
      if (player.pos.y > floor + flyMax) { player.pos.y = floor + flyMax; player.vy = Math.min(0, player.vy); }
      if (player.pos.y <= floor) { player.pos.y = floor; player.vy = Math.max(0, player.vy); player.onGround = true; } else player.onGround = false;
    } else {
      // 飛翔が切れたあとは、地面に着くまでゆっくり降りる
      if (SUP.glide) { player.vy -= 7 * dt; player.vy = Math.max(player.vy, -6); } else player.vy -= 20 * dt;
      player.pos.y += player.vy * dt;
      if (player.pos.y <= floor) { player.pos.y = floor; player.vy = 0; player.onGround = true; SUP.glide = false; }
      else if (player.onGround && player.pos.y - floor < 0.4 && player.vy <= 0) { player.pos.y = floor; player.vy = 0; }
      else player.onGround = false;
    }
    if (moving && player.onGround) player.walk += dt * speed * 1.4;
    // 足音（第27版）: 歩く動きの半周ごとに 1 歩。地面の種類で音が変わる
    const sph = Math.floor(player.walk / Math.PI);
    if (sph !== player.stepPh) { player.stepPh = sph; if (moving && player.onGround && !dead) AU.step(groundKind(), null, speed > 9 ? 1.25 : 1); }

    camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
    const bob = moving && player.onGround ? Math.sin(player.walk) * 0.045 : 0;
    camera.position.set(player.pos.x, player.pos.y + EYE + bob, player.pos.z);
    if (dead) {
      // 倒れたとき: 視点が低くなって傾く
      const kd = Math.min(1, (M.respawnSec - M.deadT) / 0.6);
      camera.position.y -= kd * 1.25; camera.rotation.z += kd * 0.6;
    }
    if (M.on || co()) { wand.visible = !dead && st.wand !== 'bare'; handGlow.visible = !dead && st.wand === 'bare'; }
    if (st.shake > 0.001) {
      // 第42版: 毎フレームでたらめに動かすとガタガタ震えて見えるので、速さのちがう sin を重ねてなめらかに揺らす（強さは前と同じ）
      const k = H.scale, a = st.shake * k; shakePh += realDt * 30;
      camera.position.x += Math.sin(shakePh * 1.7) * a * 0.25;
      camera.position.y += Math.sin(shakePh * 2.3 + 1.3) * a * 0.25;
      camera.rotation.z += Math.sin(shakePh * 1.1 + 0.7) * a * 0.02;
      st.shake *= Math.pow(0.02, realDt);
    }
    const ho = H.offsets(dt);
    camera.translateX(ho.x); camera.translateY(ho.y); camera.rotation.z += ho.roll;
    // 揺れで視点（＝ねらい）もぶれる
    camera.rotation.x += ho.pitch; camera.rotation.y += ho.yaw;
    // 杖のゆれと反動
    st.recoil = Math.max(0, st.recoil - dt * 6);
    st.castGlow = Math.max(0, st.castGlow - dt * 3);
    const sway = moving ? Math.sin(player.walk * 0.5) * 0.02 : Math.sin(st.time * 1.5) * 0.005;
    wand.position.set(0.3 + sway, -0.29 + Math.abs(sway) * 0.6 - st.recoil * 0.03, -0.62 + st.recoil * 0.1);
    wand.rotation.x = st.recoil * 0.25;
    wandGlow.scale.setScalar((0.22 + st.castGlow * 0.4 + Math.sin(st.time * 4) * 0.02) * wandModel.userData.glowK);
    wandGem.rotation.y += dt * 2;
    castCircle.material.opacity = st.castGlow * 0.9;
    castCircle.scale.setScalar(0.6 + (1 - st.castGlow) * 0.8);
    castCircle.rotation.z += dt * 4;
    updateBuild(dt);
    updateSupport(dt);
    if (handGlow.visible) handGlow.scale.setScalar(0.14 + st.castGlow * 0.25 + Math.sin(st.time * 3) * 0.02);
  }

  function updateAimMarker() {
    const spec = st.slots[st.slot];
    const areaForms = { rain: 1, mist: 1, vortex: 1, lob: 1, meteor: 1 };
    const SECRET_AREA = { moths: 6, cumulo: 10, horizon: 10, yggdrasil: 12, dilation: 10, philosopher: 9 };
    if (!spec || !(spec.secret ? SECRET_AREA[spec.secret] : areaForms[spec.form]) || st.paused) { aimMarker.visible = false; return; }
    const aim = getAim(70);
    const p = spec.form === 'lob' && aim.target ? aim.target.pos.clone() : groundPointOf(aim, spec.form === 'lob' ? 50 : 45);
    aimMarker.visible = true;
    aimMarker.position.set(p.x, W.heightAt(p.x, p.z) + 0.07, p.z);
    const r = spec.secret ? SECRET_AREA[spec.secret] : spec.form === 'rain' || spec.form === 'meteor' ? spec.area : spec.radius;
    aimMarker.scale.setScalar(r);
    aimMarker.material.color.set(colorsOf(spec)[0]);
    aimMarker.rotation.z += 0.01;
  }

  function step(dt) {
    st.time += dt;
    for (let i = timers.length - 1; i >= 0; i--) if (timers[i].t <= st.time) { const fn = timers[i].fn; timers.splice(i, 1); fn(); }
    st.mp = Math.min(st.mpMax, st.mp + st.mpRegen * dt);
    const inDil = dilations.length > 0 && M.on && timeK(player.pos, 'me') < 1; // 相手の時間遅延の中では、魔法の待ち時間も遅れる
    if (inDil && !st.inDil) popup(ahead(2.4, 0.4), '時間が遅れている', 'pvp');
    st.inDil = inDil;
    for (let i = 0; i < st.cds.length; i++) st.cds[i] = Math.max(0, st.cds[i] - dt * (inDil ? 0.3 : 1));
    if (D.on && !D.alive) input.mouseDown = false;
    for (const k in st.charges) { const c = st.charges[k]; if (c.n < (c.max || MG.SLOT_CHARGES)) { c.t += dt; if (c.t >= MG.RECHARGE_SEC) { c.n++; c.t = 0; } } else c.t = 0; }
    st.gcd = Math.max(0, st.gcd - dt);
    if (st.comboT > 0) { st.comboT -= dt; if (st.comboT <= 0) st.combo = 0; }
    if (input.mouseDown && input.locked) G.castSlot(st.slot);
    if (M.on) updateMatch(dt);
    updatePlayer(dt);
    updateTargets(dt);
    if (CO.on) updateMates(dt);
    updateDungeon(dt);
    updateSpot(dt);
    updateProjs(dt);
    updateFields(dt);
    updateBarriers(dt);
    for (let i = beams.length - 1; i >= 0; i--) {
      const b = beams[i]; b.t += dt;
      const k = 1 - b.t / b.life;
      b.meshes.forEach((m, j) => { m.material.opacity = Math.max(0, k) * (j ? 0.95 : 0.75); const w = b.width * (j ? 0.35 : 1) * (0.6 + k * 0.6); m.scale.x = m.scale.z = w; });
      if (b.t >= b.life) { b.meshes.forEach((m) => { scene.remove(m); m.material.dispose(); }); beams.splice(i, 1); }
    }
    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i]; b.t += dt; b.jt -= dt;
      if (b.jt <= 0) { b.jt = 0.04; jitterBolt(b); }
      b.lines.forEach((l) => { l.material.opacity = Math.max(0, 1 - b.t / b.life); });
      if (b.t >= b.life) { scene.remove(b.group); b.lines.forEach((l) => { l.geometry.dispose(); l.material.dispose(); }); bolts.splice(i, 1); }
    }
    for (let i = spikes.length - 1; i >= 0; i--) {
      const s = spikes[i]; s.t += dt;
      const rise = Math.min(1, s.t / 0.12), sink = s.t > s.life - 0.3 ? (s.t - (s.life - 0.3)) / 0.3 : 0;
      s.group.position.y = s.y0 - s.h * (1 - rise) - s.h * sink;
      if (s.t >= s.life) { scene.remove(s.group); spikes.splice(i, 1); }
    }
    W.update(dt, player.pos);
    // チャレンジ
    if (st.challenge) {
      st.challenge.left -= dt;
      if (st.challenge.left <= 0) { st.challenge.left = 0; const sc = st.score; st.challenge = null; if (MG.UI) MG.UI.onChallengeEnd(sc); }
    }
    FX.update(dt);
    updateAimMarker();
  }

  // 第59版: 場所と戦いの様子から、BGM と環境音の場面を決める（0.25 秒ごと）
  let musT = 0;
  function musicScene(dt) {
    if (!AU.setScene || (musT -= dt) > 0) return;
    musT = 0.25;
    let s = W.stage, k = 1, o = null;
    if (s === 'field' && D.on && D.field) {
      const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord');
      s = t ? 'boss' : D.fieldWon ? 'dawn' : 'field'; if (t) k = t.skPh || 1;
    } else if (s === 'dungeon') {
      const dd = W.dun && W.dun.data, b = dd && dd.boss ? targets.find((q) => q.isEnemy && q.alive && q.E && q.E.boss) : null;
      if (b) { s = 'guard'; k = b.hp < b.maxHp * 0.5 ? 2 : 1; } else if (dd && dd.iceField) o = { ice: true };
    } else if (s !== 'town' && s !== 'arena') s = 'practice';
    AU.setScene(s, k, o);
  }
  function frame(ts) {
    requestAnimationFrame(frame);
    const now = ts / 1000;
    let dt = clockLast ? now - clockLast : 0.016;
    clockLast = now;
    dt = Math.min(dt, 0.05);
    realDt = dt;
    if (hitStopT > 0) { hitStopT = Math.max(0, hitStopT - dt); if (solo()) dt *= 0.05; } // 第42版: ヒットストップの間は、世界の動きをほぼ止める
    // 対戦中は、メニューを開いていても世界は進み続ける（入力だけ止まる）
    if (st.running && (!st.paused || M.on || CO.on)) step(dt);
    else {
      // 止まっている間も景色だけは少し動かす
      W.update(dt, null);
      camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
      camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
      FX.update(dt * 0.25);
    }
    musicScene(realDt);
    W.follow(camera.position);
    renderer.render(scene, camera);
    if (st.shatterReq) { st.shatterReq = false; if (MG.UI && MG.UI.shatter) MG.UI.shatter(renderer.domElement); } // 第52版: 描いた直後の画面を割る
    if (EF.ready) EF.draw(st.running && (!st.paused || M.on || CO.on) ? dt : 0, camera, renderer);
    if (MG.UI) MG.UI.updateHud();
  }

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = w < h ? 82 : 72;
    camera.updateProjectionMatrix();
    FX.resize(h * renderer.getPixelRatio(), camera.fov);
  }

  // ======================================================================
  //  初期化・公開する操作
  // ======================================================================
  G.init = function (container) {
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    } catch (e) {
      return false;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.id = 'game-canvas';
    renderer.domElement.setAttribute('aria-label', '3D の練習場');
    container.appendChild(renderer.domElement);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(72, 1, 0.05, 700);
    scene.add(camera);
    G.camera = camera; // 第46版: 重いモデル（Blender の魔竜）が、壁の向こうにいるかを調べるのに使う
    FX.init(scene);
    buildWorld();
    buildWand();
    setupInput(renderer.domElement);
    window.addEventListener('resize', resize);
    resize();
    for (let i = 0; i < TARGET_N; i++) spawnTarget(null, null, i);
    targets.forEach((t) => (t.spawnT = 1));
    requestAnimationFrame(frame);
    // 本物の物理（Jolt）とエフェクト（Effekseer）は、裏で読み込んで、準備できたら使い始める
    G.engines = { phys: 'loading', efk: 'loading' };
    EF.init(renderer).then((ok) => { G.engines.efk = ok ? 'on' : 'off'; if (MG.UI && MG.UI.onEngines) MG.UI.onEngines(); });
    PH.init().then((ok) => { if (ok) W.enablePhysics(); G.engines.phys = ok ? 'on' : 'off'; if (MG.UI && MG.UI.onEngines) MG.UI.onEngines(); });
    return true;
  };

  G.start = function () {
    st.running = true; st.paused = false; clockLast = 0;
    if (!st.started && !M.on) { st.started = true; G.goStage('town', W.TOWN_SPAWN); resumeRun(); }
  };
  G.setPaused = function (v) { st.paused = !!v; if (v) { input.mouseDown = false; input.keys = {}; input.move.x = input.move.y = 0; if (MG.Draw) MG.Draw.cancelStroke(); } };

  // ======================================================================
  //  成長（第26版）: レベル・経験値・能力・お金・持っている杖（回復薬は第40版でなくした）
  //  能力は対戦にも反映する（最大HP・最大MP・MPの回復・威力・足の速さ・待ち時間）
  // ======================================================================
  const RP = MG.RPG;
  const P = (G.prog = { prog: RP.newProgress(), gold: RP.START_GOLD, wands: ['novice'], bestFloor: 0 });
  let pendingRun = null; // 第39版: 途中で閉じた探索（今の階の最初から再開する）
  let DER = RP.derive(P.prog);
  G.derived = () => DER;
  G.chainMax = () => DER.chain;
  function applyProgress() {
    DER = RP.derive(P.prog);
    const r = st.mpMax > 0 ? st.mp / st.mpMax : 1;
    st.mpMax = DER.mpMax; st.mpRegen = DER.mpRegen;
    st.mp = Math.min(st.mpMax, Math.max(0, r * st.mpMax));
    D.maxHp = DER.maxHp; if (D.hp > D.maxHp) D.hp = D.maxHp;
    if (MG.UI && MG.UI.onProgress) MG.UI.onProgress();
  }
  // 保存データから読み込む（ui.js が起動時に呼ぶ）
  G.setProgress = function (o) {
    o = o || {};
    P.prog = RP.validProgress(o.prog);
    P.gold = Math.max(0, Math.round(+o.gold) || 0);
    // 第40版: 回復薬をなくした。持っていた回復薬は、買ったときの値段（1 個 30 G）でお金に戻す
    const oldPot = Math.max(0, Math.min(9, Math.round(+o.potions) || 0));
    if (oldPot) P.gold += oldPot * 30;
    P.wands = Array.isArray(o.wands) ? ['novice'].concat(o.wands.filter((id) => MG.WAND_MAP[id] && id !== 'novice' && id !== 'bare')) : ['novice'];
    P.wands = [...new Set(P.wands)];
    P.bestFloor = Math.max(0, Math.round(+o.bestFloor) || 0);
    pendingRun = validRun(o.run);
    applyProgress();
    st.mp = st.mpMax; D.hp = D.maxHp;
  };
  const progNow = () => ({ prog: RP.cloneProgress(P.prog), gold: P.gold, wands: P.wands.slice(), bestFloor: P.bestFloor });
  // 保存する中身。探索中は「今の階に着いた時点」を保存する。倒れて失うと決まったあとは、失ったあとの中身を保存する
  G.getProgress = function () {
    if (D.on && D.run) {
      if (D.lost && !D.field) return Object.assign(progNow(), { prog: RP.cloneProgress(D.run.snapshot) });
      if (D.cp) return JSON.parse(JSON.stringify(D.cp));
    } else if (pendingRun) return Object.assign(progNow(), { run: pendingRun });
    return progNow();
  };
  function validRun(r) {
    if (!r || typeof r !== 'object' || !r.snapshot || typeof r.snapshot !== 'object') return null;
    const n = (v, a, b) => Math.max(a, Math.min(b, Math.round(+v) || 0));
    if (!(+r.floor >= 1) || !Number.isFinite(+r.seed)) return null;
    return { floor: n(r.floor, 1, 999), seed: n(r.seed, 0, 1e9), hp: n(r.hp, 1, 1e5), mp: n(r.mp, 0, 1e5), snapshot: RP.validProgress(r.snapshot),
      gold: n(r.gold, 0, 1e9), xp: n(r.xp, 0, 1e9), kills: n(r.kills, 0, 1e7), startLevel: n(r.startLevel, 1, 999), floors: n(r.floors, 1, 999) };
  }
  G.playerPos = () => player.pos;
  G.playerYaw = () => player.yaw;
  G.enemyYaw = (id) => { const t = targets.find((q) => q.id === id); return t ? t.yaw : null; }; // 動作確認用（第38版）
  G.enemyDots = () => targets.filter((t) => t.isEnemy && t.alive && (!t.E.mimic || t.awake)).map((t) => ({ x: t.pos.x, z: t.pos.z, boss: !!t.E.boss }));
  G.ownsWand = (id) => id === 'bare' || P.wands.includes(id);
  // 杖を買う。戻り値: 'ok' | 'owned' | 'gold' | 'invalid'
  G.buyWand = function (id) {
    if (!MG.WAND_MAP[id] || id === 'bare') return 'invalid';
    if (P.wands.includes(id)) return 'owned';
    const price = RP.WAND_PRICE[id] || 0;
    if (P.gold < price) return 'gold';
    P.gold -= price; P.wands.push(id);
    if (MG.UI && MG.UI.onProgress) MG.UI.onProgress();
    return 'ok';
  };
  // 経験値をもらう（レベルが上がると、MP と、ランダムに 1 つの能力が上がる）
  G.gainXp = function (n) {
    const ups = RP.addXp(P.prog, n);
    if (ups.length) {
      applyProgress();
      st.mp = st.mpMax; if (D.on && D.alive) D.hp = Math.min(D.maxHp, D.hp + Math.round(D.maxHp * 0.3));
      AU.reveal(6);
      FX.emit(new V3(player.pos.x, player.pos.y + 0.5, player.pos.z), { count: 60, c1: '#ffe9a0', c2: '#7fd8ff', speed: 2, up: 5, jitter: 0.8, life: 1.1, size: 0.3, drag: 1 });
      FX.ring(new V3(player.pos.x, player.pos.y + 0.1, player.pos.z), '#ffe9a0', 0.4, 4, 0.6);
      ups.forEach((u) => { if (MG.UI && MG.UI.onLevelUp) MG.UI.onLevelUp(u); });
    } else if (MG.UI && MG.UI.onProgress) MG.UI.onProgress();
    return ups;
  };
  // ことばの数の封印（2 語 → Lv5 で 3 語 → Lv12 で 4 語）
  function sealedMsg(n) {
    if (MG.UI) MG.UI.toast(`${n}語の魔法は、まだ封印されています（Lv${RP.sealLevel(n)} で解ける）`);
    AU.error();
  }
  G.isSealed = (seq) => !!seq && seq.length > DER.chain;

  // ======================================================================
  //  ステージの行き来（第26版）: 村・練習場・ダンジョン・闘技場（対戦）
  // ======================================================================
  function clearStageThings() {
    projs.slice().forEach(() => removeProj(projs.length - 1));
    clearFields(); timers.length = 0;
    targets.slice().forEach((t) => removeTargetObj(t));
    targets.length = 0;
    clearBarriers(); clearDungeonThings();
    G.noRespawn = false;
  }
  G.goStage = function (name, spawn) {
    if (M.on) return false;
    clearStageThings();
    W.setStage(name);
    W.resetTerrain();
    const sp = spawn || (name === 'town' ? W.TOWN_SPAWN : name === 'practice' ? W.PRACTICE_SPAWN : [0, 16, 0]);
    placeAt(sp);
    if (name === 'practice') G.resetTargets();
    st.spot = null; if (MG.UI && MG.UI.onSpot) MG.UI.onSpot(null);
    if (MG.UI && MG.UI.onStage) MG.UI.onStage(name);
    return true;
  };
  // 近くにある「入れる場所」（村の神殿・店・門、練習場の門、ダンジョンの階段・ポータル）
  function spotsHere() {
    if ((W.stage === 'dungeon' || W.stage === 'field') && D.on && W.dun) {
      // 第33版: 帰還ポータルは輪の中、下の階への穴は穴の上に入ると使える
      const out = [{ id: 'portal', label: '帰還ポータル', x: W.dun.portal.x, z: W.dun.portal.z, r: 2.8, hint: D.field ? '村へ帰る' : '村へ帰る（拾った物を持ち帰る）', touch: { x: W.dun.portal.x, z: W.dun.portal.z, r: 1.4 } }];
      out[0].confirm = true; // 第37版: 帰還ポータルは、触れると確認画面を出す
      // 第37版: 守護者の部屋の重い扉（F キーで開ける・閉める）
      (W.dun.doors || []).forEach((d, i) => out.push({ id: 'door' + i + (d.sealed ? 's' : d.open ? 'o' : 'c'), door: i, label: '扉', x: d.x, z: d.z, r: 3.4, hint: d.sealed ? '守護者を倒すまで開かない' : d.open ? '扉を閉める' : '重い扉を開ける' }));
      // 第48版: 隠し部屋の扉（迷路の行き止まりの扉と、中の扉）。触れるとワープする。中の扉は、モンスターを倒すまで開かない
      const H = W.dun.hidden;
      if (H) {
        const tp = (dr) => ({ x: dr.x - dr.out[0] * 1.1, z: dr.z - dr.out[1] * 1.1, r: 1.35 });
        out.push({ id: 'hdoorIn', hdoor: 'in', label: '古い石の扉', x: H.doorIn.x, z: H.doorIn.z, r: 3.4, hint: '紋様が光っている…（触れると扉の向こうへ）', touch: tp(H.doorIn) });
        out.push({ id: H.locked ? 'hdoorOutL' : 'hdoorOut', hdoor: 'out', label: '古い石の扉', x: H.doorOut.x, z: H.doorOut.z, r: 3.4, hint: H.locked ? 'モンスターを倒すまで出られない' : '触れると元の場所へ戻る', touch: tp(H.doorOut) });
      }
      if (W.dun.stairsOpen) out.push({ id: 'stairs', label: '下の階', x: W.dun.stairs.x, z: W.dun.stairs.z, r: 2.6, hint: `下の階へ進む（地下 ${D.floor + 1} 階）`, touch: { x: W.dun.stairs.x, z: W.dun.stairs.z, r: 1.4 } });
      return out;
    }
    return (W.SPOTS && W.SPOTS[W.stage]) || [];
  }
  // 体が「触れると入る」範囲に入っているか
  const inTouch = (s) => { const t = s.touch, p = player.pos; if (!t) return false; if (t.r) return Math.hypot(p.x - t.x, p.z - t.z) < t.r && p.y < 3; return Math.abs(p.x - t.x) < t.hx && Math.abs(p.z - t.z) < t.hz && p.y < 4; };
  let touchCd = 0; // 移動した直後は、少しのあいだ触れても移動しない（行ったり来たりしないように）
  let entryHold = false; // パーティーのとき、入口の渦に触れて編成を開いたら、外へ出るまで開き直さない
  let portalHold = false; // 帰還ポータルの確認画面を出したあと、外へ出るまで出さない
  G.leaveByPortal = () => (D.on && D.alive ? leaveDungeon('portal') : false); // 確認画面の「帰る」
  function updateSpot(dt) {
    touchCd = Math.max(0, touchCd - (dt || 0));
    if (D.on && !D.alive) { if (st.spot) { st.spot = null; if (MG.UI && MG.UI.onSpot) MG.UI.onSpot(null); } return; } // 倒れている間は、扉・穴・ポータルを使えない
    let best = null, bd = 1e9;
    for (const s of spotsHere()) {
      if (s.touch) {
        const inside = inTouch(s);
        // 帰還ポータル: 触れると確認画面。いったん外へ出るまでは、もう一度は出さない
        if (s.confirm) { if (inside && !portalHold && touchCd <= 0 && !M.on && !st.paused) { portalHold = true; if (MG.UI && MG.UI.confirmPortal) MG.UI.confirmPortal(D.run); else enterSpot(s); } if (!inside) portalHold = false; continue; }
        if ((s.id === 'dungeon' || s.id === 'field') && CO.on) { if (inside && !entryHold && !st.paused && touchCd <= 0) { entryHold = true; enterSpot(s); } if (!inside) entryHold = false; continue; }
        if (s.id === 'stairs' && co()) continue; // パーティーでは、全員が穴に集まると部屋主の合図で下りる
        if (touchCd <= 0 && !M.on && !st.paused && inside) { touchCd = 1.2; enterSpot(s); return; }
        continue;
      } // ポータルや穴は、触れたらすぐ入る
      const d = Math.hypot(player.pos.x - s.x, player.pos.z - s.z); if (d < s.r && d < bd) { bd = d; best = s; }
    }
    if ((best && best.id) !== (st.spot && st.spot.id)) { st.spot = best; if (MG.UI && MG.UI.onSpot) MG.UI.onSpot(best); }
  }
  // F キー: 近くの場所（神殿・杖の店）に入る。all（動作確認用）なら、触れて入る場所も近ければ使う
  G.interact = function (all) {
    if (co() && CO.revTo && !st.paused) return true; // 倒れた仲間のそばの F は蘇生（扉や魔法より先）
    let s = st.spot;
    if (all && !s) { let bd = 1e9; for (const q of spotsHere()) { const d = Math.hypot(player.pos.x - q.x, player.pos.z - q.z); if (d < q.r && d < bd) { bd = d; s = q; } } }
    if (!s || !st.running || st.paused || M.on || (D.on && !D.alive)) return false;
    touchCd = 1.2;
    return enterSpot(s);
  };
  // 第48版: 隠し部屋の中のモンスターが生きている間は、中の扉から出られない（お宝の部屋はいつでも出られる）
  function hiddenLocked() {
    return !!(D.data && D.data.hidden && D.data.hidden.kind === 'elite' && targets.some((t) => t.isEnemy && t.alive && t.elite));
  }
  // その場所へ一瞬で移る（向きも変える）。紫の光が両方の場所に出る
  function warpPlayer(to) {
    const from = new V3(player.pos.x, 1.2, player.pos.z);
    FX.emit(from, { count: 30, c1: '#a050ff', c2: '#e0c8ff', speed: 4, life: 0.6, size: 0.35, drag: 3 });
    player.pos.set(to.x, W.floorAt(to.x, to.z, 1), to.z); player.vy = 0; if (player.iv) player.iv.set(0, 0, 0);
    player.yaw = to.yaw; player.pitch = 0;
    camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z); camera.rotation.set(0, player.yaw, 0, 'YXZ'); camera.updateMatrixWorld(true);
    FX.emit(new V3(to.x, 1.2, to.z), { count: 40, c1: '#a050ff', c2: '#e0c8ff', speed: 5, life: 0.7, size: 0.4, drag: 3 });
    AU.cast('arcane'); st.shake = Math.max(st.shake, 0.08);
    touchCd = 1.5;
  }
  function enterSpot(s) {
    AU.click();
    if (s.hdoor) { // 第48版: 隠し部屋の扉
      const H = W.dun && W.dun.hidden; if (!H) return false;
      if (s.hdoor === 'out' && hiddenLocked()) { popup(ahead(2.4, 0.2), 'モンスターを倒すまで出られない', 'pvp'); AU.blocked(ap(new V3(s.x, 1.5, s.z))); touchCd = 1.5; return true; }
      warpPlayer(s.hdoor === 'in' ? H.inside : H.outside);
      return true;
    }
    if (s.door != null) { // 第37版: 重い扉を開ける・閉める
      const dd = W.dun && W.dun.doors && W.dun.doors[s.door];
      if (dd && dd.sealed) { popup(ahead(2.4, 0.2), '守護者を倒すまで開かない', 'pvp'); AU.blocked(ap(new V3(s.x, 1.5, s.z))); return true; } // 第43版
      const open = W.toggleDoor(s.door);
      coSend({ t: 'door', i: s.door, o: open ? 1 : 0 });
      const p = new V3(s.x, 1.5, s.z); AU.step('heavy', ap(p), 1.8); AU.impact('earth', 1.2, ap(p)); st.shake = Math.max(st.shake, 0.12);
      return true;
    }
    if (s.id === 'temple' || s.id === 'shop') { if (MG.UI) MG.UI.open(s.id); return true; }
    if (s.id === 'practice') return G.goStage('practice', W.PRACTICE_SPAWN);
    if (s.id === 'town') return G.goStage('town', [0, 27, 0]);
    if (s.id === 'dungeon') { if (CO.on) { if (CO.hook.entrance) CO.hook.entrance('dungeon'); return false; } return G.enterDungeon(); }
    if (s.id === 'field') { if (CO.on) { if (CO.hook.entrance) CO.hook.entrance('field'); return false; } return G.enterField(); } // 第52版
    if (s.id === 'stairs') return co() ? false : nextFloor(D.floor + 1);
    if (s.id === 'portal') return leaveDungeon('portal');
    return false;
  };

  // ======================================================================
  //  ダンジョン（第26版）: 迷路の階を下へ進む。帰るには帰還ポータルを使う。
  //  ひとりで倒れると、その回に拾った物とその回の経験値を失って、神殿で蘇る
  // ======================================================================
  const D = (G.dun = { on: false, floor: 0, hp: 150, maxHp: 150, alive: true, run: null, cp: null, lost: false, seed: 0, invul: 0, explored: null, chests: [], ebolts: [], data: null, deadT: 0 });
  let lastHitPos = null; // 敵の攻撃が来た場所（大盾で前から受けたか調べる）
  function clearDungeonThings() {
    D.chests.forEach((c) => scene.remove(c.g)); D.chests.length = 0;
    D.ebolts.forEach((b) => { scene.remove(b.glow); scene.remove(b.core); }); D.ebolts.length = 0;
    clearSky();
    if (SWM.g) { SWM.g.pts.visible = false; SWM.alpha = 0; } // 第56版: 光の粒の群れも片づける
  }
  G.enterDungeon = function () { return CO.on ? false : startRun(null); };
  function startRun(party, opt) {
    if (M.on || D.on) return false;
    D.field = !!(opt && opt.field); D.fieldLv = Math.round(clamp(opt && opt.lv, 1, 99)) || 1; D.fieldWon = false; // 第52版: 草原のボス戦
    st.challenge = null;
    D.coop = !!party; CO.rev = null; CO.revTo = null;
    pendingRun = null;
    D.on = true; D.alive = true; D.lost = false; D.cp = null;
    D.run = { snapshot: RP.cloneProgress(P.prog), gold: 0, xp: 0, kills: 0, startLevel: P.prog.level, floors: 0 };
    D.hp = D.maxHp; st.mp = st.mpMax;
    resetSup();
    nextFloor(1, party ? party.seed : null);
    return true;
  }
  // 階の種から決まる 0〜1 の数（再開しても、仲間の画面でも、宝箱の中身や敵の位置が同じになる）
  function seeded(seed, i, k) {
    let h = Math.imul(seed ^ 0x5bd1e995, 2654435761) ^ Math.imul(i + 1, 1597334677) ^ Math.imul(k + 1, 3812015801);
    h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function checkpoint() {
    const r = D.run;
    D.cp = Object.assign(progNow(), { run: { floor: D.floor, seed: D.seed, hp: Math.max(1, Math.round(D.hp)), mp: Math.round(st.mp), snapshot: RP.cloneProgress(r.snapshot),
      gold: r.gold, xp: r.xp, kills: r.kills, startLevel: r.startLevel, floors: r.floors } });
  }
  function resumeRun() {
    const r = pendingRun;
    if (!r || M.on || D.on) return false;
    pendingRun = null;
    D.on = true; D.alive = true; D.lost = false; D.cp = null; D.coop = false;
    D.run = { snapshot: RP.cloneProgress(r.snapshot), gold: r.gold, xp: r.xp, kills: r.kills, startLevel: r.startLevel, floors: r.floors };
    D.hp = Math.min(D.maxHp, r.hp); st.mp = Math.min(st.mpMax, r.mp);
    resetSup();
    nextFloor(r.floor, r.seed);
    if (MG.UI && MG.UI.onResume) MG.UI.onResume(r.floor);
    return true;
  }
  // 対戦に呼ばれたら探索を中断する（持ち帰りにはせず、対戦のあとに今の階の最初から再開する）
  function suspendRun() {
    if (!D.on) return;
    if (D.lost || !D.cp) { leaveDungeon('death', true); return; }
    const c = D.cp;
    P.prog = RP.cloneProgress(c.prog); P.gold = c.gold; P.bestFloor = c.bestFloor;
    pendingRun = c.run;
    D.on = false; D.alive = true; D.run = null; D.cp = null;
    clearDungeonThings();
    applyProgress();
  }
  function nextFloor(f, seed0) {
    if (!D.on) return false;
    if (D.field) return fieldFloor(seed0);
    clearStageThings();
    if (W.stage !== 'dungeon') { W.setStage('dungeon'); if (MG.UI && MG.UI.onStage) MG.UI.onStage('dungeon'); }
    const seed = seed0 != null ? seed0 : (Math.random() * 1e9) | 0;
    const data = RP.makeFloor(f, seed);
    D.seed = seed;
    D.floor = f; D.data = data; D.run.floors = Math.max(D.run.floors, f);
    W.buildDungeon(data);
    W.resetTerrain();
    D.explored = new Uint8Array(data.N * data.N);
    const s = W.dun.start;
    placeAt([s.x, s.z, seeded(seed, 0, 9) * Math.PI * 2]);
    const coNow = co();
    CO.rev = null; CO.revTo = null; CO.lastSeq = 0;
    if (coNow) {
      const o = [[0, 0], [1.4, 0], [-1.4, 0], [0, 1.4]][Math.max(0, CO.ids.indexOf(CO.me)) % 4];
      player.pos.x += o[0]; player.pos.z += o[1]; W.pushOut(player.pos, 0.45);
      touchCd = 1.2;
    }
    D.invul = 1.5;
    // 敵と宝箱
    const sc = RP.scale(f);
    data.spawns.forEach((e, i) => {
      const [x, z] = RP.tileToWorld(e.t[0], e.t[1]);
      // 人数で増えるのは HP だけ（1人増えるごとに +60%、守護者は +80%）
      const hpK = coNow && RP.ENEMIES[e.type] ? 1 + (CO.n - 1) * (RP.ENEMIES[e.type].boss ? 0.8 : 0.6) : 1;
      const mw = e.type === 'mimic' && e.face ? 0.4 : 0; // 第40版: ミミックも宝箱と同じく壁に寄せる
      const t = spawnEnemy(e.type, e.face ? new V3(x - (mw ? e.face[0] * mw : 0), 0, z - (mw ? e.face[1] * mw : 0)) : new V3(x + seeded(seed, i, 1) - 0.5, 0, z + seeded(seed, i, 2) - 0.5), f, Object.assign({}, sc, { hp: sc.hp * hpK }), 'e' + i);
      if (t && e.face) { t.yaw = Math.atan2(e.face[0], e.face[1]); t.postYaw = t.yaw; } // 第38版: 守護者は扉の方を向いて、その場で待つ
      if (t && e.elite) makeElite(t); // 第43版: 隠し部屋の物凄く強いモンスター
    });
    data.chests.forEach((c, i) => { const [x, z] = RP.tileToWorld(c.t[0], c.t[1]); spawnChest(new V3(x, 0, z), f, i, c.face, c.big); });
    D.hiddenSeen = false;
    if (f > P.bestFloor) P.bestFloor = f;
    checkpoint();
    st.spot = null; if (MG.UI && MG.UI.onSpot) MG.UI.onSpot(null);
    if (MG.UI && MG.UI.onFloor) MG.UI.onFloor(f, data.boss);
    AU.respawn();
    return true;
  }
  // 第52版: 草原（天の魔導王と戦うだけの広い原っぱ）。仕組みはダンジョンの 1 階と同じ（パーティー・蘇生・全滅をそのまま使う）
  function fieldFloor(seed0) {
    clearStageThings();
    if (W.stage !== 'field') { W.setStage('field'); if (MG.UI && MG.UI.onStage) MG.UI.onStage('field'); }
    const seed = seed0 != null ? seed0 : (Math.random() * 1e9) | 0;
    const data = RP.makeField(seed, D.fieldLv);
    D.seed = seed; D.floor = RP.FIELD_FLOOR; D.data = data; D.explored = null;
    W.buildField(data);
    W.resetTerrain();
    const s = W.dun.start;
    placeAt([s.x, s.z, 0]);
    const coNow = co();
    CO.rev = null; CO.revTo = null; CO.lastSeq = 0;
    if (coNow) {
      const o = [[0, 0], [1.6, 0], [-1.6, 0], [0, 1.6]][Math.max(0, CO.ids.indexOf(CO.me)) % 4];
      player.pos.x += o[0]; player.pos.z += o[1]; W.pushOut(player.pos, 0.45);
    }
    touchCd = 2;
    D.invul = 4.5;
    D.fieldGo = false; D.fieldHp = coNow ? 1 + (CO.n - 1) * 0.8 : 1; // 第57版: ボスは、始まりの場所から少し歩くと現れる（fieldBegin）
    D.cp = null; D.fieldWon = false; D.fieldT0 = st.time;
    st.spot = null; if (MG.UI && MG.UI.onSpot) MG.UI.onSpot(null);
    if (MG.UI && MG.UI.onFloor) MG.UI.onFloor(D.floor, true);
    AU.respawn();
    return true;
  }
  // 第57版: 天の魔導王が降りてくる（誰かが始まりの場所から FIELD_GO m 進んだとき。send: 仲間に知らせる）
  const FIELD_GO = 14;
  function fieldBegin(send) {
    if (!D.on || !D.field || D.fieldGo) return false;
    D.fieldGo = true; D.fieldT0 = st.time;
    const data = D.data, sc = RP.fieldScale(D.fieldLv), hpK = D.fieldHp || 1; // 人数で増えるのは HP だけ
    data.spawns.forEach((e, i) => {
      const t = spawnEnemy(e.type, new V3(e.x, 0, e.z), 1, Object.assign({}, sc, { hp: sc.hp * hpK }), 'e' + i);
      if (!t) return;
      t.pos.y = 20; t.group.position.y = 20; t.yaw = 0; t.awake = true; t.netPos.copy(t.pos);
      t.sk = { intro: 4.4, cd: 2.0, strafe: 1, flipT: 5 }; t.skInv = 4.6; t.armsN = 2; t.skPh = 1;
      skyIntro(t); // 第53版: 空の巨大な魔法陣とひび
    });
    after(1.2, () => { if (D.on && D.field && MG.UI && MG.UI.bossTitle) MG.UI.bossTitle('天の魔導王', '空を統べる、六つの腕の王'); });
    if (send) coSend({ t: 'fgo' });
    return true;
  }
  G.enterField = function () { return CO.on ? false : startRun(null, { field: true, lv: P.prog.level }); };
  // ダンジョンを出る（how: 'portal' = 持ち帰る / 'death' = 失う / 'quit' = 対戦などで中断）
  function leaveDungeon(how, quiet) {
    if (!D.on) return false;
    const run = D.run;
    const wasCo = co();
    const sum = { how, party: wasCo, floor: D.floor, gold: run.gold, xp: run.xp, kills: run.kills, startLevel: run.startLevel, level: P.prog.level };
    if (D.field) { // 第52版: 草原は何も持ち帰らず、倒れても何も失わない
      Object.assign(sum, { field: true, won: !!D.fieldWon, time: Math.max(0, Math.round(st.time - (D.fieldT0 || st.time))), n: wasCo ? CO.n : 1, gold: 0, xp: 0 });
      if (wasCo && CO.hook.left) CO.hook.left(how);
      D.on = false; D.alive = true; D.run = null; D.cp = null; D.lost = false; D.coop = false; D.field = false; D.fieldWon = false;
      CO.rev = null; CO.revTo = null;
      if (wasCo) applyWandLook(MG.WAND_MAP[st.wand]);
      resetSup();
      applyProgress();
      D.hp = D.maxHp; st.mp = st.mpMax;
      G.goStage('town', [29.5, -36, Math.PI / 2]);
      if (!quiet && MG.UI && MG.UI.onDungeonEnd) MG.UI.onDungeonEnd(sum);
      return true;
    }
    if (how === 'portal' || how === 'host') { // host: 部屋主との通信が切れた（全員が持ち帰って帰還）
      P.gold += run.gold;
    } else {
      // 倒れた: その回の経験値（上がったレベルも）と、拾ったお金を失う
      P.prog = RP.cloneProgress(run.snapshot);
      sum.level = P.prog.level;
    }
    if (wasCo && CO.hook.left) CO.hook.left(how);
    D.on = false; D.alive = true; D.run = null; D.cp = null; D.lost = false; D.coop = false;
    CO.rev = null; CO.revTo = null;
    if (wasCo) applyWandLook(MG.WAND_MAP[st.wand]);
    resetSup();
    applyProgress();
    D.hp = D.maxHp; st.mp = st.mpMax;
    G.goStage('town', how === 'portal' ? [-20, -4, -Math.PI / 2] : how === 'host' ? W.TOWN_SPAWN : W.TEMPLE_SPAWN);
    if (!quiet && MG.UI && MG.UI.onDungeonEnd) MG.UI.onDungeonEnd(sum);
    return true;
  }
  G.leaveDungeon = leaveDungeon;
  // 敵の攻撃を受けた
  function hurtPlayer(d, from, name) {
    if (!D.on || !D.alive || D.invul > 0 || !st.running) return 0;
    if (CO.rev) { CO.rev = null; CO.revBlock = true; popup(ahead(2.4, 0.1), '蘇生が中断された', 'pvp'); } // 押し直すまで再開しない
    lastHitPos = from || null;
    d = Math.round(absorb(d));
    lastHitPos = null;
    if (d <= 0) { popup(ahead(2.4, 0.2), '吸収', 'ward'); AU.hit('force', null); return 0; }
    D.hp -= d;
    hurtFx(d); AU.hurt(d >= 25);
    H.feel('force', Math.min(1.1, 0.25 + d / 50), 0.25, Math.min(1, 0.3 + d / 60));
    if (D.hp <= 0) dungeonDeath(name);
    return d;
  }
  // 第42版: パーティーで倒れて蘇生を待っている間は、ページを閉じる・開き直す前に確認を出す（開き直すと、ひとりで階の最初からになるため）
  if (MG.Net) MG.Net.holdUnload = () => !!(D && D.on && co() && !D.alive && D.deadT === Infinity);
  function dungeonDeath(name) {
    const wait = co(); // パーティーでは、蘇生を待つ（全員が倒れたら全滅）
    D.hp = 0; D.alive = false; D.deadT = wait ? Infinity : 2.6;
    D.lost = !wait && !D.field; // ひとりなら、倒れた時点で失うことが決まる（再読み込みで取り消せない）
    CO.rev = null; CO.revTo = null;
    input.mouseDown = false;
    AU.down(); whiteFlash('#5a0010', 0.6);
    if (MG.UI && MG.UI.onDungeonDown) MG.UI.onDungeonDown(name || '', wait);
    if (wait && CO.hook.life) CO.hook.life(false);
  }
  // ---- 宝箱 ----
  let chestMats = null;
  function spawnChest(p, f, idx, face, big) {
    // 第40版: 壁ぎわのマスでは、背中を壁から 0.15m ほど離して置き、正面（+Z）を部屋の内側へ向ける
    if (face && !big) { p = p.clone(); p.x -= face[0] * 0.4; p.z -= face[1] * 0.4; }
    if (!chestMats) chestMats = { wood: new THREE.MeshStandardMaterial({ color: 0x7a4a24, roughness: 0.8, flatShading: true }), gold: new THREE.MeshStandardMaterial({ color: 0xe8b04a, emissive: 0x8a5a10, emissiveIntensity: 0.6, roughness: 0.35, metalness: 0.4 }) };
    const g = new THREE.Group(); g.position.set(p.x, W.heightAt(p.x, p.z), p.z); g.rotation.y = face ? Math.atan2(face[0], face[1]) : seeded(D.seed, idx || 0, 3) * Math.PI * 2;
    let lidP;
    if (MG.Monsters && MG.Monsters.chest) { const ch = MG.Monsters.chest(null); g.add(ch.g); lidP = ch.lid; } // 第36版: 鉄の帯と鋲の宝箱
    else {
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.7, 0.8), chestMats.wood); base.position.y = 0.35; g.add(base);
      lidP = new THREE.Group(); lidP.position.set(0, 0.7, -0.4); g.add(lidP);
      const lid = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.3, 0.84), chestMats.wood); lid.position.set(0, 0.15, 0.4); lidP.add(lid);
      [[-0.45], [0.45]].forEach(([x]) => { const b = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.72, 0.84), chestMats.gold); b.position.set(x, 0.36, 0); g.add(b); });
      const lock = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.06), chestMats.gold); lock.position.set(0, 0.6, 0.42); g.add(lock);
    }
    const glow = FX.glowSprite('#ffd36b', big ? 3.6 : 1.8); glow.position.y = 0.9; g.add(glow);
    if (big) g.scale.setScalar(1.5); // 第43版: 隠し部屋の大きな宝箱
    scene.add(g);
    D.chests.push({ g, lidP, glow, open: false, t: 0, f, i: idx || 0, x: p.x, z: p.z, big: !!big });
  }
  function updateChests(dt) {
    for (const c of D.chests) {
      if (c.open) { c.t += dt; c.lidP.rotation.x = -Math.min(1.9, c.t * 6); c.glow.visible = false; continue; }
      c.glow.scale.setScalar(1.8 + Math.sin(st.time * 3 + c.x) * 0.2);
      if (D.alive && Math.hypot(player.pos.x - c.x, player.pos.z - c.z) < 1.9) {
        if (co()) { if (!c.claimT || st.time - c.claimT > 1.5) { c.claimT = st.time; if (CO.hook.claim) CO.hook.claim(D.floor, c.i); } continue; } // だれが先か、部屋主が決める
        openChest(c);
      }
    }
  }
  function openChest(c) {
    c.open = true;
    const sc = RP.scale(c.f);
    const gold = Math.round((14 + seeded(D.seed, c.i, 4) * 26) * sc.gold * (c.big ? RP.BIG_CHEST : 1));
    D.run.gold += gold;
    let msg = c.big ? `大きな宝箱: ${gold} G` : `宝箱: ${gold} G`;
    if (c.big) { FX.emit(new V3(c.x, 1.2, c.z), { count: 160, c1: '#ffd24a', c2: '#ffffff', speed: 7, up: 6, gravity: 10, life: 1.6, size: 0.32 }); st.shake = Math.max(st.shake, 0.2); }
    popup(new V3(c.x, 1.8, c.z), msg, 'score');
    FX.emit(new V3(c.x, 1, c.z), { count: 50, c1: '#ffd24a', c2: '#fff3b8', speed: 4, up: 4, gravity: 10, life: 1, size: 0.25 });
    AU.reveal(4);
    if (MG.UI && MG.UI.onProgress) MG.UI.onProgress();
  }

  // ---- 敵 ----
  // 第43版: 隠し部屋の物凄く強いモンスター（HP 4 倍・攻撃 1.6 倍・体 1.35 倍。倒すと経験値 6 倍・お金 10 倍）。赤いもやをまとう
  // 第44版: 隠し部屋だけのモンスター（E.hidden）は、もとから強いので倍率をかけず、もやだけまとう
  function makeElite(t) {
    const K = RP.ELITE;
    t.elite = true;
    if (!t.E.hidden) { t.hp = t.maxHp = Math.round(t.hp * K.hp); t.dmg = Math.round(t.dmg * K.dmg); t.xp = Math.round(t.xp * K.xp); t.gold = Math.round(t.gold * K.gold); t.face.scale.multiplyScalar(K.size); t.r *= K.size; t.T = { cy: t.T.cy * K.size, r: t.r }; }
    const ks = t.E.hidden ? 1.4 : K.size;
    const aura = FX.glowSprite('#ff3a3a', 3.2 * ks); aura.material = aura.material.clone(); aura.material.opacity = 0.4; aura.position.y = t.E.cy; t.group.add(aura);
    drawBar(t);
  }
  const ENEMY_COL = { slime: ['#5aff8a', '#c8ffd8'], skeleton: ['#e8e2d0', '#ff5a3a'], bat: ['#6a4a9a', '#ff4a8a'], mage: ['#7a3cff', '#c8a8ff'], boss: ['#ff5a3a', '#ffb07a'],
    // 第36版: 深い階の敵
    spider: ['#8a2a2a', '#ff4a4a'], goblin: ['#8ab04a', '#e8d070'], mimic: ['#c8a050', '#ff4a4a'], armor: ['#5a8aff', '#c8e0ff'], wraith: ['#7a4aff', '#c8a8ff'], gargoyle: ['#8a8a88', '#ff9a3a'],
    salamander: ['#ff6a1a', '#ffd24a'], ifrit: ['#ff5a10', '#ffe08a'], minotaur: ['#c8402a', '#ffb07a'], lich: ['#4ac8ff', '#c8a8ff'], dragon: ['#ff4a10', '#ffd24a'], iceking: ['#8ae0ff', '#ffffff'],
    // 第45版: 隠し部屋の 4 体（第44版で入れ忘れていて、攻撃や倒したときに止まっていた）
    abyssdrake: ['#ff3a1a', '#ffb040'], frostbeast: ['#8ae0ff', '#ffffff'], arachne: ['#e8e8f0', '#9a5ad8'], starseer: ['#ffd24a', '#9a5aff'],
    // 第52版: 草原のボス
    skylord: ['#ffd86a', '#7ad8ff'] };
  const ENEMY_STEP = { skylord: 'soft', abyssdrake: 'flap', frostbeast: 'heavy', arachne: 'soft', starseer: 'soft', slime: 'slime', skeleton: 'bone', mage: 'soft', boss: 'heavy', bat: 'flap', spider: 'soft', goblin: 'soft', mimic: 'heavy', armor: 'heavy', wraith: 'soft', gargoyle: 'flap', salamander: 'soft', ifrit: 'heavy', minotaur: 'heavy', lich: 'soft', dragon: 'heavy', iceking: 'heavy' };
  function makeEnemyModel(kind, mats) {
    const g = new THREE.Group(), parts = {};
    const [c1, c2] = ENEMY_COL[kind];
    const std = (o) => { const m = new THREE.MeshStandardMaterial(o); m.userData.baseEmissive = new THREE.Color(o.emissive || 0); m.userData.baseInt = o.emissiveIntensity == null ? 1 : o.emissiveIntensity; mats.push(m); return m; };
    const box = (w, h, d, m, x, y, z, p) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x || 0, y || 0, z || 0); (p || g).add(o); return o; };
    if (kind === 'slime') {
      const jelly = std({ color: c1, emissive: c1, emissiveIntensity: 0.35, roughness: 0.2, transparent: true, opacity: 0.85 });
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.75, 16, 12), jelly); body.scale.set(1, 0.75, 1); body.position.y = 0.55; g.add(body); parts.body = body;
      const eye = std({ color: 0x111111, emissive: 0x000000 });
      [-0.25, 0.25].forEach((x) => { const e = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), eye); e.position.set(x, 0.75, 0.62); g.add(e); });
    } else if (kind === 'skeleton') {
      const bone = std({ color: 0xe8e2d0, roughness: 0.7, flatShading: true });
      const red = std({ color: 0xff3a2a, emissive: 0xff3a2a, emissiveIntensity: 1.4 });
      box(0.5, 0.65, 0.3, bone, 0, 1.25, 0); box(0.18, 0.5, 0.18, bone, 0, 0.75, 0);
      const head = box(0.42, 0.42, 0.42, bone, 0, 1.8, 0);
      [-0.1, 0.1].forEach((x) => box(0.08, 0.08, 0.04, red, x, 1.83, 0.22));
      parts.legs = [-0.15, 0.15].map((x) => { const p = new THREE.Group(); p.position.set(x, 0.55, 0); g.add(p); box(0.12, 0.55, 0.12, bone, 0, -0.27, 0, p); return p; });
      parts.arm = new THREE.Group(); parts.arm.position.set(0.35, 1.45, 0); g.add(parts.arm);
      box(0.1, 0.55, 0.1, bone, 0, -0.27, 0, parts.arm);
      const blade = box(0.08, 0.9, 0.03, std({ color: 0xbfc8d8, roughness: 0.3, metalness: 0.6 }), 0, -0.65, 0.35, parts.arm); blade.rotation.x = Math.PI / 2;
      box(0.1, 0.55, 0.1, bone, -0.35, 1.2, 0);
      void head;
    } else if (kind === 'bat') {
      const fur = std({ color: 0x2a1a3a, emissive: c1, emissiveIntensity: 0.25, roughness: 0.8, flatShading: true });
      const eye = std({ color: c2, emissive: c2, emissiveIntensity: 1.5 });
      box(0.4, 0.4, 0.5, fur, 0, 0, 0);
      [-0.1, 0.1].forEach((x) => box(0.06, 0.06, 0.03, eye, x, 0.05, 0.26));
      const sh = new THREE.Shape(); [[0, 0.1], [0.5, 0.25], [1.0, 0.05], [0.85, -0.15], [0.6, -0.05], [0.4, -0.2], [0, -0.1]].forEach(([x, y], i) => (i ? sh.lineTo(x, y) : sh.moveTo(x, y)));
      const wg = new THREE.ShapeGeometry(sh);
      parts.wings = [-1, 1].map((sd) => { const p = new THREE.Group(); p.position.x = sd * 0.18; g.add(p); const w = new THREE.Mesh(wg, std({ color: 0x3a2a4a, emissive: c1, emissiveIntensity: 0.2, side: THREE.DoubleSide })); w.rotation.x = Math.PI / 2; w.scale.set(sd, 1, 1); p.add(w); return p; });
    } else if (kind === 'mage') {
      const robe = std({ color: 0x241a3a, emissive: c1, emissiveIntensity: 0.15, roughness: 0.85, flatShading: true });
      const glow = std({ color: c2, emissive: c1, emissiveIntensity: 1.6 });
      const body = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.7, 8), robe); body.position.y = 0.85; g.add(body);
      const hood = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.7, 8), robe); hood.position.y = 1.95; g.add(hood);
      [-0.08, 0.08].forEach((x) => box(0.06, 0.04, 0.03, glow, x, 1.78, 0.25));
      const staff = box(0.06, 1.8, 0.06, std({ color: 0x3a2a1a, roughness: 0.8 }), 0.45, 1.0, 0.1);
      const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), glow); orb.position.set(0.45, 1.95, 0.1); g.add(orb); parts.orb = orb;
      parts.glow = FX.glowSprite(c1, 1.6); parts.glow.position.copy(orb.position); g.add(parts.glow);
      void staff;
    } else {
      // ボス: 赤く光る大きな石の守護者（召喚獣のゴーレムの形を大きく、暗く）
      const m2 = makeSummonModel('golem', c1, c2, mats);
      m2.g.scale.setScalar(2.3); g.add(m2.g);
      Object.assign(parts, m2.parts); parts.scaled = m2.g;
    }
    return { g, parts };
  }
  function spawnEnemy(kind, pos, f, sc, id) {
    const E = RP.ENEMIES[kind]; if (!E) return null;
    const mats = [];
    const { g: model, parts } = MG.Monsters ? MG.Monsters.build(kind, mats) : makeEnemyModel(kind, mats); // 第29版: js/monsters.js の作り込んだ見た目
    const g = new THREE.Group(); g.add(model);
    const bc = document.createElement('canvas'); bc.width = 128; bc.height = 16;
    const btex = new THREE.CanvasTexture(bc);
    const bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: btex, depthTest: false, transparent: true, fog: false }));
    bar.scale.set(E.boss ? 4 : 1.4, E.boss ? 0.3 : 0.16, 1); bar.renderOrder = 20; bar.position.y = E.barY || (E.boss ? 7.2 : E.cy + 1.2); g.add(bar);
    const hp = Math.round(E.hp * sc.hp);
    const t = {
      type: 'enemy', isEnemy: true, kind, E, T: { cy: E.cy, r: E.r }, group: g, face: model, parts, mats, hp, maxHp: hp, r: E.r, pts: 0,
      home: pos.clone(), pos: pos.clone(), center: new V3(), floatY: 0, phase: rand(0, 10), moveDir: new V3(1, 0, 0), disp: new V3(), dispV: new V3(), mass: E.boss ? 0.1 : E.fly ? 0.9 : 0.7,
      burnT: 0, burnDps: 0, burnAcc: 0, burnPop: 0, freezeT: 0, frozenHard: false, vulnT: 0, flash: 0, alive: true, dead: 0, spawnT: 0,
      dealt: {}, out: null, netPos: pos.clone(), bar, bc, btex, id: id || 'e' + Math.random().toString(36).slice(2, 7), dmg: Math.round(E.dmg * sc.dmg), xp: Math.round(E.xp * sc.xp), gold: Math.round(E.gold * sc.gold),
      awake: false, yaw: rand(0, Math.PI * 2), atkT: rand(0.6, 1.4), windup: 0, walk: 0, vy: 0, detourT: 0, stuck: 0, shots: 0,
    };
    pos.y = E.fly ? (E.flyY || 2.2) : W.floorAt(pos.x, pos.z, 1);
    t.pos.copy(pos);
    g.position.copy(t.pos); g.scale.setScalar(0.01);
    scene.add(g);
    updateCenter(t); drawBar(t); t.bar.visible = false;
    targets.push(t);
    return t;
  }
  // 立っている人（自分と、同じ階にいる仲間）
  function standing() {
    const out = [];
    if (D.alive) out.push({ player: true, self: true, pid: CO.me, inv: D.invul > 0, center: new V3(player.pos.x, player.pos.y + 1, player.pos.z) });
    if (co()) avatars.forEach((a) => { if (onMyFloor(a) && !a.netDown) out.push({ player: true, self: false, pid: a.pid, inv: a.netInv, av: a, center: new V3(a.pos.x, a.pos.y + 1, a.pos.z) }); });
    return out;
  }
  const flatDist = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);
  // 敵の攻撃相手: 立っている人か、その召喚獣（近いほう。パーティーでは見えている人を優先）
  function enemyFoe(t, ppl) {
    let best = null, bd = 1e9, bs = false;
    for (const q of ppl) {
      const d = flatDist(q.center, t.pos), seen = ppl.length > 1 && W.solidOnSegment(t.center, q.center) == null;
      if ((seen && !bs) || (seen === bs && d < bd)) { best = q; bd = d; bs = seen; }
    }
    const coNow = co();
    for (const o of targets) {
      if (!o.alive || !o.isSummon || (o.puppet && !coNow) || o.kind === 'wisp') continue;
      const d = flatDist(o.center, t.pos);
      if (d < bd - 1.5) { bd = d; best = o; }
    }
    return best ? { foe: best, d: bd } : null;
  }
  function enemyHit(t, foe, dmg) {
    if (t.E && t.E.boss && foe.center && wardBlocks(t.pos, foe.center)) return 0; // 第43版: 結界の外へは攻撃が届かない
    if (foe.self && MG.UI && MG.UI.onMeet) MG.UI.onMeet(t.kind); // 第43版: 攻撃してきたモンスターも図鑑に載る
    if (foe.player) {
      if (foe.self) return hurtPlayer(dmg, t.center.clone(), t.E.label);
      coSend({ t: 'hurt', d: Math.round(dmg), p: arr(t.center), e: t.kind }, { to: foe.pid });
      if (foe.av) foe.av.flash = 0.1;
      return dmg;
    }
    if (!foe.alive) return 0;
    foe.flash = 0.1;
    if (foe.puppet) { coSend({ t: 'shit', h: { id: foe.sid, d: Math.round(dmg) } }, { to: foe.ownerKey }); return dmg; } // 仲間の召喚獣は持ち主の画面で減らす
    return damage(foe, dmg, null, false);
  }
  function fireBolts(t, from, dir0, dmg0) {
    const E = t.E, [c1] = ENEMY_COL[t.kind];
    const n = E.spread || 1;
    for (let i = 0; i < n; i++) {
      const dir = dir0.clone().applyAxisAngle(UP, (i - (n - 1) / 2) * 0.13);
      const col = E.bolt ? E.bolt[i % E.bolt.length] : (E.boss ? '#ffb07a' : c1);
      let glow = FX.glowSprite(col, E.boss ? 2.6 : 1.4), core = FX.glowSprite('#ffffff', E.boss ? 1 : 0.5);
      if (E.rock) { // 第37版: 石の守護者が投げる岩（回りながら飛ぶ）
        const geo = new THREE.DodecahedronGeometry(0.75, 0), pa = geo.attributes.position; for (let q = 0; q < pa.count; q++) pa.setXYZ(q, pa.getX(q) * rand(0.8, 1.2), pa.getY(q) * rand(0.8, 1.2), pa.getZ(q) * rand(0.8, 1.2)); geo.computeVertexNormals();
        glow = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x6a645a, roughness: 1, flatShading: true })); glow.userData.rock = true;
        core = FX.glowSprite('#ff8a3a', 1.2);
      }
      glow.position.copy(from); core.position.copy(from); scene.add(glow); scene.add(core);
      if (E.field && i === 0) circleFx(from.clone().addScaledVector(dir0, 1.2), dir0, 3.4, col, 0.7); // 第53版: 魔導王の光球は、手もとの魔法陣から
      D.ebolts.push({ pos: from.clone(), vel: dir.multiplyScalar(E.boss ? 16 : 19), dmg: dmg0 * (E.boss ? 0.8 : 1) * (n > 1 ? 0.7 : 1), life: 3, glow, core, r: E.boss ? 1.2 : 0.7, name: E.label, c1: col });
    }
    AU.cast(E.boltEl || (E.boss ? 'earth' : 'void'));
  }
  function slamFx(t, p) {
    const c1 = ENEMY_COL[t.kind][0];
    FX.ring(new V3(p.x, p.y + 0.1, p.z), c1, 0.5, 7.5, 0.5); FX.emit(new V3(p.x, p.y + 0.3, p.z), { count: 70, c1: '#8a6a4a', c2: c1, speed: 9, up: 6, gravity: 16, life: 1, size: 0.45 });
    EF.impact('earth', p, 3); st.shake = Math.max(st.shake, 0.5 * (co() ? Math.max(0, 1 - flatDist(p, player.pos) / 30) : 1)); AU.impact('earth', 4, ap(p));
  }
  function enemyAttack(t, foe, farShot) {
    const E = t.E, [c1, c2] = ENEMY_COL[t.kind];
    t.windup = E.boss ? 0.7 : 0.4;
    const every0 = E.rangedEvery == null ? 3 : E.rangedEvery; // 第45版: 見た目の動き（爪か、口から弾か）を選ぶために先に決めておく（下と同じ決め方）
    t.castNext = !!(farShot || E.ranged || ((E.boss || E.rangedEvery) && every0 > 0 && t.shots % every0 === every0 - 1));
    const fc = foe.center.clone();
    after(t.windup, () => {
      if (!t.alive || !D.on || !isSim()) return;
      const coNow = co();
      let cur;
      if (!foe.player) cur = foe.center;
      else if (foe.self) cur = new V3(player.pos.x, player.pos.y + 1, player.pos.z);
      else { if (!foe.av || !avatars.has(foe.pid)) return; cur = new V3(foe.av.pos.x, foe.av.pos.y + 1, foe.av.pos.z); }
      const every = E.rangedEvery == null ? 3 : E.rangedEvery;
      if (farShot || E.ranged || ((E.boss || E.rangedEvery) && every > 0 && t.shots % every === every - 1)) { // 第44版: 隠し部屋の獣と竜も、ときどき弾を撃つ
        // 魔弾（よけられる）。石の守護者は 3 回に 1 回、岩を投げる。第36版: 弾の色（bolt）、扇形に広がる数（spread）、撃つ高さ（boltY）
        const from = t.center.clone().add(new V3(0, E.boltY != null ? E.boltY : (E.boss ? 2.5 : 0.6), 0));
        const dir0 = cur.clone().sub(from).normalize();
        fireBolts(t, from, dir0, t.dmg);
        if (coNow) coSend({ t: 'bolt', i: t.id, p: arr(from), v: [dir0.x, dir0.y, dir0.z], d: t.dmg }); // 当たったかは、それぞれの画面で決める
      } else if (E.boss) {
        // 大地をたたく: まわり 6m
        const p = t.pos.clone().addScaledVector(fc.clone().sub(t.pos).setY(0).normalize(), 2.5); p.y = W.heightAt(p.x, p.z);
        slamFx(t, p);
        const inRing = (c) => flatDist(c, p) < 6.5 && c.y - p.y < 3.5;
        if (coNow) {
          coSend({ t: 'atk', i: t.id, p: arr(p), s: 1 });
          standing().forEach((q) => { if (inRing(q.center)) enemyHit(t, q, t.dmg); }); // 輪の中にいる人みんな
          if (!foe.player && inRing(cur)) enemyHit(t, foe, t.dmg);
        } else if (inRing(cur)) enemyHit(t, foe, t.dmg);
      } else {
        // 近くの相手をたたく・かみつく
        if (coNow) coSend({ t: 'atk', i: t.id, p: arr(t.center) });
        FX.emit(t.center.clone().add(fc.clone().sub(t.center).setY(0).normalize().multiplyScalar(0.8)), { count: 12, c1, c2, speed: 4, life: 0.25, size: 0.3, drag: 4 });
        if (Math.hypot(cur.x - t.pos.x, cur.z - t.pos.z) < E.range + 0.9 && Math.abs(cur.y - t.center.y) < 2.5) { enemyHit(t, foe, t.dmg); AU.hit('force', ap(t.center)); }
      }
      t.shots++;
    });
  }
  // 与えたダメージの割合で分ける（端数は割合の端数が大きい人へ）
  function shareOf(t) {
    const ids = CO.ids.slice();
    const sumAll = Object.keys(t.dealt).reduce((a, k) => a + t.dealt[k], 0);
    const who = t.killer || CO.me;
    if (sumAll < t.maxHp) t.dealt[who] = (t.dealt[who] || 0) + (t.maxHp - sumAll); // 消滅・黄金化など、一度に消した分
    const w = ids.map((id) => t.dealt[id] || 0), total = w.reduce((a, b) => a + b, 0);
    const out = {}; ids.forEach((id) => (out[id] = [0, 0]));
    [t.xp, t.gold].forEach((amount, k) => {
      const raw = ids.map((id, i) => (total > 0 ? (amount * w[i]) / total : amount / ids.length));
      ids.forEach((id, i) => (out[id][k] = Math.floor(raw[i])));
      let left = Math.round(amount - ids.reduce((a, id) => a + out[id][k], 0));
      ids.map((id, i) => [id, raw[i] - Math.floor(raw[i])]).sort((a, b) => b[1] - a[1]).forEach(([id]) => { if (left > 0) { out[id][k]++; left--; } });
    });
    return out;
  }
  function enemyDie(t, given) {
    if (!t.alive) return;
    t.alive = false; t.dead = 0; t.bar.visible = false;
    const [c1, c2] = ENEMY_COL[t.kind], c = t.center.clone();
    FX.emit(c, { count: t.E.boss ? 160 : 40, c1, c2, speed: t.E.boss ? 9 : 5, up: 2, life: 0.8, size: 0.4, drag: 2 });
    FX.flash(c, c1, 4, 12, 0.3); AU.destroy(ap(c));
    if (D.on && D.run) {
      let xp = t.xp, gold = t.gold;
      if (co()) {
        const share = given || shareOf(t);
        if (!given) coSend({ t: 'edie', i: t.id, s: share });
        const mine = Array.isArray(share[CO.me]) ? share[CO.me] : [0, 0];
        xp = Math.round(clamp(mine[0], 0, t.xp)); gold = Math.round(clamp(mine[1], 0, t.gold));
      }
      if ((xp || gold || !co()) && !t.E.field) {
        D.run.kills++; D.run.xp += xp; D.run.gold += gold;
        popup(c.clone().add(new V3(0, 1, 0)), `+${xp} EXP  +${gold} G`, 'score');
        if (!D.lost) G.gainXp(xp);
      }
      if (t.E.field) skyVictory(t);
      else if (t.E.boss) { W.setStairsOpen(true); popup(ahead(3, 0.4), '守護者を倒した！ 下の階への道が開いた', 'pierce'); AU.secret(); }
    }
  }
  // 戻り値 true: 消え終わったので一覧から外す
  function updateEnemy(t, dt) {
    const E = t.E, P2 = t.parts;
    if (!t.alive) { t.dead += dt; t.group.scale.setScalar(Math.max(0.001, 1 - t.dead / 0.5)); t.group.position.y += dt * (E.fly ? -2 : 0.5); return t.dead > 0.5; }
    t.spawnT = Math.min(1, t.spawnT + dt * 2.5);
    t.group.scale.setScalar(Math.max(0.01, 1 - Math.pow(1 - t.spawnT, 3)));
    applyPop(t, dt);
    if (t.flash > 0) t.flash -= dt;
    if (E.field) { if (t.skInv > 0) t.skInv -= dt; skyPhase(t); } // 第52版: 段階は HP で決まるので、どの画面でも同じになる
    if (!isSim()) return enemyPuppet(t, dt);
    if (t.burnT > 0) { t.burnT -= dt; t.burnAcc += t.burnDps * dt; if (Math.random() < 0.4) FX.emit(t.center, { count: 1, c1: '#ff6a1a', c2: '#ffd24a', speed: 0.6, up: 2.5, jitter: t.r * 0.7, life: 0.6, size: 0.4, drag: 0.5 }); if (t.burnAcc >= 4) { const d = Math.floor(t.burnAcc); t.burnAcc -= d; const dd = damage(t, d, null, false, t.burnBy); if (t.burnRec) t.burnRec.add(dd); if (!t.alive) return false; } }
    if (t.freezeT > 0) { t.freezeT -= dt; if (t.freezeT <= 0) t.frozenHard = false; }
    if (t.vulnT > 0) t.vulnT -= dt;
    // 攻撃を受けたら、プレイヤーのいる場所に気づく（第37版: 前は一度でも傷つくと、ずっと追い続けた）
    if (t.prevHp != null && t.hp < t.prevHp && !E.mimic) { if (!t.awake) { t.awake = true; t.bar.visible = true; } const a = co() && t.hitBy !== CO.me ? avatars.get(t.hitBy) : null, hp0 = a ? a.pos : player.pos; t.lastSeen = new V3(hp0.x, hp0.y + 1, hp0.z); t.lostT = 0; }
    if (E.mimic && t.hp < t.maxHp) t.awake = true;
    t.prevHp = t.hp;
    const slow = t.freezeT > 0 ? (t.frozenHard ? 0.08 : 0.45) : 1;
    const ppl = standing(), anyUp = ppl.length > 0;
    if (E.field) return skylordStep(t, dt, ppl, slow);
    if (E.mimic && !t.awake && ppl.some((q) => flatDist(q.center, t.pos) < 2.6)) { t.awake = true; t.bar.visible = true; popup(t.center.clone().add(new V3(0, 1.4, 0)), 'ミミックだ！', 'pvp'); AU.hit('force', ap(t.center)); }
    if (!E.mimic && !t.awake && ppl.some((q) => flatDist(q.center, t.pos) < (E.boss ? 22 : 15) && W.solidOnSegment(t.center, new V3(q.center.x, q.center.y + 0.4, q.center.z)) == null)) { t.awake = true; t.bar.visible = true; popup(t.center.clone().add(new V3(0, 1.2, 0)), '!', 'pvp'); }
    let speed = 0;
    const fr = t.awake ? enemyFoe(t, ppl) : null;
    if (fr && anyUp) {
      t.bar.visible = true;
      const foe = fr.foe, goal = foe.center;
      const sight = W.solidOnSegment(t.center, goal) == null;
      // 第37版: プレイヤーが見えているあいだは追う。1.2 秒見えなければ見失い、最後に見た場所を探しに行く
      if (foe.player && !E.mimic) {
        if (sight) { t.lastSeen = goal.clone(); t.lostT = 0; }
        else { t.lostT = (t.lostT || 0) + dt; if (t.lostT > 1.2) { t.awake = false; t.searchT = 4.5; t.lostT = 0; popup(t.center.clone().add(new V3(0, 1.2, 0)), '?', 'pvp'); } }
      }
      let want = 0;
      if (E.ranged) want = !sight || fr.d > 13 ? 1 : fr.d < 7 ? -0.7 : 0;
      else want = fr.d > E.range * 0.85 + (foe.player ? 0.4 : foe.r * 0.7) ? 1 : 0;
      const dir = new V3(goal.x - t.pos.x, 0, goal.z - t.pos.z); const L = dir.length();
      if (L > 0.05) {
        dir.multiplyScalar(1 / L);
        if (t.detourT > 0) dir.applyAxisAngle(UP, t.detourSign * 1.2);
        let dy = Math.atan2(dir.x, dir.z) - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        t.yaw += Math.sign(dy) * Math.min(Math.abs(dy), dt * 6);
        if (want && t.windup <= 0) {
          const before = t.pos.clone();
          const v = E.speed * slow * (E.fly ? 1 + Math.sin(st.time * 3 + t.phase) * 0.3 : 1);
          t.pos.addScaledVector(dir, v * dt * Math.sign(want));
          speed = v;
          W.pushOut(t.pos, t.r * 0.8);
          const moved = Math.hypot(t.pos.x - before.x, t.pos.z - before.z);
          if (moved < v * dt * 0.35) { t.stuck += dt; if (t.stuck > 0.3 && !(t.detourT > 0)) { t.detourT = 0.9; t.detourSign = t.detourSign || (Math.random() < 0.5 ? -1 : 1); t.stuck = 0; } } else t.stuck = 0;
        }
      }
      t.detourT = Math.max(0, t.detourT - dt);
      t.atkT -= dt * slow;
      const inRange = E.ranged ? fr.d < E.range && sight : fr.d <= E.range + (foe.player ? 0.5 : foe.r);
      const far = !inRange && E.farShot && sight && fr.d < E.farShot; // 第37版: 石の守護者は、離れた相手に岩を投げる
      if ((inRange || far) && t.atkT <= 0 && t.windup <= 0 && (co() ? !foe.inv : D.invul <= 0)) { enemyAttack(t, foe, far); t.atkT = E.atkCd * (0.85 + Math.random() * 0.3); }
    } else if (!t.awake && anyUp && !E.mimic) {
      // 第37版: 見張り中は持ち場のまわりを歩き回る（徘徊）。見失った直後は、最後に見た場所まで行ってあたりを見回す
      let tgt = null, spd = E.speed * 0.4;
      if (t.searchT > 0) {
        t.searchT -= dt; spd = E.speed * 0.7;
        if (t.lastSeen && Math.hypot(t.lastSeen.x - t.pos.x, t.lastSeen.z - t.pos.z) > 1.0) tgt = t.lastSeen; else t.yaw += dt * 1.6;
        if (t.searchT <= 0) { t.wTarget = null; t.wWait = 0.5; }
      } else if (t.postYaw != null) {
        // 第38版: 守護者は徘徊せず、待つ場所で扉の方を向いている（見失ったあとも、ここへ戻って向き直る）
        if (Math.hypot(t.home.x - t.pos.x, t.home.z - t.pos.z) > 0.8) { tgt = t.home; spd = E.speed * 0.6; }
        else { let dy = t.postYaw - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); t.yaw += Math.sign(dy) * Math.min(Math.abs(dy), dt * 1.5); }
      } else {
        t.wWait = (t.wWait == null ? Math.random() * 2 : t.wWait) - dt;
        if (t.wTarget && (Math.hypot(t.wTarget.x - t.pos.x, t.wTarget.z - t.pos.z) < 0.8 || (t.wTime -= dt) <= 0)) { t.wTarget = null; t.wWait = 1 + Math.random() * 2.5; }
        if (!t.wTarget && t.wWait <= 0) {
          const R0 = E.boss ? 5 : 6;
          for (let k = 0; k < 6; k++) { const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * R0, c = new V3(t.home.x + Math.cos(a) * r, t.center.y, t.home.z + Math.sin(a) * r); if (W.solidOnSegment(t.center, c) == null) { t.wTarget = c; t.wTime = 7; break; } }
          if (!t.wTarget) t.wWait = 1;
        }
        tgt = t.wTarget;
      }
      if (tgt) {
        const dir = new V3(tgt.x - t.pos.x, 0, tgt.z - t.pos.z), L = dir.length();
        if (L > 0.05) {
          dir.multiplyScalar(1 / L);
          let dy = Math.atan2(dir.x, dir.z) - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          t.yaw += Math.sign(dy) * Math.min(Math.abs(dy), dt * 3);
          if (Math.abs(dy) < 1.2) {
            const before = t.pos.clone(), v = spd * slow;
            t.pos.addScaledVector(dir, v * dt); W.pushOut(t.pos, t.r * 0.8); speed = v;
            if (Math.hypot(t.pos.x - before.x, t.pos.z - before.z) < v * dt * 0.3) { t.wTarget = null; t.wWait = 0.6; if (t.searchT > 0) t.searchT = Math.min(t.searchT, 1.5); }
          }
        }
      }
    }
    t.windup = Math.max(0, t.windup - dt);
    // 吹き飛ばし
    if (t.dispV.lengthSq() > 1e-3) { t.pos.x += t.dispV.x * dt; t.pos.z += t.dispV.z * dt; t.dispV.multiplyScalar(Math.exp(-4 * dt)); W.pushOut(t.pos, t.r * 0.8); }
    // 高さ: 飛ぶ敵は宙に、それ以外は床に
    if (E.fly) t.pos.y += ((E.flyY || 2.2) + Math.sin(st.time * 2.5 + t.phase) * 0.4 - t.pos.y) * Math.min(1, dt * 4);
    else { const fl = W.floorAt(t.pos.x, t.pos.z, t.pos.y + 0.4); t.vy -= 20 * dt; t.pos.y += t.vy * dt; if (t.pos.y <= fl) { t.pos.y = fl; t.vy = 0; } }
    if (E.boss) { const r = bossRect(); if (r) { const pd = t.r + 0.3; t.pos.x = Math.min(r.x1 - pd, Math.max(r.x0 + pd, t.pos.x)); t.pos.z = Math.min(r.z1 - pd, Math.max(r.z0 + pd, t.pos.z)); } } // 第43版: 守護者は部屋から出ない
    enemyLook(t, dt, speed);
    return false;
  }
  function enemyLook(t, dt, speed) {
    const E = t.E;
    // 見た目の動き
    t.walk += dt * Math.min(8, speed) * 1.4;
    stepSound(t, ENEMY_STEP[t.kind] || 'soft', E.boss ? 1.6 : 1, E.fly ? 1 : speed);
    const sw = speed > 0.2 ? Math.sin(t.walk) : 0; let k = t.windup > 0 ? 1 - t.windup / (E.boss ? 0.7 : 0.4) : 0;
    if (t.holdCast > 0) { t.holdCast -= dt; k = Math.max(k, 0.9); } // 第56版: 時間割で、ためている間は腕を上げたまま
    if (t.gazeT > 0) { t.gazeT -= dt; let dy = Math.atan2(t.gazeX - t.pos.x, t.gazeZ - t.pos.z) - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); t.yaw += dy * Math.min(1, dt * 6); } // 第56版: ねらう場所を見る
    t.face.rotation.y = t.yaw;
    if (MG.Monsters) MG.Monsters.animate(t, { sw, k, speed, walk: t.walk, time: st.time, phase: t.phase, dt });
    t.group.position.copy(t.pos);
    updateCenter(t);
    for (const m of t.mats) {
      if (t.flash > 0) { m.emissive.setRGB(1, 1, 1); m.emissiveIntensity = flashInt(t); }
      else if (t.windup > 0) { m.emissive.setRGB(1, 0.25, 0.1); m.emissiveIntensity = 0.4 + k * 0.6; }
      else if (t.freezeT > 0 || t.netFrz) { m.emissive.setRGB(0.3, 0.75, 1); m.emissiveIntensity = 0.55; }
      else if (t.burnT > 0 || t.netBrn) { m.emissive.setRGB(1, 0.35, 0.05); m.emissiveIntensity = 0.45; }
      else { m.emissive.copy(m.userData.baseEmissive); m.emissiveIntensity = m.userData.baseInt; }
    }
  }
  // 受け持ちでない画面の敵: 届いた場所へなめらかに動かし、この画面で与えた作用をまとめて受け持ちへ送る
  function enemyOut(t) { return t.out || (t.out = { d: 0, k: 0, kb: new V3(), f: 0, fh: 0, b: 0, bd: 0, v: 0 }); }
  function enemyPuppet(t, dt) {
    if (t.dispV.lengthSq() > 1e-6) { enemyOut(t).kb.add(t.dispV); t.dispV.set(0, 0, 0); }
    if (t.freezeT > (t.sentF || 0) + 1e-3) { const o = enemyOut(t); o.f = t.freezeT; o.fh = t.frozenHard ? 1 : 0; }
    if (t.burnT > (t.sentB || 0) + 1e-3) { const o = enemyOut(t); o.b = t.burnT; o.bd = t.burnDps; }
    if (t.vulnT > (t.sentV || 0) + 1e-3) enemyOut(t).v = t.vulnT;
    t.freezeT = Math.max(0, t.freezeT - dt); t.burnT = Math.max(0, t.burnT - dt); t.vulnT = Math.max(0, t.vulnT - dt);
    if (t.freezeT <= 0) t.frozenHard = false;
    t.sentF = t.freezeT; t.sentB = t.burnT; t.sentV = t.vulnT;
    if ((t.burnT > 0 || t.netBrn) && Math.random() < 0.4) FX.emit(t.center, { count: 1, c1: '#ff6a1a', c2: '#ffd24a', speed: 0.6, up: 2.5, jitter: t.r * 0.7, life: 0.6, size: 0.4, drag: 0.5 });
    const k = Math.min(1, dt * 12), before = t.pos.clone();
    if (t.pos.distanceTo(t.netPos) > 8) t.pos.copy(t.netPos); else t.pos.lerp(t.netPos, k);
    if (t.netYaw != null) { let dy = t.netYaw - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); t.yaw += dy * k; }
    t.windup = Math.max(0, t.windup - dt);
    t.bar.visible = t.awake || t.hp < t.maxHp;
    enemyLook(t, dt, flatDist(before, t.pos) / Math.max(dt, 1e-4));
    return false;
  }
  function updateEbolts(dt) {
    for (let i = D.ebolts.length - 1; i >= 0; i--) {
      const b = D.ebolts[i];
      b.life -= dt;
      const prev = b.pos.clone();
      b.pos.addScaledVector(b.vel, dt * timeK(b.pos, 'enemy'));
      b.glow.position.copy(b.pos); b.core.position.copy(b.pos);
      if (b.glow.userData.rock) { b.glow.rotation.x += dt * 7; b.glow.rotation.z += dt * 4; }
      let done = b.life <= 0;
      const pc = new V3(player.pos.x, player.pos.y + 1, player.pos.z);
      if (!done && D.alive && b.pos.distanceTo(pc) < b.r + 0.5) { hurtPlayer(b.dmg, prev, b.name); done = true; }
      if (!done && co()) avatars.forEach((a) => { if (onMyFloor(a) && !a.netDown && b.pos.distanceTo(a.center) < b.r + 0.5) done = true; }); // 仲間に当たった弾は、見た目だけ消す
      if (!done) { const bh = W.barrierOnSegment(prev, b.pos, 0.2, 'enemy'); if (bh) { if (bh.barrier.game) damageBarrier(bh.barrier.game, b.dmg, b.pos.clone(), { element: 'void', colors: [b.c1, '#ffffff'] }); done = true; } }
      if (!done && (W.collide(b.pos, 0.2) || b.pos.y <= W.heightAt(b.pos.x, b.pos.z))) done = true;
      if (done) {
        if (b.glow.userData.rock) { FX.emit(b.pos, { count: 40, c1: '#7a7468', c2: '#c8c0b0', speed: 7, up: 4, gravity: 16, life: 1, size: 0.4 }); AU.crumble(ap(b.pos)); b.glow.geometry.dispose(); }
        else FX.emit(b.pos, { count: 14, c1: b.c1, c2: '#ffffff', speed: 4, life: 0.3, size: 0.3, drag: 4 });
        scene.remove(b.glow); scene.remove(b.core); D.ebolts.splice(i, 1);
      }
    }
  }
  // ======================================================================
  //  第52版: 天の魔導王（草原のボス）／第53版: とても強く・魔法陣を増やし・空間が割れる演出
  //  段階: HP が 66% と 33% を切ると、腕が 2 → 4 → 6 本に増え、技が増える。第3段階で空が割れて「天の領域」に変わる。
  //  段階が変わる間と、登場の間は攻撃が効かない（skInv）。段階は HP から決めるので、仲間の画面でも同じになる。
  //  技は受け持ちが決めて 'bsk' で全員に送る。当たったかは、それぞれの画面で自分について決める（魔弾と同じ）
  //  演出の流れは「ため → 予告（赤い輪・ひび） → 一瞬の静止 → 着弾 → 余韻（焦げ跡・かけら）」にそろえる
  //   swords 光剣の門: 背中の魔法陣から光の剣（よけられる）
  //   gate   千陣の門: 空いっぱいに魔法陣を並べ、波のように剣を撃ちこむ
  //   orbs   光球: 扇形の魔弾（手もとに魔法陣）
  //   repel  退けの陣: 近くに寄った人がいると、足もとの大きな陣が弾ける
  //   rain   星の雨（第2段階から）: 人のまわりの地面に赤い輪 → 空から光の剣が落ちる
  //   cage   包囲陣（第2段階から）: 人のまわりを魔法陣が囲み、四方から剣が飛ぶ（輪の外へ逃げる）
  //   rift   空間断裂（第2段階から）: 地面と空中に空間のひびが走り、少しして割れる（ひびの線から離れる）
  //   blink  空間転移（第2段階から・遠いとき）: 空間を割って、相手の近くへ移る
  //   nova   天の環（第3段階）: 地面をはう光の輪が広がる。跳べばよけられる
  //   judge  天墜（第3段階）: 頭上に三重の巨大な魔法陣 → 光の柱が落ちる（赤い輪の外へ走る）
  // ======================================================================
  const SKY = { warns: [], fx: [], tex: null, tex2: null, blade: null, shardGeo: null, faultTex: null };
  const SKY_COL = ['#ffd86a', '#7ad8ff'];
  function skyCircleTex() {
    if (SKY.tex) return SKY.tex;
    SKY.tex = FX.canvasTex(256, 256, (c, w) => {
      const C = w / 2; c.clearRect(0, 0, w, w); c.strokeStyle = '#ffffff'; c.fillStyle = '#ffffff'; c.lineCap = 'round';
      const ring = (r, lw) => { c.lineWidth = lw; c.beginPath(); c.arc(C, C, r, 0, Math.PI * 2); c.stroke(); };
      ring(122, 7); ring(110, 2.5); ring(72, 5); ring(30, 4);
      for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; c.lineWidth = 3; c.beginPath(); c.moveTo(C + Math.cos(a) * 74, C + Math.sin(a) * 74); c.lineTo(C + Math.cos(a) * 106, C + Math.sin(a) * 106); c.stroke(); }
      c.lineWidth = 3.5;
      [0, Math.PI].forEach((o) => { c.beginPath(); for (let k = 0; k <= 3; k++) { const a = o - Math.PI / 2 + (k * Math.PI * 2) / 3, x = C + Math.cos(a) * 72, y = C + Math.sin(a) * 72; if (k) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); }); // 六芒星
      for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2 + 0.2; c.beginPath(); c.arc(C + Math.cos(a) * 116, C + Math.sin(a) * 116, 6, 0, Math.PI * 2); c.fill(); }
    });
    return SKY.tex;
  }
  // 大きな魔法陣（千陣の門の奥・天墜）: 文字の帯と、二重の四角（八芒星）
  function skyCircleTex2() {
    if (SKY.tex2) return SKY.tex2;
    let sd = 4242; const rn = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
    SKY.tex2 = FX.canvasTex(512, 512, (c, w) => {
      const C = w / 2; c.clearRect(0, 0, w, w); c.strokeStyle = '#ffffff'; c.fillStyle = '#ffffff'; c.lineCap = 'round'; c.lineJoin = 'round';
      const ring = (r, lw) => { c.lineWidth = lw; c.beginPath(); c.arc(C, C, r, 0, Math.PI * 2); c.stroke(); };
      ring(250, 9); ring(236, 3); ring(198, 6); ring(186, 2); ring(128, 5); ring(62, 4); ring(40, 2);
      for (let k = 0; k < 40; k++) { // 文字の帯（記号は毎回ちがう形）
        const a = (k / 40) * Math.PI * 2; c.save(); c.translate(C + Math.cos(a) * 217, C + Math.sin(a) * 217); c.rotate(a + Math.PI / 2); c.lineWidth = 2.6; c.beginPath();
        for (let q = 0; q < 3; q++) { const x0 = (rn() - 0.5) * 14, y0 = (rn() - 0.5) * 14; c.moveTo(x0, y0); c.lineTo(x0 + (rn() - 0.5) * 12, y0 + (rn() - 0.5) * 12); }
        c.stroke(); c.restore();
      }
      c.lineWidth = 4.5;
      [0, Math.PI / 4].forEach((o) => { c.beginPath(); for (let k = 0; k <= 4; k++) { const a = o + (k * Math.PI) / 2, x = C + Math.cos(a) * 186, y = C + Math.sin(a) * 186; if (k) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); }); // 八芒星
      c.lineWidth = 3; c.beginPath(); for (let k = 0; k <= 6; k++) { const a = -Math.PI / 2 + (k * Math.PI * 2) / 6, x = C + Math.cos(a) * 128, y = C + Math.sin(a) * 128; if (k) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke();
      for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; c.lineWidth = 3; c.beginPath(); c.moveTo(C + Math.cos(a) * 62, C + Math.sin(a) * 62); c.lineTo(C + Math.cos(a) * 128, C + Math.sin(a) * 128); c.stroke(); }
      for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2 + Math.PI / 8; c.beginPath(); c.arc(C + Math.cos(a) * 186, C + Math.sin(a) * 186, 11, 0, Math.PI * 2); c.lineWidth = 4; c.stroke(); }
    });
    return SKY.tex2;
  }
  // 地面を走る断層の模様（横長。ぎざぎざの線）
  function faultTex() {
    if (SKY.faultTex) return SKY.faultTex;
    SKY.faultTex = FX.canvasTex(512, 64, (c, w, h) => {
      h = h || 64; c.clearRect(0, 0, w, h); c.lineCap = 'round'; c.lineJoin = 'round';
      const pts = []; for (let x = 0; x <= w; x += 16) pts.push([x, h / 2 + (Math.random() - 0.5) * 30]);
      const line = (lw, col, blur) => { c.shadowColor = '#ffffff'; c.shadowBlur = blur; c.strokeStyle = col; c.lineWidth = lw; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); };
      line(10, 'rgba(255,255,255,0.35)', 14); line(4, '#ffffff', 6);
      for (let i = 2; i < pts.length - 2; i += 3) { const [x, y] = pts[i]; c.lineWidth = 2; c.beginPath(); c.moveTo(x, y); c.lineTo(x + (Math.random() - 0.5) * 30, y + (Math.random() < 0.5 ? -1 : 1) * (8 + Math.random() * 14)); c.stroke(); }
    });
    return SKY.faultTex;
  }
  const skyAdd = (o) => { if (SKY.cast && !o.cast) o.cast = SKY.cast; SKY.fx.push(o); return o; }; // 第63版: どの技の演出かの印（詠唱崩しで消す）
  function updateSky(dt) { for (const q of targets) if (q.stagT > 0) q.stagT -= dt; for (let i = SKY.fx.length - 1; i >= 0; i--) { const o = SKY.fx[i]; if (o.upd(dt)) { o.end(); SKY.fx.splice(i, 1); } } }
  function clearSky() { SKY.fx.forEach((o) => o.end()); SKY.fx.length = 0; }
  // 線分 a→b と点 p の距離
  function segDist(a, b, p) { const ab = b.clone().sub(a), L2 = ab.lengthSq(); const k = L2 > 1e-9 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / L2)) : 0; return a.clone().addScaledVector(ab, k).distanceTo(p); }
  // 第61版: 大きな魔法陣を 6 つの層に分けた模様。重ねると skyCircleTex2 と同じ形になる
  //  0 外の輪 → 1 文字の帯 → 2 輪と小円 → 3 八芒星 → 4 六芒星・放射線・中の輪 → 5 内の輪
  function skyLayers() {
    if (SKY.layers) return SKY.layers;
    let sd = 4242; const rn = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
    const mk = (fn) => FX.canvasTex(512, 512, (c, w) => {
      const C = w / 2; c.clearRect(0, 0, w, w); c.strokeStyle = '#ffffff'; c.fillStyle = '#ffffff'; c.lineCap = 'round'; c.lineJoin = 'round';
      const ring = (r, lw) => { c.lineWidth = lw; c.beginPath(); c.arc(C, C, r, 0, Math.PI * 2); c.stroke(); };
      fn(c, C, ring);
    });
    SKY.layers = [
      mk((c, C, ring) => { ring(250, 9); ring(236, 3); }),
      mk((c, C) => {
        for (let k = 0; k < 40; k++) {
          const a = (k / 40) * Math.PI * 2; c.save(); c.translate(C + Math.cos(a) * 217, C + Math.sin(a) * 217); c.rotate(a + Math.PI / 2); c.lineWidth = 2.6; c.beginPath();
          for (let q = 0; q < 3; q++) { const x0 = (rn() - 0.5) * 14, y0 = (rn() - 0.5) * 14; c.moveTo(x0, y0); c.lineTo(x0 + (rn() - 0.5) * 12, y0 + (rn() - 0.5) * 12); }
          c.stroke(); c.restore();
        }
      }),
      mk((c, C, ring) => { ring(198, 6); ring(186, 2); for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2 + Math.PI / 8; c.beginPath(); c.arc(C + Math.cos(a) * 186, C + Math.sin(a) * 186, 11, 0, Math.PI * 2); c.lineWidth = 4; c.stroke(); } }),
      mk((c, C) => { c.lineWidth = 4.5; [0, Math.PI / 4].forEach((o) => { c.beginPath(); for (let k = 0; k <= 4; k++) { const a = o + (k * Math.PI) / 2, x = C + Math.cos(a) * 186, y = C + Math.sin(a) * 186; if (k) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); }); }),
      mk((c, C, ring) => {
        ring(128, 5);
        c.lineWidth = 3; c.beginPath(); for (let k = 0; k <= 6; k++) { const a = -Math.PI / 2 + (k * Math.PI * 2) / 6, x = C + Math.cos(a) * 128, y = C + Math.sin(a) * 128; if (k) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke();
        for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; c.lineWidth = 3; c.beginPath(); c.moveTo(C + Math.cos(a) * 62, C + Math.sin(a) * 62); c.lineTo(C + Math.cos(a) * 128, C + Math.sin(a) * 128); c.stroke(); }
      }),
      mk((c, C, ring) => { ring(62, 4); ring(40, 2); }),
    ];
    return SKY.layers;
  }
  const SKY_LAYER_R = [0.96, 0.85, 0.76, 0.73, 0.5, 0.2]; // 層ごとの半径（魔法陣の半分の大きさに対する割合）。描き始めの火花をここに出す
  // 線を描き足していく材質: 角度 uA0 から uRev（0→1）の割合まで見せ、描いている先を明るくする
  function revealMat(map, color) {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: true,
      uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), { map: { value: map }, uC: { value: new THREE.Color(color) }, uOp: { value: 0 }, uRev: { value: 0 }, uA0: { value: 0 } }),
      vertexShader: '#include <fog_pars_vertex>\nvarying vec2 vUv; void main(){ vUv = uv; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;\n#include <fog_vertex>\n}',
      fragmentShader: `#include <fog_pars_fragment>
        uniform sampler2D map; uniform vec3 uC; uniform float uOp; uniform float uRev; uniform float uA0; varying vec2 vUv;
        void main(){
          vec4 tx = texture2D(map, vUv);
          vec2 p = vUv - 0.5; float a = fract((atan(p.y, p.x) - uA0) / 6.2831853 + 2.0);
          float on = uRev >= 0.999 ? 1.0 : 1.0 - smoothstep(uRev - 0.01, uRev, a);
          float lead = uRev >= 0.999 ? 0.0 : smoothstep(uRev - 0.08, uRev, a) * on;
          gl_FragColor = vec4(uC * (1.0 + lead * 3.0) + vec3(lead * 0.6), tx.a * uOp * on);
          #include <tonemapping_fragment>
          #include <encodings_fragment>
          #include <fog_fragment>
        }`,
    });
  }
  SKY.circles = []; // 動作確認用: いま出ている魔法陣の、層の開き方
  // 魔法陣（normal の向きを向く。life 秒で消える＝出してからの秒）。o.big: 大きな魔法陣の模様, o.spin: 回る速さ
  //  第61版: o.delay 秒たってから描き始める。線は角度にそって描き足していく（o.grow 秒）。
  //  o.unfold: 大きな魔法陣を、外の輪から内へ 1 層ずつ開く（o.beats: 層ごとの開く時刻〔delay からの秒〕）。
  //  o.src: 光の糸の出どころ（魔導王の手の位置を返す関数）。描いている先へ、手から光の粒が流れる
  function circleFx(pos, normal, size, color, life, o) {
    o = o || {};
    const delay = Math.max(0, o.delay || 0), grow = o.grow || 0.3, unfold = !!(o.big && o.unfold);
    const g = new THREE.Group(); g.position.copy(pos); g.lookAt(pos.clone().add(normal)); g.visible = false; scene.add(g);
    const geo = new THREE.PlaneGeometry(size, size), texs = unfold ? skyLayers() : [o.big ? skyCircleTex2() : skyCircleTex()];
    const sp = o.spin != null ? o.spin : Math.random() < 0.5 ? -1.6 : 1.6;
    const beats = unfold ? (o.beats || texs.map((_, i) => (i * grow) / texs.length)) : [0];
    const rd = unfold ? (o.rd || 0.32) : grow; // 1 層を描き終えるまでの秒
    const lays = texs.map((tx, i) => {
      const mat = revealMat(tx, color), m = new THREE.Mesh(geo, mat); m.position.z = i * 0.004; m.rotation.z = rand(0, 6.283); m.visible = false; g.add(m);
      return { m, mat, t0: delay + (beats[i] || 0), a0: rand(0, 6.283), sp: unfold ? sp * (i % 2 ? -0.75 : 1) * (1 + i * 0.12) : sp, R: (unfold ? SKY_LAYER_R[i] : 0.94) * size * 0.5, on: false };
    });
    const gl = FX.glowSprite(color, size * 1.1); gl.material = gl.material.clone(); gl.material.opacity = 0; gl.position.copy(pos); scene.add(gl);
    let wr = null, wd = null;
    if (o.warn) { // 第57版: 技の予告の輪。灯った灯籠の光が届く所では、赤い縁と薄い塗りを足してくっきり見せる
      const R = size / 2, wm = () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
      wr = new THREE.Mesh(new THREE.RingGeometry(R * 0.9, R, 96), wm()); wd = new THREE.Mesh(new THREE.CircleGeometry(R * 0.9, 64), wm());
      wr.material.depthTest = false; wr.renderOrder = 12; // 縁は草に隠れないよう、上に重ねて描く
      [wr, wd].forEach((q, n) => { q.position.copy(pos).addScaledVector(normal, 0.03 + n * 0.01); q.lookAt(q.position.clone().add(normal)); q.visible = false; scene.add(q); });
      SKY.warns.push(wr);
    }
    const info = { size, unfold, layers: lays.length, shown: 0, rev: 0, delay, src: !!o.src, threads: 0 };
    SKY.circles.push(info);
    const tip = new V3(), hp = new V3();
    let t = 0, shown = false;
    return skyAdd({
      fizzle() { if (shown && unfold) shardBurst(pos, Math.min(24, Math.round(size)), color, 6 + size * 0.2, Math.max(0.3, size * 0.03), 0.9); }, // 第63版: 詠唱崩しで割れて消える
      upd(dt) {
        t += dt;
        if (!shown && t >= delay) { // 描き始め
          shown = true; g.visible = true; if (wr) { wr.visible = wd.visible = true; }
          if (o.warn && AU.boss) AU.boss('warn', ap(pos)); // 第59版: 予告の音
          if (normal.y > 0.9 && W.fieldLight && pos.y - W.heightAt(pos.x, pos.z) < 1.5) W.fieldLight({ x: pos.x, z: pos.z, r: size * 0.9, c: color, k: 0.5, life: Math.max(0.3, life - delay) }); // 第56版: 地面の魔法陣のまわりの草が照らされる
          if (o.tick && AU.boss) AU.boss('rune', ap(pos), o.tick - 1);
        }
        const out = Math.min(1, Math.max(0, (life - t) / 0.35));
        let sum = 0, cur = -1;
        lays.forEach((L, i) => { if (t >= L.t0 && t - L.t0 < rd) cur = i; });
        lays.forEach((L, i) => {
          if (t < L.t0) return;
          const e = t - L.t0, rv = Math.min(1, e / rd);
          if (!L.on) { // この層を開く: 描き始めの所に火花・鈴の音
            L.on = true; L.m.visible = true;
            if (unfold) {
              tip.set(Math.cos(L.a0 + L.m.rotation.z) * L.R, Math.sin(L.a0 + L.m.rotation.z) * L.R, 0); g.localToWorld(tip);
              FX.emit(tip, { count: 14, c1: color, c2: '#ffffff', speed: 2.2, life: 0.45, size: 0.4, drag: 3 });
              if (AU.boss) AU.boss('rune', ap(pos), i);
            }
          }
          const pop = unfold ? Math.min(1, e / 0.3) : Math.min(1, e / grow), ease = 1 - Math.pow(1 - pop, 3);
          L.m.scale.setScalar(unfold ? 0.86 + 0.14 * ease + Math.sin(Math.min(1, e / 0.3) * Math.PI) * 0.04 : 0.55 + 0.45 * ease);
          L.m.rotation.z += dt * L.sp;
          L.mat.uniforms.uRev.value = rv; L.mat.uniforms.uA0.value = L.a0;
          L.mat.uniforms.uOp.value = Math.min(1, e / 0.08) * out * 0.95;
          sum += rv;
          if (rv < 1) { // 描いている先（ペン先）に火花。手から光の糸が流れてくる
            const an = L.a0 + rv * 6.283 + L.m.rotation.z, sc = L.m.scale.x;
            tip.set(Math.cos(an) * L.R * sc, Math.sin(an) * L.R * sc, 0); g.localToWorld(tip);
            if (Math.random() < 0.7) FX.emit(tip, { count: 1, c1: color, c2: '#ffffff', speed: 0.6, life: 0.3, size: 0.32, drag: 2 });
            const h = o.src ? o.src() : null;
            if (h && i === cur) { // 糸は、いちばん新しく描いている層へ 1 本だけ
              hp.copy(h); info.threads++;
              for (let k = 0; k < 2; k++) { const u = Math.random(); FX.emit(hp.clone().lerp(tip, u), { count: 1, c1: color, c2: '#ffffff', speed: 0.25, life: 0.22, size: 0.22 + u * 0.12, drag: 4 }); }
            }
          }
        });
        info.shown = lays.filter((L) => L.on).length; info.rev = +(sum / lays.length).toFixed(2);
        const a = (sum / lays.length) * out;
        const gd = camera ? Math.min(1, Math.max(0, (pos.distanceTo(camera.position) - size * 0.55) / (size * 0.7))) : 1;
        gl.material.opacity = a * (o.glow != null ? o.glow : 0.45) * gd; // 第54版: カメラに近い魔法陣は、にじみの光が画面を白く覆わないよう薄くする
        if (wr) { const lk = W.lanternLightAt ? W.lanternLightAt(pos.x, pos.z, size * 0.5) : 0, wa = shown ? out * Math.min(1, (t - delay) / 0.2) : 0; wr.material.opacity = wa * lk * (0.8 + 0.2 * Math.sin(t * 12)); wd.material.opacity = wa * lk * 0.22; }
        return t >= life;
      },
      end() {
        scene.remove(g); scene.remove(gl); geo.dispose(); lays.forEach((L) => L.mat.dispose()); gl.material.dispose();
        if (wr) { [wr, wd].forEach((q) => { scene.remove(q); q.geometry.dispose(); q.material.dispose(); }); const i = SKY.warns.indexOf(wr); if (i >= 0) SKY.warns.splice(i, 1); }
        const j = SKY.circles.indexOf(info); if (j >= 0) SKY.circles.splice(j, 1);
      },
    });
  }
  // ガラスのかけら（空間が割れたときに飛び散る）
  function shardBurst(pos, n, color, speed, size, life) {
    if (!SKY.shardGeo) { SKY.shardGeo = new THREE.BufferGeometry(); SKY.shardGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.6, 0, -0.42, -0.3, 0, 0.46, -0.36, 0], 3)); }
    life = life || 1.1;
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const list = [];
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(SKY.shardGeo, mat); m.position.copy(pos); m.scale.setScalar(size * (0.4 + Math.random() * 0.9)); m.rotation.set(rand(0, 6.3), rand(0, 6.3), rand(0, 6.3)); scene.add(m);
      const v = new V3(rand(-1, 1), rand(-0.4, 1), rand(-1, 1)).normalize().multiplyScalar(speed * rand(0.35, 1));
      list.push({ m, v, s: new V3(rand(-9, 9), rand(-9, 9), rand(-9, 9)) });
    }
    let t = 0;
    return skyAdd({
      upd(dt) { t += dt; list.forEach((q) => { q.v.y -= 9 * dt; q.m.position.addScaledVector(q.v, dt); q.m.rotation.x += q.s.x * dt; q.m.rotation.y += q.s.y * dt; q.m.rotation.z += q.s.z * dt; }); mat.opacity = 0.95 * Math.max(0, 1 - t / life); return t >= life; },
      end() { list.forEach((q) => scene.remove(q.m)); mat.dispose(); },
    });
  }
  // 空間のひび（黒い割れ目と光るふち。少しずつ広がり、最後に割れて飛び散る）
  function crackFx(pos, normal, size, life, color) {
    color = color || '#9ad8ff';
    const g = new THREE.Group(); g.position.copy(pos); g.lookAt(pos.clone().add(normal)); g.rotateZ(rand(0, 6.3)); scene.add(g);
    const vm = new THREE.MeshBasicMaterial({ map: W.crackTex(true), color: 0x000000, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    const gm = new THREE.MeshBasicMaterial({ map: W.crackTex(false), color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const geo = new THREE.PlaneGeometry(size, size), v = new THREE.Mesh(geo, vm), gl = new THREE.Mesh(geo, gm); gl.position.z = 0.03; g.add(v, gl);
    let t = 0, broke = false;
    return skyAdd({
      upd(dt) {
        t += dt; const k = Math.min(1, t / 0.25);
        g.scale.setScalar(0.25 + 0.75 * k * k);
        const fl = 0.8 + Math.sin(t * 40) * 0.12 + Math.random() * 0.08;
        vm.opacity = Math.min(0.9, k) * (broke ? 0 : 1); gm.opacity = k * fl * (broke ? 0 : 1);
        if (!broke && t >= life) {
          broke = true;
          shardBurst(pos, Math.round(10 + size * 2), color, 7 + size, Math.max(0.35, size * 0.12), 1.0);
          FX.flash(pos, color, 3, size * 2.5, 0.2);
          AU.impact('ice', Math.min(3, 0.6 + size * 0.2), ap(pos));
        }
        return broke;
      },
      end() { scene.remove(g); geo.dispose(); vm.dispose(); gm.dispose(); },
    });
  }
  // 空間が割れる（段階が変わるとき・転移・とどめ）: まわりにひびが走って、いっせいに割れる
  function spaceBreak(c, big, life) {
    const n = big ? 12 : 7, R = big ? 7 : 4.5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.3, 0.3), p = new V3(c.x + Math.cos(a) * R * rand(0.6, 1.2), c.y + rand(-2, 3), c.z + Math.sin(a) * R * rand(0.6, 1.2));
      crackFx(p, new V3(rand(-1, 1), rand(-0.3, 0.3), rand(-1, 1)), big ? rand(5, 9) : rand(3.5, 6), (life || 0.8) + i * 0.025, i % 3 ? '#9ad8ff' : '#ffd86a');
    }
  }
  // 第63版: 光の剣の形（刃・つば・柄・柄頭）。切っ先が +z。s 倍の大きさ。形は使い回し、材質だけ剣ごとに作る
  function swordModel(color, s) {
    if (!SKY.sword) {
      const L = 1.9, w = 0.095, sh = new THREE.Shape(); sh.moveTo(-w, 0); sh.lineTo(-w * 0.92, L * 0.8); sh.lineTo(0, L); sh.lineTo(w * 0.92, L * 0.8); sh.lineTo(w, 0); sh.lineTo(-w, 0);
      const blade = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.022, bevelSize: 0.03, bevelSegments: 1, curveSegments: 1 });
      blade.translate(0, 0, -0.006); blade.rotateX(Math.PI / 2); blade.translate(0, 0, -0.55); // 刃は z = -0.55 〜 1.35
      const guard = new THREE.BoxGeometry(0.66, 0.06, 0.1); guard.translate(0, 0, -0.58);
      const tips = new THREE.OctahedronGeometry(0.055, 0);
      const grip = new THREE.CylinderGeometry(0.032, 0.036, 0.4, 8); grip.rotateX(Math.PI / 2); grip.translate(0, 0, -0.83);
      const pommel = new THREE.OctahedronGeometry(0.07, 0); pommel.translate(0, 0, -1.07);
      SKY.sword = { blade, guard, tips, grip, pommel };
    }
    const G = SKY.sword, g = new THREE.Group();
    const coreM = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const haloM = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false });
    const goldM = new THREE.MeshBasicMaterial({ color: 0xffe08a });
    const gripM = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.55) });
    const halo = new THREE.Mesh(G.blade, haloM); halo.scale.set(2.3, 2.6, 1.05); halo.position.z = 0.03;
    g.add(new THREE.Mesh(G.blade, coreM), halo, new THREE.Mesh(G.guard, goldM), new THREE.Mesh(G.grip, gripM), new THREE.Mesh(G.pommel, goldM));
    [-1, 1].forEach((sd) => { const m = new THREE.Mesh(G.tips, goldM); m.position.set(sd * 0.36, 0, -0.58); g.add(m); });
    g.scale.setScalar(s || 1);
    return { g, haloM, dispose() { [coreM, haloM, goldM, gripM].forEach((m) => m.dispose()); } };
  }
  // 光の剣（from から to へ飛ぶ。delay 秒後に出る。dmg が 0 なら見た目だけ）
  function swordFx(from, to, speed, dmg, color, delay, onLand) {
    const SM = swordModel(color, 1), g = SM.g;
    g.position.copy(from); g.visible = false; scene.add(g);
    const dir = to.clone().sub(from); if (dir.lengthSq() < 1e-6) dir.set(0, -1, 0); dir.normalize();
    const vel = dir.clone().multiplyScalar(speed); g.lookAt(from.clone().add(dir));
    let t = -delay;
    return skyAdd({
      upd(dt) {
        t += dt; if (t < 0) return false;
        if (!g.visible) { g.visible = true; if (dmg) AU.cast('light'); }
        const prev = g.position.clone(); g.position.addScaledVector(vel, dt);
        if (Math.random() < 0.8) FX.emit(g.position, { count: 1, c1: color, c2: '#ffffff', speed: 0.3, life: 0.35, size: 0.4, drag: 2 });
        let done = t > 3.5, hitP = null;
        const pc = new V3(player.pos.x, player.pos.y + 1, player.pos.z);
        if (!done && dmg && D.alive && segDist(prev, g.position, pc) < 0.9) { hurtPlayer(dmg, prev, RP.ENEMIES.skylord.label); done = true; hitP = g.position.clone(); }
        if (!done && dmg && co()) avatars.forEach((a) => { if (onMyFloor(a) && !a.netDown && segDist(prev, g.position, a.center) < 0.9) done = true; });
        if (!done && dmg) { const bh = W.barrierOnSegment(prev, g.position, 0.2, 'enemy'); if (bh) { if (bh.barrier.game) damageBarrier(bh.barrier.game, dmg, g.position.clone(), { element: 'light', colors: [color, '#ffffff'] }); done = true; } }
        if (!done && (W.collide(g.position, 0.2) || g.position.y <= W.heightAt(g.position.x, g.position.z) + 0.05)) { done = true; hitP = g.position.clone(); }
        if (done && hitP) {
          hitP.y = Math.max(hitP.y, W.heightAt(hitP.x, hitP.z) + 0.1);
          FX.emit(hitP, { count: 22, c1: color, c2: '#ffffff', speed: 5, up: 2, life: 0.4, size: 0.35, drag: 3 });
          if (W.fieldMark) W.fieldMark(hitP, 1.4, 'burn', 0.7);
          if (onLand) onLand(hitP);
        }
        return done;
      },
      end() { scene.remove(g); SM.dispose(); },
    });
  }
  // 星の雨の 1 か所（地面に赤い輪 → 空の魔法陣から剣が落ちて弾ける）
  function rainFx(x, z, delay, dmg, color, open, src) { // 第61版: open 秒に空の魔法陣が描かれ始める（かかげた手から光の糸）
    const y0 = W.heightAt(x, z);
    circleFx(new V3(x, y0 + 0.1, z), UP, 4.8, '#ff7a4a', delay + 0.2, { warn: true });
    circleFx(new V3(x, 18, z), new V3(0, -1, 0), 3.4, color, delay + 0.5, { delay: open || 0, grow: 0.28, src });
    swordFx(new V3(x, 18, z), new V3(x, y0, z), 90, 0, color, Math.max(0, delay - 0.2));
    let t = 0, fired = false;
    return skyAdd({
      upd(dt) {
        t += dt;
        if (!fired && t >= delay) {
          fired = true; const p = new V3(x, y0 + 0.2, z);
          FX.emit(p, { count: 50, c1: color, c2: '#ffffff', speed: 8, up: 4, life: 0.6, size: 0.45, drag: 2.5 }); FX.ring(new V3(x, y0 + 0.1, z), color, 0.3, 3.2, 0.4); FX.flash(p, color, 4, 10, 0.25);
          AU.impact('light', 2.5, ap(p)); st.shake = Math.max(st.shake, 0.25 * Math.max(0, 1 - flatDist(p, player.pos) / 25));
          if (W.fieldMark) { W.fieldMark(p, 2.6, 'burn', 0.9); W.fieldMark(p, 3.4, 'flat', 1); }
          if (dmg && D.alive && flatDist(p, player.pos) < 2.4 && player.pos.y - y0 < 3) hurtPlayer(dmg, p, RP.ENEMIES.skylord.label);
        }
        return fired;
      },
      end() {},
    });
  }
  // 退けの陣（中心 x, z・半径 r。w 秒後に弾ける）
  function repelFx(x, z, r, dmg, w) {
    const y0 = W.heightAt(x, z);
    circleFx(new V3(x, y0 + 0.12, z), UP, r * 2, '#ff8a5a', w + 0.25, { warn: true });
    let t = 0, fired = false;
    return skyAdd({
      upd(dt) {
        t += dt;
        if (!fired && t >= w) {
          fired = true; const p = new V3(x, y0 + 0.3, z);
          FX.ring(new V3(x, y0 + 0.15, z), '#ffd86a', 0.4, r * 1.1, 0.5); FX.emit(p, { count: 90, c1: '#ffd86a', c2: '#ffffff', speed: r * 2.2, up: 3, life: 0.6, size: 0.5, drag: 3, flat: true }); FX.flash(p, '#ffd86a', 5, r * 3, 0.3);
          AU.impact('force', r, ap(p)); st.shake = Math.max(st.shake, 0.35 * Math.max(0, 1 - flatDist(p, player.pos) / 30));
          if (W.fieldMark) W.fieldMark(p, r * 1.1, 'flat', 1);
          if (dmg && D.alive && flatDist(p, player.pos) < r && player.pos.y - y0 < 4) hurtPlayer(dmg, p, RP.ENEMIES.skylord.label);
        }
        return fired;
      },
      end() {},
    });
  }
  // 天の環（中心から地面をはう光の輪が広がる。輪が通るときに地面にいると当たる＝跳べばよけられる）
  function novaFx(x, z, dmg, delay, circle) { // 第61版: circle: 足もとの魔法陣の出し方（false で出さない）
    const y0 = W.heightAt(x, z), SP = 17, RMAX = 70;
    const mat = new THREE.MeshBasicMaterial({ color: 0xffd86a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 128), mat); ring.rotation.x = -Math.PI / 2; ring.position.set(x, y0 + 0.25, z); scene.add(ring);
    const wallM = new THREE.MeshBasicMaterial({ color: 0x9ad8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 128, 1, true), wallM); wall.position.set(x, y0 + 0.45, z); scene.add(wall);
    if (circle !== false) circleFx(new V3(x, y0 + 0.12, z), UP, 12, '#ffd86a', (circle && circle.life) || delay + 0.3, Object.assign({ big: true }, circle || {}));
    let t = -delay, R = 0, hit = false, markT = 0;
    return skyAdd({
      upd(dt) {
        t += dt; if (t < 0) return false;
        const R0 = R; R = t * SP;
        ring.scale.setScalar(R); wall.scale.set(R, 0.9, R);
        const a = Math.min(1, t / 0.2) * Math.max(0, 1 - R / RMAX);
        mat.opacity = a * 0.95; wallM.opacity = a * 0.4;
        if (t < dt * 1.5) { AU.impact('light', 6, ap(new V3(x, y0 + 1, z))); st.shake = Math.max(st.shake, 0.3); }
        const d = Math.hypot(player.pos.x - x, player.pos.z - z);
        if (!hit && dmg && D.alive && d > R0 - 0.4 && d <= R + 0.4 && player.pos.y - W.floorAt(player.pos.x, player.pos.z, player.pos.y) < 0.7) { hit = true; hurtPlayer(dmg, new V3(x, y0 + 0.5, z), RP.ENEMIES.skylord.label); }
        markT -= dt;
        if (markT <= 0 && W.fieldMark) { markT = 0.12; for (let k = 0; k < 18; k++) { const an = (k / 18) * Math.PI * 2 + t; W.fieldMark(new V3(x + Math.cos(an) * R, 0, z + Math.sin(an) * R), 2, 'flat', 0.8); } }
        if (Math.random() < 0.9) { const an = rand(0, Math.PI * 2); FX.emit(new V3(x + Math.cos(an) * R, y0 + 0.4, z + Math.sin(an) * R), { count: 2, c1: '#ffd86a', c2: '#ffffff', speed: 1, up: 2, life: 0.5, size: 0.4, drag: 1 }); }
        return R >= RMAX;
      },
      end() { scene.remove(ring); scene.remove(wall); ring.geometry.dispose(); wall.geometry.dispose(); mat.dispose(); wallM.dispose(); },
    });
  }
  // 空間断裂（a→b の線に沿って地面にひびが走り、空中にも裂け目が立つ。w 秒後に割れる）
  function riftFx(x0, z0, x1, z1, dmg, w) {
    const a = new V3(x0, 0, z0), b = new V3(x1, 0, z1), L = Math.max(2, a.distanceTo(b)), ang = Math.atan2(z1 - z0, x1 - x0), y0 = W.heightAt((x0 + x1) / 2, (z0 + z1) / 2);
    const fm = new THREE.MeshBasicMaterial({ map: faultTex(), color: 0xff6a4a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const fg = new THREE.PlaneGeometry(1, 2.4); fg.translate(0.5, 0, 0); fg.rotateX(-Math.PI / 2);
    const fault = new THREE.Mesh(fg, fm); fault.position.set(x0, y0 + 0.14, z0); fault.rotation.y = -ang; fault.scale.x = 0.01; scene.add(fault);
    const wm = new THREE.MeshBasicMaterial({ color: 0xdff6ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const wg = new THREE.PlaneGeometry(1, 1); wg.translate(0.5, 0.5, 0);
    const wall = new THREE.Mesh(wg, wm); wall.position.set(x0, y0, z0); wall.rotation.y = -ang; wall.scale.set(L, 0.01, 1); scene.add(wall);
    const nrm = new V3(-Math.sin(ang), 0, Math.cos(ang)), n = Math.max(2, Math.round(L / 6));
    for (let i = 0; i < n; i++) { const k = (i + 0.5) / n; crackFx(new V3(x0 + (x1 - x0) * k, y0 + rand(1.6, 4.2), z0 + (z1 - z0) * k), nrm.clone().applyAxisAngle(UP, rand(-0.5, 0.5)), rand(4, 6.5), w - 0.02 + k * 0.06, i % 2 ? '#9ad8ff' : '#ffffff'); }
    let t = 0, fired = false;
    return skyAdd({
      upd(dt) {
        t += dt;
        if (!fired) { const k = Math.min(1, t / (w * 0.7)); fault.scale.x = L * k; fm.opacity = 0.5 + 0.45 * Math.sin(t * 30) * 0.5 + 0.25; }
        if (!fired && t >= w) {
          fired = true; fm.color.set('#ffffff');
          for (let i = 0; i <= 6; i++) { const k = i / 6, p = new V3(x0 + (x1 - x0) * k, y0 + 0.4, z0 + (z1 - z0) * k); FX.emit(p, { count: 14, c1: '#9ad8ff', c2: '#ffffff', speed: 7, up: 6, life: 0.6, size: 0.45, drag: 2 }); if (W.fieldMark) { W.fieldMark(p, 2.6, 'burn', 0.8); W.fieldMark(p, 4, 'flat', 1); } }
          const m = new V3((x0 + x1) / 2, y0 + 1, (z0 + z1) / 2); FX.flash(m, '#9ad8ff', 6, L, 0.3);
          AU.impact('force', 5, ap(m)); st.shake = Math.max(st.shake, 0.5 * Math.max(0, 1 - flatDist(m, player.pos) / 35));
          const pp = new V3(player.pos.x, 0, player.pos.z);
          if (dmg && D.alive && segDist(a, b, pp) < 2.6 && player.pos.y - y0 < 5) { hurtPlayer(dmg, m, RP.ENEMIES.skylord.label); if (MG.UI && MG.UI.cracks) MG.UI.cracks(0.6); }
        }
        if (fired) { const e = t - w; wall.scale.y = 10 * Math.min(1, e / 0.08); wm.opacity = Math.max(0, 0.75 * (1 - e / 0.45)); fm.opacity = Math.max(0, 1 - e / 1.6); return e >= 1.6; }
        return false;
      },
      end() { scene.remove(fault); scene.remove(wall); fg.dispose(); wg.dispose(); fm.dispose(); wm.dispose(); },
    });
  }
  // 天墜（頭上に三重の魔法陣 → 光の柱。赤い輪の中にいると大きなダメージ）
  const JUDGE_R = 9;
  // 第61版: 魔導王が両腕を 3 回押し上げるたびに、下の段から 1 枚ずつ空の魔法陣が開く（JUDGE_OPEN の時刻）
  const JUDGE_OPEN = [0.6, 1.15, 1.7];
  function judgeFx(x, z, dmg, w, srcL, srcR) {
    const y0 = W.heightAt(x, z), q6 = (s) => [0, 1, 2, 3, 4, 5].map((i) => i * s);
    circleFx(new V3(x, y0 + 0.12, z), UP, JUDGE_R * 2.15, '#ff4a3a', w + 0.3, { big: true, unfold: true, beats: q6(0.08), spin: 0.4, glow: 0.25, warn: true });
    circleFx(new V3(x, 26, z), new V3(0, -1, 0), 30, '#ffd86a', w + 0.5, { big: true, unfold: true, delay: JUDGE_OPEN[0], beats: q6(0.09), spin: 0.5, src: srcR });
    circleFx(new V3(x, 30, z), new V3(0, -1, 0), 20, '#7ad8ff', w + 0.4, { delay: JUDGE_OPEN[1], grow: 0.45, spin: -0.9, src: srcL, tick: 7 });
    circleFx(new V3(x, 34, z), new V3(0, -1, 0), 11, '#ffffff', w + 0.3, { big: true, unfold: true, delay: JUDGE_OPEN[2], beats: q6(0.06), spin: 1.6, src: srcR });
    const bm = new THREE.MeshBasicMaterial({ color: 0xffe6a0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const cm = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(JUDGE_R, JUDGE_R, 60, 48, 1, true), bm), core = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 60, 24, 1, true), cm);
    beam.position.set(x, y0 + 30, z); core.position.copy(beam.position); beam.visible = core.visible = false; scene.add(beam); scene.add(core);
    let t = 0, fired = false, dropT = 0;
    return skyAdd({
      upd(dt) {
        t += dt;
        if (!fired) { dropT -= dt; if (dropT <= 0) { dropT = 0.05; FX.emit(new V3(x + rand(-JUDGE_R, JUDGE_R) * 0.8, 24, z + rand(-JUDGE_R, JUDGE_R) * 0.8), { count: 2, c1: '#ffd86a', c2: '#ffffff', speed: 1, gravity: -20, life: 1, size: 0.5 }); } }
        if (!fired && t >= w) {
          fired = true; beam.visible = core.visible = true;
          const p = new V3(x, y0 + 0.5, z);
          FX.flash(p, '#fff0c0', 14, 60, 0.6); FX.ring(new V3(x, y0 + 0.15, z), '#ffd86a', 0.5, JUDGE_R * 2.6, 0.7); FX.ring(new V3(x, y0 + 0.2, z), '#ffffff', 0.5, JUDGE_R * 1.4, 0.5);
          FX.emit(p, { count: 220, c1: '#ffd86a', c2: '#ffffff', speed: 18, up: 6, life: 1.1, size: 0.6, drag: 1.6 });
          shardBurst(new V3(x, y0 + 3, z), 40, '#ffe6a0', 16, 0.7, 1.3);
          AU.impact('light', 9, ap(p)); AU.impact('earth', 6, ap(p));
          const dd = flatDist(p, player.pos);
          st.shake = Math.max(st.shake, 0.95 * Math.max(0.15, 1 - dd / 60));
          if (dd < 45 && MG.UI && MG.UI.impactFrame) MG.UI.impactFrame();
          if (W.fieldMark) { W.fieldMark(p, JUDGE_R, 'burn', 1); W.fieldMark(p, 14, 'flat', 1); }
          if (W.crater) W.crater(new V3(x, y0, z), 4);
          if (dmg && D.alive && dd < JUDGE_R && player.pos.y - y0 < 8) { hurtPlayer(dmg, p, RP.ENEMIES.skylord.label); if (MG.UI && MG.UI.cracks) MG.UI.cracks(1); }
        }
        if (fired) { const e = t - w, k = Math.max(0, 1 - e / 0.8); beam.scale.set(1.15 * k + 0.05, 1, 1.15 * k + 0.05); core.scale.set(k + 0.1, 1, k + 0.1); bm.opacity = 0.8 * k; cm.opacity = k; return e >= 0.8; }
        return false;
      },
      end() { scene.remove(beam); scene.remove(core); beam.geometry.dispose(); core.geometry.dispose(); bm.dispose(); cm.dispose(); },
    });
  }
  // 空間転移（古い場所の空間が割れ、新しい場所に魔法陣）
  function blinkFx(x0, y, z0, x1, z1) {
    const a = new V3(x0, y + 2.5, z0), b = new V3(x1, y + 2.5, z1);
    spaceBreak(a, false, 0.25);
    shardBurst(a, 30, '#9ad8ff', 10, 0.6, 1.0); FX.flash(a, '#9ad8ff', 5, 18, 0.3);
    circleFx(new V3(x1, W.heightAt(x1, z1) + 0.12, z1), UP, 10, '#7ad8ff', 1.2, { big: true, unfold: true, grow: 0.3, rd: 0.2 });
    crackFx(b, camera.position.clone().sub(b).setY(0).normalize(), 7, 0.3, '#ffd86a');
    AU.cast('arcane'); AU.impact('ice', 2.5, ap(b));
  }
  // ======================================================================
  //  第63版: 逃げながら撃つだけでは倒せないように
  //   ・詠唱の核: 大きな魔法陣をためている間、魔導王の両手の間に光る核が出る。近く（25m 以内）から魔法を当てて砕くと、
  //     技が止まり（詠唱崩し）、魔導王が 3 秒よろめいて受けるダメージが 1.5 倍になる
  //   ・遠くからの魔法は、光の腕に払われて半分になる（SKY_FAR より遠いとき）
  //   ・天の結界: 相手のまわりに光の壁の輪。輪の外へ出ようとすると、はじき返されて痛い
  //   ・光刃: 魔導王が手に光の剣を出して振ると、三日月の斬撃が飛ぶ（横は跳んで、縦は横へよける）
  // ======================================================================
  const SKY_FAR = 25, SKY_BIG = { gate: 1, cage: 1, nova: 1, judge: 1.6 }; // 核の固さ（倍）
  const SKY_STAG = 3.0;
  // 詠唱の核（cast: その技の印。fire 秒で技が出る＝それまでに砕けば止まる）
  function skyCore(t, k, cast, fire) {
    const hp = Math.round(t.maxHp * 0.022 * SKY_BIG[k]), core = { k, cast, hp, dmg: 0, hits: 0, need: k === 'judge' ? 7 : 5, broken: false, until: st.time + fire };
    const g = new THREE.Group(); scene.add(g);
    const orbM = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 1), orbM);
    const gl = FX.glowSprite('#ffd86a', 3.2); gl.material = gl.material.clone(); gl.material.opacity = 0;
    const segM = new THREE.MeshBasicMaterial({ color: 0xffe6a0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const segs = []; for (let i = 0; i < core.need; i++) { const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), segM); m.scale.set(0.6, 1.6, 0.6); segs.push(m); g.add(m); }
    g.add(orb, gl);
    const hL = new V3(), hR = new V3(), fw = new V3();
    let e = 0;
    core.pos = g.position; t.core = core;
    skyAdd({
      upd(dt) {
        e += dt;
        if (core.broken || !t.alive || st.time > core.until) return true;
        // 両手の間（少し前）に浮かぶ
        if (MG.Monsters && MG.Monsters.handPos) { MG.Monsters.handPos(t, 0, hL); MG.Monsters.handPos(t, 1, hR); g.position.copy(hL).add(hR).multiplyScalar(0.5); }
        else g.position.copy(t.center);
        fw.set(Math.sin(t.yaw), 0, Math.cos(t.yaw)); g.position.addScaledVector(fw, 0.7);
        const a = Math.min(1, e / 0.3), left = core.need - core.hits, pulse = 0.85 + 0.15 * Math.sin(e * 14);
        orbM.opacity = a * 0.95; gl.material.opacity = a * 0.7 * pulse; orb.scale.setScalar((0.8 + 0.25 * (1 - core.dmg / core.hp)) * pulse);
        orbM.color.setRGB(1, 0.9 - 0.4 * Math.min(1, core.dmg / core.hp), 0.6 - 0.4 * Math.min(1, core.dmg / core.hp));
        segs.forEach((m, i) => { m.visible = i < left; const an = (i / core.need) * Math.PI * 2 + e * 2.4; m.position.set(Math.cos(an) * 0.95, Math.sin(an * 2) * 0.15, Math.sin(an) * 0.95); m.rotation.y = -an; });
        segM.opacity = a * 0.9;
        if (Math.random() < 0.5) FX.emit(g.position.clone(), { count: 1, c1: '#ffd86a', c2: '#ffffff', speed: 1.4, life: 0.35, size: 0.3, drag: 2 });
        return false;
      },
      end() { scene.remove(g); orb.geometry.dispose(); orbM.dispose(); gl.material.dispose(); segs.forEach((m) => m.geometry.dispose()); segM.dispose(); if (t.core === core) t.core = null; },
    });
    return core;
  }
  // 自分の魔法が魔導王に当たったとき（hitTarget から）: 遠いと払われ、近ければ核を削る。返すのはダメージの倍率
  function skyHitMul(t, d) {
    if (t.kind !== 'skylord' || !t.E || !t.E.field) return 1;
    const far = flatDist(player.pos, t.pos) > SKY_FAR;
    let k = 1;
    if (t.stagT > 0) k *= 1.5;
    if (far) { // 光の腕が払う
      k *= 0.5;
      if (!t.farPop || st.time - t.farPop > 0.7) {
        t.farPop = st.time; popup(t.center.clone().add(new V3(0, t.r + 0.6, 0)), '払われた（遠い）', 'resist');
        const p = t.center.clone().add(player.pos.clone().setY(t.center.y).sub(t.center).normalize().multiplyScalar(2.4));
        FX.emit(p, { count: 18, c1: '#9ad8ff', c2: '#ffffff', speed: 5, life: 0.35, size: 0.4, drag: 3 }); FX.ring(p, '#9ad8ff', 0.2, 2.6, 0.3);
        if (AU.boss) AU.boss('deflect', ap(p));
      }
      SKY.deflects = (SKY.deflects || 0) + 1;
      return k;
    }
    const c = t.core;
    if (c && !c.broken && st.time <= c.until && st.time - (c.lastHit || 0) > 0.12) {
      c.lastHit = st.time; c.hits++; c.dmg += d * k;
      FX.emit(c.pos.clone(), { count: 12, c1: '#ffe6a0', c2: '#ffffff', speed: 4, life: 0.3, size: 0.35, drag: 3 });
      if (AU.impact) AU.impact('ice', 1, ap(c.pos));
      if (c.dmg >= c.hp || c.hits >= c.need) skyBreak(t, true);
    }
    return k;
  }
  // 詠唱崩し: 技を止め、魔導王をよろめかせる（砕いた人の画面から 'bcut' で全員へ）
  function skyBreak(t, mine) {
    const c = t.core; if (!c || c.broken) return false;
    c.broken = true; c.cast.dead = true;
    if (mine) coSend({ t: 'bcut', i: t.id });
    const at = c.pos.clone();
    // その技の演出（魔法陣・剣・予告）を、割れるように消す
    const mine2 = SKY.fx.filter((o) => o.cast === c.cast);
    mine2.forEach((o) => { const i = SKY.fx.indexOf(o); if (i >= 0) SKY.fx.splice(i, 1); if (o.fizzle) o.fizzle(); o.end(); });
    shardBurst(at, 46, '#ffe6a0', 12, 0.5, 1.2); FX.flash(at, '#ffffff', 6, 26, 0.3); FX.emit(at, { count: 120, c1: '#ffd86a', c2: '#ffffff', speed: 12, life: 0.8, size: 0.5, drag: 2 });
    spaceBreak(at, false, 0.12);
    t.stagT = SKY_STAG; t.holdCast = 0; t.windup = 0;
    skyGest(t, [[0, 'reel', 'reel', -0.35, -0.3], [0.5, 'reel', 'reel', -0.3, -0.25], [SKY_STAG - 0.6, 'down', 'down', 0.1, -0.1], [SKY_STAG, 'down', 'down']]);
    if (t.sk) t.sk.cd = Math.max(t.sk.cd, SKY_STAG + 0.4);
    swarmMode('burst', 0.6);
    if (AU.boss) AU.boss('break', ap(at));
    st.shake = Math.max(st.shake, 0.35);
    if (MG.UI && MG.UI.bossTitle) MG.UI.bossTitle('詠唱崩し', 'よろめいている間は ダメージ 1.5 倍', true);
    SKY.breaks = (SKY.breaks || 0) + 1;
    return true;
  }
  // 天の結界（中心 x, z・半径 r。open 秒で壁が立ち、dur 秒のあいだ、輪の外へ出ようとするとはじき返されて dmg）
  function wardFx(x, z, r, dmg, open, dur) {
    const y0 = W.heightAt(x, z), H = 7;
    circleFx(new V3(x, y0 + 0.14, z), UP, r * 2, '#ffd86a', open + dur, { big: true, unfold: true, beats: [0, 0.12, 0.24, 0.36, 0.48, 0.6], spin: 0.08, glow: 0.12 });
    if (!SKY.wardTex) SKY.wardTex = FX.canvasTex(256, 128, (c, w, h) => {
      h = h || 128; c.clearRect(0, 0, w, h);
      const gr = c.createLinearGradient(0, h, 0, 0); gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = gr; c.fillRect(0, 0, w, h);
      c.strokeStyle = 'rgba(255,255,255,0.8)'; c.lineWidth = 2; for (let i = 0; i < 8; i++) { const x0 = (i + 0.5) * (w / 8); c.beginPath(); c.moveTo(x0, h); c.lineTo(x0, h * 0.25); c.stroke(); }
    });
    const tex = SKY.wardTex.clone(); tex.needsUpdate = true; tex.wrapS = THREE.RepeatWrapping; tex.repeat.set(Math.round(r * 0.8), 1);
    const wm = new THREE.MeshBasicMaterial({ map: tex, color: 0xffd86a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(r, r, H, 96, 1, true), wm); wall.position.set(x, y0 + H / 2, z); wall.scale.y = 0.01; scene.add(wall);
    const ward = { x, z, r, dmg, from: st.time + open, to: st.time + open + dur, inside: null, hitT: 0 };
    SKY.wards.push(ward);
    let t = 0, up = false;
    return skyAdd({
      upd(dt) {
        t += dt;
        const k = Math.min(1, Math.max(0, (t - open + 0.5) / 0.5)), out = Math.min(1, Math.max(0, (open + dur - t) / 0.6));
        wall.scale.y = Math.max(0.01, k); wall.position.y = y0 + (H * wall.scale.y) / 2; wm.opacity = 0.75 * k * out * (0.85 + 0.15 * Math.sin(t * 6)); tex.offset.x += dt * 0.05;
        if (!up && t >= open) { up = true; if (AU.boss) AU.boss('ward', ap(new V3(x, y0 + 1, z))); FX.ring(new V3(x, y0 + 0.3, z), '#ffd86a', 0.4, r, 0.5); if (W.fieldMark) W.fieldMark(new V3(x, 0, z), r, 'flat', 0.6); }
        // 自分の画面の自分について: 開いたときに輪の中にいたら、外へ出られない
        if (up && D.alive) {
          const dx = player.pos.x - x, dz = player.pos.z - z, dd = Math.hypot(dx, dz);
          if (ward.inside == null) ward.inside = dd < r;
          if (ward.inside && dd > r - 0.7) {
            const s = (r - 1.2) / (dd || 1); player.pos.x = x + dx * s; player.pos.z = z + dz * s; if (player.iv) player.iv.set(0, 0, 0);
            if (st.time - ward.hitT > 0.8) { ward.hitT = st.time; const hp = new V3(x + dx / (dd || 1) * r, player.pos.y + 1, z + dz / (dd || 1) * r); hurtPlayer(dmg, hp, RP.ENEMIES.skylord.label); FX.emit(hp, { count: 30, c1: '#ffd86a', c2: '#ffffff', speed: 6, life: 0.4, size: 0.4, drag: 3 }); FX.flash(hp, '#ffd86a', 3, 8, 0.2); if (AU.boss) AU.boss('wardHit', ap(hp)); SKY.wardHits = (SKY.wardHits || 0) + 1; }
          }
        }
        return t >= open + dur;
      },
      end() { scene.remove(wall); wall.geometry.dispose(); wm.dispose(); tex.dispose(); const i = SKY.wards.indexOf(ward); if (i >= 0) SKY.wards.splice(i, 1); },
    });
  }
  SKY.wards = [];
  // 光刃: 手の光の剣（見た目）。fire[] 秒に振り、aims[i] へ三日月の斬撃を飛ばす（vert[i]: 縦の斬撃）
  function handSwordFx(t, life) {
    const SM = swordModel('#ffd86a', 2.1), g = SM.g; scene.add(g); g.visible = false;
    const fA = new V3(), hA = new V3(); let e = 0;
    return skyAdd({
      upd(dt) {
        e += dt; if (!t.alive) return true;
        if (MG.Monsters && MG.Monsters.armPts && MG.Monsters.armPts(t, 1, fA, hA)) {
          g.visible = true; g.position.copy(hA); const dir = hA.clone().sub(fA).normalize();
          g.lookAt(hA.clone().add(dir)); g.position.addScaledVector(dir, -0.25 * 2.1);
        } else { g.visible = true; MG.Monsters.handPos(t, 1, g.position); g.lookAt(g.position.clone().add(new V3(Math.sin(t.yaw), 0.3, Math.cos(t.yaw)))); }
        const a = Math.min(1, e / 0.25) * Math.min(1, Math.max(0, (life - e) / 0.3));
        g.scale.setScalar(2.1 * (0.3 + 0.7 * a)); SM.haloM.opacity = 0.55 * a;
        if (e < 0.3 && Math.random() < 0.8) FX.emit(g.position.clone(), { count: 3, c1: '#ffd86a', c2: '#ffffff', speed: 2, life: 0.4, size: 0.4, drag: 2 });
        return e >= life;
      },
      end() { scene.remove(g); SM.dispose(); },
    });
  }
  function slashFx(t, aim, vert, dmg, delay) {
    const SP = 28, W2 = vert ? 0.85 : 3.8, mat = new THREE.MeshBasicMaterial({ color: 0xfff0c0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const geo = new THREE.RingGeometry(3.4, 4.2, 40, 1, -1.15, 2.3); // 三日月（前へふくらむ弧）
    const m = new THREE.Mesh(geo, mat), g = new THREE.Group(); g.add(m); g.visible = false; scene.add(g);
    const hand = new V3(); let e = -delay, dir = null, prev = new V3();
    return skyAdd({
      upd(dt) {
        e += dt; if (e < 0) return false;
        if (!dir) { // 振った瞬間の手から飛び出す
          MG.Monsters.handPos(t, 1, hand); g.position.copy(hand); g.position.y = Math.max(g.position.y, W.heightAt(hand.x, hand.z) + 1);
          dir = aim.clone().sub(g.position); if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1); dir.normalize();
          g.lookAt(g.position.clone().add(dir)); m.position.z = -3.6; // 弧の中心を後ろにずらし、ふくらみが前（飛ぶ向き）に来る
          if (vert) m.rotation.set(0, -Math.PI / 2, 0); else m.rotation.set(Math.PI / 2, -Math.PI / 2, 0, 'YXZ'); // 縦: 上下に広がる / 横: 左右に広がる
          g.visible = true; if (AU.boss) AU.boss('slash', ap(g.position), vert ? 1 : 0);
          FX.emit(g.position.clone(), { count: 30, c1: '#ffd86a', c2: '#ffffff', speed: 6, life: 0.4, size: 0.4, drag: 3 });
        }
        prev.copy(g.position); g.position.addScaledVector(dir, SP * dt);
        mat.opacity = Math.min(1, e / 0.08) * Math.min(1, Math.max(0, (2.4 - e) / 0.4)) * 0.95;
        if (Math.random() < 0.9) FX.emit(g.position.clone().addScaledVector(new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)), vert ? 1.2 : 2), { count: 1, c1: '#ffd86a', c2: '#ffffff', speed: 0.5, life: 0.3, size: 0.45, drag: 2 });
        // 当たり: 自分の胸が、斬撃の面を通り抜けたとき
        if (dmg && D.alive) {
          const pc = new V3(player.pos.x, player.pos.y + 1.1, player.pos.z), a0 = pc.clone().sub(prev).dot(dir), a1 = pc.clone().sub(g.position).dot(dir);
          if (a0 > 0 && a1 <= 0) {
            const r = pc.clone().sub(g.position), side = new V3(dir.z, 0, -dir.x).normalize(), lat = Math.abs(r.dot(side)), up = r.y;
            const hit = vert ? lat < W2 && up > -1.6 && up < 3.2 : lat < W2 && Math.abs(up) < 0.75;
            if (hit) { hurtPlayer(dmg, g.position.clone(), RP.ENEMIES.skylord.label); FX.emit(pc, { count: 30, c1: '#ffd86a', c2: '#ffffff', speed: 6, life: 0.4, size: 0.4, drag: 3 }); SKY.slashHits = (SKY.slashHits || 0) + 1; }
          }
        }
        return e >= 2.4 || g.position.y < W.heightAt(g.position.x, g.position.z) - 1;
      },
      end() { scene.remove(g); geo.dispose(); mat.dispose(); },
    });
  }
  // 先読み: 相手の動きを覚えておき、sec 秒後にいそうな場所を返す（受け持ちの画面だけで使う）
  function skyTrack(S, ppl, dt) {
    if (!S.trk) S.trk = new Map();
    const now = st.time;
    ppl.forEach((q) => {
      const key = q.pid != null ? q.pid : q; // standing() は毎回新しい入れ物を作るので、人の番号で覚える
      let o = S.trk.get(key); const c = q.center;
      if (!o) { o = { x: c.x, z: c.z, vx: 0, vz: 0, t: now }; S.trk.set(key, o); return; }
      const h = now - o.t; if (h < 0.05) return;
      const vx = (c.x - o.x) / h, vz = (c.z - o.z) / h, sp = Math.hypot(vx, vz), cap = sp > 14 ? 14 / sp : 1;
      o.vx += (vx * cap - o.vx) * Math.min(1, h * 4); o.vz += (vz * cap - o.vz) * Math.min(1, h * 4); o.x = c.x; o.z = c.z; o.t = now;
    });
    if (S.trk.size > 12) S.trk.forEach((o, k) => { if (!ppl.some((q) => (q.pid != null ? q.pid : q) === k)) S.trk.delete(k); });
  }
  function skyLead(S, q, sec) {
    const o = S.trk && S.trk.get(q.pid != null ? q.pid : q), c = q.center, k = Math.min(sec, 2.2), lim = (W.FIELD_R || 120) - 2;
    const p = new V3(c.x + (o ? o.vx * k : 0), c.y, c.z + (o ? o.vz * k : 0)), rr = Math.hypot(p.x, p.z);
    if (rr > lim) { p.x *= lim / rr; p.z *= lim / rr; }
    return p;
  }
  // 第61版: 魔導王の身ぶり。keys: [[秒, 左腕, 右腕, 胸の反らし, 見上げ], ...]（腕の形は js/monsters3.js の GPOSE）
  //  魔法陣は、この身ぶりの区切り（腕を上げきる・突き出す）の時刻に開く。どの画面でも同じ表から動く
  const skyGest = (t, keys) => { if (MG.Monsters && MG.Monsters.gesture) MG.Monsters.gesture(t, keys); };
  const skyHand = (t, s) => { const v = new V3(); return () => (t.alive && MG.Monsters && MG.Monsters.handPos ? MG.Monsters.handPos(t, s, v) : null); };
  const skySwing = (t, times, big) => times.forEach((at) => after(at, () => { if (t.alive && AU.boss) AU.boss('swing', ap(t.center), big ? 1 : 0); }));
  // 大きい魔法陣ほど準備が長く、威力が高い（skylordStep の d と、下の発動の時刻）
  //  小: 剣の雨 0.85 秒・星の雨 1.3 秒 / 大: 千陣の門 1.85 秒・剣の檻 1.9 秒・天の環 1.7 秒 / 巨大: 天墜 3.1 秒
  const SKY_PREP = { swords: 0.85, rain: 1.3, gate: 1.85, cage: 1.9, nova: 1.7, nova2: 2.6, judge: 3.1, rift: 1.45, repel: 0.85, ward: 1.2, slash: 0.8 };
  // 技を見せる（受け持ちも、仲間の画面も、ここを通る）。p は受け持ちが決めた位置など
  // 第63版: 技ごとに印（cast）を付けて出す。大きい魔法陣の技には、ためている間だけ詠唱の核が出る
  function skyRun(t, k, p) {
    const cast = { k, dead: false }; let r = false;
    SKY.cast = cast; try { r = skyRun0(t, k, p); } finally { SKY.cast = null; }
    if (r && SKY_BIG[k] && t.alive) { SKY.cast = cast; try { skyCore(t, k, cast, k === 'judge' ? 2.75 : SKY_PREP[k]); } finally { SKY.cast = null; } }
    return r;
  }
  function skyRun0(t, k, p) {
    if (!t || !t.alive || !p || typeof p !== 'object') return false;
    const d = clamp(p.d, 0, 3000), FR = (W.FIELD_R || 120) + 10, hL = skyHand(t, 0), hR = skyHand(t, 1);
    t.castNext = k !== 'repel' && k !== 'blink'; t.windup = Math.max(t.windup, 0.7);
    if ((k === 'swords' || k === 'gate') && Array.isArray(p.c) && Array.isArray(p.a)) {
      const step = clamp(p.w || 0.12, 0.03, 0.3), n = Math.min(40, p.c.length), gate = k === 'gate', T0 = gate ? SKY_PREP.gate : SKY_PREP.swords, end = T0 + n * step;
      if (W.fieldDim) W.fieldDim(gate ? 0.45 : 0.2, end + 0.2); // 第54版: 技の間はまわりを暗く
      if (gate) {
        // 千陣の門: 両腕を背中の上へ → 後ろの大きな魔法陣が外から 1 層ずつ開く → 左右の腕を交互に突き出すたびに、小さな魔法陣が 4 回に分けて開く
        skyGest(t, [[0, 'cross', 'cross'], [0.3, 'back', 'back', 0.2, 0.3], [0.85, 'back', 'back', 0.22, 0.32], [1.0, 'fwd', 'high', 0.05, 0.1], [1.22, 'high', 'fwd', 0.05, 0.1], [1.44, 'fwd', 'high', 0.05, 0.1], [1.66, 'high', 'fwd', 0.05, 0.1], [T0, 'fwd', 'fwd'], [end, 'fwd', 'fwd']]);
        t.holdCast = T0; skySwing(t, [0.95, 1.17, 1.39, 1.61], false);
        const gp = vec(p.g); if (gp) circleFx(gp, t.center.clone().sub(gp).setY(0).normalize().negate(), 16, '#ffd86a', end + 0.5, { big: true, unfold: true, delay: 0.15, beats: [0, 0.12, 0.24, 0.37, 0.5, 0.63], spin: 0.6, src: hL });
      } else {
        // 剣の雨: 右腕を胸の前から振り出し、腕が通るところから順に小さな魔法陣が開く → 指さした先へ剣が飛ぶ
        skyGest(t, [[0, null, 'cross'], [0.45, null, 'fwdUp', 0.05, 0.1], [T0, null, 'fwd'], [end, null, 'fwd']]);
        t.holdCast = T0; skySwing(t, [0.3], false);
      }
      const per = Math.ceil(n / 4);
      p.c.slice(0, n).forEach((c, i) => {
        const cp = vec(c), tp = vec(p.a[i]) || vec(p.a[0]); if (!cp || !tp) return;
        const col = SKY_COL[i % 2], bt = Math.floor(i / per), open = gate ? 1.0 + bt * 0.22 : 0.18 + (i / Math.max(1, n - 1)) * 0.5;
        circleFx(cp, tp.clone().sub(cp).normalize(), gate ? 2.8 : 2.4, col, T0 + 0.15 + i * step + 0.5, { delay: open, grow: 0.22, src: gate ? (bt % 2 ? hR : hL) : hR, tick: gate && i % per === 0 ? 2 + bt : 0 });
        swordFx(cp, tp, gate ? 40 : 34, d, col, T0 + i * step);
      });
      AU.cast('arcane'); return true;
    }
    if (k === 'rain' && Array.isArray(p.s)) {
      // 星の雨: 右腕を高くかかげる間に、空の魔法陣が次々に開く → 振り下ろすと剣が落ちる
      const T0 = SKY_PREP.rain;
      skyGest(t, [[0, null, 'high'], [0.45, null, 'up', 0.1, 0.35], [1.1, null, 'up', 0.12, 0.35], [T0, null, 'down', -0.08, 0], [T0 + 0.5, null, 'down']]);
      t.holdCast = T0; skySwing(t, [1.15], false);
      p.s.slice(0, 24).forEach((s, i) => { if (!Array.isArray(s)) return; rainFx(clamp(s[0], -FR, FR), clamp(s[1], -FR, FR), T0 + i * 0.05, d, SKY_COL[i % 2], 0.2 + i * 0.035, hR); });
      AU.cast('light'); return true;
    }
    if (k === 'cage' && Array.isArray(p.s)) {
      // 剣の檻: 両腕を大きく広げる間に、足もとの陣が開き、まわりの 12 の魔法陣がぐるりと順に開く → 両手を前で合わせると、剣がいっせいに内へ
      const T0 = SKY_PREP.cage;
      skyGest(t, [[0, 'cross', 'cross'], [0.3, 'wide', 'wide', 0.1, 0.15], [1.4, 'wide', 'wide', 0.16, 0.2], [T0, 'fwd', 'fwd', -0.05, 0], [T0 + 0.45, 'fwd', 'fwd']]);
      t.holdCast = T0; skySwing(t, [0.2, T0 - 0.1], true);
      p.s.slice(0, 4).forEach((s) => {
        const c = vec(s); if (!c) return; const y0 = W.heightAt(c.x, c.z), N = 12; if (W.fieldDim) W.fieldDim(0.35, T0 + 0.4);
        circleFx(new V3(c.x, y0 + 0.12, c.z), UP, 19, '#ff6a4a', T0 + 0.4, { big: true, unfold: true, beats: [0, 0.1, 0.2, 0.3, 0.42, 0.54], spin: 0.8, warn: true, src: hR });
        for (let i = 0; i < N; i++) {
          const a = (i / N) * Math.PI * 2, cp = new V3(c.x + Math.cos(a) * 9, y0 + (i % 2 ? 3.6 : 1.3), c.z + Math.sin(a) * 9), tp = new V3(c.x, y0 + 1.1, c.z);
          circleFx(cp, tp.clone().sub(cp).normalize(), 2.2, SKY_COL[i % 2], T0 + 0.6 + i * 0.03, { delay: 0.35 + i * 0.08, grow: 0.22, src: i < N / 2 ? hL : hR, tick: i % 3 === 0 ? 2 + i / 3 : 0 });
          swordFx(cp, tp.clone().addScaledVector(tp.clone().sub(cp).normalize(), 6), 44, d, SKY_COL[i % 2], T0 + i * 0.03);
        }
      });
      AU.cast('arcane'); return true;
    }
    if (k === 'rift' && Array.isArray(p.l)) {
      // 空間断裂: 右腕を振り上げ、振り下ろすと同時に割れる
      skyGest(t, [[0, null, 'up', 0.1, 0.2], [1.2, null, 'up', 0.14, 0.2], [SKY_PREP.rift, null, 'down', -0.12, 0], [SKY_PREP.rift + 0.4, null, 'down']]);
      t.holdCast = SKY_PREP.rift; skySwing(t, [1.3], true);
      if (W.fieldDim) W.fieldDim(0.4, 1.7);
      p.l.slice(0, 4).forEach((l) => { if (!Array.isArray(l) || l.length < 4) return; riftFx(clamp(l[0], -FR, FR), clamp(l[1], -FR, FR), clamp(l[2], -FR, FR), clamp(l[3], -FR, FR), d, SKY_PREP.rift); });
      AU.cast('void'); return true;
    }
    if (k === 'judge' && Array.isArray(p.s)) {
      if (W.fieldDim) W.fieldDim(0.75, 3.3);
      const js = p.s.slice(0, 4).filter(Array.isArray).map((s) => [clamp(s[0], -FR, FR), clamp(s[1], -FR, FR)]);
      // 天墜: 両腕を広げ、3 回押し上げるたびに空の魔法陣が下の段から開く → 真上にかかげて止まる → 振り下ろすと光の柱が落ちる
      const [o1, o2, o3] = JUDGE_OPEN;
      skyGest(t, [[0, 'cross', 'cross'], [0.35, 'wide', 'wide', 0.05, 0.2], [o1, 'high', 'high', 0.12, 0.4], [o1 + 0.35, 'wide', 'wide', 0.1, 0.35], [o2, 'high', 'high', 0.18, 0.5], [o2 + 0.35, 'high', 'high', 0.16, 0.45], [o3, 'up', 'up', 0.26, 0.6], [2.75, 'up', 'up', 0.3, 0.62], [3.1, 'down', 'down', -0.2, -0.1], [3.7, 'down', 'down']]);
      skySwing(t, [o1 - 0.12, o2 - 0.12, o3 - 0.12], true);
      skyTimeline(t, 'judge', [ // 第56版: 天墜の時間割
        [0, 'ため', () => { if (AU.boss) AU.boss('charge'); swarmMode('gather', 2.75); t.holdCast = 2.9; if (js[0]) skyGaze(t, js[0][0], js[0][1], 3.1); js.forEach(([x, z]) => W.fieldLight({ x, z, r: JUDGE_R * 2.4, c: '#ff3a2a', k: 0.85, life: 3.1, mode: 'grow' })); }],
        [2.75, '静止', () => { swarmMode('still', 0.35); if (AU.boss) AU.boss('still'); }],
        [3.1, '着弾', () => { swarmMode('burst', 1.0); if (AU.boss && js.length) { let bj = js[0], bd = 1e9; js.forEach((q) => { const dd = Math.hypot(q[0] - player.pos.x, q[1] - player.pos.z); if (dd < bd) { bd = dd; bj = q; } }); AU.boss('judgeHit', ap(new V3(bj[0], 1, bj[1]))); } js.forEach(([x, z]) => { W.fieldLight({ x, z, r: 36, c: '#fff0c0', k: 1, life: 0.9, mode: 'flash' }); lanternsOut(x, z, JUDGE_R + 6); }); }],
        [3.5, '余韻', () => js.forEach(([x, z]) => W.fieldLight({ x, z, r: 16, c: '#ff8a30', k: 0.6, life: 3.5 }))],
        [5.0, '戻す', () => swarmMode('orbit')],
      ]);
      p.s.slice(0, 4).forEach((s) => { if (!Array.isArray(s)) return; judgeFx(clamp(s[0], -FR, FR), clamp(s[1], -FR, FR), d, SKY_PREP.judge, hL, hR); });
      AU.cast('light'); if (MG.UI && MG.UI.bossTitle) MG.UI.bossTitle('天墜', '赤い輪の外へ逃げろ', true);
      return true;
    }
    if (k === 'ward' && Array.isArray(p.s)) {
      // 第63版 天の結界: 両腕を大きく広げてから振り下ろすと、相手のまわりに光の壁が立つ
      const T0 = SKY_PREP.ward, dur = clamp(+p.t || 10, 3, 16), r = clamp(+p.r || 20, 8, 30);
      skyGest(t, [[0, 'cross', 'cross'], [0.5, 'wide', 'wide', 0.12, 0.2], [T0 - 0.15, 'wide', 'wide', 0.15, 0.2], [T0, 'down', 'down', -0.1, -0.05], [T0 + 0.5, 'down', 'down']]);
      t.holdCast = T0; skySwing(t, [T0 - 0.12], true);
      p.s.slice(0, 4).forEach((s) => { if (!Array.isArray(s)) return; wardFx(clamp(s[0], -FR, FR), clamp(s[1], -FR, FR), r, d, T0, dur); });
      AU.cast('light'); if (MG.UI && MG.UI.bossTitle) MG.UI.bossTitle('天の結界', '光の壁の外へは出られない', true);
      return true;
    }
    if (k === 'slash' && Array.isArray(p.a)) {
      // 第63版 光刃: 右手に光の剣を出し、振るたびに三日月の斬撃が飛ぶ（横振り＝跳んでよける / 縦振り＝横へよける）
      const n = Math.min(3, p.a.length), keys = [[0, null, 'high', 0.05, 0.05]], fire = [];
      if (!n) return false;
      for (let i = 0; i < n; i++) {
        const v = !!(Array.isArray(p.v) && p.v[i]), b = SKY_PREP.slash + i * 0.6; fire.push(b);
        if (v) keys.push([b - 0.3, null, 'up', 0.15, 0.15], [b, null, 'down', -0.1, 0]); else keys.push([b - 0.3, null, 'cross', 0.05, 0.05], [b, null, 'side', 0, 0]);
      }
      keys.push([fire[n - 1] + 0.45, null, 'sword']);
      skyGest(t, keys); t.holdCast = fire[n - 1];
      handSwordFx(t, fire[n - 1] + 0.6);
      p.a.slice(0, n).forEach((a, i) => { const q = vec(a); if (q) slashFx(t, q, !!(Array.isArray(p.v) && p.v[i]), d, fire[i] - 0.05); });
      return true;
    }
    if (k === 'blink') { blinkFx(clamp(p.x0, -FR, FR), clamp(p.y, -2, 30), clamp(p.z0, -FR, FR), clamp(p.x1, -FR, FR), clamp(p.z1, -FR, FR)); return true; }
    if (k === 'repel') {
      // 退けの陣: 胸の前で腕を交差してため、左右へはね広げると弾ける
      skyGest(t, [[0, 'cross', 'cross'], [0.68, 'cross', 'cross', -0.06, 0], [SKY_PREP.repel, 'side', 'side', 0.1, 0.1], [SKY_PREP.repel + 0.35, 'side', 'side']]);
      skySwing(t, [0.75], true);
      repelFx(clamp(p.x, -FR, FR), clamp(p.z, -FR, FR), clamp(p.r, 2, 14), d, SKY_PREP.repel); return true;
    }
    if (k === 'nova') {
      // 天の環: 両腕を横から真上へゆっくり上げる間に、足もとの大きな魔法陣が外から 1 層ずつ開く → 振り下ろすと光の輪が走る（2 回目も同じ）
      const T1 = SKY_PREP.nova, T2 = SKY_PREP.nova2, two = p.k === 2, x = clamp(p.x, -FR, FR), z = clamp(p.z, -FR, FR);
      const keys = [[0, 'down', 'down'], [0.3, 'side', 'side'], [0.75, 'wide', 'wide', 0.1, 0.15], [1.3, 'up', 'up', 0.25, 0.4], [1.5, 'up', 'up', 0.28, 0.45], [T1, 'down', 'down', -0.15, -0.1]];
      if (two) keys.push([T1 + 0.3, 'down', 'down'], [T2 - 0.3, 'up', 'up', 0.25, 0.4], [T2, 'down', 'down', -0.15, -0.1]);
      keys.push([keys[keys.length - 1][0] + 0.4, 'down', 'down']);
      skyGest(t, keys); t.holdCast = two ? T2 : T1; skySwing(t, two ? [T1 - 0.12, T2 - 0.12] : [T1 - 0.12], true);
      novaFx(x, z, d, T1, { unfold: true, delay: 0.05, beats: [0, 0.24, 0.48, 0.72, 0.96, 1.2], rd: 0.3, spin: 0.5, life: (two ? T2 : T1) + 0.3, src: hL });
      if (two) novaFx(x, z, d, T2, false);
      return true;
    }
    return false;
  }
  // ======================================================================
  //  第56版: 灯籠の火の飛び移り・光の粒の群れ・大技の時間割
  //  （公開されている「蛾とランタン」のエフェクトの考え方を参考にした。コードは使っていない）
  // ======================================================================
  // --- 灯籠: 魔法が当たると灯り、火が近くの消えた灯籠へ次々に飛び移る。灯るたびに音が 1 音ずつ上がる
  const LAN = { JUMP: 27, MAX: 12, STEP: 0.17, chains: 0 };
  function flameHop(a, b, dur) {
    const sp = FX.glowSprite('#ffb040', 1.6); sp.material = sp.material.clone(); scene.add(sp);
    const A = new V3(a.x, a.y, a.z), B = new V3(b.x, b.y, b.z), h = Math.min(6, A.distanceTo(B) * 0.22); let tt = 0;
    return skyAdd({
      upd(dt) { tt += dt; const u = Math.min(1, tt / dur); sp.position.lerpVectors(A, B, u); sp.position.y += Math.sin(u * Math.PI) * h; if (Math.random() < 0.7) FX.emit(sp.position.clone(), { count: 2, c1: '#ffb040', c2: '#ff6a20', speed: 0.6, life: 0.45, size: 0.28 }); return u >= 1; },
      end() { scene.remove(sp); sp.material.dispose(); },
    });
  }
  // start 番の灯籠から火を広げる。src: 'me' 自分の魔法 / 'net' 仲間の魔法 / 'win' 討伐（全部に広がる）。広がる数を返す
  function lanternChain(start, src) {
    const L = W.lanterns ? W.lanterns() : [];
    if (!L[start] || (L[start].lit && src !== 'win')) return 0;
    const max = src === 'win' ? L.length : LAN.MAX, order = [[start, -1, 0]], seen = new Set([start]);
    for (let h = 0; h < order.length && order.length < max; h++) {
      const a = L[order[h][0]], dep = order[h][2];
      L.forEach((q, j) => {
        if (order.length >= max || seen.has(j) || (q.lit && src !== 'win')) return;
        if (Math.hypot(q.x - a.x, q.z - a.z) <= LAN.JUMP) { seen.add(j); order.push([j, order[h][0], dep + 1]); }
      });
    }
    LAN.chains++;
    order.forEach(([i, from, dep]) => {
      if (from >= 0) after((dep - 1) * LAN.STEP, () => { if (W.stage === 'field') flameHop(L[from], L[i], LAN.STEP); });
      after(dep * LAN.STEP, () => {
        if (W.stage !== 'field' || !W.lanternSet(i, true, 1)) return;
        const p = new V3(L[i].x, L[i].y, L[i].z);
        FX.emit(p, { count: 26, c1: '#ffb040', c2: '#fff0c0', speed: 3.5, up: 2.5, life: 0.6, size: 0.3, drag: 2 });
        W.fieldLight({ x: p.x, z: p.z, r: 18, c: '#ffb050', k: 0.7, life: 0.5, mode: 'flash' });
        AU.lantern(dep, ap(p));
      });
    });
    return order.length;
  }
  // 自分の魔法が灯籠の近くに当たったら灯す（仲間には 'lan' で知らせる。仲間の魔法は、その人の画面で決まる）
  function lanternHit(p, radius, spec) {
    if (W.stage !== 'field' || !W.lanterns || !D.on || (spec && spec.remote)) return false;
    let best = -1, bd = 1e9;
    W.lanterns().forEach((q, i) => { if (q.lit) return; const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < radius + 2.4 && d < bd && Math.abs(p.y - q.y) < radius + 3) { bd = d; best = i; } });
    if (best < 0) return false;
    lanternChain(best, 'me'); coSend({ t: 'lan', i: best });
    return true;
  }
  // 大技の衝撃で、近くの灯籠の火が吹き消える（どの画面でも同じ技から決まる）
  function lanternsOut(x, z, r) {
    let n = 0;
    (W.lanterns ? W.lanterns() : []).forEach((q, i) => {
      if (!q.lit || Math.hypot(q.x - x, q.z - z) >= r || !W.lanternSet(i, false)) return;
      n++; const p = new V3(q.x, q.y + 0.2, q.z);
      FX.emit(p, { count: 14, c1: '#8a8a9a', c2: '#cfd2e0', speed: 1.2, up: 2.2, life: 1.0, size: 0.4, drag: 1 });
      if (n <= 3) AU.lanternOut(ap(p));
    });
    return n;
  }
  // --- 光の粒の群れ（魔導王のまわり）。1 粒ずつ「いまの役目」の場所へ向かう（ばねのように引かれ、空気抵抗で落ち着く）
  //  orbit まわりを回る / gather 頭上へ集まる（ため）/ shield 二重の輪（攻撃が効かない間）/ still 止まる（着弾の直前）/ burst はじけ飛ぶ / moth 灯った灯籠に寄る
  const SWM = { N: 480, g: null, V: null, ph: null, rad: null, hgt: null, spd: null, tint: null, mode: 'orbit', modeT: 0, anchor: new V3(0, 20, 40), alpha: 0, boss: false };
  function swarmInit() {
    const N = SWM.N; SWM.g = W.makeGlowPoints(N); scene.add(SWM.g.pts); SWM.g.pts.visible = false;
    SWM.V = new Float32Array(N * 3); SWM.ph = new Float32Array(N); SWM.rad = new Float32Array(N); SWM.hgt = new Float32Array(N); SWM.spd = new Float32Array(N); SWM.tint = new Float32Array(N);
    for (let i = 0; i < N; i++) { SWM.ph[i] = Math.random() * 6.283; SWM.rad[i] = 2.4 + Math.random() * 4.8; SWM.hgt[i] = rand(-1.6, 4.4); SWM.spd[i] = rand(0.35, 1.2) * (i % 2 ? 1 : -1); SWM.tint[i] = Math.random(); }
  }
  function swarmReset(c) {
    if (!SWM.g) swarmInit();
    SWM.anchor.copy(c); SWM.alpha = 0; SWM.mode = 'orbit'; SWM.modeT = 0;
    for (let i = 0; i < SWM.N; i++) { SWM.g.pos.set([c.x + rand(-6, 6), c.y + rand(-3, 5), c.z + rand(-6, 6)], i * 3); SWM.V.fill(0); }
  }
  function swarmMode(m, dur) {
    if (!SWM.g) return;
    SWM.mode = m; SWM.modeT = dur || 0;
    if (m === 'burst') {
      const P = SWM.g.pos, V = SWM.V, A = SWM.anchor;
      for (let i = 0; i < SWM.N; i++) { let dx = P[i * 3] - A.x, dy = P[i * 3 + 1] - A.y, dz = P[i * 3 + 2] - A.z; const l = Math.hypot(dx, dy, dz) || 1, s = rand(14, 32); V[i * 3] = (dx / l) * s; V[i * 3 + 1] = (dy / l) * s * 0.6 + rand(0, 6); V[i * 3 + 2] = (dz / l) * s; }
    }
  }
  function updateSwarm(dt) {
    const on = W.stage === 'field' && D.on && !!D.field;
    if (!SWM.g) return;
    const t = on ? targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord') : null;
    if (t) SWM.anchor.copy(t.center);
    if (SWM.modeT > 0) { SWM.modeT -= dt; if (SWM.modeT <= 0) SWM.mode = 'orbit'; }
    SWM.alpha += ((on && t ? 1 : 0) - SWM.alpha) * Math.min(1, dt * 1.5); // 第58版: 討伐したら群れははじけて消える（そのあと蛾の演出はしない）
    SWM.g.pts.visible = SWM.alpha > 0.01;
    if (!SWM.g.pts.visible) return;
    const L = W.lanterns ? W.lanterns() : [], A = SWM.anchor, near = [];
    L.forEach((q) => { if (q.lit && (!t || Math.hypot(q.x - A.x, q.z - A.z) < 60)) near.push(q); });
    const N = SWM.N, P = SWM.g.pos, V = SWM.V, C = SWM.g.col, S = SWM.g.size, tm = st.time;
    for (let i = 0; i < N; i++) {
      let m = SWM.mode; const ph = SWM.ph[i] + tm * SWM.spd[i], j = i * 3;
      if (m === 'orbit' && i % 3 === 0 && near.length) m = 'moth'; // 3 粒に 1 粒は、灯った灯籠に寄っていく（蛾のように）
      if (m === 'moth' && !near.length) m = 'orbit';
      let tx = P[j], ty = P[j + 1], tz = P[j + 2], k = 0, dmp = 1.2;
      if (m === 'moth') { const q = near[((i / 3) | 0) % near.length], a = ph * 2.2; tx = q.x + Math.cos(a) * 0.9; ty = q.y + 0.2 + Math.sin(a * 1.7) * 0.5; tz = q.z + Math.sin(a) * 0.9; k = 2.2; dmp = 1.8; }
      else if (m === 'orbit') { const r = SWM.rad[i]; tx = A.x + Math.cos(ph) * r; tz = A.z + Math.sin(ph) * r; ty = A.y + SWM.hgt[i] + Math.sin(ph * 1.3) * 0.6; k = 3; dmp = 2.2; }
      else if (m === 'gather') { const r = 0.35 + SWM.rad[i] * 0.12, a = ph * 3; tx = A.x + Math.cos(a) * r; ty = A.y + 3.1 + Math.sin(a * 0.7) * 0.3; tz = A.z + Math.sin(a) * r; k = 9; dmp = 3.2; }
      else if (m === 'shield') { const ring = i % 2, r = 4.4 + ring * 1.5, a = ph * 2.4 * (ring ? 1 : -1); tx = A.x + Math.cos(a) * r; tz = A.z + Math.sin(a) * r; ty = A.y + 0.8 + Math.sin(a) * r * (ring ? 0.18 : -0.18); k = 14; dmp = 4; }
      else if (m === 'still') { dmp = 14; }
      V[j] += ((tx - P[j]) * k - V[j] * dmp) * dt; V[j + 1] += ((ty - P[j + 1]) * k - V[j + 1] * dmp) * dt; V[j + 2] += ((tz - P[j + 2]) * k - V[j + 2] * dmp) * dt;
      const sp = Math.hypot(V[j], V[j + 1], V[j + 2]); if (sp > 40) { V[j] *= 40 / sp; V[j + 1] *= 40 / sp; V[j + 2] *= 40 / sp; }
      P[j] += V[j] * dt; P[j + 1] += V[j + 1] * dt; P[j + 2] += V[j + 2] * dt;
      const a = SWM.alpha * (0.75 + 0.25 * Math.sin(tm * 7 + SWM.ph[i] * 5));
      if (m === 'moth') { C[j] = 1.0 * a; C[j + 1] = 0.72 * a; C[j + 2] = 0.38 * a; } else if (SWM.tint[i] < 0.55) { C[j] = 1.0 * a; C[j + 1] = 0.84 * a; C[j + 2] = 0.42 * a; } else { C[j] = 0.48 * a; C[j + 1] = 0.85 * a; C[j + 2] = 1.0 * a; }
      S[i] = m === 'gather' ? 0.42 : m === 'shield' ? 0.4 : 0.3;
    }
    SWM.g.mat.uniforms.uScale.value = W.pointScale(); SWM.g.flush();
  }
  // --- 大技の時間割: [[秒, 名前, 処理], ...]。ため → 静止 → 着弾 → 余韻 → 戻す。群れ・光の地図・灯籠・腕と視線を、ここでまとめて動かす
  const TL = { log: [] };
  function skyTimeline(t, name, beats) {
    const cast = SKY.cast; // 第63版: 詠唱崩しで止まった技の続きは動かさない
    beats.forEach(([at, beat, fn]) => after(at, () => {
      if (W.stage !== 'field' || !D.on || (name !== 'victory' && !t.alive)) return;
      if (cast && cast.dead) { if (beat !== '戻す') return; }
      TL.log.push(name + ':' + beat); if (TL.log.length > 60) TL.log.shift();
      fn();
    }));
  }
  const skyGaze = (t, x, z, dur) => { t.gazeX = x; t.gazeZ = z; t.gazeT = dur; };
  // 登場: 空に巨大な魔法陣とひび（どの画面でも）
  function skyIntro(t) {
    swarmReset(t.center);
    skyTimeline(t, 'intro', [ // 第56版: 降りてくる間は群れが盾の輪に。着地で光がはじける
      [0, 'ため', () => { if (AU.boss) AU.boss('descend'); swarmMode('shield', 3.9); W.fieldLight({ x: t.pos.x, z: t.pos.z, r: 40, c: '#7ad8ff', k: 0.7, life: 4.3, mode: 'grow' }); }],
      [3.9, '静止', () => swarmMode('still', 0.35)],
      [4.25, '着弾', () => { if (AU.boss) AU.boss('land', ap(t.center)); swarmMode('burst', 0.9); W.fieldLight({ x: t.pos.x, z: t.pos.z, r: 46, c: '#ffe6a0', k: 1, life: 1.0, mode: 'flash' }); }],
      [5.2, '戻す', () => swarmMode('orbit')],
    ]);
    if (W.fieldDim) W.fieldDim(0.55, 4.2);
    circleFx(new V3(t.pos.x, 22, t.pos.z), new V3(0, -1, 0), 34, '#ffd86a', 4.6, { big: true, unfold: true, spin: 0.35, grow: 1.5, rd: 0.45 });
    circleFx(new V3(t.pos.x, 23, t.pos.z), new V3(0, -1, 0), 20, '#7ad8ff', 4.4, { spin: -0.8, delay: 1.6, grow: 0.6 });
    after(0.3, () => { if (t.alive) spaceBreak(new V3(t.pos.x, 21, t.pos.z), true, 3.6); });
  }
  // 段階（HP の割合で決める。上がるだけ）
  function skyPhase(t) {
    const r = t.hp / t.maxHp, want = r < 0.33 ? 3 : r < 0.66 ? 2 : 1;
    if (want <= (t.skPh || 1)) return;
    t.skPh = want; t.armsN = want === 2 ? 4 : 6; t.skInv = want === 3 ? 3.2 : 2.6;
    const inv = t.skInv;
    skyTimeline(t, 'phase', [ // 第56版: 衝撃で近くの灯籠が消え、群れは盾の輪になる
      [0, '着弾', () => { swarmMode('burst', 0.6); W.fieldLight({ x: t.pos.x, z: t.pos.z, r: 52, c: '#ffd86a', k: 1, life: 1.2, mode: 'flash' }); lanternsOut(t.pos.x, t.pos.z, 34); }],
      [0.6, '余韻', () => swarmMode('shield', Math.max(0.5, inv - 0.6))],
      [inv, '戻す', () => swarmMode('orbit')],
    ]);
    const c = t.center.clone(), gy = W.heightAt(t.pos.x, t.pos.z);
    FX.flash(c, '#ffd86a', 10, 50, 0.5); FX.ring(new V3(t.pos.x, gy + 0.2, t.pos.z), '#ffd86a', 1, 22, 0.8);
    FX.emit(c, { count: 200, c1: '#ffd86a', c2: '#7ad8ff', speed: 14, up: 3, life: 1.1, size: 0.6, drag: 2 });
    circleFx(new V3(t.pos.x, gy + 0.15, t.pos.z), UP, 26, '#ffd86a', 2.8, { big: true, unfold: true, grow: 0.35, rd: 0.2, spin: 0.7 });
    spaceBreak(c, true, 0.7); if (W.fieldDim) W.fieldDim(0.7, 1.6);
    if (AU.boss) AU.boss('phase', ap(c), want); else AU.secret(); st.shake = Math.max(st.shake, 0.7);
    if (W.fieldMark) W.fieldMark(t.pos, 14, 'flat', 1);
    if (D.alive && flatDist(t.pos, player.pos) < 12) hurtPlayer(Math.round(t.dmg * 0.6), c, t.E.label); // 衝撃波（近くにいると痛い）
    if (MG.UI && MG.UI.cracks) MG.UI.cracks(want === 3 ? 1 : 0.7);
    if (MG.UI && MG.UI.impactFrame) MG.UI.impactFrame();
    if (want === 3) { // 空そのものが割れて、星空が現れる
      after(0.75, () => { st.shatterReq = true; });
      after(0.8, () => { if (W.fieldDomain) W.fieldDomain(1, true); });
    }
    if (MG.UI && MG.UI.bossTitle) MG.UI.bossTitle(want === 2 ? '第二段階' : '最終段階', want === 2 ? '光の腕が目覚め、空間がきしむ' : '空が割れ、天の領域が開かれる', true);
  }
  // 受け持ちの画面で動かす（動き・向き・技の選び方）
  function skylordStep(t, dt, ppl, slow) {
    const E = t.E, S = t.sk || (t.sk = { intro: 0, cd: 2, strafe: 1, flipT: 5 });
    let speed = 0;
    t.windup = Math.max(0, t.windup - dt);
    S.blinkCd = Math.max(0, (S.blinkCd || 0) - dt); S.judgeT = Math.max(0, (S.judgeT == null ? 8 : S.judgeT) - dt);
    S.wardT = Math.max(0, (S.wardT == null ? 6 : S.wardT) - dt); skyTrack(S, ppl, dt); // 第63版: 相手の動きを覚える（先読み）
    S.farT = ppl.some((q) => q.player && flatDist(q.center, t.pos) > 22) ? (S.farT || 0) + dt : Math.max(0, (S.farT || 0) - dt * 2); // 離れて戦っている時間
    const baseY = E.flyY + (t.skPh === 3 ? 1.6 : 0) + Math.sin(st.time * 1.1 + t.phase) * 0.35;
    if (S.intro > 0) { // 登場: 空から降りてくる
      S.intro -= dt; t.pos.y += (baseY - t.pos.y) * Math.min(1, dt * 1.4);
      enemyLook(t, dt, 0); return false;
    }
    const fr = enemyFoe(t, ppl);
    if (fr && ppl.length) {
      const foe = fr.foe, goal = foe.center;
      t.bar.visible = true;
      // 相手との間を 13〜20m に保ちながら、まわりを回る（ときどき向きを変える）
      S.flipT -= dt; if (S.flipT <= 0) { S.flipT = 3 + Math.random() * 3; S.strafe = -S.strafe; }
      const to = new V3(goal.x - t.pos.x, 0, goal.z - t.pos.z), L = to.length() || 1; to.multiplyScalar(1 / L);
      const want = L > 20 ? 1 : L < 13 ? -1 : 0, side = new V3(-to.z, 0, to.x).multiplyScalar(S.strafe * 0.8);
      const mv = to.clone().multiplyScalar(want).add(side); const ml = mv.length();
      if (ml > 0.01 && t.skInv <= 0.5 && !(t.stagT > 0)) { const v = E.speed * slow * (t.skPh === 3 ? 1.3 : t.skPh === 2 ? 1.15 : 1); t.pos.addScaledVector(mv.multiplyScalar(1 / ml), v * dt); speed = v; }
      const lim = (W.FIELD_R || 120) - 8, rr = Math.hypot(t.pos.x, t.pos.z); if (rr > lim) { t.pos.x *= lim / rr; t.pos.z *= lim / rr; }
      W.pushOut(t.pos, t.r * 0.8);
      let dy = Math.atan2(to.x, to.z) - t.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); t.yaw += Math.sign(dy) * Math.min(Math.abs(dy), dt * 3.5);
      // 技
      S.cd -= dt * slow * (t.skPh === 3 ? 1.45 : t.skPh === 2 ? 1.2 : 1);
      if (S.cd <= 0 && t.windup <= 0 && t.skInv <= 0 && !S.hold) {
        const pl = ppl.filter((q) => q.player), dmg = t.dmg, P = { d: 0 };
        const close = ppl.some((q) => flatDist(q.center, t.pos) < 8);
        let k = null;
        if (L > 32 && t.skPh >= 2 && S.blinkCd <= 0) k = 'blink'; // 離れすぎたら空間を割って近づく
        else {
          const pool = [['swords', 4], ['orbs', 3], ['gate', 3]];
          if (close) pool.push(['repel', 6]);
          if (t.skPh >= 2) pool.push(['rain', 4], ['cage', 4], ['rift', 4]);
          if (t.skPh >= 2 && S.blinkCd <= 0) pool.push(['blink', 1.5]);
          if (t.skPh >= 3) { pool.push(['nova', 3], ['gate', 2]); if (S.judgeT <= 0) pool.push(['judge', 5]); }
          pool.push(['slash', 3.5]); // 第63版: 光刃
          if (S.wardT <= 0 && pl.length) pool.push(['ward', S.farT > 3 ? 12 : 1.5]); // 第63版: 離れて戦っていると、天の結界を張りやすい
          let sum = pool.reduce((a, q) => a + q[1], 0), x = Math.random() * sum; k = pool[0][0];
          for (const q of pool) { x -= q[1]; if (x <= 0) { k = q[0]; break; } }
          if (k === S.last && k !== 'swords' && Math.random() < 0.6) k = 'swords'; // 同じ技ばかり続けない
        }
        S.last = k;
        const tq = (i) => (pl.length ? pl[i % pl.length] : foe), tgt = (i) => tq(i).center;
        if (k === 'orbs') { enemyAttack(t, foe, true); S.cd = 1.0; }
        else {
          if (k === 'swords') {
            const n = t.skPh === 1 ? 6 : t.skPh === 2 ? 10 : 14, c = [], a = [];
            for (let i = 0; i < n; i++) {
              const ang = t.yaw + Math.PI + (i - (n - 1) / 2) * (2.6 / n), back = new V3(Math.sin(ang), 0, Math.cos(ang));
              c.push(arr(new V3(t.pos.x + back.x * 3.4, t.pos.y + 3.6 + Math.abs(i - (n - 1) / 2) * 0.45 + (i % 2) * 1.0, t.pos.z + back.z * 3.4)));
              const q0 = tq(i), qc = i % 2 ? skyLead(S, q0, SKY_PREP.swords + i * 0.1 + flatDist(q0.center, t.pos) / 34) : q0.center; a.push(arr(new V3(qc.x + rand(-1.2, 1.2), qc.y - 0.2, qc.z + rand(-1.2, 1.2)))); // 第63版: 1 本おきに、走る先をねらう
            }
            Object.assign(P, { c, a, d: Math.round(dmg * 0.6), w: 0.1 }); S.cd = 1.6;
          } else if (k === 'gate') {
            const n = t.skPh === 1 ? 16 : t.skPh === 2 ? 24 : 32, c = [], a = [];
            for (let i = 0; i < n; i++) {
              const ang = t.yaw + Math.PI + (i / (n - 1) - 0.5) * 3.6, R = 7 + (i % 3) * 2.6, back = new V3(Math.sin(ang), 0, Math.cos(ang));
              c.push(arr(new V3(t.pos.x + back.x * R, t.pos.y + 4.5 + (i % 4) * 2.4, t.pos.z + back.z * R)));
              const q0 = tq(i), qc = i % 3 === 1 ? skyLead(S, q0, SKY_PREP.gate + i * 0.07 + flatDist(q0.center, t.pos) / 40) : q0.center; a.push(arr(new V3(qc.x + rand(-2.2, 2.2), qc.y - 0.3, qc.z + rand(-2.2, 2.2))));
            }
            const back = new V3(Math.sin(t.yaw + Math.PI), 0, Math.cos(t.yaw + Math.PI));
            Object.assign(P, { c, a, g: arr(new V3(t.pos.x + back.x * 5, t.pos.y + 8, t.pos.z + back.z * 5)), d: Math.round(dmg * 0.5), w: 0.07 }); S.cd = 3.4; // 第61版: 大きい魔法陣は準備が長いぶん強い（0.42 → 0.5）
          } else if (k === 'rain') {
            const s = []; pl.forEach((q) => { const lp = skyLead(S, q, SKY_PREP.rain); s.push([+lp.x.toFixed(2), +lp.z.toFixed(2)], [+(q.center.x).toFixed(2), +(q.center.z).toFixed(2)]); for (let i = 0; i < (t.skPh === 3 ? 4 : 3); i++) { const an = rand(0, Math.PI * 2), r = rand(2.5, 7); s.push([+(lp.x + Math.cos(an) * r).toFixed(2), +(lp.z + Math.sin(an) * r).toFixed(2)]); } }); // 第63版: 走る先と、いまの場所の両方に落とす
            Object.assign(P, { s: s.slice(0, 24), d: Math.round(dmg * 1.0) }); S.cd = 1.9;
          } else if (k === 'cage') {
            Object.assign(P, { s: pl.slice(0, 4).map((q) => arr(q.center)), d: Math.round(dmg * 0.65) }); S.cd = 2.6; // 第61版: 0.5 → 0.65
          } else if (k === 'rift') {
            const l = pl.slice(0, 4).map((q) => { const an = rand(0, Math.PI), h = 17, ox = rand(-1, 1), oz = rand(-1, 1); return [q.center.x + ox - Math.cos(an) * h, q.center.z + oz - Math.sin(an) * h, q.center.x + ox + Math.cos(an) * h, q.center.z + oz + Math.sin(an) * h].map((v) => +v.toFixed(2)); });
            Object.assign(P, { l, d: Math.round(dmg * 1.3) }); S.cd = 2.0;
          } else if (k === 'judge') {
            Object.assign(P, { s: pl.slice(0, 4).map((q) => [+(q.center.x).toFixed(2), +(q.center.z).toFixed(2)]), d: Math.round(dmg * 2.6) }); S.cd = 4.0; S.judgeT = 14; // 第61版: 2.2 → 2.6
          } else if (k === 'blink') {
            const an = rand(0, Math.PI * 2), R = rand(13, 17), lim2 = (W.FIELD_R || 120) - 10;
            let x1 = goal.x + Math.cos(an) * R, z1 = goal.z + Math.sin(an) * R; const r1 = Math.hypot(x1, z1); if (r1 > lim2) { x1 *= lim2 / r1; z1 *= lim2 / r1; }
            Object.assign(P, { x0: +t.pos.x.toFixed(2), z0: +t.pos.z.toFixed(2), y: +t.pos.y.toFixed(2), x1: +x1.toFixed(2), z1: +z1.toFixed(2) });
            t.pos.x = x1; t.pos.z = z1; S.cd = 1.0; S.blinkCd = t.skPh === 3 ? 3 : 5;
          } else if (k === 'ward') {
            Object.assign(P, { s: pl.slice(0, 4).map((q) => [+(q.center.x).toFixed(2), +(q.center.z).toFixed(2)]), r: 20, t: t.skPh === 3 ? 12 : 10, d: Math.round(dmg * 0.45) }); S.cd = 2.0; S.wardT = 24; S.farT = 0;
          } else if (k === 'slash') {
            const n = t.skPh, a = [], v = [];
            for (let i = 0; i < n; i++) { const q0 = tq(i), fire = SKY_PREP.slash + i * 0.6, lp = skyLead(S, q0, fire + flatDist(q0.center, t.pos) / 28); a.push(arr(new V3(lp.x, q0.center.y, lp.z))); v.push(i % 2); }
            Object.assign(P, { a, v, d: Math.round(dmg * 0.75) }); S.cd = SKY_PREP.slash + n * 0.6 + 0.6;
          } else if (k === 'repel') { Object.assign(P, { x: +t.pos.x.toFixed(2), z: +t.pos.z.toFixed(2), r: 9, d: Math.round(dmg * 1.0) }); S.cd = 1.3; }
          else if (k === 'nova') { Object.assign(P, { x: +t.pos.x.toFixed(2), z: +t.pos.z.toFixed(2), d: Math.round(dmg * 1.4), k: 2 }); S.cd = 3.2; } // 第61版: 1.1 → 1.4
          skyRun(t, k, P);
          coSend({ t: 'bsk', i: t.id, k, p: P });
        }
      }
    }
    t.pos.y += (baseY - t.pos.y) * Math.min(1, dt * 2);
    if (t.dispV.lengthSq() > 1e-3) t.dispV.multiplyScalar(Math.exp(-6 * dt));
    enemyLook(t, dt, speed);
    return false;
  }
  // 倒したとき: 空間ごと砕け、画面が割れる演出と、討伐の字幕。空は少しして昼に戻る
  function skyVictory(t) {
    D.fieldWon = true;
    clearSky();
    skyTimeline(t, 'victory', [ // 第56版: 群れがはじけ、灯籠が端から端まで次々に灯る。第58版: そのあと夜が明ける（朝焼け）
      [0, '着弾', () => { swarmMode('burst', 1.6); W.fieldLight({ x: t.pos.x, z: t.pos.z, r: 60, c: '#ffffff', k: 1, life: 1.4, mode: 'flash' }); }],
      [1.6, '余韻', () => { let best = 0, bd = 1e9; W.lanterns().forEach((q, i) => { const d = Math.hypot(q.x - t.pos.x, q.z - t.pos.z); if (d < bd) { bd = d; best = i; } }); lanternChain(best, 'win'); }],
      [3.2, '夜明け', () => { if (W.fieldDomain) W.fieldDomain(0); if (W.fieldDawn) W.fieldDawn(12); if (W.fieldMark) W.fieldMark(new V3(0, 0, 0), 14, 'heal', 1); if (MG.UI && MG.UI.toast) MG.UI.toast('夜が明けていく。南の帰還の門から村へ帰れます', 4200); }],
    ]);
    const c = t.center.clone();
    FX.flash(c, '#ffffff', 14, 70, 0.6); FX.emit(c, { count: 300, c1: '#ffd86a', c2: '#7ad8ff', speed: 18, up: 4, life: 1.5, size: 0.6, drag: 1.5 });
    spaceBreak(c, true, 0.15); shardBurst(c, 60, '#ffe6a0', 18, 0.8, 1.5);
    st.shatterReq = true; st.shake = Math.max(st.shake, 0.9);
    if (AU.boss) AU.boss('victory'); else AU.secret();
    after(1.4, () => { if (MG.UI && MG.UI.bossTitle) MG.UI.bossTitle('討伐', '天の魔導王を討ち取った'); });
  }
  // ======================================================================
  //  第43版: 守護者の部屋の結界と、入ったら背後で閉まる扉
  //  - 守護者が生きている間、部屋の入口に結界がある。外と中の間では、魔法も攻撃も届かない（人は通れる）。守護者は部屋から出ない
  //  - 立っている全員（ひとりなら自分）が部屋に入ると、背後で扉が閉まって鍵がかかる。守護者を倒すと開く
  // ======================================================================
  const BR = { rect: null, mats: null };
  let iceNet = false;
  W.onIceBreak = (pl) => {
    const c = new V3(pl.x, pl.H * 0.5, pl.z);
    FX.emit(c, { count: 70, c1: '#bfeaff', c2: '#ffffff', speed: 9, up: 4, jitter: 1.2, life: 1.1, size: 0.5, drag: 1.5, gravity: 12 });
    FX.ring(new V3(pl.x, 0.1, pl.z), '#a8dcff', 1, 7, 0.6);
    AU.impact('ice', 1.6, ap(c)); st.shake = Math.max(st.shake, 0.3 * Math.max(0.2, 1 - flatDist(c, player.pos) / 30));
    if (!iceNet) coSend({ t: 'ipl', i: pl.i });
  };
  function bossRect() {
    const S = D.data && D.data.boss && D.data.rooms && D.data.rooms[D.data.stairs]; if (!S || !S.bossRoom) return null;
    if (BR.rect && BR.rect.S === S) return BR.rect;
    const [ax, az] = RP.tileToWorld(S.x0, S.z0), [bx, bz] = RP.tileToWorld(S.x0 + S.w - 1, S.z0 + S.h - 1), h = RP.TILE / 2;
    BR.rect = { S, x0: ax - h, x1: bx + h, z0: az - h, z1: bz + h };
    return BR.rect;
  }
  function inBossRoom(p, pad) { const r = bossRect(); pad = pad || 0; return !!r && p.x > r.x0 + pad && p.x < r.x1 - pad && p.z > r.z0 + pad && p.z < r.z1 - pad; }
  const bossAlive = () => targets.some((t) => t.isEnemy && t.alive && t.E && t.E.boss);
  const wardOn = () => D.on && !!bossRect() && bossAlive();
  G.inBossRoom = (x, z) => inBossRoom({ x, z }); // 動作確認用
  function wardMesh(d) {
    if (d.ward) return d.ward;
    if (!BR.mats) {
      const c = document.createElement('canvas'); c.width = 128; c.height = 128; const x = c.getContext('2d');
      x.strokeStyle = 'rgba(190,230,255,0.9)'; x.lineWidth = 3;
      const hex = (cx, cy, r) => { x.beginPath(); for (let k = 0; k <= 6; k++) { const a = Math.PI / 3 * k + Math.PI / 6; x[k ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * r, cy + Math.sin(a) * r); } x.stroke(); };
      for (let j = -1; j < 5; j++) for (let i = -1; i < 5; i++) hex(i * 32 + (j % 2 ? 16 : 0), j * 28, 17);
      const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(5, 6.5);
      BR.mats = new THREE.MeshBasicMaterial({ map: tex, color: 0x8fd8ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    }
    // 扉の形（四角の上に半円のアーチ。幅 4m・てっぺん 5.4m）
    const sh = new THREE.Shape(); sh.moveTo(-2, 0); sh.lineTo(2, 0); sh.lineTo(2, 3.4); sh.absarc(0, 3.4, 2, 0, Math.PI, false); sh.lineTo(-2, 0);
    const g = new THREE.ShapeGeometry(sh, 24), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) + 2) / 4, uv.getY(i) / 5.4);
    const m = new THREE.Mesh(g, BR.mats); m.position.z = 0.8; m.renderOrder = 3; d.g.add(m); d.ward = m; // 扉の板の付け根（部屋の側）に張る
    return m;
  }
  function updateBossRoom(dt) {
    const doors = (W.dun && W.dun.doors) || [], on = wardOn(), boxes = [];
    doors.forEach((d, i) => {
      // 結界（扉が開いている間だけ見える。閉まっている間は扉が止める）
      const show = on && d.k > 0.02;
      if (show || d.ward) { const m = wardMesh(d); m.visible = show; if (show) { BR.mats.opacity = 0.2 + Math.sin(st.time * 3) * 0.06; BR.mats.map.offset.y = (st.time * 0.05) % 1; } }
      if (on) { const alongX = d.out[1] !== 0; boxes.push({ x: d.x, z: d.z, hx: alongX ? 2.1 : 0.3, hz: alongX ? 0.3 : 2.1, y0: 0, y1: 5.6, solid: true, alive: true, kind: 'solid', ward: true }); }
      if (!isSim()) return; // 閉める・開けるのは、ひとりのときの自分か、パーティーの部屋主
      if (on && d.open && !d.sealed) {
        const ppl = standing();
        if (ppl.length && ppl.every((q) => inBossRoom(q.center, 2.0))) {
          d.sealed = true; W.toggleDoor(i);
          coSend({ t: 'door', i, o: 0, s: 1 });
          const p = new V3(d.x, 1.5, d.z); AU.step('heavy', ap(p), 1.8); AU.impact('earth', 1.6, ap(p)); st.shake = Math.max(st.shake, 0.25);
          popup(ahead(2.4, 0.4), '扉が閉ざされた', 'pvp');
        }
      } else if (d.sealed && !bossAlive()) {
        d.sealed = false; if (!d.open) W.toggleDoor(i);
        coSend({ t: 'door', i, o: 1, s: 0 });
        popup(ahead(2.4, 0.4), '扉が開いた', 'pvp');
      }
    });
    W.setWards(boxes);
  }
  // 結界をはさんで、外と中の間では攻撃が届かない
  const wardBlocks = (a, b) => wardOn() && inBossRoom(a) !== inBossRoom(b);

  function updateDungeon(dt) {
    if (!D.on) return;
    updateBossRoom(dt);
    if (W.dun && W.dun.hidden) W.setHiddenLocked(hiddenLocked()); // 第48版: 中の扉の紋様（赤＝出られない）
    if (D.invul > 0) D.invul -= dt;
    updateChests(dt);
    updateEbolts(dt);
    updateSky(dt);
    updateSwarm(dt); // 第56版
    if (D.field && !D.fieldGo && D.alive && W.dun && W.dun.start && Math.hypot(player.pos.x - W.dun.start.x, player.pos.z - W.dun.start.z) > FIELD_GO) fieldBegin(true); // 第57版
    updateRevive(dt);
    // 第43版: 隠し部屋に入ったら、地図に出す（それまでは、部屋も通路も地図に出ない）
    if (D.data && D.data.hidden && !D.hiddenSeen) {
      const h = D.data.hidden, [tx, tz] = RP.worldToTile(player.pos.x, player.pos.z);
      if (tx >= h.x0 && tx < h.x0 + h.w && tz >= h.z0 && tz < h.z0 + h.h) { D.hiddenSeen = true; popup(ahead(2.4, 0.4), '隠し部屋を見つけた！', 'score'); AU.reveal(4); }
    }
    // 地図: まわり 10m を見たことにする
    if (D.data && D.explored) {
      const [tx, tz] = RP.worldToTile(player.pos.x, player.pos.z), N = D.data.N;
      for (let z = tz - 5; z <= tz + 5; z++) for (let x = tx - 5; x <= tx + 5; x++) if (x >= 0 && z >= 0 && x < N && z < N && (x - tx) * (x - tx) + (z - tz) * (z - tz) <= 26) D.explored[z * N + x] = 1;
    }
    if (!D.alive) { D.deadT -= dt; if (D.deadT <= 0) leaveDungeon('death'); }
  }

  G.resetTargets = function () {
    targets.slice().forEach((t) => { removeTargetObj(t); });
    targets.length = 0;
    timers.length = 0;
    for (let i = 0; i < TARGET_N; i++) spawnTarget(null, null, i);
  };

  // ======================================================================
  //  対戦
  // ======================================================================
  const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every((x) => Number.isFinite(+x)) ? new V3(+a[0], +a[1], +a[2]) : null);
  const arr = (v) => [Math.round(v.x * 100) / 100, Math.round(v.y * 100) / 100, Math.round(v.z * 100) / 100];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, +v || 0));
  function packCast(spec0, m, aim) {
    return {
      seq: spec0.seq.slice(), m: { dmg: m.dmg, cost: m.cost, cd: m.cd, pen: m.pen, speed: m.speed, mode: m.mode },
      tip: arr(getTip()), o: arr(aim.origin), d: arr(aim.dir), p: arr(aim.point),
      tg: aim.target && aim.target.isPlayer ? aim.target.pid : null, te: aim.target && aim.target.isEnemy ? aim.target.id : null, dist: Math.round(aim.dist * 100) / 100, ground: !!aim.ground, range: aim.range,
      pos: arr(player.pos), n: castN,
    };
  }
  function hurtFx(d) {
    const el = document.getElementById('hurt');
    if (el) { el.style.transition = 'none'; el.style.opacity = String(Math.min(0.85, 0.25 + d / 90)); requestAnimationFrame(() => { el.style.transition = 'opacity 0.6s ease-out'; el.style.opacity = '0'; }); }
    st.shake = Math.max(st.shake, Math.min(0.6, 0.1 + d / 120));
  }
  function die(from, spell) {
    if (!M.alive) return;
    M.hp = 0; M.alive = false; M.deadT = RESPAWN_SEC; M.burnT = 0; M.slowT = 0; M.vulnT = 0;
    resetSup();
    if (selfT) selfT.alive = false;
    input.mouseDown = false;
    AU.down();
    whiteFlash('#5a0010', 0.55);
    if (G.onLocalDeath) G.onLocalDeath(from, spell || '');
  }
  // いちばん相手から遠い復活地点
  function pickSpawn() {
    let best = SPAWNS[0], bd = -1;
    SPAWNS.forEach((s) => {
      let dmin = 999;
      avatars.forEach((t) => { if (t.alive) dmin = Math.min(dmin, Math.hypot(t.netPos.x - s[0], t.netPos.z - s[1])); });
      if (dmin + Math.random() * 3 > bd) { bd = dmin; best = s; }
    });
    return best;
  }
  function placeAt(s) {
    player.pos.set(s[0], W.heightAt(s[0], s[1]), s[1]); player.vy = 0; player.kv.set(0, 0, 0);
    player.yaw = s[2]; player.pitch = -0.05;
  }
  function respawn() {
    placeAt(pickSpawn());
    M.hp = M.maxHp; M.alive = true; M.prot = PROTECT_SEC; M.burnT = 0; M.slowT = 0; M.vulnT = 0;
    st.mp = st.mpMax;
    if (selfT) selfT.alive = true;
    AU.respawn();
    FX.emit(new V3(player.pos.x, 0.5, player.pos.z), { count: 40, c1: '#7fd8ff', c2: '#ffffff', speed: 3, up: 4, life: 0.8, size: 0.35, drag: 2 });
    if (G.onRespawn) G.onRespawn();
  }
  function updateMatch(dt) {
    if (M.prot > 0) M.prot -= dt;
    if (M.slowT > 0) { M.slowT -= dt; if (M.slowT <= 0) M.slowHard = false; }
    if (M.vulnT > 0) M.vulnT -= dt;
    if (M.burnT > 0 && M.alive) {
      M.burnT -= dt; M.burnAcc += M.burnDps * dt;
      if (M.burnAcc >= 4) { const d = Math.floor(M.burnAcc); M.burnAcc -= d; const dd = absorb(d); M.hp -= dd; AU.crackle(null); if (dd > 0) hurtFx(dd * 0.5); if (M.hp <= 0) die(M.burnFrom, M.burnSpell); }
    }
    if (!M.alive) { M.deadT -= dt; if (M.deadT <= 0) respawn(); }
  }

  // 対戦を始める: 練習用の的を片付け、自分の的を置き、決められた地点に立つ
  G.matchStart = function (o) {
    suspendRun();
    M.on = true; M.myId = o.myId; M.maxHp = DER.maxHp; M.hp = DER.maxHp; M.alive = true; M.prot = PROTECT_SEC;
    M.slowT = 0; M.slowHard = false; M.vulnT = 0; M.burnT = 0; M.burnAcc = 0;
    st.challenge = null;
    projs.slice().forEach(() => removeProj(projs.length - 1));
    clearFields(); timers.length = 0;
    G.noRespawn = true;
    targets.slice().forEach((t) => removeTargetObj(t));
    targets.length = 0; avatars.clear();
    resetSup(); circleKey = ''; clearBarriers();
    W.setStage('arena');
    W.resetTerrain();
    selfT = makePlayerTarget({ self: true, id: o.myId });
    targets.push(selfT);
    placeAt(SPAWNS[Math.max(0, o.spawn || 0) % SPAWNS.length]);
    st.mp = st.mpMax; st.cds = [0, 0, 0, 0, 0]; st.gcd = 0; st.vcd = {};
    for (const k in st.charges) { st.charges[k].n = st.charges[k].max || MG.SLOT_CHARGES; st.charges[k].t = 0; }
  };
  G.matchEnd = function () {
    if (!M.on) return;
    M.on = false; M.alive = true;
    targets.slice().forEach((t) => removeTargetObj(t));
    targets.length = 0; avatars.clear(); selfT = null;
    projs.slice().forEach(() => removeProj(projs.length - 1));
    clearFields(); timers.length = 0;
    player.kv.set(0, 0, 0);
    applyWandLook(MG.WAND_MAP[st.wand]);
    resetSup(); clearBarriers();
    W.setStage('town');
    W.resetTerrain();
    G.noRespawn = false;
    placeAt(W.TOWN_SPAWN);
    if (MG.UI && MG.UI.onStage) MG.UI.onStage('town');
    resumeRun();
  };
  G.addAvatar = function (pid, name, color) {
    if (avatars.has(pid)) return avatars.get(pid);
    const t = makePlayerTarget({ id: pid, name, color, x: 0, z: -60 });
    t.alive = false; // 最初の位置が届くまで隠しておく
    avatars.set(pid, t); if (!CO.on) targets.push(t); // パーティーの仲間は的にしない
    return t;
  };
  G.removeAvatar = function (pid) {
    const t = avatars.get(pid); if (!t) return;
    avatars.delete(pid);
    const i = targets.indexOf(t); if (i >= 0) targets.splice(i, 1);
    removeTargetObj(t);
    // その人の召喚獣も消す
    targets.slice().forEach((o) => { if (o.isSummon && o.puppet && o.ownerKey === pid) { const j = targets.indexOf(o); removeTargetObj(o); if (j >= 0) targets.splice(j, 1); } });
  };
  // 相手から届いた状態（位置・向き・HP など）
  G.updateAvatar = function (pid, s) {
    const t = avatars.get(pid); if (!t || !s) return;
    const p = vec(s.p); if (!p) return;
    const wasAlive = t.alive;
    t.netPos.set(clamp(p.x, -80, 80), clamp(p.y, -20, 60), clamp(p.z, -80, 80)); // 高さは飛翔（地面から 32m）より余裕をもたせる
    t.netYaw = clamp(s.y, -1e6, 1e6); t.netPitch = clamp(s.pi, -1.6, 1.6);
    t.alive = !!s.a;
    if (t.alive && !wasAlive) t.pos.copy(t.netPos); // 復活したら一瞬で移す
    const mh = clamp(s.mh || PLAYER_HP, 50, 3000); // 相手の最大HP（レベルで変わる）
    const hp = clamp(s.hp, 0, mh);
    if (hp !== t.hp || mh !== t.maxHp) { t.hp = hp; t.maxHp = mh; drawBar(t); }
    t.bar.visible = t.alive;
    t.netBurn = !!s.b; t.netFrozen = !!s.fr; t.netProt = !!s.pr;
    if (typeof s.w === 'string' && MG.WAND_MAP[s.w]) setAvatarWand(t, s.w);
    const we = s.wd && MG.ELEMENTS[s.wd] ? s.wd : null;
    if (we && we !== t.netWard && t.ward) { t.ward.material.uniforms.uColor.value.set(MG.ELEMENTS[we].c1); if (t.front) t.front.material.uniforms.uColor.value.set(MG.ELEMENTS[we].c1); }
    t.netWard = we; t.netWardLow = !!s.wl; t.netWardFront = !!s.ws;
    syncPuppets(pid, s.sm);
    t.netFly = s.fl && MG.ELEMENTS[s.fl] ? s.fl : null;
    t.netAura = s.au && MG.ELEMENTS[s.au] ? s.au : null;
  };
  function wardRipple(t, dir) {
    if (!t.ward || dir.lengthSq() < 1e-6) return;
    t.wardHit = 1; t.ward.material.uniforms.uHitDir.value.copy(dir).normalize();
    if (t.front) t.front.material.uniforms.uHitDir.value.copy(dir).normalize();
  }
  // 相手の画面で起きた見た目だけの出来事（障壁に当たった・こわれた）
  G.remoteFx = function (pid, f) {
    if (!netOn() || !f) return false;
    const t = avatars.get(pid);
    // 相手の召喚獣の攻撃・倒れた、相手の魔法の壁がこわれた（相手の画面で決まったこと）
    if (f.k === 'sumAtk' || f.k === 'sumDie') {
      const s = targets.find((o) => o.isSummon && o.puppet && o.ownerKey === pid && o.sid === Math.round(+f.id));
      if (!s || !s.alive) return false;
      if (f.k === 'sumDie') { summonDie(s, false); return true; }
      const tp = vec(f.tp); if (!tp) return false;
      summonAttack(s, { center: tp, alive: true, r: 0.5 }, true);
      return true;
    }
    if (f.k === 'barBreak') {
      const b = barrierList.find((x) => x.id === pid + ':' + String(f.id).slice(0, 40));
      if (!b) return false;
      breakBarrier(b, true);
      return true;
    }
    if (f.k === 'wardHit') {
      if (!t) return false;
      const src = f.from === M.myId ? player.pos : avatars.get(f.from) ? avatars.get(f.from).pos : null;
      wardRipple(t, src ? new V3(src.x, src.y + 1.1, src.z).sub(t.center) : camera.position.clone().sub(t.center));
      return true;
    }
    if (f.k !== 'wardBreak') return false;
    const p = vec(f.p); if (!p) return false;
    const e = MG.ELEMENTS[f.e] ? f.e : 'magnet';
    const spec = { element: e, colors: [MG.ELEMENTS[e].c1, MG.ELEMENTS[e].c2], remote: pid, casterT: t || null };
    shatterFx(t ? t.center.clone().add(new V3(0, 0.2, 0)) : p, MG.ELEMENTS[e].c1, 1.3);
    if (t) { t.wardA = 0; t.netWard = null; }
    explode(p, clamp(f.r, 1, 12), 0, spec, null);
    return true;
  };
  G.localState = function () {
    return { p: arr(player.pos), y: Math.round(player.yaw * 1000) / 1000, pi: Math.round(player.pitch * 1000) / 1000, hp: Math.max(0, Math.round(M.hp)), a: M.alive ? 1 : 0, b: M.burnT > 0 ? 1 : 0, fr: M.slowT > 0 ? 1 : 0, pr: M.prot > 0 ? 1 : 0, wd: SUP.shield > 0 && SUP.shieldSpec ? SUP.shieldSpec.element : 0, wl: wardLow() ? 1 : 0, w: st.wand,
      fl: SUP.flyT > 0 && SUP.flySpec ? SUP.flySpec.element : 0, au: SUP.auraT > 0 && SUP.auraSpec ? SUP.auraSpec.element : 0,
      ws: SUP.shieldShape === 'front' ? 1 : 0, sm: summonStateList(), mh: Math.round(M.maxHp) };
  };
  // 相手が魔法を放った: 自分の画面で、相手の位置と向きから同じ魔法を再現する（見た目だけ）
  G.remoteCast = function (pid, c) {
    const casterT = avatars.get(pid);
    if (!netOn() || !casterT || !c || !Array.isArray(c.seq) || c.seq.length > 4) return false;
    const spec0 = MG.buildSpell(c.seq.map(String));
    if (!spec0) return false;
    const m = c.m || {};
    const spec = applyMods(spec0, { dmg: clamp(m.dmg, 0, 3), cost: clamp(m.cost, 0, 3), cd: clamp(m.cd, 0.1, 3), pen: Math.round(clamp(m.pen, 0, 3)), speed: clamp(m.speed, 0.5, 2), mode: String(m.mode || 'slot') });
    spec.remote = pid; spec.casterT = casterT;
    const tip = vec(c.tip), o = vec(c.o), d = vec(c.d), pt = vec(c.p), pos = vec(c.pos);
    if (!tip || !o || !d || !pt || !pos) return false;
    d.normalize();
    const target = co() ? (c.te ? targets.find((q) => q.isEnemy && q.id === c.te) || null : null) : c.tg === M.myId ? selfT : c.tg ? avatars.get(c.tg) || null : null;
    const aim = { origin: o, dir: d, point: pt, target: target && target.alive ? target : null, dist: clamp(c.dist, 0, 200), ground: !!c.ground, range: clamp(c.range, 1, 200) };
    const ctx = { pos, tip, aim, casterT };
    const run = () => { CTX = ctx; const keepN = castN; castN = Math.round(clamp(c.n, 0, 1e9)); try { castSpell(spec, aim, null); } finally { CTX = null; castN = keepN; } };
    casterT.castGlow = 1;
    run();
    for (let k = 1; k <= spec.echo; k++) after(0.38 * k, () => { if (netOn() && avatars.has(pid)) run(); });
    return true;
  };
  // 相手の魔法が自分に当たった（相手の画面で決まったダメージ）
  G.applyHit = function (from, h) {
    if (!M.on || !M.alive || M.prot > 0 || !h) return false;
    let d = clamp(h.d, 0, 20000);
    if (M.vulnT > 0) d *= 1.35;
    d = Math.round(d);
    if (d <= 0) return false;
    const hadShield = SUP.shield > 0;
    lastHitFrom = from;
    d = Math.round(absorb(d));
    lastHitFrom = null;
    if (d <= 0) {
      // 障壁がすべて吸い取った（状態異常や吹き飛ばしも防ぐ）
      AU.hit(h.e || 'force', null); H.feel(h.e || 'force', 0.2, 0.15, 0.2);
      if (hadShield) popup(ahead(2.4, 0.2), '吸収', 'ward');
      return true;
    }
    M.hp -= d; M.lastFrom = from; M.hurtT = st.time;
    if (Array.isArray(h.burn)) { M.burnT = Math.max(M.burnT, clamp(h.burn[0], 0, 10)); M.burnDps = Math.max(M.burnT > 0 ? M.burnDps : 0, clamp(h.burn[1], 0, 80)); M.burnFrom = from; M.burnSpell = String(h.n || '').slice(0, 20); }
    if (Array.isArray(h.frz)) { M.slowT = Math.max(M.slowT, clamp(h.frz[0], 0, 7)); M.slowHard = M.slowHard || !!h.frz[1]; }
    if (h.vul) M.vulnT = Math.max(M.vulnT, clamp(h.vul, 0, 12));
    if (Array.isArray(h.kb)) { player.kv.x += clamp(h.kb[0], -30, 30); player.kv.z += clamp(h.kb[2], -30, 30); const up = clamp(h.kb[1], 0, 10); if (up > 0.5) { player.vy = Math.max(player.vy, up); player.onGround = false; } }
    hurtFx(d);
    AU.hurt(d >= 40);
    H.feel(h.e || 'force', Math.min(1.2, 0.25 + d / 70), 0.25, Math.min(1, 0.3 + d / 80));
    if (M.hp <= 0) die(from, String(h.n || '').slice(0, 20));
    return true;
  };
  G.avatarList = () => [...avatars.values()];
  // 相手の魔法が、自分の召喚獣に当たった（相手の画面で決まったダメージ）
  G.applySummonHit = function (from, h) {
    if (!netOn() || !h) return false;
    const t = targets.find((o) => o.isSummon && !o.puppet && o.alive && o.sid === Math.round(+h.id));
    if (!t) return false;
    let d = clamp(h.d, 0, 5000); if (t.vulnT > 0) d *= 1.35;
    if (Array.isArray(h.burn)) { t.burnT = Math.max(t.burnT, clamp(h.burn[0], 0, 10)); t.burnDps = Math.max(t.burnDps, clamp(h.burn[1], 0, 80)); }
    if (Array.isArray(h.frz)) { t.freezeT = Math.max(t.freezeT, clamp(h.frz[0], 0, 7)); if (h.frz[1]) t.frozenHard = true; }
    if (h.vul) t.vulnT = Math.max(t.vulnT, clamp(h.vul, 0, 12));
    if (Array.isArray(h.kb)) { t.dispV.x += clamp(h.kb[0], -30, 30) * t.mass; t.dispV.z += clamp(h.kb[2], -30, 30) * t.mass; }
    damage(t, d, null, false);
    return true;
  };
  // 自分の召喚獣・魔法の壁の様子（画面下の表示用）
  G.mySummons = () => targets.filter((t) => t.isSummon && !t.puppet && t.alive).map((t) => ({ kind: t.kind, label: MG.SUMMONS[t.kind].label, hp: Math.max(0, Math.round(t.hp)), maxHp: t.maxHp, left: Math.max(0, t.life) }));
  G.myBarriers = () => barrierList.filter((b) => b.owner === 'me' && !b.dead).map((b) => ({ shape: b.shape, hp: Math.max(0, Math.round(b.hp)), maxHp: b.maxHp, left: Math.max(0, b.dur - b.t) }));

  // ======================================================================
  //  パーティー（第39版）。部屋とやりとりは js/party.js、ここはゲームの中のこと
  // ======================================================================
  const REVIVE_SEC = 4, REVIVE_R = 2.4, REVIVE_HP = 0.4, GATHER_R = 2.8;
  const PID = /^p[0-3]$/;
  function onMyFloor(a) { return co() && a.netStage === W.stage && a.netFloor === D.floor && CO.ids.includes(a.pid); }
  function mateShown(a) { return D.on ? onMyFloor(a) : W.stage === 'town' && a.netStage === 'town'; } // 練習場は各自
  function updateMates(dt) {
    avatars.forEach((a) => {
      const show = mateShown(a);
      if (show && !a.alive) a.pos.copy(a.netPos);
      a.alive = show;
      a.face.rotation.order = 'YXZ';
      updatePlayerTarget(a, dt);
      a.bar.visible = show && D.on;
      const down = show && D.on && a.netDown;
      a.face.rotation.x = down ? 1.4 : 0;
      // 倒れた体は、足元ではなく体のまん中が倒れた場所に来るように寝かせる
      a.face.position.x = down ? -Math.sin(a.yaw) : 0; a.face.position.z = down ? -Math.cos(a.yaw) : 0;
      if (show && flatDist(a.pos, player.pos) < (down ? 0.9 : 0.8)) a.group.visible = false; // 重なった仲間の体で視界をふさがない
      if (down) {
        a.face.position.y = 0.3;
        a.ringT = (a.ringT || 0) - dt;
        if (a.ringT <= 0) { a.ringT = 1; FX.ring(new V3(a.pos.x, a.pos.y + 0.12, a.pos.z), '#ff6b6b', 0.4, 2, 0.9); }
      }
    });
  }
  function updateRevive(dt) {
    if (!co()) { CO.rev = null; CO.revTo = null; return; }
    let best = null, bd = REVIVE_R;
    if (D.alive) avatars.forEach((a) => { if (!onMyFloor(a) || !a.netDown) return; const d = flatDist(a.pos, player.pos); if (d < bd) { bd = d; best = a; } });
    CO.revTo = best;
    const held = !!input.keys.KeyF && !st.paused;
    if (!held) CO.revBlock = false;
    if (!best || !held || CO.revBlock) { CO.rev = null; return; }
    if (!CO.rev || CO.rev.pid !== best.pid) { CO.rev = { pid: best.pid, t: 0 }; input.mouseDown = false; }
    CO.rev.t += dt;
    if (Math.random() < 0.6) FX.emit(new V3(best.pos.x, best.pos.y + 0.3, best.pos.z), { count: 1, c1: '#9dffb0', c2: '#ffffff', speed: 0.6, up: 2, jitter: 0.6, life: 0.7, size: 0.3, drag: 1 });
    if (CO.rev.t >= REVIVE_SEC) { coSend({ t: 'rev' }, { to: best.pid }); CO.rev = null; CO.revBlock = true; AU.reveal(3); }
  }
  function revived() {
    if (!co() || D.alive || D.lost) return false;
    D.alive = true; D.hp = Math.max(1, Math.round(D.maxHp * REVIVE_HP)); D.invul = 2; D.deadT = 0;
    AU.respawn();
    FX.emit(new V3(player.pos.x, player.pos.y + 0.5, player.pos.z), { count: 50, c1: '#9dffb0', c2: '#ffffff', speed: 2, up: 4, life: 0.9, size: 0.3, drag: 2 });
    if (MG.UI && MG.UI.onRevived) MG.UI.onRevived();
    if (CO.hook.life) CO.hook.life(true);
    return true;
  }

  G.partyJoin = function (me) {
    if (CO.on || M.on) return false;
    avatars.forEach((a, id) => G.removeAvatar(id));
    CO.on = true; CO.me = me; CO.ids = []; CO.sim = null; W.allied = true;
    return true;
  };
  G.partyLeave = function () {
    if (!CO.on) return;
    if (co() && !D.alive) { D.lost = true; D.deadT = Math.min(D.deadT, 0.5); } // 倒れたままひとりになることはない
    D.coop = false;
    [...avatars.keys()].forEach((id) => G.removeAvatar(id));
    CO.on = false; CO.rev = null; CO.revTo = null; CO.ids = []; W.allied = false;
  };
  G.partyStart = function (o) {
    if (!CO.on || D.on || M.on) return false;
    CO.ids = o.ids.slice(); CO.n = o.ids.length; CO.sim = o.sim; CO.seq = 0;
    return startRun({ seed: o.seed }, o.dest === 'field' ? { field: true, lv: o.lv } : null);
  };
  G.partyFloor = function (o) {
    if (!co() || !D.alive || D.lost) return false;
    CO.ids = o.ids.slice(); CO.n = o.ids.length; CO.sim = o.sim;
    return nextFloor(o.floor, o.seed);
  };
  // 残っている人と、敵の受け持ちが変わった
  G.partyPresent = function (ids, sim) {
    CO.ids = ids.slice();
    if (CO.sim === sim) return;
    CO.sim = sim; CO.lastSeq = 0;
    if (!co() || sim !== CO.me) return;
    // 引き継ぐ: 写しの場所と HP から動かし始める
    targets.forEach((t) => {
      if (!t.isEnemy || !t.alive) return;
      t.vy = 0; t.atkT = 1; t.windup = 0; t.netVul = false; t.netFrz = false; t.netBrn = false; t.prevHp = t.hp; t.lastSeen = null;
      const o = t.out; t.out = null;
      if (o && o.d > 0) damage(t, o.d, null, false, CO.me);
    });
  };
  G.partyWipe = function () {
    if (!co() || D.lost) return false;
    D.alive = false; D.hp = 0; D.lost = true; D.deadT = 2.6; CO.rev = null; CO.revTo = null;
    if (MG.UI && MG.UI.onPartyWipe) MG.UI.onPartyWipe();
    return true;
  };
  G.partyChest = function (floor, i, by) {
    if (!co() || floor !== D.floor) return;
    const c = D.chests.find((q) => q.i === i);
    if (!c || c.open) return;
    if (by === CO.me) openChest(c); else c.open = true;
  };
  G.partyState = function () {
    const base = G.localState(), inRun = co();
    const atHole = inRun && D.alive && W.dun && W.dun.stairsOpen && flatDist(W.dun.stairs, player.pos) < GATHER_R;
    return Object.assign(base, { a: 1, b: 0, fr: 0, pr: 0, hp: Math.max(0, Math.round(D.on ? D.hp : D.maxHp)), mh: Math.round(D.maxHp),
      s: W.stage, n: inRun ? D.floor : 0, dn: inRun && !D.alive ? 1 : 0, iv: inRun && D.invul > 0 ? 1 : 0, g: atHole ? 1 : 0, sm: inRun ? base.sm : [] });
  };
  G.partyUpdate = function (pid, s) {
    const a = avatars.get(pid);
    if (!CO.on || !a || !s || typeof s !== 'object') return;
    a.netStage = String(s.s || ''); a.netFloor = Math.round(+s.n) || 0; a.netDown = !!s.dn; a.netInv = !!s.iv;
    const show = mateShown(a);
    G.updateAvatar(pid, Object.assign({}, s, { a: show ? 1 : 0, sm: show && D.on ? s.sm : [] }));
  };
  // 受け持ち: 敵の様子を送る（1秒に10回）／ほか: 与えた作用を受け持ちへ送る
  G.partySync = function () {
    if (!co()) return;
    const r2 = (v) => Math.round(v * 100) / 100;
    if (isSim()) {
      const e = [];
      targets.forEach((t) => {
        if (!t.isEnemy || !t.alive || !/^e\d+$/.test(t.id)) return;
        const fl = (t.awake ? 1 : 0) | (t.windup > 0 ? 2 : 0) | (t.freezeT > 0 ? 4 : 0) | (t.burnT > 0 ? 8 : 0) | (t.vulnT > 0 ? 16 : 0);
        const by = [0, 1, 2, 3].map((i) => Math.round(t.dealt['p' + i] || 0));
        e.push([+t.id.slice(1), r2(t.pos.x), r2(t.pos.y), r2(t.pos.z), r2(t.yaw), Math.round(t.hp), fl].concat(by));
      });
      coSend({ t: 'snap', q: ++CO.seq, e }, { fast: true });
    } else {
      targets.forEach((t) => {
        const o = t.isEnemy && t.alive ? t.out : null;
        if (!o) return;
        t.out = null;
        coSend({ t: 'eh', i: t.id, d: o.d, k: o.k, kb: arr(o.kb), f: o.f, fh: o.fh, b: o.b, bd: o.bd, v: o.v }, { to: CO.sim });
      });
    }
  };
  // 仲間から届いた、ゲームの中の出来事（送り主は通信側で確かめてある。数は必ず範囲に収める）
  G.partyMsg = function (from, m) {
    if (!co() || m.n !== D.floor || !PID.test(from) || !CO.ids.includes(from)) return false;
    const en = () => targets.find((t) => t.isEnemy && t.alive && t.id === m.i);
    const bySim = from === CO.sim && !isSim();
    switch (m.t) {
      case 'cast': return G.remoteCast(from, m.c);
      case 'fx': return G.remoteFx(from, m.f);
      case 'circle': return G.avatarCircle(from, m.g, String(m.k || ''));
      case 'rev': return revived();
      case 'ipl': { iceNet = true; const r = W.breakIcePillar(Math.round(+m.i)); iceNet = false; return !!r; } // 第43版: 仲間が壊した氷の柱
      case 'door': {
        const i = Math.round(+m.i), d = W.dun && W.dun.doors && W.dun.doors[i];
        if (d && m.s != null) { const was = !!d.sealed; d.sealed = !!m.s; if (d.sealed !== was) popup(ahead(2.4, 0.4), d.sealed ? '扉が閉ざされた' : '扉が開いた', 'pvp'); } // 第43版
        if (!d || !!d.open === !!m.o) return false;
        W.toggleDoor(i);
        const p = new V3(d.x, 1.5, d.z); AU.step('heavy', ap(p), 1.8); AU.impact('earth', 1.2, ap(p));
        return true;
      }
      case 'shit': return from === CO.sim ? G.applySummonHit(from, m.h) : false;
      case 'hurt': {
        if (from !== CO.sim) return false;
        const E = Object.prototype.hasOwnProperty.call(RP.ENEMIES, m.e) ? RP.ENEMIES[m.e] : null;
        hurtPlayer(clamp(m.d, 0, 3000), vec(m.p), E ? E.label : '敵');
        return true;
      }
      case 'bolt': {
        const t = bySim && en(), p = vec(m.p), v = vec(m.v);
        if (!t || !p || !v || v.lengthSq() < 1e-4 || D.ebolts.length > 80) return false;
        fireBolts(t, p, v.normalize(), clamp(m.d, 0, 3000));
        return true;
      }
      case 'atk': {
        const t = bySim && en(), p = vec(m.p);
        if (!t || !p) return false;
        if (m.s) slamFx(t, p);
        else { const c = ENEMY_COL[t.kind]; FX.emit(p, { count: 12, c1: c[0], c2: c[1], speed: 4, life: 0.25, size: 0.3, drag: 4 }); }
        return true;
      }
      case 'edie': {
        const t = bySim && en();
        if (!t || !m.s || typeof m.s !== 'object') return false;
        enemyDie(t, m.s);
        return true;
      }
      case 'eh': {
        if (!isSim()) return false;
        const t = en(); if (!t) return false;
        const a = avatars.get(from);
        const f = clamp(m.f, 0, 10), b = clamp(m.b, 0, 10), v = clamp(m.v, 0, 14), kb = vec(m.kb);
        if (f > 0) { t.freezeT = Math.max(t.freezeT, f); if (m.fh) t.frozenHard = true; }
        if (b > 0) { t.burnT = Math.max(t.burnT, b); t.burnDps = Math.max(t.burnDps, clamp(m.bd, 0, 200)); t.burnBy = from; t.burnRec = null; }
        if (v > 0) t.vulnT = Math.max(t.vulnT, v);
        if (kb) { kb.clampLength(0, 30); t.dispV.add(kb); }
        t.hitBy = from;
        if (!t.awake && a) { t.awake = true; t.lastSeen = new V3(a.pos.x, a.pos.y + 1, a.pos.z); t.lostT = 0; }
        const d = clamp(m.d, 0, 100000);
        if (d > 0) damage(t, d, null, false, from);
        if (m.k && t.alive) damage(t, t.hp, null, false, from);
        return true;
      }
      case 'fgo': return D.field ? fieldBegin(false) : false; // 第57版: 仲間が先に進んだので、魔導王が降りてくる
      case 'lan': { // 第56版: 仲間の魔法で灯籠が灯った（火の広がり方は、こちらでも同じ決まりで決める）
        const i = Math.floor(+m.i);
        if (W.stage !== 'field' || !(i >= 0 && i < 200)) return false;
        return lanternChain(i, 'net') > 0;
      }
      case 'bsk': { // 第52版: 魔導王の技（受け持ちが決めた位置で、こちらでも同じ技を出す）
        const t = bySim && en();
        if (!t || !t.E.field || SKY.fx.length > 900) return false;
        return skyRun(t, String(m.k || ''), m.p);
      }
      case 'bcut': { // 第63版: 仲間が詠唱の核を砕いた（こちらでも技を止めて、よろめかせる）
        const t = en();
        if (!t || t.kind !== 'skylord' || !t.core) return false;
        return skyBreak(t, false);
      }
      case 'snap': {
        if (!bySim || !Array.isArray(m.e) || !(+m.q > CO.lastSeq)) return false;
        CO.lastSeq = +m.q;
        const byId = new Map(); targets.forEach((t) => { if (t.isEnemy && t.alive) byId.set(t.id, t); });
        m.e.slice(0, 100).forEach((e) => {
          if (!Array.isArray(e) || e.length < 11) return;
          const t = byId.get('e' + e[0]), p = vec([e[1], e[2], e[3]]);
          if (!t || !p) return;
          t.netPos.set(clamp(p.x, -100, 100), clamp(p.y, -5, 20), clamp(p.z, -100, 100));
          t.netYaw = clamp(e[4], -1e5, 1e5);
          const hp = clamp(e[5], 0, t.maxHp);
          if (hp !== t.hp) { if (hp < t.hp) { t.flash = 0.16; if (t.group) hitPop(t, t.hp - hp >= 80); } t.hp = hp; drawBar(t); }
          const fl = Math.round(clamp(e[6], 0, 31));
          if ((fl & 1) && !t.awake) popup(t.center.clone().add(new V3(0, 1.2, 0)), t.E.mimic ? 'ミミックだ！' : '!', 'pvp');
          t.awake = !!(fl & 1);
          if ((fl & 2) && !t.netWind) t.windup = t.E.boss ? 0.7 : 0.4;
          t.netWind = !!(fl & 2); t.netFrz = !!(fl & 4); t.netBrn = !!(fl & 8); t.netVul = !!(fl & 16);
          for (let i = 0; i < 4; i++) t.dealt['p' + i] = clamp(e[7 + i], 0, 1e7); // 受け持ちを継いでも分け前が狂わないように
        });
        return true;
      }
    }
    return false;
  };
  G.mateDots = () => [...avatars.values()].filter((a) => co() && onMyFloor(a)).map((a) => ({ x: a.pos.x, z: a.pos.z, color: a.color, down: !!a.netDown }));
  G.atStairs = () => co() && !!W.dun && W.dun.stairsOpen && flatDist(W.dun.stairs, player.pos) < GATHER_R;
  G.reviveInfo = () => (CO.revTo ? { name: CO.revTo.name, k: CO.rev ? Math.min(1, CO.rev.t / REVIVE_SEC) : 0, on: !!CO.rev } : null);
  // 画面が隠れて描画が止まっている間も、世界を進める（パーティーのみ）
  G.bgStep = function (sec) {
    if (!CO.on || !st.running) return;
    for (let left = Math.min(2, sec); left > 1e-4; left -= 0.05) step(Math.min(0.05, left));
  };

  G.startChallenge = function (sec) {
    if (W.stage !== 'practice' && !M.on && !D.on) G.goStage('practice', [0, 16, 0]);
    st.score = 0; st.kills = 0; st.combo = 0; st.comboT = 0; st.mp = st.mpMax;
    st.cds = [0, 0, 0, 0, 0];
    projs.slice().forEach((_, i) => removeProj(projs.length - 1));
    clearFields();
    player.pos.set(0, 0, 16); player.yaw = 0; player.pitch = -0.05;
    G.resetTargets();
    st.challenge = { left: sec || 60, total: sec || 60 };
  };
  G.stopChallenge = function () { st.challenge = null; };

  // 動作確認用（シナリオから呼ぶ）
  window.__mg = {
    state: st,
    player,
    targets: () => targets.filter((t) => t.alive && !t.isSummon).map((t) => ({ id: t.id, type: t.type, hp: t.hp, maxHp: t.maxHp, x: t.center.x, y: t.center.y, z: t.center.z, frozen: t.freezeT > 0, burning: t.burnT > 0 })),
    counts: () => ({ projs: projs.length, fields: fields.length, beams: beams.length, bolts: bolts.length, spikes: spikes.length, particles: FX.alive, timers: timers.length }),
    clearTargets() { G.noRespawn = true; targets.slice().forEach((t) => { removeTargetObj(t); }); targets.length = 0; },
    allowRespawn() { G.noRespawn = false; },
    placeTarget(type, x, z, still) { const t = spawnTarget(type, new V3(x, 0, z)); t.spawnT = 1; t.phase = 0; t.still = !!still; if (type === 'slider') t.moveDir.set(1, 0, 0); updateTargets(0); return t.id; },
    lookAt(x, y, z) {
      const eye = new V3(player.pos.x, player.pos.y + EYE, player.pos.z);
      const d = new V3(x, y, z).sub(eye).normalize();
      player.yaw = Math.atan2(-d.x, -d.z); player.pitch = Math.asin(d.y);
      camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ'); camera.position.copy(eye); camera.updateMatrixWorld(true);
    },
    setPlayer(x, z) { player.pos.set(x, 0, z); camera.position.set(x, EYE, z); camera.updateMatrixWorld(true); },
    cam() { return camera; }, // 第42版: 画面の揺れのテスト用
    hitStopT() { return hitStopT; }, // 第42版: ヒットストップのテスト用
    iv() { return player.iv ? player.iv.clone() : null; }, // 第43版: 氷の床で滑るテスト用
    hiddenSeen() { return !!D.hiddenSeen; },
    hiddenLocked: () => hiddenLocked(), // 第48版: 隠し部屋のテスト用 // 第43版: 隠し部屋のテスト用
    hitT(id, d, crit) { const t = targets.find((q) => q.id === id); return t ? damage(t, d, "#ffffff", !!crit) : -1; }, // 第42版: 当たったときの光と弾みのテスト用
    popOf(id) { const t = targets.find((q) => q.id === id); return t ? { pop: t.pop || 0, flash: t.flash, sx: t.group.scale.x, sy: t.group.scale.y } : null; },
    step(sec) { const n = Math.round(sec * 60); realDt = 1 / 60; for (let i = 0; i < n; i++) step(1 / 60); camera.updateMatrixWorld(true); },
    aim: () => { camera.updateMatrixWorld(true); const a = getAim(); return { target: a.target ? a.target.id : null, x: a.point.x, y: a.point.y, z: a.point.z }; },
    fillMp() { st.mp = st.mpMax; st.cds = [0, 0, 0, 0, 0]; st.gcd = 0; st.vcd = {}; for (const k in st.charges) { st.charges[k].n = st.charges[k].max || MG.SLOT_CHARGES; st.charges[k].t = 0; } },
    build: () => ({ state: st.build.state, words: st.build.words.slice(), need: st.build.need, rings: buildRings.filter((r) => r.on > 0.5).length, visible: buildGroup.visible }),
    wandVisible: () => wand.visible, handVisible: () => handGlow.visible,
    renderInfo: () => renderer.info.render,
    sceneObjs: () => { let n = 0; scene.traverse(() => n++); return n; }, // 第40版: 片づけ忘れの確認用
    world: () => W.info(),
    ap: (x, y, z) => ap(new V3(x, y, z)),
    camOffset: () => ({ x: camera.position.x - player.pos.x, y: camera.position.y - player.pos.y - EYE, roll: camera.rotation.z, pitch: camera.rotation.x - player.pitch, yaw: camera.rotation.y - player.yaw }),
    aimDir: () => { const d = new V3(); camera.getWorldDirection(d); return { x: d.x, y: d.y, z: d.z }; },
    respawnRow() { G.noRespawn = false; G.resetTargets(); },
    match: M,
    avatars: () => [...avatars.values()].map((t) => ({ id: t.pid, name: t.name, alive: t.alive, hp: t.hp, x: t.center.x, y: t.center.y, z: t.center.z, visible: t.group.visible, prot: t.netProt })),
    selfTarget: () => (selfT ? { alive: selfT.alive, x: selfT.center.x, z: selfT.center.z } : null),
    hasCtx: () => CTX !== null,
    sup: SUP,
    meteorCircles: () => meteorCircles,
    prog: () => ({ level: P.prog.level, xp: P.prog.xp, stats: Object.assign({}, P.prog.stats), gold: P.gold, wands: P.wands.slice(), bestFloor: P.bestFloor, der: Object.assign({}, DER) }),
    setLevel(L, stats) { P.prog.level = L; P.prog.xp = 0; if (stats) Object.assign(P.prog.stats, stats); applyProgress(); st.mp = st.mpMax; D.hp = D.maxHp; },
    giveGold(n) { P.gold += n; if (MG.UI && MG.UI.onProgress) MG.UI.onProgress(); },
    // 第40版: 見た目の確認用。世界樹・不死鳥をその場に止めて置く（戻り値を呼ぶと片づける）
    preview(kind, x, y, z, yaw) { const o = kind === 'phoenix' ? makePhoenix() : makeYggdrasil(); o.g.position.set(x, y, z); o.g.rotation.y = yaw || 0; scene.add(o.g); if (o.wings) o.wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * 0.3; }); const kill = () => disposeObj(o.g); kill.obj = o.g; return kill; },
    unlockAll() { P.prog.level = Math.max(P.prog.level, 20); P.wands = MG.WANDS.map((w) => w.id).filter((id) => id !== 'bare'); applyProgress(); st.mp = st.mpMax; },
    goStage: (n, sp) => G.goStage(n, sp),
    coop: () => ({ on: CO.on, run: co(), me: CO.me, sim: CO.sim, ids: CO.ids.slice(), n: CO.n, rev: CO.rev ? CO.rev.t : 0, allies: [...avatars.values()].map((a) => ({ id: a.pid, shown: a.alive, down: !!a.netDown, hp: a.hp, x: a.pos.x, z: a.pos.z, inTargets: targets.includes(a) })) }),
    dun: () => ({ on: D.on, floor: D.floor, hp: Math.round(D.hp), maxHp: D.maxHp, alive: D.alive, run: D.run ? { gold: D.run.gold, xp: D.run.xp, kills: D.run.kills } : null, chests: D.chests.length, opened: D.chests.filter((c) => c.open).length, ebolts: D.ebolts.length, stairsOpen: W.dun ? W.dun.stairsOpen : false, explored: D.explored ? D.explored.reduce((a, v) => a + v, 0) : 0 }),
    dunPos: () => (W.dun ? { start: [W.dun.start.x, W.dun.start.z], stairs: [W.dun.stairs.x, W.dun.stairs.z], portal: [W.dun.portal.x, W.dun.portal.z] } : null),
    enemies: () => targets.filter((t) => t.isEnemy && t.alive).map((t) => ({ id: t.id, kind: t.kind, hp: t.hp, maxHp: t.maxHp, x: Math.round(t.pos.x * 10) / 10, y: Math.round(t.pos.y * 10) / 10, z: Math.round(t.pos.z * 10) / 10, awake: t.awake, search: t.searchT > 0, dmg: t.dmg, xp: t.xp })),
    killEnemies(kind) { targets.filter((t) => t.isEnemy && t.alive && (!kind || t.kind === kind)).forEach((t) => { t.hp = 0; killTarget(t); }); },
    spawnEnemy(kind, x, z, f) { const t = spawnEnemy(kind, new V3(x, 0, z), f || 1, RP.scale(f || 1)); t.spawnT = 1; return t.id; },
    hurt: (d) => hurtPlayer(d, null, 'テスト'),
    // 第52版: 草原のボス戦の確認用
    enterField: (lv) => (CO.on ? false : startRun(null, { field: true, lv: lv || P.prog.level })),
    field: () => { const t = targets.find((q) => q.isEnemy && q.kind === 'skylord'); return { on: D.on && !!D.field, stage: W.stage, won: !!D.fieldWon, lost: !!D.lost, skyFx: SKY.fx.length, info: W.fieldInfo ? W.fieldInfo() : null,
      boss: t ? { alive: t.alive, hp: Math.round(t.hp), maxHp: t.maxHp, ph: t.skPh || 1, arms: t.armsN || 2, inv: Math.max(0, +(t.skInv || 0).toFixed(2)), intro: t.sk ? +t.sk.intro.toFixed(2) : 0, y: +t.pos.y.toFixed(2), x: +t.pos.x.toFixed(2), z: +t.pos.z.toFixed(2), glb: !!(t.parts && t.parts.glb) } : null }; },
    grass: (x, y, z, r, el) => grassReact(new V3(x, y, z), r, el),
    skyCast(k) { // 第53版: どの技も出せる（自分をねらう・ダメージ 1）
      const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); if (!t) return false; t.skInv = 0; if (t.sk) { t.sk.intro = 0; t.sk.cd = 0; }
      const pc = new V3(player.pos.x, player.pos.y + 1, player.pos.z), P2 = { d: 1 }, px = player.pos.x, pz = player.pos.z;
      if (k === 'swords' || k === 'gate') { const n = k === 'gate' ? 32 : 6; P2.c = []; P2.a = []; for (let i = 0; i < n; i++) { P2.c.push(arr(t.center.clone().add(new V3(-8 + (16 * i) / n, 4 + (i % 4) * 2, 0)))); P2.a.push(arr(pc)); } P2.w = 0.07; P2.g = arr(t.center.clone().add(new V3(0, 8, -4))); }
      else if (k === 'rain' || k === 'judge') P2.s = [[px, pz], [px + 4, pz]];
      else if (k === 'cage') P2.s = [arr(pc)];
      else if (k === 'rift') P2.l = [[px - 15, pz, px + 15, pz]];
      else if (k === 'blink') Object.assign(P2, { x0: t.pos.x, z0: t.pos.z, y: t.pos.y, x1: px + 14, z1: pz });
      else if (k === 'ward') Object.assign(P2, { s: [[px, pz]], r: 20, t: 10 });
      else if (k === 'slash') Object.assign(P2, { a: [arr(pc), arr(pc), arr(pc)], v: [0, 1, 0] });
      else { P2.x = t.pos.x; P2.z = t.pos.z; P2.r = 8; }
      return skyRun(t, k, P2); },
    lanterns: () => { const L = W.lanterns ? W.lanterns() : []; return { n: L.length, lit: L.filter((q) => q.lit).length, chains: LAN.chains, list: L.map((q) => [Math.round(q.x * 10) / 10, Math.round(q.z * 10) / 10, q.lit ? 1 : 0]) }; },
    lanternHit: (i) => { const L = W.lanterns()[i]; return L ? lanternHit(new V3(L.x + 1, 0.5, L.z), 1.5, null) : false; },
    lanternsOut: (x, z, r) => lanternsOut(x, z, r),
    swarm: () => { if (!SWM.g) return null; let d = 0; for (let i = 0; i < SWM.N; i++) d += Math.hypot(SWM.g.pos[i * 3] - SWM.anchor.x, SWM.g.pos[i * 3 + 1] - SWM.anchor.y, SWM.g.pos[i * 3 + 2] - SWM.anchor.z); const lit = (W.lanterns ? W.lanterns() : []).filter((q) => q.lit); let moth = 0; for (let i = 0; i < SWM.N; i++) { const x = SWM.g.pos[i * 3], z = SWM.g.pos[i * 3 + 2]; if (lit.some((q) => Math.hypot(q.x - x, q.z - z) < 2.5)) moth++; } return { moth, n: SWM.N, mode: SWM.mode, vis: SWM.g.pts.visible, alpha: +SWM.alpha.toFixed(2), spread: +(d / SWM.N).toFixed(2) }; },
    tl: () => TL.log.slice(),
    warns: () => SKY.warns.map((w) => +w.material.opacity.toFixed(2)),
    moth: () => ({ shield: MOTH.shield, active: MOTH.until > st.time, blocked: MOTH.blocked }),
    fieldBegin: () => fieldBegin(true),
    bossObj: () => targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord') || null, // 第61版: 確認用（骨の動きを調べる）
    skyCircles: () => SKY.circles.map((c) => Object.assign({}, c)), // 第61版: 出ている魔法陣の、層の開き方
    gest: () => { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); return t && t.gest ? { e: +t.gest.e.toFixed(2), n: t.gest.keys.length, end: t.gest.keys[t.gest.keys.length - 1][0], w: t.gestS ? +t.gestS.w.toFixed(2) : 0 } : null; },
    hands: () => { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); if (!t) return null; const a = MG.Monsters.handPos(t, 0, new V3()), b = MG.Monsters.handPos(t, 1, new V3()); return { L: [a.x - t.pos.x, a.y - t.pos.y, a.z - t.pos.z].map((v) => +v.toFixed(2)), R: [b.x - t.pos.x, b.y - t.pos.y, b.z - t.pos.z].map((v) => +v.toFixed(2)) }; },
    skyPrep: () => Object.assign({}, SKY_PREP),
    skyCore: () => { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); const c = t && t.core; return { core: c ? { k: c.k, hp: c.hp, dmg: Math.round(c.dmg), hits: c.hits, need: c.need, broken: c.broken, left: +(c.until - st.time).toFixed(2) } : null, stag: t ? +Math.max(0, t.stagT || 0).toFixed(2) : 0, breaks: SKY.breaks || 0, deflects: SKY.deflects || 0, wards: SKY.wards.length, wardHits: SKY.wardHits || 0, slashHits: SKY.slashHits || 0 }; }, // 第63版
    skyBreakNow: () => { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); return t ? skyBreak(t, true) : false; },
    hitBoss: (d) => { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); return t ? hitTarget(t, d, { element: 'fire' }, { noCrit: true, noStatus: true }) : -1; }, // 第63版: 自分の魔法が当たったことにする
    bossTrack: () => { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); if (!t || !t.sk || !t.sk.trk) return null; const o = [...t.sk.trk.values()][0]; return o ? { vx: +o.vx.toFixed(2), vz: +o.vz.toFixed(2) } : null; },
    skyHold(on) { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); if (!t || !t.sk) return false; t.sk.hold = !!on; return true; }, // 動作確認用: ボスが自分で技を出さないようにする
    bossHp(r) { const t = targets.find((q) => q.isEnemy && q.alive && q.kind === 'skylord'); if (!t) return false; t.skInv = 0; t.hp = Math.max(1, Math.round(t.maxHp * r)); drawBar(t); return true; },
    scene: () => scene, // 動作確認用（第30版）
    // 動作確認用（第30版）: 敵の見た目だけを並べる。list = [[種類, x, z, 向き, 大きさ], ...]。空で呼ぶと片づける
    showMonsters(list) {
      (G._show || []).forEach((m) => scene.remove(m.g)); G._show = [];
      (list || []).forEach(([kind, x, z, ry, sc]) => { const m = MG.Monsters.build(kind, []); m.kind = kind; m.g.position.set(x, kind === 'bat' ? 1.6 : W.floorAt(x, z, 1), z); m.g.rotation.y = ry || 0; m.g.scale.setScalar(sc || 1); scene.add(m.g); MG.Monsters.animate({ kind, parts: m.parts }, { sw: 0.3, k: 0, speed: 0, walk: 0, time: 0.3, phase: 0, dt: 0.016 }); G._show.push(m); });
      return G._show.length;
    },
    faceEnemies(x, z) { targets.filter((t) => t.isEnemy && t.alive).forEach((t) => { t.yaw = Math.atan2(x - t.pos.x, z - t.pos.z); t.face.rotation.y = t.yaw; }); },
    spot: () => (st.spot ? st.spot.id : null),
    interact: () => G.interact(true),
    touchAt: (id) => { const s = spotsHere().find((q) => q.id === id); if (!s || !s.touch) return null; return s.touch.r ? [s.touch.x, s.touch.z] : [s.touch.x, s.touch.z]; }, // 動作確認用: 触れて入る場所の中心
    nextFloor: () => nextFloor(D.floor + 1),
    goFloor: (f, seed) => nextFloor(f, seed), // 第43版: 動作確認用（好きな階へ）
    hitE(id, d, el) { const t = targets.find((q) => q.id === id); return t ? hitTarget(t, d, { element: el }, {}) : -1; }, // 第43版: 属性を指定して当てる
    setInvul(v) { D.invul = v; },
    dilations: () => dilations.filter((d) => d.alive).map((d) => ({ owner: d.owner, x: d.c.x, z: d.c.z, R: d.R })),
    meissners: () => meissners.filter((m) => m.alive).map((m) => ({ owner: m.owner })),
    timeK: (x, y, z, owner) => timeK(new V3(x, y, z), owner === undefined ? null : owner),
    projList: () => projs.map((p) => ({ x: p.pos.x, y: p.pos.y, z: p.pos.z, vx: p.vel.x, vy: p.vel.y, vz: p.vel.z, reflected: !!p.reflected, owner: okey(ownerKey(p.spec)) })),
    floatH: () => Math.round((player.pos.y - W.floorAt(player.pos.x, player.pos.z, player.pos.y)) * 100) / 100,
    leftovers: () => scene.children.filter((o) => o.userData.special).length, // 演出の物体が場面に残っている数
    startChallenge: (sec) => G.startChallenge(sec),
    rocks: () => projs.filter((p) => p.kind === 'meteor').length,
    height: () => Math.round((player.pos.y - W.heightAt(player.pos.x, player.pos.z)) * 100) / 100,
    moveBoost: () => Math.round(moveBoost() * 100) / 100,
    flyAura: () => [...avatars.values()].map((t) => ({ id: t.pid, fly: t.netFly || null, aura: t.netAura || null, wings: !!(t.wings && t.wings.g.visible), glow: !!(t.auraGlow && t.auraGlow.visible), y: Math.round(t.pos.y * 100) / 100 })),
    keys: (o) => { Object.assign(input.keys, o || {}); },
    circles: () => [...avatars.values()].map((t) => ({ id: t.pid, key: t.circle ? t.circle.key : '', on: t.circle ? Math.round(t.circle.on * 100) / 100 : 0, visible: t.circle ? t.circle.g.visible : false, ward: !!t.netWard })),
    wardVisible: () => SUP.shield > 0 && (!M.on || M.alive),
    wardFx: () => [...avatars.values()].map((t) => ({ id: t.pid, a: Math.round((t.wardA || 0) * 100) / 100, hit: Math.round((t.wardHit || 0) * 100) / 100, low: !!t.netWardLow, visible: t.ward ? t.ward.visible : false, front: t.front ? t.front.visible : false })),
    shatter: (x, y, z) => shatterFx(new V3(x, y, z), '#ff5a1f', 1.3),
    wandInfo: () => ({ id: wandModel.userData.id, parts: wandModel.userData.parts, visible: wand.visible, tipY: Math.round(wandModel.userData.tip.position.y * 100) / 100, glowK: wandModel.userData.glowK }),
    summons: () => targets.filter((t) => t.isSummon && t.alive).map((t) => ({ kind: t.kind, puppet: t.puppet, owner: t.ownerKey, sid: t.sid, hp: t.hp, maxHp: t.maxHp, x: Math.round(t.pos.x * 100) / 100, y: Math.round(t.pos.y * 100) / 100, z: Math.round(t.pos.z * 100) / 100, life: Math.round(t.life * 10) / 10, element: t.spec.element, target: t.tgt ? (t.tgt.isSummon ? 'summon' : t.tgt.isPlayer ? 'player' : t.tgt.type) : null })),
    barriers: () => barrierList.map((b) => ({ id: b.id, shape: b.shape, owner: b.owner, hp: b.hp, maxHp: b.maxHp, x: Math.round(b.wb.mesh.position.x * 100) / 100, z: Math.round(b.wb.mesh.position.z * 100) / 100, w: b.wb.half ? b.wb.half[0] * 2 : 0, h: b.h, R: b.wb.R || 0, left: Math.round((b.dur - b.t) * 10) / 10, yaw: b.wb.mesh.rotation.y })),
    floor: () => Math.round((player.floor == null ? 0 : player.floor) * 100) / 100,
    onGround: () => player.onGround,
    setPlayerY(y) { player.pos.y = y; player.vy = 0; },
    shoot(x, y, z, dx, dy, dz, remote) { // 動作確認用: 指定した位置から魔弾を1つ撃つ（remote を付けると相手の魔法として）
      const spec = Object.assign({}, MG.buildSpell(['combustion', 'reduction']), remote ? { remote, casterT: null } : {});
      spawnProj(spec, new V3(x, y, z), new V3(dx, dy, dz), { kind: 'bolt' }); return projs.length;
    },
    avatarWands: () => [...avatars.values()].map((t) => ({ id: t.pid, wand: t.netWand, model: t.wandModel ? t.wandModel.userData.id : null, hands: t.hands ? t.hands[0].visible : false })),
  };
})();
