// 世界: 空と昼夜、へこむ地面（クレーター）、壊せる地形（石壁・岩・木箱・石柱）。ステージは「練習場」と、対戦用の「闘技場」
(function () {
  'use strict';
  const MG = window.MG, FX = MG.FX;
  const V3 = THREE.Vector3;
  const W = (MG.World = {});
  const ARENA = 54;
  // 第56版: 光の地図（草原）。草と地面の材質が読む絵と強さ。草原の外では強さ 0
  const LMU = { uLM: { value: (() => { const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); t.needsUpdate = true; return t; })() }, uLMK: { value: 0 } };
  function lmInject(sh, inst) {
    sh.uniforms.uLM = LMU.uLM; sh.uniforms.uLMK = LMU.uLMK;
    sh.vertexShader = 'varying vec2 vLMw;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vLMw = (modelMatrix * ${inst ? 'instanceMatrix * ' : ''}vec4(transformed, 1.0)).xz;`);
    sh.fragmentShader = 'uniform sampler2D uLM; uniform float uLMK; varying vec2 vLMw;\n' + sh.fragmentShader.replace('#include <output_fragment>', `vec3 lmC = texture2D(uLM, (vLMw + 128.0) / 256.0).rgb * uLMK;
      outgoingLight += diffuseColor.rgb * lmC * 1.3 + lmC * 0.04;
      #include <output_fragment>`);
  }

  let scene, renderer, sky, skyMat, starsMat, moonGroup, sunGroup, mtMat, groundMat, outerMat, circleMat, hemi, dirLight, amb, decorP;
  const lamps = [], crystals = [], props = [], debris = [], pillars = [];
  const timers = [];
  let clock = 0;
  W.stats = { destroyed: 0, craters: 0, chips: 0, erased: 0, carved: 0 };

  const rand = (a, b) => a + Math.random() * (b - a);
  // 位置から決まる乱数（同じ場所の頂点は同じだけ動くようにするため）
  const prand = (x, y, z) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return s - Math.floor(s); };

  // ======================================================================
  //  昼と夜
  // ======================================================================
  const C = (h) => new THREE.Color(h);
  const PRESET = {
    day: {
      top: C('#2f6fd6'), mid: C('#6fa8ec'), hor: C('#d9e6f2'), fog: C('#bfd3e6'), fogD: 0.0065,
      hemiSky: C('#dce9ff'), hemiGround: C('#6b5a40'), hemiI: 1.0, dirC: C('#fff1d8'), dirI: 1.7, ambC: C('#ffffff'), ambI: 0.22,
      stars: 0, moon: 0, sun: 1, mt: C('#7d9cc4'), ground: C('#e2ddd2'), exposure: 1.0, lamp: 0.25, circle: 0.2, fireflies: 0,
    },
    night: {
      top: C('#030512'), mid: C('#0d1238'), hor: C('#4d2460'), fog: C('#0a1030'), fogD: 0.0145,
      hemiSky: C('#8c9cff'), hemiGround: C('#1a1030'), hemiI: 0.75, dirC: C('#b8c6ff'), dirI: 0.75, ambC: C('#30305a'), ambI: 0.35,
      stars: 1, moon: 1, sun: 0, mt: C('#23235c'), ground: C('#8a95c8'), exposure: 1.15, lamp: 1, circle: 0.35, fireflies: 1,
    },
  };
  const MOON_POS = new V3(-110, 120, -220), SUN_POS = new V3(130, 125, -200);
  let timeK = 1, timeTarget = 1; // 0 = 昼, 1 = 夜
  W.mode = 'night';

  function applyTime(k) {
    const a = PRESET.day, b = PRESET.night;
    const L = (x, y) => x + (y - x) * k;
    const LC = (x, y, out) => out.copy(x).lerp(y, k);
    LC(a.top, b.top, skyMat.uniforms.uTop.value);
    LC(a.mid, b.mid, skyMat.uniforms.uMid.value);
    LC(a.hor, b.hor, skyMat.uniforms.uHor.value);
    skyMat.uniforms.uSun.value = W.skyTextured ? 0 : 1 - k;
    if (W.skyTextured) { skyMat.uniforms.uK.value = k; skyMat.uniforms.uTexB.value = W.stage === 'arena' ? skyTex.aurora : skyTex.night; }
    const fieldK = W.stage === 'field';
    LC(a.fog, b.fog, scene.fog.color);
    scene.fog.density = L(a.fogD, b.fogD);
    if (W.skyTextured && W.stage === 'arena' && PRESET.auroraFog) scene.fog.color.lerp(PRESET.auroraFog, k);
    if (W.stage === 'dungeon') { { const fc = W.dun && W.dun.data && W.dun.data.iceField ? [0.04, 0.08, 0.15] : W.dunTheme().fog; scene.fog.color.setRGB(fc[0], fc[1], fc[2]); } scene.fog.density = W.dun && W.dun.data && W.dun.data.iceField ? 0.02 : W.dun && W.dun.data && W.dun.data.boss ? 0.045 : 0.07; } // 第32版: 薄暗く（第33版: 守護者の階は、広い部屋の奥まで見えるよう少し薄く）
    if (fieldK) { scene.fog.density = 0.0028 + k * 0.003; scene.fog.color.lerp(new THREE.Color(0x2a1a4a), k * 0.5); } // 第52版: 草原は遠くの丘まで見える
    LC(a.hemiSky, b.hemiSky, hemi.color); LC(a.hemiGround, b.hemiGround, hemi.groundColor); hemi.intensity = L(a.hemiI, b.hemiI) * (W.stage === 'dungeon' ? 0.16 : 1);
    if (W.stage === 'dungeon') { hemi.color.setRGB(0.75, 0.62, 0.5); hemi.groundColor.setRGB(0.15, 0.1, 0.08); }
    if (sky) sky.visible = W.stage !== 'dungeon';
    LC(a.dirC, b.dirC, dirLight.color); dirLight.intensity = L(a.dirI, b.dirI);
    dirLight.position.copy(SUN_POS).lerp(MOON_POS, k).normalize().multiplyScalar(50);
    LC(a.ambC, b.ambC, amb.color); amb.intensity = L(a.ambI, b.ambI);
    starsMat.opacity = Math.max(0, k * 1.4 - 0.4) * (W.skyTextured ? 0.25 : 1);
    moonGroup.children.forEach((c) => (c.material.opacity = Math.max(0, k * 1.3 - 0.3)));
    sunGroup.children.forEach((c) => (c.material.opacity = W.skyTextured ? 0 : Math.max(0, (1 - k) * 1.3 - 0.3)));
    if (W.skyTextured && W.stage === 'arena') moonGroup.children.forEach((c) => (c.material.opacity *= 0.35));
    LC(a.mt, b.mt, mtMat.color);
    LC(a.ground, b.ground, groundMat.color);
    if (W.stage === 'dungeon') { const th = W.dunTheme(); groundMat.color.setRGB(th.floor[0], th.floor[1], th.floor[2]); } // ダンジョンの床は、昼と夜で色を変えない（敷石。第36版: 地域の色）
    if (fieldK) groundMat.color.setRGB(1 - k * 0.45, 1 - k * 0.35, 1 - k * 0.1); // 草の色そのまま（第3段階は月明かりの青）
    outerMat.color.copy(groundMat.color);
    renderer.toneMappingExposure = L(a.exposure, b.exposure);
    const lampK = L(a.lamp, b.lamp);
    lamps.forEach((l) => { l.glow.material.opacity = lampK; });
    if (typeof townWinMats !== 'undefined') townWinMats.forEach((m) => { m.emissiveIntensity = 0.12 + 0.9 * lampK; });
    if (castleMat) { castleMat.color.setScalar(0.5); castleMat.emissive.copy(scene.fog.color).multiplyScalar(0.62); }
    if (W.stage === 'dungeon') { dirLight.intensity *= 0.04; amb.intensity = 0.14; amb.color.setRGB(0.32, 0.27, 0.24); }
    if (fieldK) { // 第54版: 草原は暗くして、光る技を映えさせる。大技をためている間は、もう一段暗くなる（FLD.dimNow）
      const dk = Math.max(0.1, (0.5 - 0.15 * FLD.domain) * (1 - FLD.dimNow * 0.75)) + (1 - FLD.base) * 0.5;
      hemi.intensity *= dk; dirLight.intensity *= dk * 0.85; amb.intensity *= dk;
      renderer.toneMappingExposure *= (0.92 - FLD.dimNow * 0.3) + (1 - FLD.base) * 0.15;
      scene.fog.color.multiplyScalar(0.75 * (1 - FLD.dimNow * 0.6));
      if (FLD.dawnK > 0) { // 第58版: 朝焼けの光（低い太陽からの橙の光）
        const dw = FLD.dawnK;
        hemi.color.lerp(DAWN.sky, dw * 0.6); dirLight.color.lerp(DAWN.sun, dw * 0.85); dirLight.intensity *= 1 + dw * 0.7;
        dirLight.position.copy(FLD.dawnSun).setY(Math.max(0.18, FLD.dawnSun.y)).normalize().multiplyScalar(50);
        scene.fog.color.lerp(DAWN.fog, dw * 0.75); renderer.toneMappingExposure *= 1 + dw * 0.12;
      }
    }
    circleMat.opacity = L(a.circle, b.circle);
  }

  W.setTime = function (mode, instant) {
    W.mode = mode === 'day' ? 'day' : 'night';
    timeTarget = W.mode === 'day' ? 0 : 1;
    if (instant) { timeK = timeTarget; applyTime(timeK); }
  };
  W.timeK = () => timeK;

  // ======================================================================
  //  空・遠景
  // ======================================================================
  function buildSky() {
    skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { uTop: { value: new THREE.Color() }, uMid: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uSun: { value: 0 }, uSunDir: { value: SUN_POS.clone().normalize() },
        uTexA: { value: null }, uTexB: { value: null }, uHasTex: { value: 0 }, uK: { value: 1 }, uBelow: { value: 0.1 }, uRot: { value: 0 }, uDawn: { value: 0 }, uDawnSun: { value: new THREE.Vector3(1, 0, 0) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uTop, uMid, uHor, uSunDir, uDawnSun; uniform float uSun, uHasTex, uK, uBelow, uRot, uDawn; uniform sampler2D uTexA, uTexB; varying vec3 vP;
        void main(){
          float h = vP.y;
          vec3 c = mix(uHor, uMid, smoothstep(0.0, 0.22, h));
          c = mix(c, uTop, smoothstep(0.22, 0.85, h));
          if (h < 0.0) c = mix(uHor * 0.7, uHor * 0.25, smoothstep(0.0, -0.15, h));
          if (uHasTex > 0.5) {
            // 第30版: 空ガチャのパノラマ（上半分）。高さの角度から画像の縦の位置、向きから横の位置を決める
            float el = asin(clamp(h, -1.0, 1.0));
            float v = 1.0 - (1.5707963 - el) / (1.5707963 + uBelow);
            float u = fract(atan(vP.z, vP.x) / 6.2831853 + 0.5 + uRot);
            vec2 uv = vec2(u, clamp(v, 0.004, 0.999));
            vec3 tc = mix(texture2D(uTexA, uv).rgb, texture2D(uTexB, uv).rgb, uK);
            tc = mix(tc, uHor * 0.55, smoothstep(-0.02, -0.1, h));
            c = tc;
          }
          if (uDawn > 0.0) { // 第58版: 朝焼け（草原の討伐のあと）。地平線が赤く染まり、東から太陽が昇る
            vec3 hz = normalize(vec3(vP.x, 0.0001, vP.z)), sh = normalize(vec3(uDawnSun.x, 0.0001, uDawnSun.z));
            float toward = pow(max(dot(hz, sh), 0.0), 2.5), band = 1.0 - smoothstep(0.0, 0.5, abs(h - 0.03));
            vec3 warm = mix(vec3(1.0, 0.36, 0.2), vec3(1.0, 0.72, 0.38), smoothstep(-0.02, 0.35, h));
            c = mix(c, c * vec3(1.12, 0.78, 0.8) + warm * 0.12, uDawn * 0.7);
            c += warm * band * (0.25 + 0.9 * toward) * uDawn;
            float sd = max(dot(vP, uDawnSun), 0.0);
            c += uDawn * (vec3(1.0, 0.62, 0.3) * pow(sd, 40.0) * 0.9);
          }
          float s = max(dot(vP, uSunDir), 0.0);
          c += uSun * (vec3(1.0, 0.9, 0.7) * pow(s, 24.0) * 0.6 + vec3(1.0, 0.95, 0.85) * pow(s, 300.0));
          gl_FragColor = vec4(c, 1.0); }`,
    });
    sky = new THREE.Mesh(new THREE.SphereGeometry(320, 32, 16), skyMat);
    sky.renderOrder = -10;
    scene.add(sky);

    const starN = 1600, sp = new Float32Array(starN * 3), sc = new Float32Array(starN * 3);
    for (let i = 0; i < starN; i++) {
      const u = Math.random() * 0.95 + 0.03, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      sp[i * 3] = Math.cos(th) * r * 300; sp[i * 3 + 1] = u * 300; sp[i * 3 + 2] = Math.sin(th) * r * 300;
      const c = new THREE.Color().setHSL(rand(0.55, 0.7), rand(0.2, 0.6), rand(0.65, 0.95));
      sc[i * 3] = c.r; sc[i * 3 + 1] = c.g; sc[i * 3 + 2] = c.b;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    sg.setAttribute('color', new THREE.BufferAttribute(sc, 3));
    starsMat = new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, fog: false, transparent: true, depthWrite: false });
    const stars = new THREE.Points(sg, starsMat); stars.renderOrder = -9;
    sky.add(stars);

    const disc = (draw, scale, pos) => {
      const tex = FX.canvasTex(128, 128, draw);
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, fog: false, depthWrite: false, transparent: true }));
      s.scale.setScalar(scale); s.position.copy(pos); return s;
    };
    const glow = (col, scale, pos) => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: FX.glowTex, color: col, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false })); s.scale.setScalar(scale); s.position.copy(pos); return s; };
    moonGroup = new THREE.Group();
    moonGroup.add(glow('#d8e4ff', 60, MOON_POS));
    moonGroup.add(disc((g, w) => {
      const gr = g.createRadialGradient(w * 0.45, w * 0.42, 0, w / 2, w / 2, w / 2);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.85, '#e4e9ff'); gr.addColorStop(0.97, '#c8d0f0'); gr.addColorStop(1, 'rgba(200,208,240,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(w / 2, w / 2, w / 2, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(150,160,200,0.25)';
      [[0.35, 0.55, 0.1], [0.6, 0.35, 0.07], [0.62, 0.65, 0.12]].forEach(([x, y, r]) => { g.beginPath(); g.arc(x * w, y * w, r * w, 0, Math.PI * 2); g.fill(); });
    }, 18, MOON_POS));
    sky.add(moonGroup);
    sunGroup = new THREE.Group();
    sunGroup.add(glow('#fff2c8', 90, SUN_POS));
    sunGroup.add(disc((g, w) => { const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2); gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.8, '#fff8e0'); gr.addColorStop(1, 'rgba(255,240,200,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, w); }, 16, SUN_POS));
    sky.add(sunGroup);

    // 遠くの山（白で描いて、昼夜で色をつける）
    const mtTex = FX.canvasTex(1024, 128, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      for (let layer = 0; layer < 2; layer++) {
        g.fillStyle = layer ? '#9a9a9a' : '#ffffff';
        g.beginPath(); g.moveTo(0, h);
        let y = h * (layer ? 0.55 : 0.4);
        for (let x = 0; x <= w; x += 8) { y += rand(-7, 7); y = Math.max(h * (layer ? 0.35 : 0.15), Math.min(h * 0.85, y)); g.lineTo(x, y); }
        g.lineTo(w, h); g.closePath(); g.fill();
      }
    });
    mtTex.wrapS = THREE.RepeatWrapping; mtTex.repeat.x = 3;
    mtMat = new THREE.MeshBasicMaterial({ map: mtTex, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false });
    const mt = new THREE.Mesh(new THREE.CylinderGeometry(230, 230, 50, 64, 1, true), mtMat);
    mt.position.y = 14; mt.renderOrder = -8;
    sky.add(mt);
    // 第30版: 空ガチャの空（昼・夜・オーロラ）。昼の画像の太陽が、光の来る向き（SUN_POS）に重なるように回す
    const A = MG.Assets;
    if (A && A.skyInfo('day') && A.skyInfo('night')) {
      skyTex.day = A.sky('day'); skyTex.night = A.sky('night'); skyTex.aurora = A.sky('aurora') || skyTex.night;
      const U = skyMat.uniforms;
      U.uTexA.value = skyTex.day; U.uTexB.value = skyTex.night; U.uHasTex.value = 1;
      U.uBelow.value = (A.skyInfo('day').below || 5.6) * Math.PI / 180;
      U.uRot.value = -Math.atan2(SUN_POS.z, SUN_POS.x) / (Math.PI * 2);
      // 昼の空は夕方に近い金色の雲なので、光と霧もそれに合わせる
      const hz = A.skyInfo('day').horizon;
      const hc = new THREE.Color(hz[0], hz[1], hz[2]);
      PRESET.day.fog = hc.clone().lerp(C('#d8c8a8'), 0.45);
      PRESET.day.hor = hc.clone();
      PRESET.day.ground = C('#c4beb2'); PRESET.day.dirC = C('#ffe2b4'); PRESET.day.hemiSky = C('#e6e2ff'); PRESET.day.mt = C('#5a6478');
      const az = A.skyInfo('aurora');
      if (az) PRESET.auroraFog = new THREE.Color(az.horizon[0], az.horizon[1], az.horizon[2]).multiplyScalar(0.55);
      W.skyTextured = true;
    }
  }
  const skyTex = {};
  W.skyTextured = false;
  // 動作確認用: 今の空（夜に混ぜている画像が 夜空 か オーロラ か）
  W.skyState = () => ({ textured: W.skyTextured, night: !W.skyTextured ? '' : skyMat.uniforms.uTexB.value === skyTex.aurora ? 'aurora' : 'night', k: skyMat.uniforms.uK.value, loaded: !!(skyTex.day && skyTex.day.image && skyTex.day.image.complete && skyTex.day.image.naturalWidth > 0) });

  // ======================================================================
  //  へこむ地面
  // ======================================================================
  // 地面は 10×10 のブロックに分ける。ふだんは平らな板（三角形 2 枚）で、
  // クレーターができたブロックだけを細かい網目に置きかえて、へこませる（描画を軽くするため）
  const G_SIZE = 130, CH = 10, CH_SEG = 18, G_SEG = CH * CH_SEG, G_HALF = G_SIZE / 2, G_STEP = G_SIZE / G_SEG, CH_SIZE = G_SIZE / CH, TILE = 6.5;
  let heights, colors, chunks = [];
  function chunkGeometry(cx, cz, detailed) {
    const seg = detailed ? CH_SEG : 1;
    const geo = new THREE.PlaneGeometry(CH_SIZE, CH_SIZE, seg, seg);
    geo.rotateX(-Math.PI / 2);
    geo.translate(-G_HALF + (cx + 0.5) * CH_SIZE, 0, -G_HALF + (cz + 0.5) * CH_SIZE);
    const n = (seg + 1) * (seg + 1);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    return geo;
  }
  // 細かいブロックの頂点を、高さと焦げ跡の表に合わせる
  function syncChunk(c) {
    const pos = c.mesh.geometry.attributes.position, col = c.mesh.geometry.attributes.color, R = G_SEG + 1;
    for (let j = 0; j <= CH_SEG; j++) for (let i = 0; i <= CH_SEG; i++) {
      const v = j * (CH_SEG + 1) + i;
      const gi = (c.cz * CH_SEG + j) * R + (c.cx * CH_SEG + i);
      pos.setY(v, heights[gi]);
      col.setXYZ(v, colors[gi * 3], colors[gi * 3 + 1], colors[gi * 3 + 2]);
    }
    pos.needsUpdate = true; col.needsUpdate = true;
    c.mesh.geometry.computeVertexNormals();
    // ブロックの境目で光の当たり方がずれないよう、端の法線を上向きの平均に寄せる
  }
  function detailChunk(c) {
    if (c.detailed) return;
    c.mesh.geometry.dispose();
    c.mesh.geometry = chunkGeometry(c.cx, c.cz, true);
    c.detailed = true;
  }
  function buildGround() {
    const tex = FX.canvasTex(256, 256, (g, w) => {
      g.fillStyle = '#5e5f66'; g.fillRect(0, 0, w, w);
      for (let i = 0; i < 2600; i++) { const v = rand(60, 140) | 0; g.fillStyle = `rgba(${v},${v},${v + 6},${rand(0.1, 0.35)})`; g.fillRect(rand(0, w), rand(0, w), rand(1, 4), rand(1, 4)); }
      g.strokeStyle = 'rgba(20,20,28,0.85)'; g.lineWidth = 3;
      for (let r = 0; r < 4; r++) {
        g.beginPath(); g.moveTo(0, r * 64); g.lineTo(w, r * 64); g.stroke();
        for (let c = 0; c < 4; c++) { const x = c * 64 + (r % 2) * 32; g.beginPath(); g.moveTo(x, r * 64); g.lineTo(x, r * 64 + 64); g.stroke(); }
      }
    });
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const inner = tex.clone(); inner.needsUpdate = true; inner.repeat.set(CH_SIZE / TILE, CH_SIZE / TILE);
    const outer = tex.clone(); outer.needsUpdate = true; outer.repeat.set(1 / TILE, 1 / TILE);

    const n = (G_SEG + 1) * (G_SEG + 1);
    heights = new Float32Array(n);
    colors = new Float32Array(n * 3).fill(1);
    groundMat = new THREE.MeshStandardMaterial({ map: inner, vertexColors: true, roughness: 0.95, metalness: 0.05 });
    groundMat.onBeforeCompile = (sh) => lmInject(sh, false); // 第56版: 草原では光の地図で照らす
    for (let cz = 0; cz < CH; cz++) for (let cx = 0; cx < CH; cx++) {
      const mesh = new THREE.Mesh(chunkGeometry(cx, cz, false), groundMat);
      scene.add(mesh);
      chunks.push({ cx, cz, mesh, detailed: false });
    }

    const sh = new THREE.Shape();
    sh.moveTo(-250, -250); sh.lineTo(250, -250); sh.lineTo(250, 250); sh.lineTo(-250, 250); sh.lineTo(-250, -250);
    const hole = new THREE.Path();
    hole.moveTo(-G_HALF, -G_HALF); hole.lineTo(-G_HALF, G_HALF); hole.lineTo(G_HALF, G_HALF); hole.lineTo(G_HALF, -G_HALF); hole.lineTo(-G_HALF, -G_HALF);
    sh.holes.push(hole);
    const og = new THREE.ShapeGeometry(sh); og.rotateX(-Math.PI / 2);
    outerMat = new THREE.MeshStandardMaterial({ map: outer, roughness: 0.95, metalness: 0.05 });
    scene.add(new THREE.Mesh(og, outerMat));

    circleMat = new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x3fb8ff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
    const circle = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), circleMat);
    circle.rotation.x = -Math.PI / 2; circle.position.set(0, 0.04, 17);
    decorP.add(circle);
    groundTex.practice = { inner, outer };
    const AS = MG.Assets;
    if (AS && AS.texInfo('flag')) {
      groundTex.practice = { inner: AS.tex('flag', { rx: 3, ry: 4 }), outer: AS.tex('flag', { rx: 3 / CH_SIZE, ry: 4 / CH_SIZE }) };
      groundMat.map = groundTex.practice.inner; outerMat.map = groundTex.practice.outer;
    }
    W.circle = circle;
  }

  W.heightAt = function (x, z) {
    const fx = (x + G_HALF) / G_STEP, fz = (z + G_HALF) / G_STEP;
    if (fx < 0 || fz < 0 || fx >= G_SEG || fz >= G_SEG) return 0;
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz, R = G_SEG + 1;
    const h00 = heights[iz * R + ix], h10 = heights[iz * R + ix + 1], h01 = heights[(iz + 1) * R + ix], h11 = heights[(iz + 1) * R + ix + 1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  };

  // クレーターをつくる
  W.crater = function (p, r) {
    r = Math.max(1, Math.min(9, r));
    const depth = Math.min(2.6, 0.3 + r * 0.24);
    const R = G_SEG + 1;
    const ext = r * 1.6;
    const x0 = Math.max(0, Math.floor((p.x - ext + G_HALF) / G_STEP)), x1 = Math.min(G_SEG, Math.ceil((p.x + ext + G_HALF) / G_STEP));
    const z0 = Math.max(0, Math.floor((p.z - ext + G_HALF) / G_STEP)), z1 = Math.min(G_SEG, Math.ceil((p.z + ext + G_HALF) / G_STEP));
    if (x0 > x1 || z0 > z1) return false;
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const i = iz * R + ix;
      const x = -G_HALF + ix * G_STEP, z = -G_HALF + iz * G_STEP;
      const d = Math.hypot(x - p.x, z - p.z) / r;
      if (d > 1.6) continue;
      let h = heights[i];
      // 地面の端に近いほど浅くする（外側の平らな地面との段差を作らない）
      const edge = Math.max(0, Math.min(1, (G_HALF - Math.max(Math.abs(x), Math.abs(z))) / 8));
      const jag = (0.85 + prand(x, 0, z) * 0.3) * edge;
      if (d < 1) h -= depth * (1 - d * d) * 0.75 * jag;
      else if (d < 1.35) h += depth * 0.16 * Math.sin(((d - 1) / 0.35) * Math.PI) * jag;
      heights[i] = Math.max(-4.5, Math.min(1.2, h));
      // 焦げ跡
      const sc = d < 1 ? 0.12 + 0.5 * d * d : 0.62 + 0.38 * ((d - 1) / 0.6);
      colors[i * 3] = Math.min(colors[i * 3], sc * 1.02);
      colors[i * 3 + 1] = Math.min(colors[i * 3 + 1], sc * 0.94);
      colors[i * 3 + 2] = Math.min(colors[i * 3 + 2], sc * 0.9);
    }
    // 変わった範囲にかかるブロックだけ細かくして更新する
    const cx0 = Math.floor(x0 / CH_SEG), cx1 = Math.min(CH - 1, Math.floor(x1 / CH_SEG));
    const cz0 = Math.floor(z0 / CH_SEG), cz1 = Math.min(CH - 1, Math.floor(z1 / CH_SEG));
    for (let cz = Math.max(0, cz0 - (z0 % CH_SEG === 0 ? 1 : 0)); cz <= cz1; cz++) for (let cx = Math.max(0, cx0 - (x0 % CH_SEG === 0 ? 1 : 0)); cx <= cx1; cx++) {
      const c = chunks[cz * CH + cx];
      detailChunk(c); syncChunk(c);
    }
    W.stats.craters++;
    if (W.phys) PH.rebuildGroundSoon(W.heightAt, G_SIZE);
    // 砂ぼこりと石つぶて
    FX.emit(new V3(p.x, W.heightAt(p.x, p.z) + 0.3, p.z), { count: Math.min(80, 15 + r * 10), c1: '#8a7a68', c2: '#c9b9a0', speed: r * 1.5, up: r * 0.8, gravity: 4, drag: 1.5, life: 1.6, size: 0.9 + r * 0.15, alpha: 0.35, flat: true, jitter: r * 0.5 });
    const n = Math.min(10, 2 + Math.round(r));
    for (let k = 0; k < n; k++) {
      const a = rand(0, Math.PI * 2);
      const m = new THREE.Mesh(chunkGeo, rockMat);
      m.scale.setScalar(rand(0.15, 0.35) * Math.min(2, r * 0.4));
      m.position.set(p.x + Math.cos(a) * r * 0.4, W.heightAt(p.x, p.z) + 0.4, p.z + Math.sin(a) * r * 0.4);
      addDebris(m, new V3(Math.cos(a) * rand(3, 8), rand(5, 11), Math.sin(a) * rand(3, 8)), 5);
    }
    return true;
  };

  function resetGround() {
    heights.fill(0); colors.fill(1);
    chunks.forEach((c) => { if (c.detailed) { c.mesh.geometry.dispose(); c.mesh.geometry = chunkGeometry(c.cx, c.cz, false); c.detailed = false; } });
  }
  W.detailedChunks = () => chunks.filter((c) => c.detailed).length;

  // ======================================================================
  //  壊れるかけら
  // ======================================================================
  const chunkGeo = new THREE.IcosahedronGeometry(1, 0);
  let rockMat, brickMat, woodMat, pillarMat, propRockMat;
  const PH = MG.Phys;
  W.phys = false;
  // three.js の形から、物理の形を選んで動く物体を作る
  function debrisBody(mesh, vel, ang) {
    const g = mesh.geometry, s = mesh.scale, prm = g.parameters || {};
    const o = { mesh, vel, ang, fast: true, friction: 0.75, restitution: 0.2 };
    if (g.type === 'BoxGeometry') return PH.box(mesh.position, mesh.quaternion, prm.width * s.x / 2, prm.height * s.y / 2, prm.depth * s.z / 2, o);
    if (g.type === 'CylinderGeometry') return PH.cylinder(mesh.position, mesh.quaternion, prm.height * s.y / 2, (prm.radiusTop + prm.radiusBottom) / 2 * s.x, o);
    return PH.sphere(mesh.position, Math.max(0.08, (prm.radius || 1) * s.x * 0.85), o);
  }
  function addDebris(mesh, vel, life, opts) {
    opts = opts || {};
    if (!mesh.parent) scene.add(mesh);
    const bb = opts.half || mesh.scale.y * 0.5;
    const ang = new V3(rand(-6, 6), rand(-6, 6), rand(-6, 6)).multiplyScalar(opts.spin == null ? 1 : opts.spin);
    const d = { mesh, vel, ang, life, max: life, half: bb, rest: false, keep: !!opts.keep, s0: mesh.scale.clone(), body: null };
    if (W.phys) { mesh.updateMatrixWorld(); d.body = debrisBody(mesh, vel, ang); }
    debris.push(d);
    const cap = W.phys ? 170 : 260;
    while (debris.length > cap) { const i = debris.findIndex((x) => !x.keep); if (i < 0) break; removeDebris(i); }
  }
  function removeDebris(i) { const d = debris[i]; scene.remove(d.mesh); if (d.body) PH.remove(d.body); debris.splice(i, 1); }
  function updateDebris(dt) {
    for (let i = debris.length - 1; i >= 0; i--) {
      const d = debris[i];
      d.life -= dt;
      if (d.body) {
        if (d.life < 0.6) d.mesh.scale.copy(d.s0).multiplyScalar(Math.max(0.01, d.life / 0.6));
        if (d.life <= 0) removeDebris(i);
        continue;
      }
      if (!d.rest) {
        d.vel.y -= 20 * dt;
        d.mesh.position.addScaledVector(d.vel, dt);
        d.mesh.rotation.x += d.ang.x * dt; d.mesh.rotation.y += d.ang.y * dt; d.mesh.rotation.z += d.ang.z * dt;
        const g = W.heightAt(d.mesh.position.x, d.mesh.position.z) + d.half;
        if (d.mesh.position.y < g) {
          d.mesh.position.y = g;
          d.vel.y *= -0.28; d.vel.x *= 0.55; d.vel.z *= 0.55; d.ang.multiplyScalar(0.5);
          if (Math.abs(d.vel.y) < 1.2 && Math.hypot(d.vel.x, d.vel.z) < 0.8) d.rest = true;
        }
      }
      if (d.life < 0.6) d.mesh.scale.copy(d.s0).multiplyScalar(Math.max(0.01, d.life / 0.6));
      if (d.life <= 0) { scene.remove(d.mesh); debris.splice(i, 1); }
    }
  }

  // ======================================================================
  //  壊せる地形
  // ======================================================================
  function makeMaterials() {
    rockMat = new THREE.MeshStandardMaterial({ color: 0x8a8578, roughness: 0.95, flatShading: true });
    brickMat = new THREE.MeshStandardMaterial({ color: 0xa08f7c, roughness: 0.9, flatShading: true });
    const woodTex = FX.canvasTex(128, 128, (g, w) => {
      g.fillStyle = '#9a6a3a'; g.fillRect(0, 0, w, w);
      for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#8a5c30' : '#a87444'; g.fillRect(0, i * 32 + 2, w, 28); }
      g.strokeStyle = '#4a2e14'; g.lineWidth = 8; g.strokeRect(4, 4, w - 8, w - 8);
      g.beginPath(); g.moveTo(8, 8); g.lineTo(w - 8, w - 8); g.stroke();
      for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(60,30,10,${rand(0.05, 0.2)})`; g.fillRect(rand(0, w), rand(0, w), rand(4, 18), 1); }
    });
    woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.8 });
    pillarMat = new THREE.MeshStandardMaterial({ color: 0x5d6380, roughness: 0.9, flatShading: true });
    propRockMat = rockMat;
    const AS = MG.Assets;
    // 第30版: 石壁の 1 つ（1.46×0.72m）に、切り石の模様（1 枚 1.6m 四方）がほぼ実寸で乗るようにする
    if (AS && AS.texInfo('block')) brickMat = new THREE.MeshStandardMaterial({ map: AS.tex('block', { rx: 0.92, ry: 0.45 }), color: 0xe6dccb, roughness: 0.9 });
    if (AS && AS.modelInfo('rock2')) propRockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, color: 0xd8d2c8 });
  }
  // 壊せる岩の形: 自然物ガチャの丸い岩（なければ、でこぼこの多面体）。中心が原点で、半径 r ほど
  function rockGeometry(r, st) {
    const AS = MG.Assets;
    if (AS && AS.modelInfo('rock2')) return AS.rockGeometry('rock2', r * 1.05, st || [1, 1.25, 1]);
    const geo = new THREE.IcosahedronGeometry(r, 1); const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) { const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i); const k = 0.8 + prand(vx.toFixed(3) * 1, vy.toFixed(3) * 1, vz.toFixed(3) * 1) * 0.35; pos.setXYZ(i, vx * k, vy * k * 0.8, vz * k); }
    geo.computeVertexNormals();
    return geo;
  }

  // 地形1つ分の物体を作る（レンガ・木箱は眠った状態の動く物体、岩・薄い壁は動かない物体）
  function makeBody(o) {
    const m = o.mesh; m.updateMatrixWorld();
    if (o.kind === 'brick') o.body = PH.box(m.position, m.quaternion, 0.73, 0.36, 0.4, { mesh: m, sleep: true, friction: 0.8, restitution: 0.05, tag: 'brick' });
    else if (o.kind === 'crate') o.body = PH.box(m.position, m.quaternion, o.size / 2, o.size / 2, o.size / 2, { mesh: m, sleep: true, friction: 0.6, tag: 'crate' });
    else if (o.kind === 'rock') o.body = PH.convex(m.position, m.quaternion, m.geometry, m.scale, { static: true });
    else if (o.kind === 'slab') o.body = PH.box(m.position, m.quaternion, LANE.w / 2, LANE.h / 2, LANE.t / 2 + 0.08, { static: true });
  }
  function pillarBodies(p) {
    (p.bodies || []).forEach((b) => PH.remove(b));
    p.bodies = W.phys ? p.parts.map((pt) => PH.cylinder(pt.m.position, pt.m.quaternion, pt.half, pt.half > 0.5 ? 1.12 : 1.3, { static: true })) : [];
  }
  W.enablePhysics = function () {
    if (!PH.ready || W.phys) return false;
    W.phys = true;
    PH.setGround(W.heightAt, G_SIZE);
    props.forEach((o) => { if (o.alive) makeBody(o); });
    pillars.forEach((p) => { if (p.alive) pillarBodies(p); });
    return true;
  };
  const isDynamicProp = (o) => o.kind === 'brick' || o.kind === 'crate';
  // 爆風で、動く地形（レンガ・木箱）を押し飛ばす
  function blastPush(o, p, radius, dmg) {
    if (!W.phys || !o.body || !o.body.alive || !isDynamicProp(o)) return;
    const c = o.mesh.position, d = c.distanceTo(p);
    if (d > radius * 1.25) return;
    const k = Math.min(14, (dmg / 25) * (1 - d / (radius * 1.25)) * 6 + 2);
    const dir = c.clone().sub(p); if (dir.lengthSq() < 1e-4) dir.set(0, 1, 0); dir.normalize();
    PH.kick(o.body, { x: dir.x * k, y: Math.abs(dir.y) * k * 0.6 + k * 0.35, z: dir.z * k }, { x: rand(-4, 4), y: rand(-4, 4), z: rand(-4, 4) });
  }

  function addProp(o) {
    o.alive = true; o.maxHp = o.hp; o.respawn = 0;
    o.home = { pos: o.mesh.position.clone(), rot: o.mesh.rotation.clone(), scale: o.mesh.scale.clone() };
    scene.add(o.mesh);
    props.push(o);
    return o;
  }

  let wallCount = 0;
  const walls = [];
  function buildWall(x0, z0, len, rows, rotY) {
    const wall = { id: wallCount++, bricks: [], respawnAt: 0 };
    walls.push(wall);
    const bw = 1.5, bh = 0.75, bd = 0.8;
    const geo = new THREE.BoxGeometry(bw - 0.04, bh - 0.03, bd);
    const dir = new V3(Math.cos(rotY), 0, -Math.sin(rotY));
    const n = Math.floor(len / bw);
    const grid = [];
    for (let r = 0; r < rows; r++) {
      grid[r] = [];
      const off = r % 2 ? bw / 2 : 0;
      const cnt = r % 2 ? n - 1 : n;
      for (let c = 0; c < cnt; c++) {
        const along = off + c * bw + bw / 2;
        const m = new THREE.Mesh(geo, brickMat);
        m.position.set(x0 + dir.x * along, bh / 2 + r * bh, z0 + dir.z * along);
        m.rotation.y = rotY;
        const shade = 0.85 + prand(along, r, x0) * 0.3;
        m.material = brickMat;
        m.scale.set(1, 1, 1);
        const p = addProp({ mesh: m, kind: 'brick', hp: 30, r: 0.62, col: 0.75, along, row: r, shade, wall });
        wall.bricks.push(p);
        grid[r].push(p);
      }
    }
    // 上の段は、下の段のレンガに支えられている
    for (let r = 1; r < rows; r++) grid[r].forEach((p) => { p.support = grid[r - 1].filter((q) => Math.abs(q.along - p.along) < bw * 0.99); });
  }

  function buildRock(x, z, r) {
    const st = [0.9 + prand(x, z, 1) * 0.25, 1.1 + prand(x, z, 2) * 0.35, 0.9 + prand(x, z, 3) * 0.25];
    const m = new THREE.Mesh(rockGeometry(r, st), propRockMat);
    m.position.set(x, r * 0.55, z);
    m.rotation.y = rand(0, Math.PI * 2);
    addProp({ mesh: m, kind: 'rock', hp: 55 * r, r: r * 0.9, col: r * 0.85, size: r, stretch: st });
  }

  function buildCrate(x, z, y, s) {
    s = s || 1.1;
    const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), woodMat);
    m.position.set(x, (y || 0) + s / 2, z);
    m.rotation.y = rand(-0.4, 0.4);
    const p = addProp({ mesh: m, kind: 'crate', hp: 22, r: s * 0.7, col: s * 0.6, size: s });
    return p;
  }

  function buildProps() {
    buildWall(-21, -12, 16.5, 3, 0);
    buildWall(4.5, -12, 16.5, 3, 0);
    buildWall(-27, 10, 13.5, 2, Math.PI / 2);
    buildWall(27, 10, 13.5, 2, Math.PI / 2);
    [[-22, -22, 2.2], [24, -24, 2.6], [-33, 4, 1.8], [34, 2, 2.0], [-14, 26, 1.6], [16, 28, 2.2], [0, -30, 3], [-40, -14, 2.4], [30, -34, 1.8], [-6, -24, 1.3], [7, -25, 1.5]].forEach(([x, z, r]) => buildRock(x, z, r));
    const c1 = buildCrate(-19, 7); buildCrate(-17.7, 7.3); const top = buildCrate(-18.4, 7.1, 1.1); top.support = [c1];
    const c2 = buildCrate(19, 8); buildCrate(20.3, 7.4); const top2 = buildCrate(19.6, 7.7, 1.1); top2.support = [c2];
    buildCrate(-9, -17); buildCrate(-7.7, -16.6);
    buildCrate(9, -17.5); buildCrate(10.3, -17.2, 0, 0.9);
    buildPierceLane();
  }

  // ---- 貫通テスト場: 番号つきの薄い岩壁を縦に並べる ----
  const LANE = { x: 42, start: 15, slabs: [7, 3, -1, -5, -9, -13], target: -19, w: 5, h: 3.6, t: 0.5 };
  W.LANE = LANE;
  function labelSprite(text, w, h, opts) {
    opts = opts || {};
    const tex = FX.canvasTex(256, Math.round(256 * h / w), (g, cw, ch) => {
      g.fillStyle = opts.bg || 'rgba(10,14,40,0.85)';
      const r = 24; g.beginPath(); g.moveTo(r, 0); g.arcTo(cw, 0, cw, ch, r); g.arcTo(cw, ch, 0, ch, r); g.arcTo(0, ch, 0, 0, r); g.arcTo(0, 0, cw, 0, r); g.fill();
      g.strokeStyle = opts.border || '#ffd36b'; g.lineWidth = 8; g.stroke();
      g.fillStyle = opts.color || '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const lines = String(text).split('\n');
      const fs = opts.size || Math.round(ch * 0.55 / lines.length);
      g.font = `bold ${fs}px "Yu Gothic UI", "Hiragino Sans", sans-serif`;
      lines.forEach((ln, i) => g.fillText(ln, cw / 2, ch / 2 + (i - (lines.length - 1) / 2) * fs * 1.15));
    });
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    sp.scale.set(w, h, 1);
    return sp;
  }
  function slabGeometry() {
    const geo = new THREE.BoxGeometry(LANE.w, LANE.h, LANE.t, 6, 4, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const j = prand(x.toFixed(2) * 1, y.toFixed(2) * 1, 3.1);
      const edgeX = Math.abs(Math.abs(x) - LANE.w / 2) < 0.01, top = Math.abs(y - LANE.h / 2) < 0.01;
      pos.setXYZ(i, x + (edgeX ? (j - 0.5) * 0.3 : 0), y + (top ? (j - 0.5) * 0.35 : 0), z * (0.8 + j * 0.45));
    }
    geo.computeVertexNormals();
    return geo;
  }
  function buildPierceLane() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x8d8579, roughness: 0.95, flatShading: true });
    LANE.slabs.forEach((z, i) => {
      const m = new THREE.Mesh(slabGeometry(), mat);
      m.position.set(LANE.x, LANE.h / 2, z);
      const o = addProp({ mesh: m, kind: 'slab', hp: 70, r: 2.6, col: 0, size: 1.3, index: i + 1, respawnTime: 12 });
      o.label = labelSprite(String(i + 1), 0.9, 0.9, { size: 150 });
      o.label.position.set(LANE.x, LANE.h + 0.75, z);
      scene.add(o.label);
    });
    // 結果の掲示板（射撃位置の横）
    const bc = document.createElement('canvas'); bc.width = 512; bc.height = 256;
    const btex = new THREE.CanvasTexture(bc); btex.encoding = THREE.sRGBEncoding;
    const board = new THREE.Sprite(new THREE.SpriteMaterial({ map: btex, transparent: true, depthWrite: false }));
    board.scale.set(4.4, 2.2, 1); board.position.set(LANE.x - LANE.w / 2 - 2.6, 2.6, LANE.start - 3);
    decorP.add(board);
    W.pierceBoard = { canvas: bc, tex: btex, sprite: board, last: null };
    W.setPierceBoard(null);
    // 通路の線
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.35, depthWrite: false });
    [-LANE.w / 2 - 0.3, LANE.w / 2 + 0.3].forEach((dx) => {
      const ln = new THREE.Mesh(new THREE.PlaneGeometry(0.12, LANE.start - LANE.target + 3), lineMat);
      ln.rotation.x = -Math.PI / 2; ln.position.set(LANE.x + dx, 0.05, (LANE.start + LANE.target) / 2); decorP.add(ln);
    });
  }

  // 掲示板に、前回つらぬいた枚数を書く（n = null で案内だけ）
  W.setPierceBoard = function (n, name) {
    const b = W.pierceBoard; if (!b) return;
    b.last = n;
    const g = b.canvas.getContext('2d'), w = b.canvas.width, h = b.canvas.height;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(10,14,40,0.9)'; g.beginPath(); g.roundRect ? g.roundRect(4, 4, w - 8, h - 8, 28) : g.rect(4, 4, w - 8, h - 8); g.fill();
    g.strokeStyle = '#ffd36b'; g.lineWidth = 8; g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#c8cbe8';
    g.font = 'bold 34px "Yu Gothic UI", "Hiragino Sans", sans-serif';
    g.fillText(n == null ? '貫通テストの結果' : '前回の結果', w / 2, 48);
    if (n == null) {
      g.fillStyle = '#ffffff'; g.font = 'bold 40px "Yu Gothic UI", sans-serif';
      g.fillText('奥へ撃つと、ここに', w / 2, 118); g.fillText('つらぬいた枚数が出ます', w / 2, 172);
    } else {
      const all = n >= LANE.slabs.length;
      g.fillStyle = all ? '#5dff9a' : n > 0 ? '#ffd36b' : '#ff9a6a';
      g.font = 'bold 96px "Yu Gothic UI", sans-serif';
      g.fillText(all ? '全6枚 貫通！' : n + ' 枚 貫通', w / 2, 132);
      if (name) { g.fillStyle = '#c8cbe8'; g.font = '30px "Yu Mincho", serif'; g.fillText(String(name).slice(0, 16), w / 2, 206); }
    }
    b.tex.needsUpdate = true;
  };
  W.isLaneSlab = (o) => !!o && o.kind === 'slab';

  // 薄い壁（slab）は箱、それ以外は球として当たりを調べる
  function slabBox(o, pad) {
    const c = o.mesh.position;
    return { minX: c.x - LANE.w / 2 - pad, maxX: c.x + LANE.w / 2 + pad, minY: c.y - LANE.h / 2 - pad, maxY: c.y + LANE.h / 2 + pad, minZ: c.z - LANE.t / 2 - pad, maxZ: c.z + LANE.t / 2 + pad };
  }
  function inBox(p, b) { return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && p.z >= b.minZ && p.z <= b.maxZ; }
  function rayBox(o, d, b) {
    let t0 = 0, t1 = Infinity;
    for (const ax of ['x', 'y', 'z']) {
      const mn = b['min' + ax.toUpperCase()], mx = b['max' + ax.toUpperCase()];
      if (Math.abs(d[ax]) < 1e-9) { if (o[ax] < mn || o[ax] > mx) return null; continue; }
      let a = (mn - o[ax]) / d[ax], c = (mx - o[ax]) / d[ax];
      if (a > c) { const s = a; a = c; c = s; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      if (t0 > t1) return null;
    }
    return t0;
  }
  function raySphere(o, d, c, r) {
    const oc = c.clone().sub(o); const tca = oc.dot(d); if (tca < 0) return null;
    const d2 = oc.lengthSq() - tca * tca; if (d2 > r * r) return null;
    const t = tca - Math.sqrt(r * r - d2); return t > 0 ? t : null;
  }
  function distToProp(o, p) {
    if (o.kind !== 'slab') return o.mesh.position.distanceTo(p) - o.r;
    const b = slabBox(o, 0);
    const q = new V3(Math.max(b.minX, Math.min(p.x, b.maxX)), Math.max(b.minY, Math.min(p.y, b.maxY)), Math.max(b.minZ, Math.min(p.z, b.maxZ)));
    return q.distanceTo(p);
  }
  // 線分 a→b にかかる地形を、近い順に返す（光線の貫通に使う）
  W.propsOnSegment = function (a, b, owner) {
    const d = b.clone().sub(a); const len = d.length(); d.normalize();
    const out = [];
    if (owner !== undefined) { const bh = W.barrierOnSegment(a, b, 0, owner); if (bh) out.push({ prop: bh.barrier, t: bh.t, barrier: true }); }
    for (const o of props) {
      if (!o.alive) continue;
      const t = o.kind === 'slab' ? rayBox(a, d, slabBox(o, 0)) : raySphere(a, d, o.mesh.position, o.r);
      if (t != null && t <= len) out.push({ prop: o, t });
    }
    for (const p of pillars) {
      if (!p.alive) continue;
      let best = null;
      for (const y of [1.2, 3.5, 5.8]) { const t = raySphere(a, d, new V3(p.x, y, p.z), 1.3); if (t != null && (best == null || t < best)) best = t; }
      if (best != null && best <= len) out.push({ prop: p, t: best, pillar: true });
    }
    for (const so of solids) { const t = solidRay(a, d, so); if (t != null && t <= len) out.push({ prop: so, t, solid: true }); }
    return out.sort((x, y) => x.t - y.t);
  };
  // 壁をつらぬいたときの見た目（ダメージなし）
  W.scratch = function (o, from) {
    if (!o || !o.mesh || o.solid) return;
    o.shake = 0.12;
    FX.emit(from, { count: 22, c1: '#77706a', c2: '#d8d0c0', speed: 6, up: 2, gravity: 14, drag: 0.6, life: 0.9, size: 0.22 });
    FX.emit(from, { count: 10, c1: '#8a7a68', c2: '#c9b9a0', speed: 1.5, life: 1.2, size: 1.1, alpha: 0.35, drag: 1.5 });
  };
  W.damageProp = function (o, dmg, from) {
    if (!o || !o.alive || o.parts || o.solid) return;
    o.hp -= dmg;
    if (o.hp <= 0) destroyProp(o, from); else chip(o, from);
  };

  // 外周の石柱
  let drumGeo, capGeo, lampGeo;
  function buildPillars() {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      buildPillarAt(Math.cos(a) * (ARENA + 6), Math.sin(a) * (ARENA + 6), i, i % 2 ? '#7fd8ff' : '#c08bff');
    }
  }
  function buildPillarAt(x, z, i, colr) {
    if (!drumGeo) { drumGeo = new THREE.CylinderGeometry(1.05, 1.15, 2.3, 8); capGeo = new THREE.CylinderGeometry(1.5, 1.1, 0.7, 8); lampGeo = new THREE.IcosahedronGeometry(0.45, 0); }
    {
      const p = { x, z, hp: 160, maxHp: 160, alive: true, parts: [], lamp: null, glow: null, respawn: 0, rise: 1, ph: i };
      const mk = () => {
        p.parts = [];
        for (let k = 0; k < 3; k++) { const d = new THREE.Mesh(drumGeo, pillarMat); d.position.set(x, 1.15 + k * 2.3, z); d.rotation.y = k * 0.3; scene.add(d); p.parts.push({ m: d, half: 1.15 }); }
        const cap = new THREE.Mesh(capGeo, pillarMat); cap.position.set(x, 7.25, z); scene.add(cap); p.parts.push({ m: cap, half: 0.35 });
        p.lamp = new THREE.Mesh(lampGeo, new THREE.MeshBasicMaterial({ color: colr })); p.lamp.position.set(x, 8.4, z); scene.add(p.lamp);
        if (!p.glow) { p.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: FX.glowTex, color: colr, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })); p.glow.scale.setScalar(4.5); scene.add(p.glow); lamps.push(p); }
        p.glow.visible = true; p.glow.position.copy(p.lamp.position);
      };
      p.build = mk;
      mk();
      pillars.push(p);
    }
  }

  // ======================================================================
  //  ステージ（練習場 / 闘技場）
  // ======================================================================
  const ARENA_R = 40;          // 闘技場の壁の内側の半径
  W.ARENA_R = ARENA_R;
  W.stage = 'practice';
  W.bound = () => (W.stage === 'arena' ? ARENA_R - 1.2 : W.stage === 'dungeon' ? 200 : W.stage === 'field' ? FIELD_R : ARENA); // 動ける範囲（半径。ダンジョンは壁で囲まれている）
  const stash = {};            // しまってあるステージの、壊せる地形・柱・壁
  const decor = {};            // ステージごとの飾り
  const groundTex = {};        // ステージごとの地面の模様
  const fires = [];            // 闘技場のかがり火

  function stashStage(name) {
    const s = { props: props.splice(0), pillars: pillars.splice(0), walls: walls.splice(0) };
    s.props.forEach((o) => { scene.remove(o.mesh); if (o.label) o.label.visible = false; if (o.body) { PH.remove(o.body); o.body = null; } });
    s.pillars.forEach((p) => {
      (p.bodies || []).forEach((b) => PH.remove(b)); p.bodies = [];
      p.parts.forEach((pt) => scene.remove(pt.m)); p.parts = [];
      if (p.lamp) scene.remove(p.lamp);
      if (p.glow) p.glow.visible = false;
      p.vanish = null;
    });
    stash[name] = s;
  }
  function unstashStage(name) {
    const s = stash[name]; delete stash[name];
    props.push(...s.props); pillars.push(...s.pillars); walls.push(...s.walls);
    props.forEach((o) => { o.body = null; restoreProp(o); });
    pillars.forEach((p) => { restorePillar(p); p.rise = 1; });
    walls.forEach((w) => (w.respawnAt = 0));
  }
  function applyGround(name) {
    const t = groundTex[name]; if (!t) return;
    groundMat.map = t.inner; outerMat.map = t.outer;
    groundMat.needsUpdate = true; outerMat.needsUpdate = true;
  }
  // ======================================================================
  //  固い壁（第26版）: 村の建物とダンジョンの壁。壊れず、プレイヤー・弾・光線・ねらいを止める。
  //  向きのそろった箱 { x, z, hx, hz, y0, y1, solid: true }。ステージごとに一覧を持つ
  // ======================================================================
  const stageSolids = { town: [], dungeon: [], field: [] };
  let solids = [];
  W.solidList = () => solids;
  function addSolid(list, x, z, hx, hz, y1, y0) {
    const s = { x, z, hx, hz, y0: y0 || 0, y1, solid: true, alive: true, kind: 'solid' };
    list.push(s);
    return s;
  }
  const solidBox = (s, pad) => ({ minX: s.x - s.hx - pad, maxX: s.x + s.hx + pad, minY: s.y0 - pad, maxY: s.y1 + pad, minZ: s.z - s.hz - pad, maxZ: s.z + s.hz + pad });
  function solidRay(o, d, s) {
    // 箱と半直線の交わり（入る点までの距離）
    const b = solidBox(s, 0); let t0 = -Infinity, t1 = Infinity;
    for (const [oo, dd, mn, mx] of [[o.x, d.x, b.minX, b.maxX], [o.y, d.y, b.minY, b.maxY], [o.z, d.z, b.minZ, b.maxZ]]) {
      if (Math.abs(dd) < 1e-9) { if (oo < mn || oo > mx) return null; continue; }
      let a = (mn - oo) / dd, c = (mx - oo) / dd; if (a > c) [a, c] = [c, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, c); if (t0 > t1) return null;
    }
    if (t1 < 0) return null;
    return Math.max(0, t0);
  }
  // 2 点の間に固い壁があるか（敵の見通しなど）。あればその距離
  W.solidOnSegment = function (a, b) {
    const d = b.clone().sub(a), len = d.length(); if (len < 1e-6) return null; d.multiplyScalar(1 / len);
    let best = null;
    for (const s of solids) { const t = solidRay(a, d, s); if (t != null && t <= len && (best == null || t < best)) best = t; }
    return best;
  };

  // ======================================================================
  //  村（第26版）: 神殿・杖の店・ダンジョンの門・練習場の門と、噴水の広場
  // ======================================================================
  W.SPOTS = {
    town: [
      { id: 'temple', label: '神殿', x: 0, z: -25, r: 4.5, hint: '神殿に入る（レベルと能力を見る）' },
      { id: 'shop', label: '杖の店', x: 23.5, z: -4, r: 4.5, hint: '杖の店に入る' },
      // 第33版: ダンジョンと練習場は、門のポータルに触れると入る（touch: 体がこの範囲に入ったら移動する）
      { id: 'dungeon', label: 'ダンジョン', x: -24, z: -4, r: 4.5, hint: 'ダンジョンに挑む', touch: { x: -35.6, z: -4, hx: 1.1, hz: 2.2 } },
      { id: 'practice', label: '練習場', x: 0, z: 30, r: 4.5, hint: '練習場へ行く', touch: { x: 0, z: 37, hx: 2.4, hz: 0.7 } },
      // 第52版: 草原の門（北東）。触れると、ひとりなら草原へ、パーティーなら編成の画面を開く
      { id: 'field', label: '草原の門', x: 29.5, z: -36, r: 4.5, hint: '草原で天の魔導王に挑む', touch: { x: 33.8, z: -36, hx: 1.1, hz: 2.2 } },
    ],
    practice: [{ id: 'town', label: '村', x: 0, z: 46, r: 4.5, hint: '村へ戻る', touch: { x: 0, z: 49.5, hx: 2.6, hz: 0.8 } }],
  };
  W.TOWN_SPAWN = [0, 12, 0];
  W.TEMPLE_SPAWN = [0, -20, Math.PI];
  W.PRACTICE_SPAWN = [0, 40, 0];
  // 看板（第27版）: 文字を描いた板。posts を付けると、2 本の柱で立つ立て看板になる
  W.signs = { town: 0, dungeon: 0, practice: 0 };
  function makeSignboard(text, o) {
    o = o || {};
    W.signs[signStage] = (W.signs[signStage] || 0) + 1;
    const w = o.w || 4, h = o.h || 1.4, g = new THREE.Group();
    const tex = FX.canvasTex(512, Math.round(512 * h / w), (c, cw, ch) => {
      const grd = c.createLinearGradient(0, 0, 0, ch);
      grd.addColorStop(0, o.bg || '#1d2a4a'); grd.addColorStop(1, o.bg2 || o.bg || '#101830');
      c.fillStyle = grd; c.fillRect(0, 0, cw, ch);
      c.strokeStyle = o.border || '#e8c06a'; c.lineWidth = Math.max(6, ch * 0.05); c.strokeRect(c.lineWidth / 2, c.lineWidth / 2, cw - c.lineWidth, ch - c.lineWidth);
      c.textAlign = 'center'; c.textBaseline = 'middle';
      const main = Math.round(ch * (o.sub ? 0.46 : 0.58));
      c.fillStyle = o.color || '#fff4d8';
      c.font = `bold ${main}px "Yu Gothic UI", "Hiragino Sans", sans-serif`;
      c.fillText(text, cw / 2, o.sub ? ch * 0.42 : ch * 0.53);
      if (o.sub) { c.fillStyle = o.subColor || '#e8c06a'; c.font = `bold ${Math.round(ch * 0.2)}px "Segoe UI", sans-serif`; c.fillText(o.sub, cw / 2, ch * 0.8); }
    });
    const faceMat = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: o.glow == null ? 0.45 : o.glow, roughness: 0.6 });
    const backMat = new THREE.MeshStandardMaterial({ color: 0x2a2a30, roughness: 0.8 });
    const board = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.14), [backMat, backMat, backMat, backMat, faceMat, faceMat]);
    board.position.y = (o.posts || 0) + h / 2;
    g.add(board);
    if (o.posts) {
      const pm = new THREE.MeshStandardMaterial({ color: o.postColor || 0x3a3a42, roughness: 0.6, metalness: 0.4 });
      [-1, 1].forEach((sd) => { const p = new THREE.Mesh(new THREE.BoxGeometry(0.14, o.posts + h * 0.6, 0.14), pm); p.position.set(sd * (w / 2 - 0.25), (o.posts + h * 0.6) / 2, -0.12); g.add(p); });
    }
    if (o.lamp !== false && o.posts) { const gl = FX.glowSprite('#ffe9b0', w * 0.9); gl.position.set(0, o.posts + h + 0.2, 0.4); gl.material = gl.material.clone(); gl.material.opacity = 0.35; g.add(gl); }
    return g;
  }
  let townWinMats = []; // 夜に明かりがともる窓（applyTime で明るさを変える）
  let castleMat = null; // 遠くの城（第34版）
  let signStage = 'practice'; // 今作っている看板が、どのステージのものか（動作確認用に数える）
  // ======================================================================
  //  村（第28版）: 中世ヨーロッパ風。草地と土の小道、石畳の広場と井戸、木組みの家、礼拝堂（神殿）、
  //  杖の店、岩山の洞窟（ダンジョンの入口）、練習場の木の門、畑と柵、風車、森
  // ======================================================================
  const WOOD_SIGN = { bg: '#7a5230', bg2: '#5a3a1e', border: '#3a2410', color: '#fff3dc', subColor: '#ffd890', postColor: 0x5a3a1e };
  const townAnim = [];
  // 木組みの家の壁（白いしっくいに、こげ茶の柱と梁）
  let timberTex = null;
  function timberTexture() {
    if (timberTex) return timberTex;
    timberTex = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#e8dcc4'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 1400; i++) { const v = rand(200, 240) | 0; c.fillStyle = `rgba(${v},${(v * 0.95) | 0},${(v * 0.85) | 0},${rand(0.1, 0.35)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 4), rand(1, 4)); }
      c.fillStyle = '#4a3020';
      c.fillRect(0, 0, w, 14); c.fillRect(0, w - 14, w, 14); c.fillRect(0, w / 2 - 7, w, 14);
      c.fillRect(0, 0, 14, w); c.fillRect(w - 14, 0, 14, w); c.fillRect(w / 2 - 7, 0, 14, w);
      c.lineWidth = 11; c.strokeStyle = '#4a3020';
      c.beginPath(); c.moveTo(14, w / 2); c.lineTo(w / 2, 14); c.moveTo(w / 2, w / 2); c.lineTo(w - 14, w - 14); c.stroke();
    });
    timberTex.wrapS = timberTex.wrapT = THREE.RepeatWrapping;
    return timberTex;
  }
  let roofTexC = null;
  function roofTexture() {
    if (roofTexC) return roofTexC;
    roofTexC = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#7a3424'; c.fillRect(0, 0, w, w);
      for (let r = 0; r < 16; r++) for (let k = 0; k < 9; k++) {
        const x = k * 32 + (r % 2) * 16 - 16, y = r * 16, v = rand(0.8, 1.15);
        c.fillStyle = `rgb(${(150 * v) | 0},${(62 * v) | 0},${(42 * v) | 0})`; c.beginPath(); c.ellipse(x + 16, y + 10, 15, 9, 0, 0, Math.PI); c.fill();
        c.strokeStyle = 'rgba(40,14,8,0.6)'; c.lineWidth = 1.5; c.stroke();
      }
    });
    roofTexC.wrapS = roofTexC.wrapT = THREE.RepeatWrapping;
    return roofTexC;
  }
  // 第30版: 箱の 6 面それぞれに、面の大きさ（m）÷ 模様 1 枚の大きさ（tw×th m）だけ模様をくり返す
  function tileBox(geo, w, h, d, tw, th) {
    const uv = geo.attributes.uv, faces = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * faces[f][0] / tw, uv.getY(i) * faces[f][1] / th); }
    return geo;
  }
  function tileCyl(geo, r, h, tw, th) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(2 * Math.PI * r / tw)), uv.getY(i) * h / th); return geo; }
  // 三角の屋根（切妻）: 幅 w・奥行き d・高さ h。棟は奥行きの向き
  function gableRoof(w, d, h, mat) {
    const sh = new THREE.Shape(); sh.moveTo(-w / 2 - 0.4, 0); sh.lineTo(w / 2 + 0.4, 0); sh.lineTo(0, h); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: d + 0.8, bevelEnabled: false });
    geo.translate(0, 0, -(d + 0.8) / 2);
    const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.25, uv.getY(i) * 0.25);
    return new THREE.Mesh(geo, mat);
  }
  // 第30版: 森の木（イチョウ・シラカバ）をまわりに、村の中にも数本。ツツジ・ツバキの低木と丸い岩も置く
  // S: 固い壁の一覧（村だけ。練習場は null）/ near: 中の木の場所 / skip(x, z): 置かない場所 / 戻り値: 置いた木の数
  function plantTrees(g, S, rr, near, skip, ring) {
    const AS = MG.Assets, big = { tree1: [], tree2: [] }, bush = { tree3: [], tree4: [] }, rocks = [];
    ring = ring || [47, 32, 95];
    const leafTint = () => new THREE.Color(0.82 + rr() * 0.3, 0.88 + rr() * 0.22, 0.78 + rr() * 0.22);
    const tree = (x, z, h) => { const kind = rr() < 0.55 ? 'tree2' : 'tree1'; big[kind].push({ x, z, s: h / AS.modelInfo(kind).height, ry: rr() * 6.28, tint: leafTint(), y: -0.1 }); if (S) addSolid(S, x, z, 0.4, 0.4, 7); };
    for (let i = 0; i < ring[2]; i++) {
      const a = rr() * Math.PI * 2, r = ring[0] + rr() * ring[1], x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (skip && skip(x, z)) continue;
      tree(x, z, 9 + rr() * 6);
    }
    near.forEach(([x, z]) => tree(x, z, 8 + rr() * 2.5));
    if (S) {
      // 広場のふち（道のあいだ）にツツジ、礼拝堂の前と練習場の門の左右・杖の店の前にツバキ、柵ぞいにツツジ
      for (let k = 0; k < 8; k++) { const a = ((k + 0.5) / 8) * Math.PI * 2; bush.tree3.push({ x: Math.cos(a) * 10.9, z: -4 + Math.sin(a) * 10.9, s: 1.15 + rr() * 0.3, ry: rr() * 6.28, tint: leafTint() }); }
      [[-4.6, -26.2], [-6.4, -26.4], [6.4, -26.4], [-5, 35.6], [5, 35.6]].concat(W.townBldg ? [[24.2, -10.4], [24.2, 2.4]] : [[27.2, -9.6], [27.2, 2.2]]).forEach(([x, z]) => { bush.tree4.push({ x, z, s: 0.85 + rr() * 0.25, ry: rr() * 6.28, tint: leafTint() }); addSolid(S, x, z, 0.6, 0.6, 2.4); });
      [-9, -14, -19, -25, 9, 14, 25].forEach((x) => bush.tree3.push({ x, z: 35.8, s: 1 + rr() * 0.4, ry: rr() * 6.28, tint: leafTint() }));
      bush.tree3.forEach((b) => addSolid(S, b.x, b.z, 0.55, 0.55, 1.2));
    }
    // 丸い岩（森のはし）
    for (let i = 0; i < 16; i++) {
      const a = rr() * Math.PI * 2, r = ring[0] - 6 + rr() * 12, x = Math.cos(a) * r, z = Math.sin(a) * r;
      if ((skip && skip(x, z)) || (S && x < -32 && Math.abs(z + 4) < 16)) continue;
      const sc = 0.8 + rr() * 1.2; rocks.push({ x, z, s: sc, ry: rr() * 6.28, y: -0.15 * sc });
      if (S) addSolid(S, x, z, 1.0 * sc, 0.85 * sc, 1.2 * sc);
    }
    let n = 0;
    Object.entries(big).forEach(([k, l]) => { AS.instances(k, l, g); n += l.length; });
    if (AS.modelInfo('tree3') && AS.modelInfo('tree4')) Object.entries(bush).forEach(([k, l]) => { AS.instances(k, l, g); n += l.length; });
    if (AS.modelInfo('rock2')) AS.instances('rock2', rocks, g);
    return n;
  }
  function buildTown() {
    signStage = 'town';
    const g = new THREE.Group(); decor.town = g; scene.add(g);
    const S = stageSolids.town;
    // 地面: 草地
    const grass = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#4a7a34'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 4200; i++) { const v = rand(0.75, 1.25); c.fillStyle = `rgba(${(70 * v) | 0},${(120 * v) | 0},${(48 * v) | 0},${rand(0.25, 0.6)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 2), rand(2, 5)); }
      for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(${rand(200, 255) | 0},${rand(200, 240) | 0},${rand(120, 200) | 0},0.7)`; c.fillRect(rand(0, w), rand(0, w), 2, 2); }
    });
    grass.wrapS = grass.wrapT = THREE.RepeatWrapping; grass.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const gIn = grass.clone(); gIn.needsUpdate = true; gIn.repeat.set(CH_SIZE / 5, CH_SIZE / 5);
    const gOut = grass.clone(); gOut.needsUpdate = true; gOut.repeat.set(1 / 5, 1 / 5);
    groundTex.town = { inner: gIn, outer: gOut };
    const AS = MG.Assets, hasTex = !!(AS && AS.texInfo('grass'));
    if (hasTex) groundTex.town = { inner: AS.tex('grass', { rx: 5 }), outer: AS.tex('grass', { rx: 5 / CH_SIZE }) };
    // 第34版: 背景ガチャの建物（教会・洋館・家・城）があれば、それで村を組む
    const useB = !!(AS && AS.bldgInfo && ['church', 'shop', 'house1', 'house2', 'house3'].every((k) => AS.bldgInfo(k)));
    W.townBldg = useB; W.townBuildings = [];
    const M = (o) => new THREE.MeshStandardMaterial(o);
    const box = (w, h, d, m, x, y, z, parent) => { const geo = new THREE.BoxGeometry(w, h, d); if (m.userData.tile) tileBox(geo, w, h, d, m.userData.tile[0], m.userData.tile[1]); const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); (parent || g).add(o); return o; };
    const cyl = (r0, r1, h, m, x, y, z, seg, parent) => { const geo = new THREE.CylinderGeometry(r0, r1, h, seg || 12); if (m.userData.tile) tileCyl(geo, (r0 + r1) / 2, h, m.userData.tile[0], m.userData.tile[1]); const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); (parent || g).add(o); return o; };
    const place = (obj, x, y, z, ry) => { obj.position.set(x, y, z); obj.rotation.y = ry || 0; g.add(obj); return obj; };
    const wood = M({ color: 0x6a4428, roughness: 0.85 }), woodD = M({ color: 0x4a2e1a, roughness: 0.9 });
    let stone = M({ color: 0xb8b0a0, roughness: 0.95, flatShading: true }), stoneD = M({ color: 0x8a8274, roughness: 0.95, flatShading: true });
    let roofM = M({ map: roofTexture(), roughness: 0.85 });
    // 第30版: トーン・マテリアルガチャの模様（コンクリートブロック塀＝切り石、工場の煉瓦、化粧スレートの屋根）
    let brickM = stoneD, chapelRoof = M({ color: 0x4a5266, roughness: 0.8 }), shopRoof = M({ color: 0x2a4a6a, roughness: 0.85 });
    const roofs = [roofM];
    if (hasTex) {
      const tiled = (name, tw, th, o) => { const m = M(Object.assign({ map: AS.tex(name), roughness: 0.92 }, o)); m.userData.tile = [tw, th]; return m; };
      stone = tiled('block', 1.6, 1.6, { color: 0xf2eadc }); stoneD = tiled('block', 1.2, 1.2, { color: 0x8e8676 });
      brickM = tiled('brick', 1.8, 1.5, { color: 0xe8d8d0 });
      const slate = (c) => M({ map: AS.tex('slate', { rx: 4 / 1.82 }), color: c, roughness: 0.75 }); // 屋根の UV は 1 が 4m
      roofM = slate(0xc8c8d0); roofs.length = 0; roofs.push(slate(0xe8a088), slate(0xc8ccd8), slate(0xc89070), slate(0xa8b8c8));
      chapelRoof = slate(0xb8c4e0); shopRoof = slate(0x90b0e0);
    }
    let houseN = 0;
    const winM = M({ color: 0x3a2a18, emissive: 0xffb860, emissiveIntensity: 1, roughness: 0.4 }); townWinMats.push(winM);
    // ---- 土の小道と、石畳の広場 ----
    const dirt = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#8a6a48'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 3000; i++) { const v = rand(0.75, 1.2); c.fillStyle = `rgba(${(140 * v) | 0},${(108 * v) | 0},${(74 * v) | 0},${rand(0.2, 0.5)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 3), rand(1, 3)); }
      for (let i = 0; i < 70; i++) { const v = rand(120, 170) | 0; c.fillStyle = `rgb(${v},${(v * 0.92) | 0},${(v * 0.8) | 0})`; c.beginPath(); c.ellipse(rand(0, w), rand(0, w), rand(2, 5), rand(1.5, 3.5), rand(0, 3), 0, Math.PI * 2); c.fill(); }
    });
    dirt.wrapS = dirt.wrapT = THREE.RepeatWrapping;
    const path = (x0, z0, x1, z1, wid) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      let t; if (hasTex) t = AS.tex('dirt', { m: [wid * 1.3, len * 1.3] }); else { t = dirt.clone(); t.needsUpdate = true; t.repeat.set(wid / 6, len / 6); }
      const m = new THREE.Mesh(new THREE.PlaneGeometry(wid, len), M({ map: t, roughness: 1, transparent: true, opacity: 0.97 }));
      m.rotation.x = -Math.PI / 2; m.rotation.z = -Math.atan2(x1 - x0, z1 - z0);
      m.position.set((x0 + x1) / 2, 0.025, (z0 + z1) / 2); g.add(m);
    };
    path(0, -27, 0, -9, 5); path(0, 1, 0, 37, 5); path(5, -4, 27, -4, 5); path(-5, -4, -29, -4, 5);
    path(0, 37, 0, 46, 4); if (!useB) { path(12, 10, 30, 28, 3); path(-12, 10, -28, 26, 3); }
    const cob = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#6a6460'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 90; i++) { const v = rand(120, 175) | 0; c.fillStyle = `rgb(${v},${(v * 0.96) | 0},${(v * 0.9) | 0})`; c.beginPath(); c.ellipse(rand(0, w), rand(0, w), rand(9, 16), rand(7, 12), rand(0, 3), 0, Math.PI * 2); c.fill(); c.strokeStyle = 'rgba(40,36,32,0.6)'; c.lineWidth = 2; c.stroke(); }
    });
    cob.wrapS = cob.wrapT = THREE.RepeatWrapping; cob.repeat.set(5, 5);
    const plaza = new THREE.Mesh(new THREE.CircleGeometry(10, 40), M({ map: hasTex ? AS.tex('flag', { m: [20, 20] }) : cob, roughness: 0.95 })); plaza.rotation.x = -Math.PI / 2; plaza.position.set(0, 0.03, -4); g.add(plaza);
    // ---- 井戸（広場の真ん中） ----
    cyl(1.5, 1.6, 0.9, hasTex ? brickM : stone, 0, 0.45, -4, 16);
    const water = new THREE.Mesh(new THREE.CircleGeometry(1.25, 20), M({ color: 0x1a3a5a, emissive: 0x0a2040, emissiveIntensity: 0.5, roughness: 0.1 })); water.rotation.x = -Math.PI / 2; water.position.set(0, 0.7, -4); g.add(water);
    [-1, 1].forEach((sd) => box(0.18, 2.4, 0.18, wood, sd * 1.3, 1.5, -4));
    box(2.9, 0.16, 0.18, wood, 0, 2.6, -4);
    const wr = gableRoof(3.2, 2.2, 0.9, roofM); wr.rotation.y = Math.PI / 2; wr.position.set(0, 2.68, -4); g.add(wr);
    cyl(0.22, 0.18, 0.3, woodD, 0, 1.6, -4, 8);
    addSolid(S, 0, -4, 1.6, 1.6, 0.9);
    // ---- 露店（広場のはし） ----
    const stall = (x, z, ry, col) => {
      const s2 = new THREE.Group(); place(s2, x, 0, z, ry);
      box(2.6, 0.9, 1.2, wood, 0, 0.45, 0, s2);
      [[-1.2, -0.5], [1.2, -0.5], [-1.2, 0.5], [1.2, 0.5]].forEach(([a, b]) => box(0.1, 2.3, 0.1, woodD, a, 1.15, b, s2));
      const cloth = M({ color: col, roughness: 0.9, side: THREE.DoubleSide });
      const cv = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.6), cloth); cv.rotation.x = -Math.PI / 2 + 0.25; cv.position.set(0, 2.35, 0); s2.add(cv);
      [0xff8a3a, 0xd83a3a, 0x8ad83a, 0xffd23a].forEach((fc, i) => { const f = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), M({ color: fc, roughness: 0.6 })); f.position.set(-0.9 + i * 0.6, 0.98, 0.1); s2.add(f); });
      addSolid(S, x, z, 1.4, 1.4, 0.9);
    };
    stall(-7.5, -9.5, 0.6, 0xc83a3a); stall(7.5, 1.6, Math.PI + 0.6, 0x3a6ac8);
    // ---- 木組みの家 ----
    const timber = M({ map: timberTexture(), roughness: 0.9 });
    const house = (x, z, ry, w, d, floors) => {
      const h = 3.1 * floors, hg = new THREE.Group(); place(hg, x, 0, z, ry);
      box(w + 0.3, 0.6, d + 0.3, stoneD, 0, 0.3, 0, hg);
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), timber); body.position.y = 0.6 + h / 2; hg.add(body);
      { const uv = body.geometry.attributes.uv; const faces = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]]; for (let f = 0; f < 6; f++) for (let k2 = 0; k2 < 4; k2++) { const i = f * 4 + k2; uv.setXY(i, uv.getX(i) * faces[f][0] / 3, uv.getY(i) * faces[f][1] / 3.1); } }
      const rf = gableRoof(w, d, 2.4 + w * 0.12, roofs[houseN++ % roofs.length]); rf.position.y = 0.6 + h; hg.add(rf);
      if (hasTex) box(0.6, 1.8, 0.6, brickM, w * 0.25, 0.6 + h + 1.6, d * 0.2, hg); else cyl(0.32, 0.32, 1.8, stoneD, w * 0.25, 0.6 + h + 1.6, d * 0.2, 6, hg);
      box(1.1, 2.0, 0.12, woodD, 0, 1.6, d / 2 + 0.04, hg);
      const lamp = FX.glowSprite('#ffc070', 1.6); lamp.position.set(0.9, 2.9, d / 2 + 0.35); hg.add(lamp);
      for (let f = 0; f < floors; f++) [-1, 1].forEach((sd) => { if (f === 0 && Math.abs(sd * w * 0.3) < 1) return; box(0.8, 0.9, 0.08, winM, sd * w * 0.3, 0.6 + f * 3.1 + 1.8, d / 2 + 0.04, hg); box(1.0, 0.1, 0.18, woodD, sd * w * 0.3, 0.6 + f * 3.1 + 1.3, d / 2 + 0.1, hg); });
      [-1, 1].forEach((sd) => box(0.08, 0.9, 0.8, winM, sd * (w / 2 + 0.04), 2.4, 0, hg));
      const c = Math.abs(Math.cos(ry)), s2 = Math.abs(Math.sin(ry));
      addSolid(S, x, z, (w / 2) * c + (d / 2) * s2 + 0.15, (w / 2) * s2 + (d / 2) * c + 0.15, 0.6 + h);
    };
    const faceTo = (x, z, tx, tz) => Math.atan2(tx - x, tz - z);
    if (!useB) {
    [[-14, -14, 6, 5, 2], [14, -16, 7, 5, 2], [-17, 8, 6, 5, 1], [16, 9, 6, 5, 2], [-22, -20, 5, 5, 1], [22, -22, 6, 5, 1], [-11, 20, 6, 5, 1], [11, 22, 5, 5, 2], [-27, 12, 5, 4.5, 1], [26, 14, 5, 4.5, 1], [-9, -26, 5, 4.5, 2], [9, -27, 5, 4.5, 1]].forEach(([x, z, w, d, fl]) => {
      // 道や広場のほうを向く
      const tx = Math.abs(x) > Math.abs(z) ? 0 : x, tz = Math.abs(x) > Math.abs(z) ? z : -4;
      house(x, z, faceTo(x, z, Math.abs(x) < 12 ? 0 : tx, Math.abs(x) < 12 ? z : tz), w, d, fl);
    });
    // ---- 礼拝堂（神殿・北）: 石の壁、とがった屋根、鐘楼、ステンドグラス ----
    const tz = -36;
    box(10, 7, 14, stone, 0, 3.5, tz); addSolid(S, 0, tz, 5, 7, 7);
    const cr = gableRoof(10, 14, 5.5, chapelRoof); cr.position.set(0, 7, tz); g.add(cr);
    box(4.2, 15, 4.2, stone, 0, 7.5, tz + 8.6); addSolid(S, 0, tz + 8.6, 2.1, 2.1, 15);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.2, 7, 4), chapelRoof); spire.rotation.y = Math.PI / 4; spire.position.set(0, 18.5, tz + 8.6); g.add(spire);
    const bell = cyl(0.5, 0.8, 1, M({ color: 0xc8a040, metalness: 0.7, roughness: 0.35 }), 0, 13.2, tz + 8.6, 12); void bell;
    [-1, 1].forEach((sd) => box(0.9, 1.4, 4.4, M({ color: 0x1a1a22 }), sd * 1.6, 13.2, tz + 8.6));
    const glass = M({ color: 0x2a1a3a, emissive: 0x8a5aff, emissiveIntensity: 0.9, roughness: 0.2 }); townWinMats.push(glass);
    const rose = new THREE.Mesh(new THREE.CircleGeometry(1.1, 24), glass); rose.position.set(0, 10.6, tz + 10.75); g.add(rose);
    box(2, 3, 0.15, woodD, 0, 1.5, tz + 10.75);
    const arch = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.16, 16, 1, false, 0, Math.PI), woodD); arch.rotation.x = Math.PI / 2; arch.rotation.z = Math.PI / 2; arch.position.set(0, 3, tz + 10.76); g.add(arch);
    [-3, 0, 3].forEach((zz) => [-1, 1].forEach((sd) => box(0.1, 2.4, 1, glass, sd * 5.05, 3.8, tz + zz)));
    const aglow = FX.glowSprite('#ffe9a0', 4); aglow.position.set(0, 3, tz + 11.2); g.add(aglow);
    } else {
      // 家 6 軒: 南北の道の両側に、道へ正面を向けて置く（背景ガチャの家 3 種類を 2 回ずつ）
      const winB = M({ color: 0x2a2018, emissive: 0xffb860, emissiveIntensity: 1, roughness: 0.25, metalness: 0.1 }); townWinMats.push(winB);
      const putB = (name, x, z, ry, solidH) => {
        const b = AS.building(name, winB); if (!b) return null;
        b.position.set(x, 0, z); b.rotation.y = ry; g.add(b);
        const sz = b.userData.size, rot = Math.abs(Math.sin(ry)) > 0.5;
        addSolid(S, x, z, (rot ? sz[2] : sz[0]) / 2, (rot ? sz[0] : sz[2]) / 2, solidH || sz[1]);
        W.townBuildings.push({ name, x, z, ry, size: sz, tris: b.userData.tris });
        return b;
      };
      [['house2', -18, -17, Math.PI / 2], ['house3', 18, -17, -Math.PI / 2], ['house1', -17, 14, Math.PI / 2], ['house2', 17, 14, -Math.PI / 2], ['house3', -16, 29, Math.PI / 2], ['house1', 16, 29, -Math.PI / 2]].forEach(([n, x, z, ry]) => putB(n, x, z, ry));
      // 神殿: 教会（正面を広場へ。入口は今までの神殿の場所の前）
      const ch = AS.bldgInfo('church').size;
      putB('church', 0, -27 - ch[2] / 2, 0);
      const aglow = FX.glowSprite('#ffe9a0', 5); aglow.position.set(0, 3, -26.6); g.add(aglow);
      // 遠くに見える城（北西の森の向こう。霧の色を混ぜて、遠くにかすんで見えるようにする）
      if (AS.bldgInfo('castle')) {
        const cs = AS.building('castle', winB);
        cs.position.set(-118, 0, -118); cs.rotation.y = Math.PI / 4; g.add(cs);
        castleMat = cs.children[0].material.clone(); castleMat.fog = false; cs.children[0].material = castleMat;
        W.townBuildings.push({ name: 'castle', x: -118, z: -118, size: AS.bldgInfo('castle').size, tris: cs.userData.tris });
      }
    }
    place(Object.assign(makeSignboard('神殿', Object.assign({ sub: '祈りと蘇りの場', w: 2.8, h: 1.1, posts: 1.1 }, WOOD_SIGN))), 4.2, 0, -24.5, -0.25);
    // ---- 杖の店（東）: 木組みの 2 階建て。大きなショーウィンドウと、吊り看板 ----
    if (!useB) {
    const sx = 31, sz = -4;
    const shop = new THREE.Group(); place(shop, sx, 0, sz, -Math.PI / 2);
    box(9.6, 0.6, 8.6, stoneD, 0, 0.3, 0, shop);
    const sb = new THREE.Mesh(new THREE.BoxGeometry(9, 6.2, 8), timber); sb.position.y = 3.7; shop.add(sb);
    { const uv = sb.geometry.attributes.uv; const faces = [[8, 6.2], [8, 6.2], [9, 8], [9, 8], [9, 6.2], [9, 6.2]]; for (let f = 0; f < 6; f++) for (let k2 = 0; k2 < 4; k2++) { const i = f * 4 + k2; uv.setXY(i, uv.getX(i) * faces[f][0] / 3, uv.getY(i) * faces[f][1] / 3.1); } }
    const srf = gableRoof(9, 8, 3.6, shopRoof); srf.position.y = 6.8; shop.add(srf);
    const show = M({ color: 0x2a1a10, emissive: 0xffb860, emissiveIntensity: 1, roughness: 0.2 }); townWinMats.push(show);
    box(5.4, 2.2, 0.1, show, -0.8, 2.1, 4.04, shop);
    for (let k2 = 0; k2 < 5; k2++) { const wd = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.5, 6), M({ color: [0xd5deea, 0xffb347, 0x9effd8, 0xb0c4ff, 0xff5a1f][k2], emissive: [0x7f93b0, 0xff7a20, 0x3affb0, 0x6a8aff, 0xff3a00][k2], emissiveIntensity: 0.7 })); wd.rotation.z = 0.3; wd.position.set(-2.8 + k2 * 1, 2.0, 4.15); shop.add(wd); }
    box(1.2, 2.3, 0.12, woodD, 3.2, 1.75, 4.04, shop);
    box(9.4, 0.14, 1.4, M({ color: 0x2a5a8a, roughness: 0.9 }), 0, 3.5, 4.6, shop);
    box(0.12, 0.12, 1.6, woodD, 3.2, 4.6, 4.8, shop);
    const hang = makeSignboard('杖の店', Object.assign({ sub: 'WAND SHOP', w: 2.2, h: 0.9 }, WOOD_SIGN)); hang.position.set(3.2, 3.6, 5.5); hang.rotation.y = Math.PI / 2; shop.add(hang);
    addSolid(S, sx, sz, 4.3, 4.8, 6.8);
    } else {
      const sh = AS.bldgInfo('shop').size;
      const winS = M({ color: 0x2a1a10, emissive: 0xffb860, emissiveIntensity: 1, roughness: 0.2 }); townWinMats.push(winS);
      const shopB = AS.building('shop', winS);
      const door = AS.bldgInfo('shop').door || [0, 0], scz = -4 - door[0]; // 第35版: 玄関が道の正面に来るように
      shopB.position.set(26 + sh[2] / 2, 0, scz); shopB.rotation.y = -Math.PI / 2; g.add(shopB);
      addSolid(S, 26 + sh[2] / 2, scz, sh[2] / 2, sh[0] / 2, sh[1]);
      W.townBuildings.push({ name: 'shop', x: 26 + sh[2] / 2, z: scz, size: sh, tris: shopB.userData.tris, door: [26 + sh[2] / 2 - door[1], scz + door[0]] });
    }
    place(makeSignboard('杖の店', Object.assign({ sub: '魔法の杖', w: 2.2, h: 0.9, posts: 1 }, WOOD_SIGN)), 24.5, 0, 0.6, -Math.PI / 2 + 0.5);
    // たる・木箱
    const barrel = (x, z) => { cyl(0.42, 0.42, 1, wood, x, 0.5, z, 10); cyl(0.44, 0.44, 0.08, woodD, x, 0.25, z, 10); cyl(0.44, 0.44, 0.08, woodD, x, 0.75, z, 10); addSolid(S, x, z, 0.42, 0.42, 1); };
    if (!useB) { barrel(25.5, -9); barrel(26.4, -8.6); box(1, 1, 1, woodMat, 26, 0.5, 1.2); addSolid(S, 26, 1.2, 0.5, 0.5, 1); } else { barrel(23.6, -12.5); barrel(23.2, -13.6); }
    barrel(-6.5, 3.5);
    // ---- ダンジョンの入口（西）: 岩山にあいた洞窟の口。木の枠と、奥に紫の渦 ----
    const rockM = M({ color: 0x4a463e, roughness: 1, flatShading: true });
    const rockAt = (x, z, r, sy) => { const rk = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), rockM); const pa = rk.geometry.attributes.position; for (let i = 0; i < pa.count; i++) pa.setXYZ(i, pa.getX(i) * rand(0.85, 1.15), pa.getY(i) * rand(0.85, 1.15), pa.getZ(i) * rand(0.85, 1.15)); rk.geometry.computeVertexNormals(); rk.position.set(x, r * 0.35, z); rk.scale.y = sy || 1; g.add(rk); return rk; };
    const cliffs = [[-40, -13, 7, 1.3], [-40, 5, 7, 1.3], [-46, -4, 9, 1.4], [-37, -10.5, 4, 1.1], [-37, 2.5, 4, 1.1], [-44, -16, 6, 1], [-44, 8, 6, 1]];
    if (hasTex && AS.modelInfo('rock1') && AS.modelInfo('rock3')) {
      const r1 = [], r3 = [];
      cliffs.forEach(([x, z, r, sy], i) => {
        const k = r / 3.1, ry = i * 1.7;
        const tint = new THREE.Color(0.62, 0.6, 0.57); r1.push({ x, z, s: k, sy: sy * 0.95, ry, y: -0.3 * k, tint });
        r3.push({ x: x - 0.6, z: z + (i % 2 ? 0.8 : -0.8), s: k * 1.05, sy: sy * 0.85, ry: ry + Math.PI / 2 + 0.3, y: -0.25 * k, tint: new THREE.Color(0.55, 0.52, 0.5) });
        addSolid(S, x, z, r * 0.75, r * 0.75, r * 1.4);
      });
      AS.instances('rock1', r1, g); AS.instances('rock3', r3, g);
    } else cliffs.forEach(([x, z, r, sy]) => { rockAt(x, z, r, sy); addSolid(S, x, z, r * 0.75, r * 0.75, r * 1.4); });
    const mouth = new THREE.Mesh(new THREE.CircleGeometry(3.2, 24, 0, Math.PI), M({ color: 0x050308, roughness: 1 })); mouth.rotation.y = Math.PI / 2; mouth.position.set(-35.8, 0.02, -4); mouth.scale.set(1, 1.4, 1); g.add(mouth);
    [-1, 1].forEach((sd) => { box(0.4, 4.6, 0.4, wood, -35.5, 2.3, -4 + sd * 2.7); addSolid(S, -35.5, -4 + sd * 2.7, 0.3, 0.3, 4.6); });
    box(0.5, 0.45, 6.2, wood, -35.5, 4.7, -4);
    const portal = new THREE.Mesh(new THREE.CircleGeometry(2.2, 32), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x9a5aff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    portal.rotation.y = Math.PI / 2; portal.position.set(-36.2, 2.4, -4); g.add(portal); townAnim.push({ m: portal, spin: 0.7 });
    const pgl = FX.glowSprite('#9a5aff', 5); pgl.position.set(-36, 2.4, -4); g.add(pgl);
    addSolid(S, -38, -4, 1.2, 2.4, 6);
    [[-34, -7.3], [-34, -0.7]].forEach(([x, z]) => { cyl(0.08, 0.1, 2.2, woodD, x, 1.1, z, 6); const t = FX.glowSprite('#ff9a3a', 1.8); t.position.set(x, 2.35, z); g.add(t); townAnim.push({ torch: t, ph: rand(0, 6) }); });
    place(makeSignboard('ダンジョン', Object.assign({ sub: '危険！ 腕に自信のある者のみ', w: 2.8, h: 1.1, posts: 1.1 }, WOOD_SIGN)), -27.5, 0, 1.6, Math.PI / 2 - 0.4);
    // ---- 第52版: 草原の門（北東）: 苔むした石の門と、金と緑の渦。まわりに花 ----
    {
      const gx = 34, gz = -36, mossS = M({ color: 0x9a9888, roughness: 0.95, flatShading: true }), moss = M({ color: 0x5a7a34, roughness: 1, flatShading: true });
      [-1, 1].forEach((sd) => { box(1.0, 5.2, 1.0, mossS, gx, 2.6, gz + sd * 2.9); box(1.05, 0.5, 1.05, moss, gx, 5.0, gz + sd * 2.9); addSolid(S, gx, gz + sd * 2.9, 0.55, 0.55, 5.2); });
      box(1.2, 0.8, 7.0, mossS, gx, 5.6, gz); box(1.25, 0.25, 7.1, moss, gx, 6.05, gz);
      const fp = new THREE.Mesh(new THREE.CircleGeometry(2.4, 32), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xb8ff7a, transparent: true, opacity: 0.65, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      fp.rotation.y = Math.PI / 2; fp.position.set(gx + 0.1, 2.6, gz); g.add(fp); townAnim.push({ m: fp, spin: -0.6 });
      const fg = FX.glowSprite('#d8ff8a', 5.5); fg.position.set(gx + 0.2, 2.6, gz); g.add(fg);
      addSolid(S, gx + 2, gz, 0.8, 2.4, 6);
      const petal = ['#4a6cff', '#ff4a5a', '#ffffff', '#ffe066', '#ff7ab0'];
      for (let i = 0; i < 26; i++) { const a = rand(0, Math.PI * 2), r = rand(3.6, 6.5), fx = gx - 1 + Math.cos(a) * r * 0.6, fz = gz + Math.sin(a) * r; const fl = new THREE.Mesh(new THREE.SphereGeometry(0.12, 6, 4), M({ color: petal[i % petal.length], roughness: 0.8 })); fl.position.set(fx, 0.25, fz); g.add(fl); }
      place(makeSignboard('草原', Object.assign({ sub: '天の魔導王が待つ（ボス戦）', w: 2.8, h: 1.1, posts: 1.1 }, WOOD_SIGN)), 29, 0, -31.2, -Math.PI / 2 - 0.5);
    }
    // ---- 練習場の門（南）: 木の門と、左右に続く柵 ----
    const pz = 37;
    [-1, 1].forEach((sd) => { box(0.5, 4.8, 0.5, wood, sd * 2.8, 2.4, pz); addSolid(S, sd * 2.8, pz, 0.3, 0.3, 4.8); });
    box(6.6, 0.5, 0.6, wood, 0, 4.6, pz);
    const tg = makeSignboard('練習場', Object.assign({ w: 2.6, h: 0.75 }, WOOD_SIGN)); tg.position.set(0, 4.15, pz + 0.35); tg.rotation.y = Math.PI; g.add(tg);
    const pport = new THREE.Mesh(new THREE.CircleGeometry(2.2, 32), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x4fa8ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    pport.position.set(0, 2.2, pz); g.add(pport); townAnim.push({ m: pport, spin: 0.6 });
    // 柵（木の杭と横木）
    const fence = (x0, z0, x1, z1) => {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / 2.2)), ang = Math.atan2(x1 - x0, z1 - z0);
      for (let i = 0; i <= n; i++) { const t2 = i / n; box(0.16, 1.2, 0.16, woodD, x0 + (x1 - x0) * t2, 0.6, z0 + (z1 - z0) * t2); }
      [0.45, 0.95].forEach((y) => { const rl = box(0.08, 0.1, len, wood, (x0 + x1) / 2, y, (z0 + z1) / 2); rl.rotation.y = ang; });
    };
    fence(-3.3, pz, -30, pz); fence(3.3, pz, 30, pz);
    // ---- 畑（南東・南西）と、干し草・かかし ----
    const field = (x, z, w, d) => {
      const soil = new THREE.Mesh(new THREE.PlaneGeometry(w, d), M({ color: 0x5a3e26, roughness: 1 })); soil.rotation.x = -Math.PI / 2; soil.position.set(x, 0.035, z); g.add(soil);
      const crop = M({ color: 0x6aa83a, roughness: 0.8, flatShading: true });
      for (let r = 0; r < Math.floor(d / 1.6); r++) { const row = box(w - 1, 0.5, 0.45, crop, x, 0.25, z - d / 2 + 0.8 + r * 1.6); void row; }
      fence(x - w / 2, z - d / 2, x + w / 2, z - d / 2); fence(x - w / 2, z + d / 2, x + w / 2, z + d / 2); fence(x - w / 2, z - d / 2, x - w / 2, z + d / 2); fence(x + w / 2, z - d / 2, x + w / 2, z + d / 2);
      addSolid(S, x, z, w / 2, d / 2, 1.2);
    };
    field(-30, 25, 12, 9); field(30, 26, 12, 9); field(-34, -30, 10, 8);
    const hay = M({ color: 0xd8b860, roughness: 1 });
    (useB ? [[-27, 31.5], [27, 33], [36, 18]] : [[-21, 30], [21, 31], [36, 18]]).forEach(([x, z]) => { const hb = cyl(0.9, 0.9, 1.4, hay, x, 0.9, z, 14); hb.rotation.z = Math.PI / 2; addSolid(S, x, z, 0.9, 0.8, 1.8); });
    // ---- 風車（東の丘） ----
    const mill = new THREE.Group(); place(mill, 40, 0, 32, -0.6);
    const tgeo = new THREE.CylinderGeometry(2, 3, 11, hasTex ? 16 : 10); if (hasTex) tileCyl(tgeo, 2.5, 11, 1.6, 1.6);
    const tower = new THREE.Mesh(tgeo, stone); tower.position.y = 5.5; mill.add(tower);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(2.6, 3, 10), roofM); cap.position.y = 12.5; mill.add(cap);
    const hub = new THREE.Group(); hub.position.set(0, 10.5, 2.4); mill.add(hub);
    for (let k2 = 0; k2 < 4; k2++) { const arm = new THREE.Group(); arm.rotation.z = (k2 / 4) * Math.PI * 2; hub.add(arm); const bar = new THREE.Mesh(new THREE.BoxGeometry(0.25, 7, 0.2), wood); bar.position.y = 3.5; arm.add(bar); const sail = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 5.6), M({ color: 0xe8dcc4, roughness: 0.9, side: THREE.DoubleSide })); sail.position.set(0.85, 4, 0); arm.add(sail); }
    townAnim.push({ mill: hub });
    addSolid(S, 40, 32, 2.8, 2.8, 11);
    // ---- 木（村のまわりの森と、ところどころ） ----
    const leafA = M({ color: 0x2f6a2a, roughness: 0.85, flatShading: true }), leafB = M({ color: 0x4a8a34, roughness: 0.85, flatShading: true }), bark = M({ color: 0x5a3a24, roughness: 0.9 });
    const pine = (x, z, s) => { cyl(0.18 * s, 0.25 * s, 2 * s, bark, x, s, z, 6); [0, 1, 2].forEach((k2) => { const c = new THREE.Mesh(new THREE.ConeGeometry((2.2 - k2 * 0.55) * s, 2.6 * s, 7), leafA); c.position.set(x, (2.2 + k2 * 1.5) * s, z); g.add(c); }); addSolid(S, x, z, 0.3 * s, 0.3 * s, 3 * s); };
    const oak = (x, z, s) => { cyl(0.22 * s, 0.32 * s, 2.6 * s, bark, x, 1.3 * s, z, 6); [[0, 3.6, 0, 1.9], [1, 3.2, 0.5, 1.4], [-0.9, 3.3, -0.4, 1.5], [0.2, 4.5, -0.3, 1.3]].forEach(([dx, dy, dz, r]) => { const c = new THREE.Mesh(new THREE.IcosahedronGeometry(r * s, 1), leafB); c.position.set(x + dx * s, dy * s, z + dz * s); g.add(c); }); addSolid(S, x, z, 0.35 * s, 0.35 * s, 3 * s); };
    let seed = 777; const rr = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    if (hasTex && AS.modelInfo('tree1') && AS.modelInfo('tree2')) {
      const skipT = useB ? (x, z) => (Math.abs(x) < 7 && z > 36) || (Math.abs(x) < 17 && z < -22 && z > -75) : (x, z) => Math.abs(x) < 7 && z > 36; // 第35版: 城をやめたので、北西の木も元どおり
      W.townTrees = plantTrees(g, S, rr, useB ? [[-7, -22], [7, -22], [-26, 1.5], [24, 7.5], [-27, 35], [7, 33]] : [[-6, -16], [6, 14], [-20, 1.5], [20, -12], [-25, 34.5], [8, 30]], skipT);
    } else {
      for (let i = 0; i < 90; i++) {
        const a = rr() * Math.PI * 2, r = 47 + rr() * 30, x = Math.cos(a) * r, z = Math.sin(a) * r;
        if (Math.abs(x) < 7 && z > 36) continue;
        (rr() < 0.6 ? pine : oak)(x, z, 0.9 + rr() * 0.8);
      }
      [[-6, -16], [6, 14], [-20, -4.5 + 6], [20, -12], [-25, 30.5 + 4], [8, 30]].forEach(([x, z], i) => (i % 2 ? oak : pine)(x, z, 1));
    }
    // ---- ランタンの柱（夜は温かい光） ----
    const lantern = (x, z) => {
      box(0.16, 3.2, 0.16, woodD, x, 1.6, z); box(0.8, 0.1, 0.1, woodD, x + 0.35, 3.1, z);
      const l = box(0.3, 0.4, 0.3, M({ color: 0xffd890, emissive: 0xffb050, emissiveIntensity: 1.3 }), x + 0.7, 2.8, z); void l;
      const gl = FX.glowSprite('#ffb860', 3.4); gl.position.set(x + 0.7, 2.8, z); g.add(gl);
      addSolid(S, x, z, 0.15, 0.15, 3.2);
    };
    [[-3.2, -14], [3.2, -20], [-3.2, 8], [3.2, 16], [-3.2, 26], [11, -1.4], [-12, -6.6], [19, -6.6], [-20, -1.4], [9.5, -12], [-9.5, 4]].forEach(([x, z]) => lantern(x, z));
    // ---- 広場の案内板（矢印） ----
    const post = new THREE.Group(); place(post, 6.5, 0, -10.5, 0);
    const pp = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 4, 8), woodD); pp.position.y = 2; post.add(pp);
    [['↑ 神殿', 3.5, Math.PI], ['杖の店 →', 3.0, -Math.PI / 2], ['← ダンジョン', 2.5, Math.PI / 2], ['↓ 練習場', 2.0, 0], ['草原 ↗', 1.5, -Math.PI / 2]].forEach(([t, y, ry]) => {
      const sb2 = makeSignboard(t, Object.assign({ w: 1.9, h: 0.45, glow: 0.3 }, WOOD_SIGN)); sb2.children[0].position.y = 0;
      sb2.position.set(0, y, 0); sb2.rotation.y = ry; post.add(sb2);
    });
    addSolid(S, 6.5, -10.5, 0.12, 0.12, 4);
    g.visible = false;
  }

  // ======================================================================
  //  ダンジョン（第26版）: 迷路の階。壁は固い壁、床は暗い石。階段・帰還ポータルの飾りもここで作る
  // ======================================================================
  let dunTex = null, wallMat = null, dunGroup = null;
  const dunAnim = [];
  W.dun = null;
  function ensureDungeonDecor() {
    if (decor.dungeon) return;
    dunGroup = new THREE.Group(); decor.dungeon = dunGroup; scene.add(dunGroup); dunGroup.visible = false;
    // 洞窟の床: 湿った土と小石
    const t = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#4a3e34'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 2600; i++) { const v = rand(40, 95) | 0; c.fillStyle = `rgba(${v},${(v * 0.85) | 0},${(v * 0.7) | 0},${rand(0.15, 0.45)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 4), rand(1, 4)); }
      for (let i = 0; i < 90; i++) { const v = rand(70, 130) | 0; c.fillStyle = `rgb(${v},${(v * 0.92) | 0},${(v * 0.85) | 0})`; c.beginPath(); c.ellipse(rand(0, w), rand(0, w), rand(2, 6), rand(1.5, 4), rand(0, 3), 0, Math.PI * 2); c.fill(); }
      c.fillStyle = 'rgba(20,14,10,0.35)'; for (let i = 0; i < 12; i++) { c.beginPath(); c.ellipse(rand(0, w), rand(0, w), rand(15, 40), rand(8, 20), rand(0, 3), 0, Math.PI * 2); c.fill(); }
    });
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const dIn = t.clone(); dIn.needsUpdate = true; dIn.repeat.set(CH_SIZE / 6, CH_SIZE / 6);
    const dOut = t.clone(); dOut.needsUpdate = true; dOut.repeat.set(1 / 4, 1 / 4);
    groundTex.dungeon = { inner: dIn, outer: dOut };
    const AS = MG.Assets;
    if (AS && AS.texInfo('flag')) groundTex.dungeon = { inner: AS.tex('flag', { rx: 3, ry: 4 }), outer: AS.tex('flag', { rx: 3 / CH_SIZE, ry: 4 / CH_SIZE }) }; // 第32版: 石造りの床
    // 洞窟の岩肌: ごつごつした茶色い岩（筋と割れ目）
    dunTex = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#5e5246'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 160; i++) { const v = rand(55, 120) | 0; c.fillStyle = `rgba(${v},${(v * 0.88) | 0},${(v * 0.74) | 0},${rand(0.25, 0.6)})`; c.beginPath(); c.ellipse(rand(0, w), rand(0, w), rand(8, 34), rand(5, 16), rand(-0.4, 0.4), 0, Math.PI * 2); c.fill(); }
      c.strokeStyle = 'rgba(20,14,10,0.6)'; c.lineWidth = 2;
      for (let i = 0; i < 26; i++) { c.beginPath(); let x = rand(0, w), y = rand(0, w); c.moveTo(x, y); for (let k = 0; k < 4; k++) { x += rand(-30, 30); y += rand(-10, 18); c.lineTo(x, y); } c.stroke(); }
      for (let i = 0; i < 1400; i++) { c.fillStyle = `rgba(0,0,0,${rand(0.05, 0.2)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 3), rand(1, 3)); }
    });
    dunTex.wrapS = dunTex.wrapT = THREE.RepeatWrapping;
    wallMat = new THREE.MeshStandardMaterial({ map: dunTex, roughness: 0.95, color: 0xc0b0a0, flatShading: true });
    // 第32版: 石造りの地下迷宮。壁・天井は切り石（コンクリートブロック塀の模様。目地のくぼみを陰影でも出す）
    if (AS && AS.texInfo('block')) {
      const bt = AS.tex('block');
      wallMat = new THREE.MeshStandardMaterial({ map: bt, bumpMap: bt, bumpScale: 0.9, color: 0x9a9084, roughness: 0.92 });
      dunStone.dark = new THREE.MeshStandardMaterial({ map: bt, bumpMap: bt, bumpScale: 0.9, color: 0x5c554c, roughness: 0.95 });
      dunStone.pillar = new THREE.MeshStandardMaterial({ map: bt, bumpMap: bt, bumpScale: 0.9, color: 0xb0a698, roughness: 0.9 });
      dunStone.ceil = new THREE.MeshStandardMaterial({ map: bt, bumpMap: bt, bumpScale: 0.9, color: 0x4e4840, roughness: 1, side: THREE.DoubleSide });
    } else { dunStone.dark = wallMat; dunStone.pillar = wallMat; dunStone.ceil = new THREE.MeshStandardMaterial({ map: dunTex, color: 0x6a5a4c, roughness: 1, side: THREE.DoubleSide }); }
  }
  const dunStone = {};
  // 第36版: 地域ごとのダンジョンの色（壁・土台・柱・天井・床・霧・たいまつ）
  const DUN_THEMES = [
    { wall: 0x9a9084, dark: 0x5c554c, pillar: 0xb0a698, ceil: 0x4e4840, floor: [0.62, 0.58, 0.53], fog: [0.012, 0.01, 0.009], torch: 0xff8a3e, flame: '#ff8a2a', flameC: 0xffa040 }, // 地下牢
    { wall: 0x8a7056, dark: 0x4a3a2a, pillar: 0x7a6044, ceil: 0x3a2e22, floor: [0.56, 0.46, 0.36], fog: [0.014, 0.01, 0.006], torch: 0xffa04a, flame: '#ffb04a', flameC: 0xffc060 }, // 古い坑道
    { wall: 0x7a8278, dark: 0x464c46, pillar: 0x8e968e, ceil: 0x363c36, floor: [0.5, 0.55, 0.5], fog: [0.006, 0.012, 0.01], torch: 0x7affb4, flame: '#7affb0', flameC: 0x9affc8 }, // 呪われた墓所
    { wall: 0x6e4238, dark: 0x3a1c16, pillar: 0x7a4a3c, ceil: 0x2a1410, floor: [0.62, 0.4, 0.32], fog: [0.032, 0.008, 0.004], torch: 0xff5a20, flame: '#ff5a1a', flameC: 0xff7030 }, // 溶岩の深層
    { wall: 0x8ea6c4, dark: 0x4a5a76, pillar: 0xb4cae2, ceil: 0x34445e, floor: [0.62, 0.7, 0.82], fog: [0.006, 0.01, 0.022], torch: 0x8ad0ff, flame: '#8ad8ff', flameC: 0xb0e8ff }, // 凍てつく玉座
  ];
  W.dunTheme = () => (W.dun && W.dun.theme) || DUN_THEMES[0];
  // 箱をまとめて 1 つの形にする。模様の位置は世界の座標から決める（箱の継ぎ目で模様がずれない）。tile: 模様 1 枚の大きさ（m）
  function stoneMesh(list, mat, tile) {
    const pos = [], nor = [], uv = [], idx = [];
    list.forEach(([w, h, d, x, y, z]) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z);
      const p = g.attributes.position, n = g.attributes.normal, base = pos.length / 3;
      for (let i = 0; i < p.count; i++) {
        const px = p.getX(i), py = p.getY(i), pz = p.getZ(i), nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i));
        pos.push(px, py, pz); nor.push(n.getX(i), n.getY(i), n.getZ(i));
        if (ny > 0.5) uv.push(px / tile, pz / tile); else if (nx > 0.5) uv.push(pz / tile, py / tile); else uv.push(px / tile, py / tile);
      }
      for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
      g.dispose();
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx); geo.computeBoundingSphere();
    return new THREE.Mesh(geo, mat);
  }
  // 第37版: 守護者の部屋の重い扉（第40版で形を作り直した。下の makeDoor）
  let doorMats = null;
  function doorMaterials() {
    if (doorMats) return doorMats;
    const plank = FX.canvasTex(256, 512, (c, w, h) => {
      c.fillStyle = '#6a4228'; c.fillRect(0, 0, w, h);
      const n = 5, pw = w / n;
      for (let i = 0; i < n; i++) { const v = 0.85 + Math.random() * 0.3; c.fillStyle = `rgb(${(110 * v) | 0},${(70 * v) | 0},${(42 * v) | 0})`; c.fillRect(i * pw + 2, 0, pw - 4, h); c.strokeStyle = 'rgba(40,22,10,0.45)'; c.lineWidth = 1.2; for (let k = 0; k < 10; k++) { c.beginPath(); let x = i * pw + 5 + Math.random() * (pw - 10); c.moveTo(x, 0); for (let y = 0; y <= h; y += 20) { x += (Math.random() - 0.5) * 2.5; c.lineTo(x, y); } c.stroke(); } }
      c.fillStyle = 'rgba(20,10,4,0.9)'; for (let i = 0; i <= n; i++) c.fillRect(i * pw - 2, 0, 4, h);
    });
    plank.wrapS = plank.wrapT = THREE.RepeatWrapping; plank.repeat.set(0.4, 0.2); // 板の幅 0.5m（アーチ形の板は、形の座標がそのまま模様の座標になる）
    doorMats = {
      wood: new THREE.MeshStandardMaterial({ map: plank, roughness: 0.8 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x3a2414, roughness: 0.85 }),
      iron: new THREE.MeshStandardMaterial({ color: 0x26262a, roughness: 0.45, metalness: 0.4 }),
      stone: dunStone.pillar || new THREE.MeshStandardMaterial({ color: 0x8a8478, roughness: 0.95, flatShading: true }),
    };
    return doorMats;
  }
  // 第40版: 扉の形を直した（参考: ゲーム素材/扉.webp）。前は四角い扉の上に半円の板が別に付いていて、開けても板だけ残った。
  // 今は 2 枚の扉そのものが上でアーチになる（幅 4m・肩の高さ 3.4m・てっぺん 5.4m）。まわりは石の柱（台座と柱頭つき）と、
  // かなめ石のある石のアーチ。扉は部屋の側の壁の面にあり、部屋の中へ開く（石のアーチにぶつからない）
  const DOOR_HS = 3.4, DOOR_R = 2.0, DOOR_Z = 0.9; // 肩の高さ・アーチの半径・扉の板の位置（中心から部屋の側へ）
  function makeDoorLeaf(side) {
    const M = doorMaterials(), g = new THREE.Group(), RL = DOOR_R - 0.015, HS = DOOR_HS;
    // 板: 下は四角、上は 1/4 円。蝶番（ひんじ）が原点で、扉の中央へ向かって -side の向きに 2m
    const sh = new THREE.Shape(), pts = [[0.012, 0], [RL, 0], [RL, HS]];
    for (let k = 1; k <= 18; k++) { const a = (k / 18) * Math.PI / 2; pts.push([Math.max(0.012, RL * Math.cos(a)), HS + RL * Math.sin(a)]); }
    pts.forEach(([x, y], i) => { const X = side * (x - DOOR_R); if (i) sh.lineTo(X, y); else sh.moveTo(X, y); });
    const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.18, bevelEnabled: false, curveSegments: 4 }); geo.translate(0, 0, -0.09);
    g.add(new THREE.Mesh(geo, M.wood));
    const top = (u) => HS + Math.sqrt(Math.max(0, RL * RL - (DOOR_R - u) * (DOOR_R - u))); // 蝶番から u の所の、板の上のはし
    const put = (geo2, mat, x, y, z, rz, sc) => { const m = new THREE.Mesh(geo2, mat); m.position.set(x, y, z); if (rz) m.rotation.z = rz; if (sc) m.scale.set(sc[0], sc[1], sc[2]); g.add(m); return m; };
    // 中央の合わせ目の縦の当て木と、肩の高さの横の当て木（濃い木）
    put(new THREE.BoxGeometry(0.1, top(1.94) - 0.05, 0.22), M.dark, -side * 1.93, (top(1.94) - 0.05) / 2, 0);
    put(new THREE.BoxGeometry(1.86, 0.1, 0.22), M.dark, -side * 0.97, HS, 0);
    put(new THREE.BoxGeometry(1.86, 0.1, 0.22), M.dark, -side * 0.97, 0.08, 0);
    [1, -1].forEach((zs) => { // 表と裏の両方に
      const z = zs * 0.105;
      // 鉄の帯（3 本）: 蝶番から中央の手前まで。先は矢じりの形、途中に渦巻き、鋲を打つ
      [0.6, 1.8, 2.9].forEach((y) => {
        put(new THREE.BoxGeometry(1.62, 0.15, 0.03), M.iron, -side * 0.85, y, z);
        put(new THREE.ConeGeometry(0.15, 0.34, 4), M.iron, -side * 1.78, y, z, side * Math.PI / 2, [1, 1, 0.2]);
        [0.55, 1.15].forEach((u) => { put(new THREE.TorusGeometry(0.11, 0.022, 5, 14, Math.PI * 1.5), M.iron, -side * u, y + 0.15, z, side > 0 ? 0.3 : Math.PI - 0.3); put(new THREE.TorusGeometry(0.11, 0.022, 5, 14, Math.PI * 1.5), M.iron, -side * u, y - 0.15, z, side > 0 ? Math.PI + 0.3 : -0.3); });
        for (let k = 0; k < 6; k++) put(new THREE.SphereGeometry(0.032, 6, 4), M.iron, -side * (0.12 + k * 0.28), y, zs * 0.125);
        put(new THREE.CylinderGeometry(0.06, 0.06, 0.3, 8), M.iron, 0, y, z); // 蝶番の軸
      });
      // アーチの中の渦巻きの鉄細工（左右で向きが逆）
      for (let k = 0; k < 3; k++) put(new THREE.TorusGeometry(0.24 - k * 0.07, 0.024, 5, 18, Math.PI * 1.6), M.iron, -side * 1.0, 4.15 + k * 0.05, z, side * (k * 1.2 + 0.4));
      put(new THREE.TorusGeometry(0.32, 0.02, 5, 22), M.iron, -side * 1.0, 4.15, z);
      // 輪の取っ手と、その座金
      put(new THREE.CylinderGeometry(0.11, 0.11, 0.03, 12), M.iron, -side * 1.55, 1.62, z, 0, null).rotation.x = Math.PI / 2;
      put(new THREE.TorusGeometry(0.14, 0.024, 6, 18), M.iron, -side * 1.55, 1.47, zs * 0.13);
    });
    return g;
  }
  // 第48版: 隠し部屋の扉。古い石の板に、紫の紋様がゆっくり光る（紋様の絵は、光る部分だけを白で描いた絵）
  let runeTex = null;
  function runeTexture() {
    if (runeTex) return runeTex;
    const c = document.createElement('canvas'); c.width = 256; c.height = 384; const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, 256, 384);
    g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
    g.lineWidth = 4; g.strokeRect(16, 16, 224, 352); g.lineWidth = 2; g.strokeRect(26, 26, 204, 332);
    g.lineWidth = 5; g.beginPath(); g.arc(128, 180, 80, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 3; g.beginPath(); g.arc(128, 180, 60, 0, Math.PI * 2); g.stroke();
    g.beginPath(); for (let i = 0; i <= 7; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI * 3 / 7, x = 128 + Math.cos(a) * 60, y = 180 + Math.sin(a) * 60; if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke();
    g.beginPath(); g.arc(128, 180, 12, 0, Math.PI * 2); g.stroke();
    let sd = 7; const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
    const glyph = (x, y, w) => { g.beginPath(); let px = x + rnd() * w, py = y + rnd() * w; g.moveTo(px, py); for (let k = 0; k < 3; k++) { px = x + Math.round(rnd() * 2) * w / 2; py = y + Math.round(rnd() * 2) * w / 2; g.lineTo(px, py); } g.stroke(); };
    g.lineWidth = 3;
    for (let i = 0; i < 6; i++) { glyph(40 + i * 30, 44, 20); glyph(40 + i * 30, 300, 20); glyph(40 + i * 30, 330, 20); }
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; glyph(128 + Math.cos(a) * 70 - 6, 180 + Math.sin(a) * 70 - 6, 12); }
    runeTex = new THREE.CanvasTexture(c); return runeTex;
  }
  function makeRuneDoor(cx, cz, face) {
    const g = new THREE.Group(); g.position.set(cx, 0, cz); g.rotation.y = Math.atan2(face[0], face[1]); // 正面（+z）を通路の側へ
    const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
    add(new THREE.BoxGeometry(0.7, 5.2, 0.8), dunStone.pillar, -1.8, 2.6, 0); add(new THREE.BoxGeometry(0.7, 5.2, 0.8), dunStone.pillar, 1.8, 2.6, 0);
    add(new THREE.BoxGeometry(4.3, 0.8, 0.9), dunStone.pillar, 0, 5.1, 0); add(new THREE.BoxGeometry(1.0, 0.5, 1.0), dunStone.dark, 0, 5.55, 0.05);
    add(new THREE.BoxGeometry(2.9, 4.7, 0.4), dunStone.dark, 0, 2.35, -0.1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x3e3a46, roughness: 0.85, emissive: 0xa050ff, emissiveMap: runeTexture(), emissiveIntensity: 1.15 });
    add(new THREE.PlaneGeometry(2.8, 4.5), mat, 0, 2.3, 0.12);
    const glow = FX.glowSprite('#a050ff', 3.4); glow.material = glow.material.clone(); glow.material.opacity = 0.32; glow.position.set(0, 2.4, 0.7); g.add(glow);
    return { g, mat, glow };
  }
  function makeDoor(cx, cz, out) {
    const M = doorMaterials(), g = new THREE.Group(), HS = DOOR_HS, R = DOOR_R;
    g.position.set(cx, 0, cz); g.rotation.y = Math.atan2(out[0], out[1]); // 扉の +z が部屋の中の向き
    const leaves = [1, -1].map((side) => { const p = new THREE.Group(); p.position.set(side * R, 0, DOOR_Z); p.add(makeDoorLeaf(side)); g.add(p); return { p, side }; });
    const stone = (w, h, d, x, y, z, rz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M.stone); m.position.set(x, y, z); if (rz) m.rotation.z = rz; g.add(m); return m; };
    // 石の柱（台座・帯・柱頭）
    [-1, 1].forEach((sd) => {
      stone(0.62, HS, 2.1, sd * (R + 0.31), HS / 2, 0);
      stone(0.84, 0.45, 2.26, sd * (R + 0.36), 0.225, 0);
      stone(0.7, 0.12, 2.16, sd * (R + 0.33), 1.75, 0);
      stone(0.86, 0.28, 2.28, sd * (R + 0.37), HS - 0.02, 0);
    });
    // アーチの上の壁（アーチの形に穴のあいた石の板）
    const sp = new THREE.Shape();
    sp.moveTo(-R - 0.62, HS); sp.lineTo(-R, HS); sp.absarc(0, HS, R, Math.PI, 0, true); sp.lineTo(R + 0.62, HS); sp.lineTo(R + 0.62, 6.25); sp.lineTo(-R - 0.62, 6.25); sp.closePath();
    const spg = new THREE.ExtrudeGeometry(sp, { depth: 1.7, bevelEnabled: false, curveSegments: 24 }); spg.translate(0, 0, -0.85);
    const spm = new THREE.Mesh(spg, M.stone); g.add(spm);
    // アーチの石（13 個。てっぺんは大きなかなめ石）
    const N = 13;
    for (let k = 0; k < N; k++) {
      const a = Math.PI - ((k + 0.5) / N) * Math.PI, key = k === (N - 1) / 2;
      const rr = R + (key ? 0.4 : 0.3);
      stone(key ? 0.62 : 0.5, key ? 0.8 : 0.6, key ? 2.2 : 2.0, Math.cos(a) * rr, HS + Math.sin(a) * rr, 0, a - Math.PI / 2);
    }
    stone(R * 2 + 1.5, 0.3, 2.2, 0, 6.05, 0); // 上の帯
    return { g, leaves };
  }
  // ======================================================================
  //  第43版: 最後の氷の王の階の、大きな氷のフィールド（滑る氷の床・降る雪・魔法で壊せる氷の柱）
  // ======================================================================
  const ICE = { field: null, pillars: [], snow: null, mats: null, light: null };
  W.icePillars = () => ICE.pillars;
  function snowTex() { // 丸くふちのぼやけた雪の粒
    const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d');
    const g = x.createRadialGradient(16, 16, 0, 16, 16, 16); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.8)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 32, 32); return new THREE.CanvasTexture(c);
  }
  function iceMats() {
    if (ICE.mats) return ICE.mats;
    const c = document.createElement('canvas'); c.width = c.height = 512; const x = c.getContext('2d');
    const gr = x.createLinearGradient(0, 0, 512, 512); gr.addColorStop(0, '#9cc8e8'); gr.addColorStop(0.5, '#cfe8fa'); gr.addColorStop(1, '#8fbde0');
    x.fillStyle = gr; x.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 900; i++) { x.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.12) + ')'; x.fillRect(Math.random() * 512, Math.random() * 512, 2 + Math.random() * 30, 1 + Math.random() * 2); } // 霜のすじ
    x.lineWidth = 1.4;
    for (let i = 0; i < 26; i++) { // ひび
      let px = Math.random() * 512, py = Math.random() * 512, a = Math.random() * Math.PI * 2; x.strokeStyle = 'rgba(255,255,255,' + (0.35 + Math.random() * 0.4) + ')'; x.beginPath(); x.moveTo(px, py);
      for (let k = 0; k < 7; k++) { a += (Math.random() - 0.5) * 1.2; px += Math.cos(a) * 18; py += Math.sin(a) * 18; x.lineTo(px, py); } x.stroke();
    }
    const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
    ICE.mats = {
      floor: mirrorMaterial(tex), // 第44版: 柱や玉座がうっすら映る、暗い青の氷
      hallStone: new THREE.MeshStandardMaterial({ map: wallMat && wallMat.map, color: 0x3c4c68, roughness: 0.8, metalness: 0.05, emissive: 0x08101e, emissiveIntensity: 1 }),
      trim: new THREE.MeshStandardMaterial({ map: wallMat && wallMat.map, color: 0x56688a, roughness: 0.6, metalness: 0.1, emissive: 0x0a1626, emissiveIntensity: 1 }),
      ceil: new THREE.MeshStandardMaterial({ color: 0x1c2c46, roughness: 0.7, emissive: 0x0c1c34, emissiveIntensity: 1 }),
      throne: new THREE.MeshStandardMaterial({ color: 0xbfe6ff, emissive: 0x3a8ac8, emissiveIntensity: 0.7, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.92, flatShading: true }),
      glowIce: new THREE.MeshStandardMaterial({ color: 0xd8f4ff, emissive: 0x4ab8ff, emissiveIntensity: 1.4, roughness: 0.1, transparent: true, opacity: 0.88, flatShading: true }),
      pillar: new THREE.MeshStandardMaterial({ color: 0xa8dcff, emissive: 0x2a6a9a, emissiveIntensity: 0.55, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.9, flatShading: true }),
      snow: new THREE.PointsMaterial({ color: 0xcfeaff, size: 0.08, map: snowTex(), transparent: true, opacity: 0.85, depthWrite: false, alphaTest: 0.02 }),
    };
    return ICE.mats;
  }
  function clearIceField() {
    ICE.pillars.forEach((p) => { if (p.g.parent) p.g.parent.remove(p.g); p.g.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); });
    ICE.pillars = []; ICE.field = null;
    if (ICE.snow) { if (ICE.snow.parent) ICE.snow.parent.remove(ICE.snow); ICE.snow.geometry.dispose(); ICE.snow = null; }
    if (ICE.light && ICE.light.parent) ICE.light.parent.remove(ICE.light);
    ICE.floor = null; ICE.throneLight = null;
  }
  // ---- 床に景色を映す（平面の鏡。three.js の Reflector と同じ考え方を、光と霧の計算をそのまま使える形で作った） ----
  const MIR = { rt: null, cam: new THREE.PerspectiveCamera(), tm: new THREE.Matrix4(), plane: new THREE.Plane(), clip: new THREE.Vector4(), q: new THREE.Vector4(),
    n: new THREE.Vector3(0, 1, 0), p: new THREE.Vector3(), cp: new THREE.Vector3(), v: new THREE.Vector3(), la: new THREE.Vector3(), tg: new THREE.Vector3(), rot: new THREE.Matrix4() };
  function mirrorMaterial(map) {
    const m = new THREE.MeshStandardMaterial({ map, color: 0x3e5a86, roughness: 0.25, metalness: 0.25, emissive: 0x040c1c, emissiveIntensity: 1 });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.tRefl = { value: MIR.rt ? MIR.rt.texture : null }; sh.uniforms.uRefTM = { value: MIR.tm }; sh.uniforms.uRefK = { value: 0.75 };
      sh.vertexShader = 'uniform mat4 uRefTM;\nvarying vec4 vRefUv;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vRefUv = uRefTM * vec4(position, 1.0);');
      sh.fragmentShader = 'uniform sampler2D tRefl;\nuniform float uRefK;\nvarying vec4 vRefUv;\n' + sh.fragmentShader.replace('#include <tonemapping_fragment>',
        '  { vec4 rc = texture2DProj(tRefl, vRefUv); gl_FragColor.rgb += rc.rgb * uRefK; }\n#include <tonemapping_fragment>');
      MIR.shader = sh;
    };
    m.customProgramCacheKey = () => 'ice-mirror';
    return m;
  }
  function renderMirror(rend, scn, cam, mesh) {
    const M = MIR, w = Math.max(64, Math.floor(rend.domElement.width * 0.5)), h = Math.max(64, Math.floor(rend.domElement.height * 0.5));
    if (!M.rt) M.rt = new THREE.WebGLRenderTarget(w, h, { samples: 0 });
    else if (M.rt.width !== w || M.rt.height !== h) M.rt.setSize(w, h);
    if (M.shader) M.shader.uniforms.tRefl.value = M.rt.texture;
    M.p.setFromMatrixPosition(mesh.matrixWorld); M.cp.setFromMatrixPosition(cam.matrixWorld);
    M.rot.extractRotation(mesh.matrixWorld);
    M.v.subVectors(M.p, M.cp); if (M.v.dot(M.n) > 0) return; // 床より下から見ているときは映さない
    M.v.reflect(M.n).negate(); M.v.add(M.p);
    M.rot.extractRotation(cam.matrixWorld); M.la.set(0, 0, -1).applyMatrix4(M.rot); M.la.add(M.cp);
    M.tg.subVectors(M.p, M.la); M.tg.reflect(M.n).negate(); M.tg.add(M.p);
    const vc = M.cam; vc.position.copy(M.v); vc.up.set(0, 1, 0).applyMatrix4(M.rot).reflect(M.n); vc.lookAt(M.tg);
    vc.far = cam.far; vc.updateMatrixWorld(); vc.projectionMatrix.copy(cam.projectionMatrix);
    M.tm.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1); M.tm.multiply(vc.projectionMatrix); M.tm.multiply(vc.matrixWorldInverse); M.tm.multiply(mesh.matrixWorld);
    // 床より下を切り捨てる（斜めの近い面）
    M.plane.setFromNormalAndCoplanarPoint(M.n, M.p); M.plane.applyMatrix4(vc.matrixWorldInverse);
    M.clip.set(M.plane.normal.x, M.plane.normal.y, M.plane.normal.z, M.plane.constant);
    const pe = vc.projectionMatrix.elements;
    M.q.x = (Math.sign(M.clip.x) + pe[8]) / pe[0]; M.q.y = (Math.sign(M.clip.y) + pe[9]) / pe[5]; M.q.z = -1.0; M.q.w = (1.0 + pe[10]) / pe[14];
    M.clip.multiplyScalar(2.0 / M.clip.dot(M.q));
    pe[2] = M.clip.x; pe[6] = M.clip.y; pe[10] = M.clip.z + 1.0 - 0.003; pe[14] = M.clip.w;
    const cur = rend.getRenderTarget(), xr = rend.xr.enabled, sm = rend.shadowMap.autoUpdate;
    mesh.visible = false; rend.xr.enabled = false; rend.shadowMap.autoUpdate = false;
    rend.setRenderTarget(M.rt); rend.state.buffers.depth.setMask(true); if (rend.autoClear === false) rend.clear();
    rend.render(scn, vc);
    rend.xr.enabled = xr; rend.shadowMap.autoUpdate = sm; rend.setRenderTarget(cur); mesh.visible = true;
  }
  W.mirrorOn = () => !!(ICE.floor && MIR.rt); // 動作確認用

  function buildIceField(d) {
    if (!d.iceField) return;
    const R = MG.RPG, T = R.TILE, F = d.iceField, M = iceMats();
    const [ax, az] = R.tileToWorld(F.x0, F.z0), [bx, bz] = R.tileToWorld(F.x1, F.z1);
    const f = ICE.field = { x0: ax - T / 2, x1: bx + T / 2, z0: az - T / 2, z1: bz + T / 2 };
    const w = f.x1 - f.x0, h = f.z1 - f.z0, cx = (f.x0 + f.x1) / 2, cz0 = (f.z0 + f.z1) / 2;
    const door = d.doors && d.doors[0], zc = door ? R.tileToWorld(door.cells[0][0], (door.cells[0][1] + door.cells[1][1]) / 2)[1] : cz0; // 扉と玉座を結ぶ中心の線
    const HALL = 17, WV = 5.5 + 0.7; // 広間の天井の高さ・ふつうの壁の高さ
    // --- 映る氷の床 ---
    const fg = new THREE.PlaneGeometry(w, h); fg.rotateX(-Math.PI / 2); const uv = fg.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 12, uv.getY(i) * h / 12);
    const floor = new THREE.Mesh(fg, M.floor); floor.position.set(cx, 0.02, cz0); dunGroup.add(floor); ICE.floor = floor;
    floor.onBeforeRender = (rend, scn, cam) => { if (cam === MIR.cam || W.mirrorEnabled === false) return; renderMirror(rend, scn, cam, floor); };
    // --- 月明かりのかわりに、青白い光（上から）と玉座の光 ---
    ICE.light = new THREE.HemisphereLight(0x8ab8f0, 0x0a1628, 0.45); dunGroup.add(ICE.light);
    // --- 高い壁と天井（ふつうの壁の上に、広間の高さまで積む） ---
    const tw = (list, mat, tile) => dunGroup.add(stoneMesh(list, mat, tile));
    const up = HALL - WV;
    tw([[w + 2 * T, up, T, cx, WV + up / 2, f.z0 - T / 2], [w + 2 * T, up, T, cx, WV + up / 2, f.z1 + T / 2], [T, up, h, f.x0 - T / 2, WV + up / 2, cz0], [T, up, h, f.x1 + T / 2, WV + up / 2, cz0]], M.hallStone, 2.2);
    tw([[w + 2 * T, 0.6, h + 2 * T, cx, HALL + 0.3, cz0]], M.ceil, 3);
    // --- 両側の太い石の柱の列と、とがったアーチ ---
    const rows = [zc - 15, zc + 15], cols = []; for (let x = f.x0 + 6; x < f.x1 - 6; x += 8) cols.push(x);
    const colBoxes = [], capBoxes = [];
    rows.forEach((z) => cols.forEach((x) => {
      colBoxes.push([2.4, 12.6, 2.4, x, 6.3, z]);
      capBoxes.push([3.3, 1.0, 3.3, x, 0.5, z], [2.9, 0.4, 2.9, x, 1.2, z], [3.1, 0.8, 3.1, x, 12.9, z], [2.7, 0.35, 2.7, x, 13.45, z]);
      [-1, 1].forEach((sx) => [-1, 1].forEach((sz) => capBoxes.push([0.5, 11, 0.5, x + sx * 1.2, 6.5, z + sz * 1.2]))); // 角の細い柱（束ね柱）
      addSolid(stageSolids.dungeon, x, z, 1.4, 1.4, HALL);
      // 足もとの氷のかたまり
      for (let k = 0; k < 4; k++) { const a2 = Math.random() * Math.PI * 2, r2 = 1.6 + Math.random() * 0.8, m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5 + Math.random() * 0.7, 0), M.pillar); m.position.set(x + Math.cos(a2) * r2, 0.2, z + Math.sin(a2) * r2); m.scale.y = 0.6 + Math.random() * 0.8; m.rotation.set(Math.random(), Math.random() * 3, Math.random()); dunGroup.add(m); }
    }));
    tw(colBoxes, M.hallStone, 2.0); tw(capBoxes, M.trim, 1.5);
    const arch = (p0, p1, rise, r, mat) => { // p0 → p1 のとがったアーチ（2 本の弧が頂点で出会う）
      const pts = [], N2 = 14;
      for (let i = 0; i <= N2; i++) { const t2 = i / N2, yk = Math.pow(1 - Math.abs(t2 - 0.5) * 2, 0.55); pts.push(new THREE.Vector3(p0.x + (p1.x - p0.x) * t2, p0.y + (p1.y - p0.y) * t2 + rise * yk, p0.z + (p1.z - p0.z) * t2)); }
      dunGroup.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, r, 6), mat));
    };
    rows.forEach((z) => { for (let i = 0; i + 1 < cols.length; i++) arch(new THREE.Vector3(cols[i], 13.3, z), new THREE.Vector3(cols[i + 1], 13.3, z), 3.0, 0.42, M.trim); });
    cols.forEach((x) => arch(new THREE.Vector3(x, 13.6, rows[0]), new THREE.Vector3(x, 13.6, rows[1]), HALL - 14.4, 0.5, M.trim)); // 中央の通路の天井を渡るリブ
    // 壁ぞいの柱（側廊の外の壁にも、同じ間隔で半分の柱）
    const wallCols = []; cols.forEach((x) => { wallCols.push([2.2, HALL, 1.0, x, HALL / 2, f.z0 + 0.5], [2.2, HALL, 1.0, x, HALL / 2, f.z1 - 0.5]); });
    tw(wallCols, M.hallStone, 2.0);
    // --- 奥の玉座と階段（扉の反対側の壁ぎわ。上がれない壇。氷の王はその前で待つ） ---
    const tx = f.x1 - 2.2, DZ = 6;
    tw([[4.4, 0.35, DZ * 2 + 3, tx, 0.175, zc], [3.6, 0.35, DZ * 2 + 1.6, tx + 0.4, 0.525, zc], [2.8, 0.35, DZ * 2, tx + 0.8, 0.875, zc]], M.trim, 1.2);
    addSolid(stageSolids.dungeon, tx, zc, 2.2, DZ + 1.5, 1.1);
    const th = new THREE.Group(); th.position.set(tx + 0.9, 1.05, zc); th.rotation.y = -Math.PI / 2; dunGroup.add(th); // 玉座は扉の方（-X）を向く
    const thM = M.throne;
    const tb = (W2, H2, D2, x, y, z, m) => { const mm = new THREE.Mesh(new THREE.BoxGeometry(W2, H2, D2), m || thM); mm.position.set(x, y, z); th.add(mm); return mm; };
    tb(1.8, 0.5, 1.4, 0, 0.25, 0); tb(1.9, 0.18, 1.5, 0, 0.55, 0); // 座面
    [-1, 1].forEach((sd) => { tb(0.25, 0.7, 1.4, sd * 1.0, 0.85, 0); });
    // 背もたれ: 高い尖塔の形（板と、まわりの氷の柱）
    const bk = new THREE.Shape(); bk.moveTo(-1, 0); bk.lineTo(1, 0); bk.lineTo(1, 3.2); bk.quadraticCurveTo(1, 4.6, 0, 6.2); bk.quadraticCurveTo(-1, 4.6, -1, 3.2); bk.lineTo(-1, 0);
    const bg = new THREE.ExtrudeGeometry(bk, { depth: 0.3, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 1 }); const back = new THREE.Mesh(bg, thM); back.position.set(0, 0.6, -0.85); th.add(back);
    for (let i = -3; i <= 3; i++) { const L = 2.5 + (3 - Math.abs(i)) * 1.1 + Math.random() * 0.6, c = new THREE.Mesh(new THREE.ConeGeometry(0.22, L, 5), M.glowIce); c.position.set(i * 0.42, 0.6 + L / 2, -1.05); th.add(c); } // 後ろの氷のパイプ
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.35, 0), M.glowIce); gem.position.set(0, 4.3, -0.5); th.add(gem); { const tg = FX.glowSprite('#7ad8ff', 4.5); tg.position.set(0, 4.3, -0.4); th.add(tg); }
    // 壇のまわりの、光る氷の結晶の群れ
    for (let k = 0; k < 26; k++) { const sd = k % 2 ? 1 : -1, zz = zc + sd * (1.6 + Math.random() * (DZ + 1)), xx = tx - 2.6 + Math.random() * 4.6, L = 0.8 + Math.random() * 2.6, c = new THREE.Mesh(new THREE.ConeGeometry(0.18 + Math.random() * 0.25, L, 5), M.glowIce); c.position.set(xx, L / 2 + (xx > tx - 1.5 ? 0.9 : 0), zz); c.rotation.set((Math.random() - 0.5) * 0.6, Math.random() * 3, (Math.random() - 0.5) * 0.6); dunGroup.add(c); }
    ICE.throneLight = new THREE.PointLight(0x6ac8ff, 2.4, 34, 1.6); ICE.throneLight.position.set(tx - 2, 5, zc); dunGroup.add(ICE.throneLight);
    // 玉座の後ろの壁の、とがったアーチの飾り
    arch(new THREE.Vector3(f.x1 - 0.3, 0, zc - 5), new THREE.Vector3(f.x1 - 0.3, 0, zc + 5), 14, 0.5, M.trim);
    for (let i = -4; i <= 4; i++) { const L = 6 + (4 - Math.abs(i)) * 1.6, c = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, L, 5), M.glowIce); c.position.set(f.x1 - 0.5, L / 2, zc + i * 1.0); dunGroup.add(c); }
    // --- 天井から下がる光る氷柱（まとめて 1 回で描く） ---
    const icG = new THREE.ConeGeometry(0.28, 1, 5); icG.rotateX(Math.PI); icG.translate(0, -0.5, 0);
    const nI = 220, ic = new THREE.InstancedMesh(icG, M.glowIce, nI), mt = new THREE.Matrix4(), qq = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
    for (let i = 0; i < nI; i++) { const L = 1 + Math.pow(Math.random(), 2) * 5; ps.set(f.x0 + 1 + Math.random() * (w - 2), HALL, f.z0 + 1 + Math.random() * (h - 2)); sc.set(0.6 + Math.random() * 0.9, L, 0.6 + Math.random() * 0.9); mt.compose(ps, qq, sc); ic.setMatrixAt(i, mt); }
    dunGroup.add(ic);
    for (let i = 0; i < 10; i++) { const gs = FX.glowSprite('#9ad8ff', 9 + Math.random() * 6); gs.material = gs.material.clone(); gs.material.opacity = 0.35; gs.position.set(f.x0 + Math.random() * w, HALL - 2.5, f.z0 + Math.random() * h); dunGroup.add(gs); }
    // 壁ぎわの氷のかたまり
    for (let k = 0; k < 40; k++) { const side = k % 4, t3 = Math.random(); const x = side < 2 ? f.x0 + t3 * w : side === 2 ? f.x0 + 0.8 : f.x1 - 0.8, z = side < 2 ? (side ? f.z1 - 0.8 : f.z0 + 0.8) : f.z0 + t3 * h; if (Math.abs(z - zc) < 4 && x < f.x0 + 3) continue; const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.8 + Math.random() * 1.4, 0), M.pillar); m.position.set(x, 0.3, z); m.scale.y = 0.5 + Math.random() * 1.3; m.rotation.set(Math.random(), Math.random() * 3, Math.random()); dunGroup.add(m); }
    // --- 壊せる氷の柱（隠れられる。HP 300） ---
    F.pillars.forEach(([ptx, ptz], i) => {
      const [x, z] = R.tileToWorld(ptx, ptz), g = new THREE.Group(); g.position.set(x, 0, z);
      const rnd = (k) => { const v = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
      const H = 4.6 + rnd(1) * 1.8;
      const main = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 1.15, H, 6), M.pillar); main.position.y = H / 2; main.rotation.y = rnd(2) * 3; g.add(main);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.75, 1.3, 6), M.pillar); tip.position.y = H + 0.65; tip.rotation.y = main.rotation.y; g.add(tip);
      for (let k = 0; k < 4; k++) {
        const L = 1.4 + rnd(k + 3) * 1.6, sp = new THREE.Mesh(new THREE.ConeGeometry(0.32, L, 5), M.pillar), a2 = (k / 4) * Math.PI * 2 + rnd(k + 9);
        sp.position.set(Math.cos(a2) * 1.0, L * 0.35, Math.sin(a2) * 1.0); sp.rotation.set(Math.sin(a2) * 0.5, 0, -Math.cos(a2) * 0.5); g.add(sp);
      }
      const gl = FX.glowSprite('#8ad8ff', 3.2); gl.material = gl.material.clone(); gl.material.opacity = 0.35; gl.position.y = H * 0.6; g.add(gl);
      dunGroup.add(g);
      const solid = addSolid(stageSolids.dungeon, x, z, 1.0, 1.0, H + 1.2);
      const pl = { i, x, z, hp: 300, max: 300, alive: true, g, solid, H, shake: 0 };
      solid.icePillar = pl; ICE.pillars.push(pl);
    });
    // --- 舞う氷のかけら（雪のかわりに、ゆっくり落ちる） ---
    const n = 1400, pos = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) { pos[k * 3] = f.x0 + Math.random() * w; pos[k * 3 + 1] = Math.random() * (HALL - 1); pos[k * 3 + 2] = f.z0 + Math.random() * h; }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    ICE.snow = new THREE.Points(sg, M.snow); ICE.snow.frustumCulled = false; ICE.snowTop = HALL - 1; dunGroup.add(ICE.snow);
  }
  // 氷の床の上か（滑る）
  W.onIce = (x, z) => { const f = ICE.field; return !!f && x > f.x0 && x < f.x1 && z > f.z0 && z < f.z1; };
  // 氷の柱に魔法が当たった（壊れたら true）。壊れると W.onIceBreak(pl) で知らせる
  W.hitIcePillar = function (pl, dmg) {
    if (!pl || !pl.alive) return false;
    pl.hp -= dmg; pl.shake = 0.25;
    if (pl.hp > 0) return false;
    W.breakIcePillar(pl.i);
    return true;
  };
  W.breakIcePillar = function (i) {
    const pl = ICE.pillars.find((p) => p.i === i); if (!pl || !pl.alive) return null;
    pl.alive = false; pl.hp = 0;
    const k = stageSolids.dungeon.indexOf(pl.solid); if (k >= 0) stageSolids.dungeon.splice(k, 1);
    if (pl.g.parent) pl.g.parent.remove(pl.g);
    if (W.onIceBreak) W.onIceBreak(pl);
    return pl;
  };
  // 爆発: 半径の中の氷の柱にダメージ（壊れた柱の一覧を返す）
  W.blastIcePillars = function (p, r, dmg) {
    const out = [];
    ICE.pillars.forEach((pl) => {
      const dd = Math.hypot(pl.x - p.x, pl.z - p.z);
      if (pl.alive && dd < r + 1.1 && W.hitIcePillar(pl, dmg * (1 - Math.min(1, dd / (r + 1.1)) * 0.5))) out.push(pl);
    });
    return out;
  };
  function updateIce(dt) {
    if (!ICE.field) return;
    ICE.pillars.forEach((pl) => {
      if (pl.shake <= 0) return;
      pl.shake -= dt; const a = pl.shake * 0.25;
      pl.g.position.x = pl.x + Math.sin(clock * 60) * a; pl.g.position.z = pl.z + Math.cos(clock * 53) * a;
      if (pl.shake <= 0) { pl.g.position.x = pl.x; pl.g.position.z = pl.z; }
    });
    if (ICE.snow) {
      const a = ICE.snow.geometry.attributes.position, f = ICE.field;
      for (let k = 0; k < a.count; k++) {
        let y = a.getY(k) - dt * (0.35 + (k % 7) * 0.06), x = a.getX(k) + Math.sin(clock * 0.7 + k) * dt * 0.3;
        if (y < 0) { y = ICE.snowTop || 16; x = f.x0 + Math.random() * (f.x1 - f.x0); a.setZ(k, f.z0 + Math.random() * (f.z1 - f.z0)); }
        a.setX(k, x); a.setY(k, y);
      }
      a.needsUpdate = true;
    }
  }
  // F キーで開け閉めする（閉じているあいだは固い壁として、人も敵も魔法も通さない。向こうも見えない）
  W.toggleDoor = function (i) {
    const d = W.dun && W.dun.doors && W.dun.doors[i]; if (!d) return null;
    d.open = !d.open;
    if (!d.open && !stageSolids.dungeon.includes(d.solid)) stageSolids.dungeon.push(d.solid); // 閉めるときは、すぐに通れなくする
    return d.open;
  };
  function updateDoors(dt) {
    if (!W.dun || !W.dun.doors) return;
    for (const d of W.dun.doors) {
      const tgt = d.open ? 1 : 0; if (d.k === tgt) continue;
      d.k += Math.sign(tgt - d.k) * Math.min(Math.abs(tgt - d.k), dt / 1.5); // 重い扉: 1.5 秒かけて動く
      const e = d.k * d.k * (3 - 2 * d.k);
      d.leaves.forEach((L) => { L.p.rotation.y = L.side * e * 1.7; }); // 部屋の中へ向かって開く
      if (d.open && d.k > 0.6) { const i = stageSolids.dungeon.indexOf(d.solid); if (i >= 0) stageSolids.dungeon.splice(i, 1); }
    }
  }
  // たいまつの明かり（近い 6 本だけが本当に照らす）と、手に持った杖のほのかな光
  const dunLights = { pool: [], torches: [], player: null };
  // 第31版: ダンジョンの壁と床に、自然物ガチャの岩を使えるか
  W.dunRocks = () => !!(MG.Assets && MG.Assets.modelInfo('rock1') && MG.Assets.modelInfo('rock2') && MG.Assets.modelInfo('rock3'));
  const WALL_H = 5.5;
  // 階を組み立てる（d: MG.RPG.makeFloor の結果）。戻り値: 入口・階段・ポータルの位置
  W.buildDungeon = function (d) {
    ensureDungeonDecor();
    signStage = 'dungeon'; W.signs.dungeon = 0;
    const R = MG.RPG;
    // 前の階を片づける
    const keepMat = new Set([wallMat, dunStone.dark, dunStone.pillar, dunStone.ceil]);
    while (dunGroup.children.length) { const o = dunGroup.children[0]; dunGroup.remove(o); if (o.geometry && !o.isSprite) o.geometry.dispose(); if (o.material && !o.isSprite && !keepMat.has(o.material)) o.material.dispose(); }
    dunAnim.length = 0;
    stageSolids.dungeon.length = 0;
    clearIceField();
    const N = d.N, T = R.TILE, isFloor = (x, z) => x >= 0 && z >= 0 && x < N && z < N && d.tiles[z * N + x] === 1;
    // 床に接している壁のタイルだけを、横に続く分まとめて 1 つの箱にする
    const need = (x, z) => !isFloor(x, z) && [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]].some(([a, b]) => isFloor(x + a, z + b));
    const boxes = [];
    for (let z = 0; z < N; z++) {
      let x = 0;
      while (x < N) {
        if (!need(x, z)) { x++; continue; }
        let x1 = x; while (x1 + 1 < N && need(x1 + 1, z)) x1++;
        boxes.push([x, z, x1]); x = x1 + 1;
      }
    }
    // 第36版: 地域の色
    const theme = DUN_THEMES[Math.min(DUN_THEMES.length - 1, d.area || 0)];
    if (dunStone.dark !== wallMat) { wallMat.color.set(theme.wall); dunStone.dark.color.set(theme.dark); dunStone.pillar.color.set(theme.pillar); dunStone.ceil.color.set(theme.ceil); }
    // 第32版: 石造りの壁。天井まで届く切り石の壁に、足もとの土台と、天井との境の石を回す
    const WALL_VIS = WALL_H + 0.7, wallBoxes = [], plinth = [], cornice = [];
    boxes.forEach(([x0, z, x1]) => {
      const [wx0, wz] = R.tileToWorld(x0, z), [wx1] = R.tileToWorld(x1, z);
      const cx = (wx0 + wx1) / 2, len = (x1 - x0 + 1) * T;
      wallBoxes.push([len, WALL_VIS, T, cx, WALL_VIS / 2, wz]);
      plinth.push([len + 0.16, 0.5, T + 0.16, cx, 0.25, wz]);
      cornice.push([len + 0.2, 0.35, T + 0.2, cx, WALL_VIS - 0.4, wz]);
      addSolid(stageSolids.dungeon, cx, wz, len / 2, T / 2, WALL_H);
    });
    dunGroup.add(stoneMesh(wallBoxes, wallMat, 1.6));
    dunGroup.add(stoneMesh(plinth, dunStone.dark, 1.2));
    dunGroup.add(stoneMesh(cornice, dunStone.dark, 1.2));
    // 天井（切り石）
    const [ax0, az0] = R.tileToWorld(0, 0), [bx0, bz0] = R.tileToWorld(N - 1, N - 1);
    const CW = N * T + 20, CX = (ax0 + bx0) / 2, CZ = (az0 + bz0) / 2, CY = WALL_VIS + 0.2;
    let ceilList = [[CW, 0.4, CW, CX, CY, CZ]];
    if (d.iceField) { // 第43版: 氷のフィールドの上は天井をあけ、夜空から雪が降る（外周の壁の上まで）
      const F = d.iceField, [hx0, hz0] = R.tileToWorld(F.x0 - 1, F.z0 - 1), [hx1, hz1] = R.tileToWorld(F.x1 + 1, F.z1 + 1);
      const X0 = CX - CW / 2, X1 = CX + CW / 2, Z0 = CZ - CW / 2, Z1 = CZ + CW / 2, a = hx0 + T / 2, b = hx1 - T / 2, c = hz0 + T / 2, e = hz1 - T / 2;
      ceilList = [[a - X0, 0.4, CW, (X0 + a) / 2, CY, CZ], [X1 - b, 0.4, CW, (b + X1) / 2, CY, CZ], [b - a, 0.4, c - Z0, (a + b) / 2, CY, (Z0 + c) / 2], [b - a, 0.4, Z1 - e, (a + b) / 2, CY, (e + Z1) / 2]];
    }
    const ceil = stoneMesh(ceilList, dunStone.ceil, 1.6);
    dunGroup.add(ceil);
    buildIceField(d);
    const floorTiles = []; for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) if (isFloor(x, z)) floorTiles.push([x, z]);
    // 部屋の壁に柱を立てる（土台と柱頭つき。壁から 0.25m 出る。見た目だけ）
    const cols = [];
    d.rooms.forEach((r) => {
      if (r.small) return;
      const sides = [];
      for (let x = r.x0; x < r.x0 + r.w; x += 3) { sides.push([x, r.z0 - 1, 0, 1]); sides.push([x, r.z0 + r.h, 0, -1]); }
      for (let z = r.z0; z < r.z0 + r.h; z += 3) { sides.push([r.x0 - 1, z, 1, 0]); sides.push([r.x0 + r.w, z, -1, 0]); }
      sides.forEach(([tx, tz2, nx, nz]) => {
        if (isFloor(tx, tz2) || !isFloor(tx + nx, tz2 + nz)) return;
        const [wx, wz] = R.tileToWorld(tx, tz2), cx = wx + nx * 0.8, cz = wz + nz * 0.8;
        cols.push([0.9, WALL_VIS, 0.9, cx, WALL_VIS / 2, cz], [1.15, 0.6, 1.15, cx, 0.3, cz], [1.15, 0.45, 1.15, cx, WALL_VIS - 0.62, cz]);
      });
    });
    if (cols.length) dunGroup.add(stoneMesh(cols, dunStone.pillar, 1.2));
    // たいまつ: 壁の鉄の金具に、斜めに差した木の柄と炎。部屋のまわりと通路にも置く
    const torchMat = new THREE.MeshBasicMaterial({ color: theme.flameC }), torchWood = new THREE.MeshStandardMaterial({ color: 0x3a2414, roughness: 0.9 }), iron = new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.5, metalness: 0.7 });
    dunLights.torches = [];
    const torchAt = (tx, tzz, nx, nz, col) => { // col: 炎と明かりの色（第48版。なければ地域の色）
      const [wx, wz] = R.tileToWorld(tx, tzz);
      if (dunLights.torches.some((q) => Math.hypot(q.x - wx, q.z - wz) < 5)) return;
      const p = new V3(wx + nx * 1.18, 3.0, wz + nz * 1.18);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(nz ? 0.3 : 0.06, 0.4, nx ? 0.3 : 0.06), iron); plate.position.set(wx + nx * 1.03, 2.75, wz + nz * 1.03); dunGroup.add(plate);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(nx ? 0.3 : 0.05, 0.05, nz ? 0.3 : 0.05), iron); arm.position.set(wx + nx * 1.15, 2.72, wz + nz * 1.15); dunGroup.add(arm);
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.035, 0.7, 6), torchWood); stick.position.copy(p).add(new V3(-nx * 0.05, -0.22, -nz * 0.05)); stick.rotation.set(nz ? Math.sign(nz) * 0.35 : 0, 0, nx ? -Math.sign(nx) * 0.35 : 0); dunGroup.add(stick);
      const fl = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 7), col ? new THREE.MeshBasicMaterial({ color: col }) : torchMat); fl.position.copy(p).add(new V3(nx * 0.06, 0.16, nz * 0.06)); dunGroup.add(fl);
      const gl = FX.glowSprite(col || theme.flame, 1.0); gl.material = gl.material.clone(); gl.material.opacity = 0.75; gl.position.copy(p).add(new V3(nx * 0.06, 0.2, nz * 0.06)); dunGroup.add(gl);
      dunAnim.push({ torch: gl, ph: rand(0, 10) });
      dunLights.torches.push({ x: p.x + nx * 0.4, y: p.y + 0.2, z: p.z + nz * 0.4, ph: rand(0, 10), col: col || null });
    };
    d.rooms.forEach((r) => {
      [[r.x0 - 1, r.z0 + Math.floor(r.h / 2), 1, 0], [r.x0 + r.w, r.z0 + Math.floor(r.h / 2), -1, 0], [r.x0 + Math.floor(r.w / 2), r.z0 - 1, 0, 1], [r.x0 + Math.floor(r.w / 2), r.z0 + r.h, 0, -1]].forEach(([tx, tzz, nx, nz]) => {
        if (!isFloor(tx, tzz) && isFloor(tx + nx, tzz + nz)) torchAt(tx, tzz, nx, nz);
      });
    });
    // 第33版: 守護者の広い部屋は、壁ぞいに 3 マスおきにたいまつを並べる（奥まで見えるように）
    d.rooms.filter((r) => r.bossRoom).forEach((r) => {
      for (let x = r.x0 + 1; x < r.x0 + r.w - 1; x += 3) { if (!isFloor(x, r.z0 - 1)) torchAt(x, r.z0 - 1, 0, 1); if (!isFloor(x, r.z0 + r.h)) torchAt(x, r.z0 + r.h, 0, -1); }
      for (let z = r.z0 + 1; z < r.z0 + r.h - 1; z += 3) { if (!isFloor(r.x0 - 1, z)) torchAt(r.x0 - 1, z, 1, 0); if (!isFloor(r.x0 + r.w, z)) torchAt(r.x0 + r.w, z, -1, 0); }
    });
    // 通路: 床のマスの横の壁に、間をあけて置く
    for (let k = 0; k < 400 && dunLights.torches.length < 80; k++) {
      const [x, z] = floorTiles[Math.floor(Math.random() * floorTiles.length)];
      const opts = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a2, b2]) => !isFloor(x + a2, z + b2));
      if (opts.length < 2) continue; // 通路（両側が壁）だけ
      const [a2, b2] = opts[Math.floor(Math.random() * opts.length)];
      torchAt(x + a2, z + b2, -a2, -b2);
    }
    if (!dunLights.pool.length) {
      for (let i = 0; i < 6; i++) { const l = new THREE.PointLight(0xff8a3e, 0, 10, 1.8); dunLights.pool.push(l); }
      dunLights.player = new THREE.PointLight(0xffe2b8, 0.55, 9, 1.8);
    }
    dunLights.pool.forEach((l) => { l.color.set(theme.torch); dunGroup.add(l); }); dunGroup.add(dunLights.player);
    dunLights.col = theme.torch;
    // (x, z) のまわりで、壁からいちばん離れた床（看板を立てる場所。2.4〜3m 離す）
    const clearance = (wx, wz) => { const [tx, tz2] = R.worldToTile(wx, wz); let best = 9; for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) if (!isFloor(tx + dx, tz2 + dz)) best = Math.min(best, Math.hypot(dx, dz)); return best; };
    const openSpot = (x, z) => {
      let bestP = { x: x + 2.6, z }, bestC = -1;
      for (let k = 0; k < 12; k++) { const a2 = (k / 12) * Math.PI * 2; for (const r of [2.6, 3.2]) { const px = x + Math.cos(a2) * r, pz = z + Math.sin(a2) * r, c = clearance(px, pz); if (c > bestC) { bestC = c; bestP = { x: px, z: pz }; } } }
      return bestP;
    };
    // 入口・階段・帰還ポータル
    const at = (id) => { const [tx, tzz] = d.center(d.rooms[id]); const [x, z] = R.tileToWorld(tx, tzz); return new V3(x, 0, z); };
    const start = at(d.start), stairs = at(d.stairs), portal = at(d.portal);
    const flat = (p, col, s, op) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: col, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.position.set(p.x, 0.06, p.z); dunGroup.add(m); return m; };
    const s0 = flat(start, 0x7fd8ff, 4, 0.35); dunAnim.push({ m: s0, spin: 0.2 });
    // 階段: 地面に開いた光る穴（下へ続く）
    const st1 = flat(stairs, 0xffb84a, 5, 0.9), hole = new THREE.Mesh(new THREE.CircleGeometry(1.7, 32), new THREE.MeshBasicMaterial({ color: 0x05030a }));
    hole.rotation.x = -Math.PI / 2; hole.position.set(stairs.x, 0.07, stairs.z); dunGroup.add(hole);
    const sbeam = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 6, 24, 1, true), new THREE.MeshBasicMaterial({ color: 0xffb84a, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    sbeam.position.set(stairs.x, 3, stairs.z); dunGroup.add(sbeam);
    // 第33版: 「下の階へ」「帰還ポータル」の看板はなくした（穴とポータルに触れると使える）
    dunAnim.push({ m: st1, spin: -0.6 });
    const stairsParts = [st1, hole, sbeam];
    // 帰還ポータル: 立った青い渦
    const pg = new THREE.Group(); pg.position.set(portal.x, 0, portal.z); dunGroup.add(pg);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.8, 0.16, 8, 40), new THREE.MeshStandardMaterial({ color: 0x3a5a7a, emissive: 0x2f78d8, emissiveIntensity: 0.7 }));
    ring.position.y = 2.2; pg.add(ring);
    const swirl = new THREE.Mesh(new THREE.CircleGeometry(1.7, 40), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x2f78d8, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    swirl.position.y = 2.2; pg.add(swirl);
    const pgl = FX.glowSprite('#2f68b8', 4); pgl.position.y = 2.2; pg.add(pgl);
    dunAnim.push({ m: swirl, spin: 1.4 }, { face: pg });
    // 第36版: 地域の飾り。溶岩の深層は床に光る溶岩だまり、凍てつく玉座は壁ぎわに氷の結晶
    if (d.area === 3 || d.area === 4) {
      const lavaM = new THREE.MeshBasicMaterial({ color: 0xff5a10, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
      const iceM = new THREE.MeshStandardMaterial({ color: 0xbfefff, emissive: 0x3aa8ff, emissiveIntensity: 0.9, roughness: 0.05, transparent: true, opacity: 0.85, flatShading: true });
      let placed = 0;
      for (let k = 0; k < 300 && placed < 16; k++) {
        const [x, z] = floorTiles[Math.floor(Math.random() * floorTiles.length)], [wx, wz] = R.tileToWorld(x, z);
        if ([start, stairs, portal].some((p) => Math.hypot(p.x - wx, p.z - wz) < 4)) continue;
        if (d.area === 3) {
          let open = true; for (let dz = -1; dz <= 1 && open; dz++) for (let dx = -1; dx <= 1; dx++) if (!isFloor(x + dx, z + dz)) { open = false; break; }
          if (!open) continue;
          const pool = new THREE.Mesh(new THREE.CircleGeometry(rand(0.6, 1.3), 18), lavaM); pool.rotation.x = -Math.PI / 2; pool.position.set(wx + rand(-0.4, 0.4), 0.05, wz + rand(-0.4, 0.4)); dunGroup.add(pool);
          const gl = FX.glowSprite('#ff6a1a', 2.6); gl.position.set(pool.position.x, 0.5, pool.position.z); dunGroup.add(gl); dunAnim.push({ torch: gl, ph: rand(0, 10) });
        } else {
          const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([a2, b2]) => !isFloor(x + a2, z + b2)); if (!nb) continue;
          const cg = new THREE.Group(); cg.position.set(wx + nb[0] * 0.7, 0, wz + nb[1] * 0.7); dunGroup.add(cg);
          for (let j = 0; j < 5; j++) { const c = new THREE.Mesh(new THREE.OctahedronGeometry(rand(0.15, 0.3), 0), iceM); c.scale.y = rand(2.2, 4); c.position.set(rand(-0.35, 0.35), rand(0.3, 0.7), rand(-0.35, 0.35)); c.rotation.set(rand(-0.4, 0.4), rand(0, 6), rand(-0.4, 0.4)); cg.add(c); }
        }
        placed++;
      }
    }
    // 第37版: 守護者の部屋の入口に、重い扉（はじめは閉まっている）
    const doors = (d.doors || []).map((dr) => {
      const [ax, az] = R.tileToWorld(dr.cells[0][0], dr.cells[0][1]), [bx, bz] = R.tileToWorld(dr.cells[1][0], dr.cells[1][1]);
      const cx = (ax + bx) / 2, cz = (az + bz) / 2, alongX = dr.out[1] !== 0;
      const m = makeDoor(cx, cz, [-dr.out[0], -dr.out[1]]);
      dunGroup.add(m.g);
      const sx = cx - dr.out[0] * 0.5, sz = cz - dr.out[1] * 0.5; // 第40版: 扉の板は部屋の側（中心から 0.9m）にあるので、そこまでふさぐ
      const solid = addSolid(stageSolids.dungeon, sx, sz, alongX ? 2.0 : 0.55, alongX ? 0.55 : 2.0, WALL_H);
      return { x: cx, z: cz, out: dr.out, open: false, k: 0, leaves: m.leaves, solid, g: m.g };
    });
    // 第48版: 隠し部屋（迷路の東どなりの別の空間）。迷路の行き止まりの扉と、中の扉（西の壁）。中身で明かりと飾りを変える
    let hidden = null;
    if (d.hidden && d.hidden.door) {
      const H = d.hidden;
      const faceAt = (dr) => { const [ax, az] = R.tileToWorld(dr.cells[0][0], dr.cells[0][1]), [bx, bz] = R.tileToWorld(dr.cells[1][0], dr.cells[1][1]); return { x: (ax + bx) / 2 + dr.out[0] * T / 2, z: (az + bz) / 2 + dr.out[1] * T / 2, out: dr.out }; };
      const di = faceAt(H.door), de = faceAt(H.exit);
      const D1 = makeRuneDoor(di.x, di.z, [-di.out[0], -di.out[1]]), D2 = makeRuneDoor(de.x, de.z, [-de.out[0], -de.out[1]]);
      dunGroup.add(D1.g, D2.g); dunAnim.push({ rune: D1, ph: 0 }, { rune: D2, ph: 1.6 });
      const yawOf = (dx, dz) => Math.atan2(-dx, -dz); // その向きを見るときの向き（カメラの yaw）
      hidden = { kind: H.kind, doorIn: di, doorOut: de, exitRune: D2, locked: false,
        inside: { x: de.x - de.out[0] * 3.4, z: de.z - de.out[1] * 3.4, yaw: yawOf(-de.out[0], -de.out[1]) },
        outside: { x: di.x - di.out[0] * 2.8, z: di.z - di.out[1] * 2.8, yaw: yawOf(-di.out[0], -di.out[1]) } };
      const gold = H.kind === 'treasure', col = gold ? '#ffcf5a' : '#ff3a2a';
      const x0 = H.x0, z0 = H.z0, x1 = H.x0 + H.w - 1, z1 = H.z0 + H.h - 1, zMid = H.z0 + H.h / 2;
      for (let x = x0 + 2; x <= x1 - 1; x += 4) { torchAt(x, z0 - 1, 0, 1, col); torchAt(x, z1 + 1, 0, -1, col); }
      for (let z = z0 + 2; z <= z1 - 1; z += 4) { if (Math.abs(z + 0.5 - zMid) > 2.5) torchAt(x0 - 1, z, 1, 0, col); torchAt(x1 + 1, z, -1, 0, col); }
      // 壁の柱（4 マスおき）
      const wcols = [];
      for (let x = x0 + 4; x < x1; x += 4) { [[z0 - 1, 1], [z1 + 1, -1]].forEach(([zz, nz]) => { const [wx, wz] = R.tileToWorld(x, zz); wcols.push([1.0, WALL_VIS, 1.0, wx, WALL_VIS / 2, wz + nz * 0.8]); }); }
      for (let z = z0 + 4; z < z1; z += 4) { if (Math.abs(z + 0.5 - zMid) > 3) { const [wx, wz] = R.tileToWorld(x0 - 1, z); wcols.push([1.0, WALL_VIS, 1.0, wx + 0.8, WALL_VIS / 2, wz]); } const [wx2, wz2] = R.tileToWorld(x1 + 1, z); wcols.push([1.0, WALL_VIS, 1.0, wx2 - 0.8, WALL_VIS / 2, wz2]); }
      dunGroup.add(stoneMesh(wcols, dunStone.pillar, 1.2));
      const [cx, cz] = R.tileToWorld(x0 + H.w / 2 - 0.5, z0 + H.h / 2 - 0.5);
      // 広い部屋なので、まん中の高いところにも明かり（見えない明かり。近くの明かりとして使われる）
      [[-5, -4], [5, 4]].forEach(([ox, oz]) => dunLights.torches.push({ x: cx + ox, y: 5.2, z: cz + oz, ph: rand(0, 10), col }));
      if (gold) {
        // 宝物庫: 金貨の山、金の帯の柱、きらめき
        const goldM = new THREE.MeshStandardMaterial({ color: 0xd8a640, roughness: 0.35, metalness: 0.35, emissive: 0x4a3000, emissiveIntensity: 0.7 });
        for (let k = 0; k < 9; k++) {
          const a = k / 9 * Math.PI * 2 + 0.3, r = 4 + (k % 3) * 2.2, px = cx + Math.cos(a) * r, pz = cz + Math.sin(a) * r, rr = rand(0.8, 1.6);
          const pile = new THREE.Mesh(new THREE.ConeGeometry(rr, rr * 0.55, 14), goldM); pile.position.set(px, rr * 0.27, pz); dunGroup.add(pile);
          for (let j = 0; j < 8; j++) { const cn = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.03, 10), goldM); cn.position.set(px + rand(-rr - 0.6, rr + 0.6), 0.03, pz + rand(-rr - 0.6, rr + 0.6)); cn.rotation.set(rand(-0.3, 0.3), 0, rand(-0.3, 0.3)); dunGroup.add(cn); }
          const sp = FX.glowSprite('#ffd86a', 1.4); sp.material = sp.material.clone(); sp.position.set(px, rr * 0.6, pz); dunGroup.add(sp); dunAnim.push({ coin: sp, ph: rand(0, 10) });
        }
        const band = goldM;
        [[-7, -7], [7, -7], [-7, 7], [7, 7]].forEach(([ox, oz]) => {
          const px = cx + ox, pz = cz + oz;
          const col2 = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.85, WALL_VIS, 14), dunStone.pillar); col2.position.set(px, WALL_VIS / 2, pz); dunGroup.add(col2);
          [0.6, 3.0, WALL_VIS - 0.7].forEach((y) => { const b2 = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 0.25, 14), band); b2.position.set(px, y, pz); dunGroup.add(b2); });
          addSolid(stageSolids.dungeon, px, pz, 0.8, 0.8, WALL_H);
        });
        flat(new V3(cx, 0, cz), 0xffc84a, 12, 0.25);
      } else {
        // 闘技場: 赤い魔法陣、崩れた柱、天井から下がる鎖
        const ring = flat(new V3(cx, 0, cz), 0xff2a1a, 14, 0.55); dunAnim.push({ m: ring, spin: 0.15 });
        const iron = new THREE.MeshStandardMaterial({ color: 0x2a2628, roughness: 0.55, metalness: 0.5 });
        for (let k = 0; k < 7; k++) {
          const a = Math.PI + 0.9 + k / 6 * (Math.PI * 2 - 1.8), r = rand(9, 11), px = cx + Math.cos(a) * r, pz = cz + Math.sin(a) * r, h = rand(1.2, 3.8); // 入口（西）の正面はあける
          const pc = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.75, h, 10), dunStone.pillar); pc.position.set(px, h / 2, pz); pc.rotation.set(rand(-0.08, 0.08), rand(0, 6), rand(-0.08, 0.08)); dunGroup.add(pc);
          const top = new THREE.Mesh(new THREE.DodecahedronGeometry(0.5, 0), dunStone.dark); top.position.set(px + rand(-1.2, 1.2), 0.35, pz + rand(-1.2, 1.2)); top.rotation.set(rand(0, 3), rand(0, 3), 0); dunGroup.add(top);
          addSolid(stageSolids.dungeon, px, pz, 0.7, 0.7, h);
        }
        for (let k = 0; k < 10; k++) {
          const a = rand(0, Math.PI * 2), r = rand(3, 13), px = cx + Math.cos(a) * r, pz = cz + Math.sin(a) * r, len = rand(1.2, 2.6);
          const ch = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, len, 5), iron); ch.position.set(px, WALL_VIS - len / 2, pz); dunGroup.add(ch);
          const hook = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.04, 5, 10), iron); hook.position.set(px, WALL_VIS - len - 0.15, pz); hook.rotation.y = rand(0, 3); dunGroup.add(hook);
        }
      }
    }
    wardBoxes = [];
    W.dun = { doors, signs: [], data: d, hidden, start, stairs, portal, stairsOpen: !d.boss, stairsParts, portalGroup: pg, torches: dunLights.torches.length, pillars: cols.length / 3, area: d.area || 0, theme };
    W.setStairsOpen(!d.boss);
    if (W.stage === 'dungeon') { solids = stageSolids.dungeon; applyTime(timeK); } // 階ごとに霧の濃さが変わる（守護者の階）
    return W.dun;
  };
  // 第48版: 隠し部屋の中の扉。モンスターを倒すまでは紋様が赤く光る
  W.setHiddenLocked = function (v) {
    const H = W.dun && W.dun.hidden; if (!H || H.locked === v) return;
    H.locked = v; H.exitRune.mat.emissive.set(v ? 0xff2a1a : 0xa050ff); H.exitRune.glow.material.color.set(v ? 0xff2a1a : 0xa050ff);
  };
  // ボスの階では、ボスを倒すまで階段が閉じている
  W.setStairsOpen = function (v) {
    if (!W.dun) return;
    W.dun.stairsOpen = !!v;
    W.dun.stairsParts.forEach((o) => { o.visible = !!v; });
  };

  // ======================================================================
  //  第52版: 草原（天の魔導王と戦う場所）
  //  - 半径 120m の原っぱ（第53版で 46m から広げた）。風に揺れる草と花（同じ形をまとめて描く InstancedMesh。揺れは頂点の計算でする）
  //  - 魔法で草が反応する: 火で焦げる・氷で凍る・風や衝撃でなびく。跡は少しずつ元に戻る（W.fieldMark）
  //  - まわりは丘と森。第3段階で「天の領域」に変わる（空が星空になり、浮かぶ遺跡がせり上がり、地面に金の魔法陣。W.fieldDomain）
  // ======================================================================
  const FIELD_R = 120; W.FIELD_R = FIELD_R;
  const DAWN = { sky: new THREE.Color('#ffb48a'), sun: new THREE.Color('#ff9a50'), fog: new THREE.Color('#d9826a') };
  const FLD = { dawnK: 0, dawnT: 0, dawnDur: 0, dawnSun: new THREE.Vector3(0.545, -0.07, -0.838).normalize(), lan: [], lm: null, lanPts: null, lanGlass: null, base: 0.8, baseTo: 0.8, dimNow: 0, dimTo: 0, dimT: 0, cells: [], cam: new THREE.Vector3(0, 0, 96), ruinK: 0, rifts: [], g: null, uni: null, mark: null, markTex: null, decayT: 0, upT: 0, dirty: false, ruins: [], circle: null, circleMat: null, domain: 0, domainTo: 0, portal: null, grassN: 0, flowerN: 0, motesT: 0 };
  W.fieldInfo = () => ({ dawn: Math.round(FLD.dawnK * 100) / 100, sunY: Math.round(FLD.dawnSun.y * 100) / 100, lanterns: FLD.lan.length, lit: FLD.lan.filter((q) => q.lit).length, lights: FLD.lm ? FLD.lm.lights.length : 0, base: Math.round(FLD.base * 100) / 100, dim: Math.round(FLD.dimNow * 100) / 100, grass: FLD.grassN, flowers: FLD.flowerN, domain: Math.round(FLD.domain * 100) / 100, ruins: FLD.ruins.length, built: !!FLD.g });
  const MARK_N = 256, MARK_H = 128; // 草の反応の表: 256×256 マス（1 マス 1m）。原点のまわり 256m 四方
  // まわりの丘の高さ（原っぱの中は 0）
  function hillH(x, z) {
    const r = Math.hypot(x, z), a = Math.atan2(z, x);
    if (r < 123) return 0;
    const k = Math.min(1, (r - 123) / 40), s = k * k * (3 - 2 * k);
    const n = 0.55 + 0.25 * Math.sin(a * 3 + 1.3) + 0.15 * Math.sin(a * 7 + 0.4) + 0.08 * Math.sin(a * 13 + r * 0.05);
    return s * (6 + 14 * n) + Math.max(0, r - 200) * 0.2;
  }
  W.fieldHill = hillH;
  // 草と花の材質: 風で揺れ、反応の表（赤 = 焦げ、緑 = 凍り、青 = なびき、透明度 = なびく向き）で色と形が変わる
  function swayMaterial(H, far) {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = FLD.uni.uTime; sh.uniforms.uMark = FLD.uni.uMark; sh.uniforms.uDomain = FLD.uni.uDomain; sh.uniforms.uCam = FLD.uni.uCam;
      sh.vertexShader = 'uniform float uTime; uniform sampler2D uMark; uniform vec3 uCam; varying vec3 vMark;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wp0 = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec4 mk = texture2D(uMark, vec2((wp0.x + ${MARK_H.toFixed(1)}) / ${MARK_N.toFixed(1)}, (wp0.z + ${MARK_H.toFixed(1)}) / ${MARK_N.toFixed(1)}));
        float hh = clamp(position.y / ${H.toFixed(2)}, 0.0, 1.0);
        vMark = mk.rgb;
        float dc = distance(wp0.xz, uCam.xz); // 第53版: Lambert の材質には cameraPosition が渡らない（原点のままだった）ので、自分で渡す
        transformed.y *= (1.0 - 0.7 * mk.r) * (1.0 - 0.7 * mk.b) * (1.0 - smoothstep(${(far * 0.72).toFixed(1)}, ${far.toFixed(1)}, dc));
        float stiff = 1.0 - mk.g * 0.92;
        float w = sin(uTime * 1.6 + wp0.x * 0.31 + wp0.z * 0.23) * 0.6 + sin(uTime * 2.7 + wp0.x * 0.9 - wp0.z * 0.6) * 0.25 + 0.25;
        float ang = mk.a * 6.2831853;
        transformed.x += (w * 0.2 * stiff * hh * hh) + cos(ang) * mk.b * hh * 0.45;
        transformed.z += (w * 0.08 * stiff * hh * hh) + sin(ang) * mk.b * hh * 0.45;`);
      sh.fragmentShader = 'uniform float uDomain; varying vec3 vMark;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        vec3 gc = diffuseColor.rgb;
        gc = mix(gc, vec3(0.07, 0.05, 0.035), clamp(vMark.r * 1.1, 0.0, 1.0));
        gc = mix(gc, vec3(0.72, 0.86, 1.0), clamp(vMark.g * 0.95, 0.0, 1.0));
        gc = mix(gc, gc * vec3(0.5, 0.7, 1.3) + vec3(0.0, 0.02, 0.07), uDomain * 0.75);
        diffuseColor.rgb = gc;`);
      lmInject(sh, true); // 第56版: 灯籠や魔法陣の光で照らされる
    };
    return m;
  }
  // 草の房（細い葉 7 枚。法線は上向きにそろえて、やわらかい明るさにする）
  function tuftGeometry(seed) {
    let s0 = seed; const rnd = () => { s0 = (s0 * 16807) % 2147483647; return s0 / 2147483647; };
    const pos = [], col = [], nor = [], idx = [];
    for (let b = 0; b < 7; b++) {
      const a = rnd() * Math.PI * 2, r = rnd() * 0.16, x0 = Math.cos(a) * r, z0 = Math.sin(a) * r, h = 0.45 + rnd() * 0.5, lean = 0.1 + rnd() * 0.25, la = rnd() * Math.PI * 2;
      const wd = 0.035 + rnd() * 0.025, fa = rnd() * Math.PI, fx = Math.cos(fa) * wd, fz = Math.sin(fa) * wd, v0 = pos.length / 3;
      [[0, 1], [0.55, 0.75], [1, 0]].forEach(([t, wk], k) => {
        const lx = Math.cos(la) * lean * t * t, lz = Math.sin(la) * lean * t * t, y = h * t;
        if (k < 2) { pos.push(x0 + lx - fx * wk, y, z0 + lz - fz * wk, x0 + lx + fx * wk, y, z0 + lz + fz * wk); }
        else pos.push(x0 + lx, y, z0 + lz);
        const c = [0.1 + 0.42 * t, 0.24 + 0.5 * t, 0.05 + 0.16 * t];
        for (let q = 0; q < (k < 2 ? 2 : 1); q++) { col.push(...c); nor.push(0, 1, 0); }
      });
      idx.push(v0, v0 + 1, v0 + 3, v0, v0 + 3, v0 + 2, v0 + 2, v0 + 3, v0 + 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
    return g;
  }
  // 花（十字に組んだ小さな面と、上向きの面。色は 1 本ごとに変える）
  function flowerGeometry() {
    const pos = [], idx = [], s = 0.075, y = 0.42;
    const quad = (a, b, c, d) => { const v = pos.length / 3; pos.push(...a, ...b, ...c, ...d); idx.push(v, v + 1, v + 2, v, v + 2, v + 3); };
    quad([-s, y - s, 0], [s, y - s, 0], [s, y + s, 0], [-s, y + s, 0]);
    quad([0, y - s, -s], [0, y - s, s], [0, y + s, s], [0, y + s, -s]);
    quad([-s, y, -s], [s, y, -s], [s, y, s], [-s, y, s]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length).fill(1), 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(Array.from({ length: pos.length / 3 }, () => [0, 1, 0]).flat(), 3));
    g.setIndex(idx);
    return g;
  }
  // 地面の金の魔法陣（第3段階）
  function domainCircleTex() {
    return FX.canvasTex(1024, 1024, (c, w) => {
      const C = w / 2; c.clearRect(0, 0, w, w); c.strokeStyle = '#ffffff'; c.fillStyle = '#ffffff'; c.lineCap = 'round';
      const ring = (r, lw) => { c.lineWidth = lw; c.beginPath(); c.arc(C, C, r, 0, Math.PI * 2); c.stroke(); };
      ring(500, 10); ring(470, 4); ring(330, 8); ring(300, 3); ring(150, 6); ring(120, 2);
      for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; c.lineWidth = 4; c.beginPath(); c.moveTo(C + Math.cos(a) * 330, C + Math.sin(a) * 330); c.lineTo(C + Math.cos(a) * 470, C + Math.sin(a) * 470); c.stroke(); }
      c.lineWidth = 5; c.beginPath(); for (let k = 0; k <= 7; k++) { const aa = ((k * 3) % 7 / 7) * Math.PI * 2 - Math.PI / 2, x = C + Math.cos(aa) * 300, y = C + Math.sin(aa) * 300; if (k) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); // 七芒星
      for (let k = 0; k < 36; k++) { const a = (k / 36) * Math.PI * 2; c.save(); c.translate(C + Math.cos(a) * 400, C + Math.sin(a) * 400); c.rotate(a + Math.PI / 2); c.lineWidth = 3; c.beginPath(); c.moveTo(-14, -10); c.lineTo(0, 12); c.lineTo(14, -10); c.moveTo(0, -14); c.lineTo(0, 4); c.stroke(); c.restore(); }
      for (let k = 0; k < 7; k++) { const a = (k / 7) * Math.PI * 2 - Math.PI / 2; c.beginPath(); c.arc(C + Math.cos(a) * 300, C + Math.sin(a) * 300, 22, 0, Math.PI * 2); c.lineWidth = 5; c.stroke(); }
    });
  }
  function buildField() {
    const g = new THREE.Group(); decor.field = g; FLD.g = g; scene.add(g); g.visible = false;
    stageSolids.field = [];
    const S = stageSolids.field;
    FLD.uni = { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uDomain: { value: 0 }, uMark: { value: null } };
    FLD.mark = new Uint8Array(MARK_N * MARK_N * 4);
    FLD.markTex = new THREE.DataTexture(FLD.mark, MARK_N, MARK_N, THREE.RGBAFormat);
    FLD.markTex.magFilter = THREE.LinearFilter; FLD.markTex.minFilter = THREE.LinearFilter; FLD.markTex.needsUpdate = true;
    FLD.uni.uMark.value = FLD.markTex;
    // 地面: 明るい草色（土の小さなむらと、草の葉の筋）
    const gt = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#4f8a2e'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 70; i++) { c.fillStyle = `rgba(${rand(40, 90) | 0},${rand(90, 140) | 0},${rand(20, 50) | 0},${rand(0.15, 0.35)})`; c.beginPath(); c.ellipse(rand(0, w), rand(0, w), rand(10, 40), rand(6, 24), rand(0, 3), 0, Math.PI * 2); c.fill(); }
      for (let i = 0; i < 2600; i++) { const v = rand(0.6, 1.25); c.strokeStyle = `rgba(${(70 * v) | 0},${(130 * v) | 0},${(40 * v) | 0},${rand(0.2, 0.55)})`; c.lineWidth = 1; const x = rand(0, w), y = rand(0, w); c.beginPath(); c.moveTo(x, y); c.lineTo(x + rand(-2, 2), y - rand(2, 6)); c.stroke(); }
      for (let i = 0; i < 160; i++) { c.fillStyle = `rgba(${rand(90, 130) | 0},${rand(70, 100) | 0},${rand(40, 60) | 0},${rand(0.15, 0.3)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 3), rand(1, 3)); }
    });
    gt.wrapS = gt.wrapT = THREE.RepeatWrapping; gt.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const gIn = gt.clone(); gIn.needsUpdate = true; gIn.repeat.set(CH_SIZE / 5, CH_SIZE / 5);
    const gOut = gt.clone(); gOut.needsUpdate = true; gOut.repeat.set(1 / 5, 1 / 5);
    groundTex.field = { inner: gIn, outer: gOut };
    // まわりの丘（極座標の網。草の模様は世界の位置で貼る）
    {
      const RS = [122.5, 124, 127, 131, 136, 143, 152, 164, 180, 200, 228, 265, 315, 380, 450], AN = 160, pos = [], col = [], uv = [], idx = [];
      RS.forEach((r) => { for (let i = 0; i <= AN; i++) { const a = (i / AN) * Math.PI * 2, x = Math.cos(a) * r, z = Math.sin(a) * r, h = r < 123 ? 0.02 : hillH(x, z) + 0.02; pos.push(x, h, z); uv.push(x / 5, z / 5); const n = 0.82 + 0.18 * Math.sin(a * 11 + r * 0.3) + Math.min(0.15, h * 0.012); col.push(n * 0.95, n, n * 0.9); } });
      for (let j = 0; j < RS.length - 1; j++) for (let i = 0; i < AN; i++) { const a = j * (AN + 1) + i, b = a + AN + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
      const hg = new THREE.BufferGeometry();
      hg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); hg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); hg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      hg.setIndex(idx); hg.computeVertexNormals();
      const ht = gt.clone(); ht.needsUpdate = true; ht.repeat.set(1, 1);
      const hm = new THREE.Mesh(hg, new THREE.MeshLambertMaterial({ map: ht, vertexColors: true }));
      hm.userData.fieldHills = true; g.add(hm);
    }
    // 森（丘の上の木と岩）。素材がなければ、簡単な木
    let seed = 5252; const rr = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const AS = MG.Assets;
    const trees = [];
    for (let i = 0; i < 320; i++) { const a = rr() * Math.PI * 2, r = 131 + rr() * 75, x = Math.cos(a) * r, z = Math.sin(a) * r; trees.push({ x, z, y: hillH(x, z) - 0.15, h: 8 + rr() * 7, ry: rr() * 6.28 }); }
    if (AS && AS.modelInfo('tree1') && AS.modelInfo('tree2')) {
      const big = { tree1: [], tree2: [] }, leafTint = () => new THREE.Color(0.85 + rr() * 0.3, 0.9 + rr() * 0.22, 0.75 + rr() * 0.2);
      trees.forEach((t) => { const k = rr() < 0.5 ? 'tree2' : 'tree1'; big[k].push({ x: t.x, z: t.z, y: t.y, s: t.h / AS.modelInfo(k).height, ry: t.ry, tint: leafTint() }); });
      Object.entries(big).forEach(([k, l]) => AS.instances(k, l, g));
      if (AS.modelInfo('rock2')) { const rocks = []; for (let i = 0; i < 46; i++) { const a = rr() * Math.PI * 2, r = 124 + rr() * 34, x = Math.cos(a) * r, z = Math.sin(a) * r; const sc = 0.9 + rr() * 1.6; rocks.push({ x, z, y: hillH(x, z) - 0.2 * sc, s: sc, ry: rr() * 6.28 }); } AS.instances('rock2', rocks, g); }
    } else {
      const bark = new THREE.MeshLambertMaterial({ color: 0x5a3a24 }), leaf = new THREE.MeshLambertMaterial({ color: 0x3f7a2c, flatShading: true });
      const tr = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.25, 0.35, 1, 6), bark, trees.length), lf = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), leaf, trees.length);
      const mt = new THREE.Matrix4();
      trees.forEach((t, i) => { mt.makeScale(1, t.h * 0.45, 1).setPosition(t.x, t.y + t.h * 0.22, t.z); tr.setMatrixAt(i, mt); mt.makeScale(t.h * 0.3, t.h * 0.34, t.h * 0.3).setPosition(t.x, t.y + t.h * 0.62, t.z); lf.setMatrixAt(i, mt); });
      tr.frustumCulled = lf.frustumCulled = false; g.add(tr); g.add(lf);
    }
    // 原っぱの中の大岩（盾にできる。苔の色）
    const rockM = new THREE.MeshStandardMaterial({ color: 0x8a8a7e, roughness: 0.95, flatShading: true });
    const mossM = new THREE.MeshStandardMaterial({ color: 0x5a7a34, roughness: 1, flatShading: true });
    const BOULDERS = [[-22, 8, 2.2], [24, 4, 2.6], [-14, -26, 2.0], [16, -24, 1.8], [-34, -6, 2.4], [33, -14, 2.0], [6, 22, 1.6], // 第53版: 広げた分の大岩
      [-52, 40, 3.0], [48, 52, 2.6], [-70, -18, 3.4], [66, -30, 3.0], [-40, -64, 2.8], [30, -78, 3.2], [-88, 30, 2.6], [86, 10, 3.0], [-20, 70, 2.2], [22, 76, 2.4], [0, -50, 2.6], [-62, -82, 3.6], [70, -72, 2.8], [-96, -40, 3.0], [96, 46, 3.2], [40, 96, 2.0], [-44, 92, 2.4]]; BOULDERS.forEach(([x, z, r], i) => {
      const geo = new THREE.IcosahedronGeometry(r, 1), pa = geo.attributes.position;
      for (let q = 0; q < pa.count; q++) { const k = 0.82 + prand(pa.getX(q) * 3 + i, pa.getY(q) * 3, pa.getZ(q) * 3) * 0.35; pa.setXYZ(q, pa.getX(q) * k, pa.getY(q) * k * 0.8, pa.getZ(q) * k); }
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, rockM); m.position.set(x, r * 0.45, z); m.rotation.y = i * 1.3; g.add(m);
      const moss = new THREE.Mesh(new THREE.SphereGeometry(r * 0.92, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.32), mossM); moss.position.set(x, r * 0.62, z); moss.scale.set(1, 0.55, 1); g.add(moss);
      addSolid(S, x, z, r * 0.78, r * 0.78, r * 1.25);
    });
    // 草（16m 四方のかたまりごとに分けて、画面の外のかたまりと、遠いかたまりは描かない）
    const tuft = [tuftGeometry(11), tuftGeometry(23), tuftGeometry(37)];
    const grassMat = swayMaterial(0.95, 62), flowerMat = swayMaterial(0.5, 48);
    const CELL = 16, NC = 16, H0 = NC * CELL / 2, col = new THREE.Color(), mt = new THREE.Matrix4();
    const flowerCols = ['#4a6cff', '#3f5ae8', '#ff4a5a', '#ff7ab0', '#ffffff', '#ffe066', '#b07aff'];
    for (let cz = 0; cz < NC; cz++) for (let cx = 0; cx < NC; cx++) {
      const x0 = -H0 + cx * CELL, z0 = -H0 + cz * CELL, list = [], fl = [], cell = { x: x0 + CELL / 2, z: z0 + CELL / 2, ms: [] };
      for (let i = 0; i < 300; i++) {
        const x = x0 + rr() * CELL, z = z0 + rr() * CELL, r = Math.hypot(x, z);
        if (r > 128) continue;
        if (Math.abs(x) < 2.2 && z > 94 && z < 106) continue; // 帰還の門の前は短く刈ってある
        list.push([x, hillH(x, z), z, 0.75 + rr() * 0.6]);
        if (rr() < 0.32 && r < 122) fl.push([x + rr() - 0.5, z + rr() - 0.5, flowerCols[(rr() * flowerCols.length) | 0], 0.8 + rr() * 0.6]);
      }
      if (!list.length) continue;
      const parts = [[], [], []]; list.forEach((p, i) => parts[i % 3].push(p));
      parts.forEach((pl, k) => {
        if (!pl.length) return;
        const geo = new THREE.BufferGeometry(); const src = tuft[k];
        geo.setAttribute('position', src.attributes.position); geo.setAttribute('color', src.attributes.color); geo.setAttribute('normal', src.attributes.normal); geo.setIndex(src.index);
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(x0 + CELL / 2, 2, z0 + CELL / 2), CELL * 0.75 + 2);
        const im = new THREE.InstancedMesh(geo, grassMat, pl.length);
        pl.forEach(([x, y, z, s], i) => { mt.makeScale(s, s * (0.85 + ((i * 7) % 5) * 0.08), s).setPosition(x, y, z); im.setMatrixAt(i, mt); const v = 0.85 + ((i * 13) % 7) * 0.05; col.setRGB(v, v * (0.95 + ((i * 3) % 4) * 0.03), v * 0.9); im.setColorAt(i, col); });
        im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true;
        g.add(im); cell.ms.push(im); FLD.grassN += pl.length;
      });
      if (fl.length) {
        const geo = flowerGeometry(); geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(x0 + CELL / 2, 1, z0 + CELL / 2), CELL * 0.75 + 1);
        const im = new THREE.InstancedMesh(geo, flowerMat, fl.length);
        fl.forEach(([x, z, c, s], i) => { mt.makeScale(s, s, s).setPosition(x, hillH(x, z), z); im.setMatrixAt(i, mt); col.set(c); im.setColorAt(i, col); });
        im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true;
        g.add(im); cell.ms.push(im); FLD.flowerN += fl.length;
      }
      FLD.cells.push(cell);
    }
    // 帰還の門（南）: 白い石の輪と、青い渦
    {
      const stone = new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.85, flatShading: true });
      const z = 104;
      [-1, 1].forEach((sd) => { const p = new THREE.Mesh(new THREE.BoxGeometry(1.1, 5.4, 1.1), stone); p.position.set(sd * 2.9, 2.7, z); g.add(p); addSolid(S, sd * 2.9, z, 0.6, 0.6, 5.4); });
      const top = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.9, 1.3), stone); top.position.set(0, 5.8, z); g.add(top);
      const m = new THREE.Mesh(new THREE.CircleGeometry(2.4, 40), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0x4fa8ff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.position.set(0, 2.7, z); g.add(m); FLD.portal = m;
      const gl = FX.glowSprite('#4fa8ff', 6); gl.position.set(0, 2.7, z); g.add(gl);
      const sign = makeSignboard('村へ帰る', Object.assign({ sub: 'TO VILLAGE', w: 2.6, h: 1.0, posts: 1.1 }, WOOD_SIGN)); sign.position.set(5.2, 0, 101.5); sign.rotation.y = Math.PI - 0.35; g.add(sign);
    }
    // 第3段階: 浮かぶ遺跡（ふだんは地面の下）と、地面の金の魔法陣
    {
      const st = new THREE.MeshStandardMaterial({ color: 0xcfc6b4, roughness: 0.8, flatShading: true, emissive: 0x302818, emissiveIntensity: 0.4 });
      const rune = new THREE.MeshBasicMaterial({ color: 0xffd36a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2 + 0.2, r = 58 + (i % 4) * 13, x = Math.cos(a) * r, z = Math.sin(a) * r, o = new THREE.Group();
        if (i % 3 === 0) { // 折れた柱
          const h = 5 + (i % 4); const c = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.0, h, 10), st); c.position.y = h / 2; o.add(c);
          const cap = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, 2.4), st); cap.position.y = h + 0.3; o.add(cap);
          const rg = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.06, 6, 24), rune); rg.rotation.x = Math.PI / 2; rg.position.y = h * 0.6; o.add(rg);
        } else if (i % 3 === 1) { // アーチのかけら
          const ar = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.55, 6, 12, Math.PI * 0.75), st); ar.position.y = 1.5; ar.rotation.z = 0.3; o.add(ar);
        } else { // 浮かぶ石の板
          const sl = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.7, 2.2), st); sl.position.y = 0.4; o.add(sl);
          const ln = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.12), rune); ln.rotation.x = -Math.PI / 2; ln.position.y = 0.76; o.add(ln);
        }
        o.position.set(x, -30, z); o.rotation.y = -a + Math.PI / 2; o.scale.setScalar(1.7 + (i % 3) * 0.3); g.add(o);
        FLD.ruins.push({ o, x, z, fy: (i % 3 === 0 ? 0 : 6 + (i % 5) * 3.5), ph: i * 1.7, spin: (i % 3 === 2 ? 0.15 : 0) * (i % 2 ? 1 : -1) });
      }
      FLD.circleMat = new THREE.MeshBasicMaterial({ map: domainCircleTex(), color: 0xffcf6a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const cm = new THREE.Mesh(new THREE.PlaneGeometry(232, 232), FLD.circleMat); cm.rotation.x = -Math.PI / 2; cm.position.y = 0.06; cm.visible = false; g.add(cm); FLD.circle = cm;
    }
    // 第53版: 天の領域の空に走る「空間の裂け目」（黒い割れ目と、光るふち）
    {
      const voidM = new THREE.MeshBasicMaterial({ map: W.crackTex(true), color: 0x000000, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false });
      const glowM = new THREE.MeshBasicMaterial({ map: W.crackTex(false), color: 0x9ad8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + rr() * 0.3, r = 70 + rr() * 90, y = 34 + rr() * 50, sz = 26 + rr() * 34, o = new THREE.Group();
        const v = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), voidM), gl = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), glowM);
        gl.position.z = 0.05; o.add(v, gl); o.position.set(Math.cos(a) * r, y, Math.sin(a) * r); o.lookAt(0, y * 0.4, 0); o.rotateZ(rr() * 6.28); o.visible = false; g.add(o);
        FLD.rifts.push({ o, ph: rr() * 6.28 });
      }
      FLD.riftM = [voidM, glowM];
    }
    lmInit(); buildLanterns(g, S, BOULDERS); // 第56版
    stash.field = { props: [], pillars: [], walls: [] };
  }
  // ======================================================================
  //  第56版: 光の地図・灯籠・光の粒（公開されている「蛾とランタン」のエフェクトの考え方を参考にした。コードは使っていない）
  //  - 光の地図: 草原を真上から見た 128×128 の絵（1 マス 2m）。灯籠・魔法陣・着弾の光を、丸いぼかしで足し描きする。
  //    草と地面の材質がこの絵の色を読んで明るくなるので、光源を何十個も置かずに済む（重さは光源 0 個分）
  //  - 灯籠: 草原に 42 基（内側の輪 12・つなぎ 6・外側の輪 24）。灯す・消すは W.lanternSet。火が飛び移る流れと音は game.js
  //  - 光の粒: 点の集まりを 1 回で描く材質（灯籠の炎と、魔導王のまわりの群れ）
  // ======================================================================
  const LM_N = 128;
  function glowPointsMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 400 }, uAlpha: { value: 1 } },
      vertexShader: 'attribute float aSize; attribute vec3 aCol; varying vec3 vCol; uniform float uScale;\n' +
        'void main() { vCol = aCol; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = aSize * uScale / max(0.1, -mv.z); }',
      fragmentShader: 'uniform float uAlpha; varying vec3 vCol;\n' +
        'void main() { float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard; float a = (1.0 - d) * (1.0 - d) + 0.6 * (1.0 - smoothstep(0.0, 0.22, d)); gl_FragColor = vec4(vCol * a * uAlpha, 1.0); }',
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
  }
  const pointScale = () => renderer.domElement.height / 2 / Math.tan((36 * Math.PI) / 180);
  W.pointScale = pointScale;
  // n 個の光の点（pos・col・size を書きかえて flush する）
  W.makeGlowPoints = function (n) {
    const geo = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('aCol', new THREE.BufferAttribute(col, 3)); geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    const mat = glowPointsMaterial(), pts = new THREE.Points(geo, mat); pts.frustumCulled = false;
    return { pts, pos, col, size, mat, flush() { geo.attributes.position.needsUpdate = true; geo.attributes.aCol.needsUpdate = true; geo.attributes.aSize.needsUpdate = true; } };
  };
  function lmInit() {
    const cv = document.createElement('canvas'); cv.width = cv.height = LM_N;
    const tex = new THREE.CanvasTexture(cv); tex.flipY = false; tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    FLD.lm = { cv, c: cv.getContext('2d'), tex, lights: [], t: 0, blank: false, draws: 0 };
    LMU.uLM.value = tex;
  }
  // 光を足す。x, z: 場所 / r: 半径 m / c: 色 / k: 強さ（1 で白く飛ぶ手前）/ life: 秒 / mode: 'fade' ふわっと出て消える・'flash' 一瞬強く・'grow' だんだん強く
  W.fieldLight = function (o) {
    if (W.stage !== 'field' || !FLD.lm || !o) return false;
    const col = new THREE.Color(o.c || '#ffffff'), L = FLD.lm.lights;
    if (L.length >= 160) L.shift();
    L.push({ x: +o.x || 0, z: +o.z || 0, r: Math.max(1, Math.min(60, +o.r || 6)), cr: col.r, cg: col.g, cb: col.b, k: o.k == null ? 1 : Math.max(0, Math.min(2, +o.k)), life: Math.max(0.05, Math.min(30, +o.life || 1)), t: 0, mode: o.mode || 'fade' });
    return true;
  };
  function lmDraw(dt) {
    const L = FLD.lm; if (!L) return;
    for (let i = L.lights.length - 1; i >= 0; i--) { const q = L.lights[i]; q.t += dt; if (q.t >= q.life) L.lights.splice(i, 1); }
    L.t -= dt; if (L.t > 0) return; L.t = 1 / 30; // 1 秒に 30 回まで描き直す
    const c = L.c, lit = FLD.lan.filter((q) => q.litK > 0.01 || q.flare > 0.01);
    c.globalCompositeOperation = 'source-over'; c.fillStyle = '#000'; c.fillRect(0, 0, LM_N, LM_N);
    if (!L.lights.length && !lit.length) { if (!L.blank) { L.blank = true; L.tex.needsUpdate = true; } return; }
    L.blank = false; L.draws++;
    c.globalCompositeOperation = 'lighter';
    const spot = (x, z, r, cr, cg, cb, a) => {
      if (a < 0.01) return;
      const px = (x + 128) / 2, pz = (z + 128) / 2, pr = r / 2, g = c.createRadialGradient(px, pz, 0, px, pz, pr);
      const s = (m) => `rgb(${Math.min(255, cr * a * m * 255) | 0},${Math.min(255, cg * a * m * 255) | 0},${Math.min(255, cb * a * m * 255) | 0})`;
      g.addColorStop(0, s(1)); g.addColorStop(0.35, s(0.5)); g.addColorStop(1, 'rgb(0,0,0)');
      c.fillStyle = g; c.fillRect(px - pr, pz - pr, pr * 2, pr * 2);
    };
    lit.forEach((q) => spot(q.x, q.z, 12 + q.flare * 10, 1.0, 0.6, 0.25, q.litK * (0.6 + q.flick * 0.08) + q.flare * 0.9));
    L.lights.forEach((q) => { const u = q.t / q.life, a = q.mode === 'flash' ? (1 - u) * (1 - u) : q.mode === 'grow' ? u * u : Math.min(1, q.t / 0.15) * (1 - u); spot(q.x, q.z, q.r, q.cr, q.cg, q.cb, a * q.k); });
    L.tex.needsUpdate = true;
  }
  const LAN_OFF = new THREE.Color(0.13, 0.15, 0.22), LAN_ON = new THREE.Color(1.0, 0.8, 0.46), lanC = new THREE.Color();
  function buildLanterns(g, S, rocks) {
    FLD.lan = [];
    const spots = [];
    for (let k = 0; k < 12; k++) spots.push([30, k / 12]);
    for (let k = 0; k < 6; k++) spots.push([52, k / 6]);
    for (let k = 0; k < 24; k++) spots.push([74, k / 24]);
    spots.forEach(([r0, f]) => {
      const a = f * Math.PI * 2 + Math.PI / 12; // 内側・つなぎ・外側の灯籠が同じ向きに並ぶ（飛び移れる距離になる）
      let r = r0, x = 0, z = 0;
      for (let tries = 0; tries < 6; tries++) { x = Math.cos(a) * r; z = Math.sin(a) * r; if (!rocks.some(([bx, bz, br]) => Math.hypot(bx - x, bz - z) < br + 2.2)) break; r = r0 + (tries % 2 ? -1 : 1) * (Math.floor(tries / 2) + 1) * 2.5; }
      FLD.lan.push({ x, z, y: 2.04, lit: false, litK: 0, flare: 0, flick: 0, ph: FLD.lan.length * 1.37 });
    });
    const n = FLD.lan.length, mt = new THREE.Matrix4();
    const stoneM = new THREE.MeshStandardMaterial({ color: 0x8c8576, roughness: 0.9, flatShading: true });
    const roofM = new THREE.MeshStandardMaterial({ color: 0x34343e, roughness: 0.6, metalness: 0.35, flatShading: true });
    const glassM = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const post = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.13, 0.2, 1.7, 6).translate(0, 0.85, 0), stoneM, n);
    const base = new THREE.InstancedMesh(new THREE.BoxGeometry(0.56, 0.22, 0.56).translate(0, 0.11, 0), stoneM, n);
    const frame = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.08, 0.5).translate(0, 1.74, 0), roofM, n);
    const roof = new THREE.InstancedMesh(new THREE.ConeGeometry(0.5, 0.44, 4).rotateY(Math.PI / 4).translate(0, 2.5, 0), roofM, n);
    const glass = new THREE.InstancedMesh(new THREE.BoxGeometry(0.38, 0.52, 0.38).translate(0, 2.04, 0), glassM, n);
    FLD.lan.forEach((L, i) => { mt.makeRotationY(i * 0.7).setPosition(L.x, hillH(L.x, L.z), L.z); [post, base, frame, roof, glass].forEach((m) => m.setMatrixAt(i, mt)); glass.setColorAt(i, LAN_OFF); addSolid(S, L.x, L.z, 0.3, 0.3, 2.7); });
    [post, base, frame, roof, glass].forEach((m) => { m.instanceMatrix.needsUpdate = true; m.frustumCulled = false; g.add(m); });
    glass.instanceColor.needsUpdate = true; FLD.lanGlass = glass;
    FLD.lanPts = W.makeGlowPoints(n); g.add(FLD.lanPts.pts);
    FLD.lan.forEach((L, i) => FLD.lanPts.pos.set([L.x, L.y, L.z], i * 3));
    FLD.lanPts.flush();
  }
  W.fieldLightAt = (x, z) => { if (!FLD.lm) return null; const d = FLD.lm.c.getImageData(Math.max(0, Math.min(LM_N - 1, Math.floor((x + 128) / 2))), Math.max(0, Math.min(LM_N - 1, Math.floor((z + 128) / 2))), 1, 1).data; return [d[0], d[1], d[2]]; }; // 動作確認用
  // 第57版: 灯った灯籠の光がどれだけ届いているか（0〜1）。x, z: 場所 / r: その場所の広がり（輪の半径）
  W.lanternLightAt = function (x, z, r) { let k = 0; for (const L of FLD.lan) { if (L.litK < 0.01) continue; const d = Math.max(0, Math.hypot(L.x - x, L.z - z) - (r || 0)); k = Math.max(k, L.litK * Math.max(0, 1 - d / 12)); } return k; };
  W.lanterns = () => FLD.lan.map((L) => ({ x: L.x, y: L.y, z: L.z, lit: L.lit }));
  // 灯す・消す（変わったときだけ true）。flare: 灯った瞬間に強く光る量
  W.lanternSet = function (i, on, flare) {
    const L = FLD.lan[i]; if (!L || L.lit === !!on) return false;
    L.lit = !!on; if (on) L.flare = flare == null ? 1 : Math.max(0, Math.min(2, flare));
    return true;
  };
  function updateLanterns(dt) {
    const P = FLD.lanPts; if (!P) return;
    const tm = FLD.uni.uTime.value;
    FLD.lan.forEach((L, i) => {
      L.litK += ((L.lit ? 1 : 0) - L.litK) * Math.min(1, dt * (L.lit ? 6 : 2.5));
      L.flare = Math.max(0, L.flare - dt * 1.6);
      L.flick = Math.sin(tm * 11 + L.ph) * 0.5 + Math.sin(tm * 23.7 + L.ph * 2) * 0.5;
      const k = Math.min(1.4, L.litK * (0.92 + L.flick * 0.08) + L.flare);
      P.size[i] = L.litK * (1.5 + L.flick * 0.12) + L.flare * 3.2;
      P.col[i * 3] = Math.min(1, k); P.col[i * 3 + 1] = 0.6 * Math.min(1, k); P.col[i * 3 + 2] = 0.26 * Math.min(1, k);
      lanC.copy(LAN_OFF).lerp(LAN_ON, Math.min(1, k)); FLD.lanGlass.setColorAt(i, lanC);
    });
    FLD.lanGlass.instanceColor.needsUpdate = true; P.mat.uniforms.uScale.value = pointScale(); P.flush();
  }
  // 第53版: ひび割れの模様（thick: 黒い裂け目用の太い線 / そうでなければ光るふち用の細い線）。中心から枝分かれして広がる
  const crackCache = {};
  W.crackTex = function (thick) {
    const key = thick ? 't' : 'n';
    if (crackCache[key]) return crackCache[key];
    let sd = 777; const rn = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
    crackCache[key] = FX.canvasTex(512, 512, (c, w) => {
      const C = w / 2; c.clearRect(0, 0, w, w); c.lineCap = 'round'; c.lineJoin = 'round';
      const branch = (x, y, a, len, lw, depth) => {
        let px = x, py = y;
        const n = 5 + ((rn() * 4) | 0);
        c.lineWidth = lw * (thick ? 2.6 : 1); c.strokeStyle = thick ? 'rgba(255,255,255,0.95)' : '#ffffff';
        c.beginPath(); c.moveTo(px, py);
        for (let k = 0; k < n; k++) { a += (rn() - 0.5) * 0.9; const st = len / n; px += Math.cos(a) * st; py += Math.sin(a) * st; c.lineTo(px, py); if (depth < 2 && rn() < 0.35) { c.stroke(); branch(px, py, a + (rn() < 0.5 ? -1 : 1) * (0.5 + rn() * 0.7), len * 0.45, lw * 0.6, depth + 1); c.lineWidth = lw * (thick ? 2.6 : 1); c.beginPath(); c.moveTo(px, py); } }
        c.stroke();
      };
      if (!thick) { c.shadowColor = '#ffffff'; c.shadowBlur = 8; }
      const m = 9; for (let k = 0; k < m; k++) branch(C, C, (k / m) * Math.PI * 2 + rn() * 0.4, 150 + rn() * 90, 5, 0);
      c.lineWidth = thick ? 6 : 2.5; [40, 95].forEach((r) => { c.beginPath(); for (let k = 0; k <= 14; k++) { const aa = (k / 14) * Math.PI * 2, rr2 = r * (0.85 + rn() * 0.3); if (k) c.lineTo(C + Math.cos(aa) * rr2, C + Math.sin(aa) * rr2); else c.moveTo(C + Math.cos(aa) * rr2, C + Math.sin(aa) * rr2); } c.stroke(); });
    });
    return crackCache[key];
  };
  // 草の反応を描く（p: 中心, r: 半径, kind: 'burn' 焦げ / 'frost' 凍り / 'flat' なびき / 'heal' 元に戻す, k: 強さ 0〜1）
  W.fieldMark = function (p, r, kind, k) {
    if (W.stage !== 'field' || !FLD.mark || !p) return false;
    k = k == null ? 1 : k; r = Math.max(0.8, Math.min(14, r));
    const M = FLD.mark, x0 = Math.floor(p.x + MARK_H - r), x1 = Math.ceil(p.x + MARK_H + r), z0 = Math.floor(p.z + MARK_H - r), z1 = Math.ceil(p.z + MARK_H + r);
    for (let z = Math.max(0, z0); z <= Math.min(MARK_N - 1, z1); z++) for (let x = Math.max(0, x0); x <= Math.min(MARK_N - 1, x1); x++) {
      const dx = x + 0.5 - MARK_H - p.x, dz = z + 0.5 - MARK_H - p.z, d = Math.hypot(dx, dz) / r; if (d > 1) continue;
      const f = (1 - d * d) * k, i = (z * MARK_N + x) * 4;
      if (kind === 'burn') { M[i] = Math.min(255, M[i] + 255 * f); M[i + 1] = Math.max(0, M[i + 1] - 200 * f); }
      else if (kind === 'frost') { M[i + 1] = Math.min(255, M[i + 1] + 255 * f); M[i] = Math.max(0, M[i] - 120 * f); }
      else if (kind === 'flat') { const v = Math.min(255, M[i + 2] + 255 * f); if (v > M[i + 2]) { M[i + 2] = v; M[i + 3] = Math.round(((Math.atan2(dz, dx) / (Math.PI * 2)) + 1) % 1 * 255); } }
      else if (kind === 'heal') { M[i] = Math.max(0, M[i] - 255 * f); M[i + 1] = Math.max(0, M[i + 1] - 255 * f); M[i + 2] = Math.max(0, M[i + 2] - 255 * f); }
    }
    FLD.dirty = true;
    return true;
  };
  W.fieldMarkAt = (x, z) => { if (!FLD.mark) return null; const ix = Math.floor(x + MARK_H), iz = Math.floor(z + MARK_H); if (ix < 0 || iz < 0 || ix >= MARK_N || iz >= MARK_N) return null; const i = (iz * MARK_N + ix) * 4, M = FLD.mark; return { burn: M[i] / 255, frost: M[i + 1] / 255, flat: M[i + 2] / 255 }; }; // 動作確認用
  // 天の領域（第3段階）: 0 = ふつうの草原 → 1 = 星空と浮かぶ遺跡
  // 第54版: 大技をためている間、まわりを暗くする（k: 0〜1、dur 秒）／空の明るさの土台（0.8 = 暗い夕暮れ、0 = 昼。倒したあとに晴れる）
  W.fieldDim = function (k, dur) { k = Math.max(0, Math.min(1, +k || 0)); FLD.dimTo = FLD.dimT > 0 ? Math.max(FLD.dimTo, k) : k; FLD.dimT = Math.max(FLD.dimT, +dur || 0); };
  // 第58版: 夜明け（dur 秒）。空の明るさの土台を夜から昼へ動かしながら、途中を朝焼けの色にし、東から太陽を昇らせる
  const SUN_N = SUN_POS.clone().normalize();
  function dawnOff() { FLD.dawnK = FLD.dawnT = FLD.dawnDur = 0; skyMat.uniforms.uDawn.value = 0; sunGroup.quaternion.identity(); skyMat.uniforms.uSunDir.value.copy(SUN_N); }
  W.fieldDawnOff = dawnOff;
  W.fieldDawn = function (dur) { FLD.dawnDur = Math.max(1, +dur || 12); FLD.dawnT = 0; };
  W.fieldBase = function (b) { FLD.baseTo = Math.max(0, Math.min(1, +b || 0)); };
  W.fieldDomain = function (k, instant) { FLD.domainTo = Math.max(0, Math.min(1, k)); if (instant) FLD.domain = FLD.domainTo; };
  // 草原を戦いの最初の状態にする（反応の跡を消す・遺跡を沈める）。帰還の門と始まりの場所を返す
  W.buildField = function (data) {
    if (!FLD.g) buildField();
    FLD.mark.fill(0); FLD.dirty = true; FLD.domain = FLD.domainTo = 0; FLD.base = FLD.baseTo = 0.8; FLD.dimNow = FLD.dimTo = FLD.dimT = 0;
    FLD.ruins.forEach((r) => { r.o.position.y = -30; r.o.visible = false; }); FLD.ruinK = 0;
    dawnOff(); // 第58版
    FLD.lan.forEach((L) => { L.lit = false; L.litK = 0; L.flare = 0; }); if (FLD.lm) { FLD.lm.lights.length = 0; FLD.lm.blank = false; } // 第56版: 灯籠はすべて消えた状態から
    const start = { x: 0, z: 96 }, portal = { x: 0, z: 104.5 };
    W.dun = { field: true, doors: [], signs: [], data, start, portal, stairs: { x: 0, z: -999 }, stairsOpen: false, stairsParts: [], area: 0, theme: null };
    if (W.stage === 'field') { solids = stageSolids.field; applyTime(timeK); }
    return W.dun;
  };
  function updateField(dt) {
    FLD.uni.uTime.value += dt; FLD.uni.uCam.value.copy(FLD.cam);
    updateLanterns(dt); lmDraw(dt); // 第56版
    // 反応の跡は少しずつ元に戻る（焦げは約 1 分、凍りは約 30 秒、なびきは約 8 秒）
    FLD.decayT -= dt;
    if (FLD.decayT <= 0) {
      FLD.decayT = 0.25; const M = FLD.mark; let any = false;
      for (let i = 0; i < M.length; i += 4) { if (M[i] | M[i + 1] | M[i + 2]) { any = true; if (M[i]) M[i] = Math.max(0, M[i] - 1); if (M[i + 1]) M[i + 1] = Math.max(0, M[i + 1] - 2); if (M[i + 2]) M[i + 2] = Math.max(0, M[i + 2] - 8); } }
      if (any) FLD.dirty = true;
    }
    FLD.upT -= dt;
    if (FLD.dirty && FLD.upT <= 0) { FLD.markTex.needsUpdate = true; FLD.dirty = false; FLD.upT = 0.08; }
    // 天の領域
    if (FLD.domain !== FLD.domainTo) { FLD.domain += Math.sign(FLD.domainTo - FLD.domain) * Math.min(Math.abs(FLD.domainTo - FLD.domain), dt / 4); }
    const k = FLD.domain;
    FLD.uni.uDomain.value = k;
    FLD.dimT -= dt; const dWant = FLD.dimT > 0 ? FLD.dimTo : 0, d0 = FLD.dimNow, b0 = FLD.base;
    FLD.dimNow += (dWant - FLD.dimNow) * Math.min(1, dt * (dWant > FLD.dimNow ? 3 : 1.2));
    FLD.base += Math.sign(FLD.baseTo - FLD.base) * Math.min(Math.abs(FLD.baseTo - FLD.base), dt / 3);
    if (FLD.dawnDur > 0) { // 第58版: 夜明け
      FLD.dawnT += dt; const p = Math.min(1, FLD.dawnT / FLD.dawnDur), e = p * p * (3 - 2 * p);
      FLD.base = FLD.baseTo = 0.8 - 0.75 * e;
      FLD.dawnK = p < 0.3 ? p / 0.3 : p < 0.7 ? 1 : Math.max(0, 1 - (p - 0.7) / 0.3);
      FLD.dawnSun.set(0.545, -0.07 + 0.59 * e, -0.838).normalize(); // 昼の太陽（SUN_POS）の方角の地平線から昇る
      skyMat.uniforms.uDawn.value = FLD.dawnK; skyMat.uniforms.uDawnSun.value.copy(FLD.dawnSun);
      // 太陽の円盤と光の向きも朝日に合わせて動かす（昇りきると、いつもの昼の太陽の位置に重なる）
      sunGroup.quaternion.setFromUnitVectors(SUN_N, FLD.dawnSun); skyMat.uniforms.uSunDir.value.copy(FLD.dawnSun);
      if (p >= 1) { FLD.dawnDur = 0; FLD.dawnK = 0; dawnOff(); }
    }
    const tk = FLD.base + (1 - FLD.base) * k;
    if (Math.abs(timeK - tk) > 1e-4 || Math.abs(d0 - FLD.dimNow) > 1e-4 || b0 !== FLD.base) { timeK = timeTarget = tk; applyTime(tk); }
    // 遠い草のかたまりは描かない（第53版: 広げたので、近くの約 60 かたまりだけ）
    FLD.cellT = (FLD.cellT || 0) - dt;
    if (FLD.cellT <= 0) { FLD.cellT = 0.2; const cx = FLD.cam.x, cz = FLD.cam.z; FLD.cells.forEach((c) => { const v = Math.hypot(c.x - cx, c.z - cz) < 80; if (c.ms[0].visible !== v) c.ms.forEach((m) => (m.visible = v)); }); }
    // 遺跡は空が変わってから、ゆっくりせり上がる。空の裂け目はちらつく
    FLD.ruinK += Math.sign(FLD.domainTo - FLD.ruinK) * Math.min(Math.abs(FLD.domainTo - FLD.ruinK), dt / 3.5);
    const rk = FLD.ruinK;
    FLD.rifts.forEach((r) => { r.o.visible = k > 0.3; });
    if (FLD.riftM) { const a = Math.max(0, (k - 0.3) / 0.7); FLD.riftM[0].opacity = a * 0.85; FLD.riftM[1].opacity = a * (0.75 + Math.sin(clock * 9) * 0.12 + Math.sin(clock * 23) * 0.08); }
    FLD.ruins.forEach((r, i) => {
      const e = Math.max(0, Math.min(1, rk * 1.6 - (i % 4) * 0.12)), ee = e * e * (3 - 2 * e);
      r.o.visible = e > 0.001;
      if (!r.o.visible) return;
      r.o.position.y = -30 + (30 + r.fy) * ee + Math.sin(clock * 0.7 + r.ph) * 0.35 * ee;
      r.o.rotation.y += dt * r.spin;
    });
    FLD.circle.visible = k > 0.01;
    FLD.circleMat.opacity = Math.max(0, k * 1.2 - 0.2) * (0.45 + Math.sin(clock * 1.5) * 0.08);
    FLD.circle.rotation.z += dt * 0.03;
    if (FLD.portal) FLD.portal.rotation.z += dt * 0.8;
  }

  // ステージを切り替える（'practice' / 'arena' / 'town' / 'dungeon' / 'field'）。地形は元どおりにする
  const STAGES = ['practice', 'arena', 'town', 'dungeon', 'field'];
  W.setStage = function (name) {
    name = STAGES.includes(name) ? name : 'practice';
    if (name === W.stage) return false;
    const fromField = W.stage === 'field';
    stashStage(W.stage);
    decor[W.stage].visible = false;
    W.stage = name;
    if (name === 'arena' && !decor.arena) buildArena();
    else if (name === 'town' && !decor.town) { buildTown(); stash.town = { props: [], pillars: [], walls: [] }; unstashStage('town'); }
    else if (name === 'dungeon' && !stash.dungeon) { ensureDungeonDecor(); }
    else if (name === 'field' && !decor.field) { buildField(); unstashStage('field'); }
    else unstashStage(name);
    // 第52版: 草原は昼から始まる（第3段階で星空へ）。出るときは、選んでいた昼・夜に戻す
    LMU.uLMK.value = name === 'field' ? 1 : 0; // 第56版: 光の地図は草原だけ
    if (name !== 'field' && (FLD.dawnK > 0 || FLD.dawnDur > 0)) W.fieldDawnOff(); // 第58版: 朝焼けは草原だけ
    if (name === 'field') { FLD.domain = FLD.domainTo = 0; FLD.base = FLD.baseTo = 0.8; FLD.dimNow = FLD.dimT = 0; timeK = timeTarget = 0.8; } // 第54版: 草原は暗い夕暮れから始まる
    else if (fromField) { timeTarget = W.mode === 'day' ? 0 : 1; timeK = timeTarget; }
    solids = stageSolids[name] || [];
    decor[name].visible = true;
    applyGround(name);
    applyTime(timeK);
    W.resetTerrain();
    return true;
  };

  // ---- 闘技場: 石の壁と客席に囲まれた、砂の円形の広場。中には盾にできる壁・柱・岩・木箱 ----
  function buildArena() {
    const g = new THREE.Group();
    decor.arena = g; scene.add(g);
    // 砂の地面
    const sand = FX.canvasTex(256, 256, (c, w) => {
      c.fillStyle = '#b39468'; c.fillRect(0, 0, w, w);
      for (let i = 0; i < 3200; i++) { const v = rand(120, 200) | 0; c.fillStyle = `rgba(${v},${(v * 0.82) | 0},${(v * 0.6) | 0},${rand(0.08, 0.3)})`; c.fillRect(rand(0, w), rand(0, w), rand(1, 3), rand(1, 3)); }
      c.strokeStyle = 'rgba(90,64,36,0.18)'; c.lineWidth = 2;
      for (let i = 0; i < 9; i++) { c.beginPath(); const y = rand(0, w); c.moveTo(0, y); c.bezierCurveTo(w * 0.3, y + rand(-20, 20), w * 0.7, y + rand(-20, 20), w, y); c.stroke(); }
    });
    sand.wrapS = sand.wrapT = THREE.RepeatWrapping;
    sand.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const sIn = sand.clone(); sIn.needsUpdate = true; sIn.repeat.set(CH_SIZE / TILE, CH_SIZE / TILE);
    const sOut = sand.clone(); sOut.needsUpdate = true; sOut.repeat.set(1 / TILE, 1 / TILE);
    groundTex.arena = { inner: sIn, outer: sOut };
    // 石の模様
    const stoneTex = FX.canvasTex(256, 128, (c, w, h) => {
      c.fillStyle = '#8b8172'; c.fillRect(0, 0, w, 128);
      for (let r = 0; r < 4; r++) for (let k = 0; k < 5; k++) {
        const x = k * 64 + (r % 2) * 32, y = r * 32, v = rand(115, 150) | 0;
        c.fillStyle = `rgb(${v},${(v * 0.95) | 0},${(v * 0.85) | 0})`; c.fillRect(x + 2, y + 2, 60, 28);
        c.fillRect(x - 256 + 2, y + 2, 60, 28);
      }
      for (let i = 0; i < 900; i++) { c.fillStyle = `rgba(40,34,28,${rand(0.05, 0.2)})`; c.fillRect(rand(0, w), rand(0, 128), rand(1, 4), rand(1, 3)); }
    });
    stoneTex.wrapS = stoneTex.wrapT = THREE.RepeatWrapping;
    let wallTex = stoneTex.clone(); wallTex.needsUpdate = true; wallTex.repeat.set(26, 1.4);
    if (MG.Assets && MG.Assets.texInfo('block')) wallTex = MG.Assets.tex('block', { rx: Math.round(2 * Math.PI * (ARENA_R + 0.8) / 1.6), ry: 4.6 / 1.6 });
    const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.95, side: THREE.BackSide });
    const WR = ARENA_R + 0.8, WH = 4.6;
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(WR, WR, WH, 72, 1, true), wallMat);
    wall.position.y = WH / 2; g.add(wall);
    // 壁の上のふち
    const capMat = new THREE.MeshStandardMaterial({ color: 0x9a8f7c, roughness: 0.9, flatShading: true, side: THREE.DoubleSide });
    const cap = new THREE.Mesh(new THREE.RingGeometry(WR - 0.25, WR + 1.6, 72, 1), capMat);
    cap.rotation.x = -Math.PI / 2; cap.position.y = WH; g.add(cap);
    // 階段状の客席
    const prof = [new THREE.Vector2(WR + 1.6, WH)];
    for (let i = 0; i < 8; i++) { const r = WR + 1.6 + i * 1.7, y = WH + 0.9 + i * 1.15; prof.push(new THREE.Vector2(r, y), new THREE.Vector2(r + 1.7, y)); }
    const top = prof[prof.length - 1];
    prof.push(new THREE.Vector2(top.x, top.y + 2.4), new THREE.Vector2(top.x + 1.2, top.y + 2.4), new THREE.Vector2(top.x + 1.2, 0));
    const standTex = stoneTex.clone(); standTex.needsUpdate = true; standTex.repeat.set(40, 6);
    const stands = new THREE.Mesh(new THREE.LatheGeometry(prof, 72), new THREE.MeshStandardMaterial({ map: standTex, color: 0x9d9384, roughness: 0.95, side: THREE.DoubleSide }));
    g.add(stands);
    // 門（4つ）と旗（8枚）
    const gateMat = new THREE.MeshBasicMaterial({ color: 0x07060a });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x6e6455, roughness: 0.9, flatShading: true });
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2;
      const gg = new THREE.Group(); gg.position.set(Math.cos(a) * (WR - 0.05), 0, Math.sin(a) * (WR - 0.05)); gg.lookAt(0, 0, 0); g.add(gg);
      const hole = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 3.6), gateMat); hole.position.y = 1.8; gg.add(hole);
      const arch = new THREE.Mesh(new THREE.CircleGeometry(2.1, 20, 0, Math.PI), gateMat); arch.position.y = 3.6; arch.position.z = 0.001; gg.add(arch);
      [-2.45, 2.45].forEach((dx) => { const col = new THREE.Mesh(new THREE.BoxGeometry(0.7, 4.6, 0.5), frameMat); col.position.set(dx, 2.3, 0.2); gg.add(col); });
    }
    const flagCols = ['#c0392b', '#2e86de', '#f1c40f', '#27ae60'];
    for (let k = 0; k < 8; k++) {
      const a = ((k + 0.5) / 8) * Math.PI * 2;
      const tex = FX.canvasTex(64, 128, (c) => {
        c.fillStyle = flagCols[k % 4]; c.fillRect(0, 0, 64, 112);
        c.beginPath(); c.moveTo(0, 112); c.lineTo(32, 128); c.lineTo(64, 112); c.fill();
        c.strokeStyle = 'rgba(255,240,200,0.8)'; c.lineWidth = 3; c.beginPath(); c.arc(32, 52, 16, 0, Math.PI * 2); c.stroke();
        c.beginPath(); c.moveTo(32, 30); c.lineTo(32, 74); c.moveTo(10, 52); c.lineTo(54, 52); c.stroke();
      });
      const fl = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 3), new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.8, side: THREE.DoubleSide }));
      fl.position.set(Math.cos(a) * (WR - 0.08), 3.1, Math.sin(a) * (WR - 0.08)); fl.lookAt(0, 3.1, 0); g.add(fl);
    }
    // かがり火（8つ）
    const stand = new THREE.CylinderGeometry(0.22, 0.32, 1.3, 8), bowl = new THREE.CylinderGeometry(0.55, 0.3, 0.4, 10);
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x3a3430, roughness: 0.6, metalness: 0.5 });
    for (let k = 0; k < 8; k++) {
      const a = ((k + 0.25) / 8) * Math.PI * 2, x = Math.cos(a) * (ARENA_R - 0.9), z = Math.sin(a) * (ARENA_R - 0.9);
      const s1 = new THREE.Mesh(stand, ironMat); s1.position.set(x, 0.65, z); g.add(s1);
      const b1 = new THREE.Mesh(bowl, ironMat); b1.position.set(x, 1.45, z); g.add(b1);
      const flame = FX.glowSprite('#ff9a3a', 2.4); flame.position.set(x, 1.95, z); g.add(flame);
      const halo = FX.glowSprite('#ff6a1a', 6); halo.position.set(x, 2, z); g.add(halo);
      const f = { glow: halo, flame, x, z, ph: k * 1.3 };
      fires.push(f); lamps.push(f);
    }
    // 床の模様（中央の円と、外まわりの線）
    const emb = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffb34a, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }));
    emb.rotation.x = -Math.PI / 2; emb.position.y = 0.05; g.add(emb); decor.arenaEmblem = emb;
    const line = new THREE.Mesh(new THREE.RingGeometry(ARENA_R - 2.2, ARENA_R - 1.9, 96), new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.35, depthWrite: false }));
    line.rotation.x = -Math.PI / 2; line.position.y = 0.04; g.add(line);

    // 盾にできる地形（壊せる。対戦のたびに元どおり）
    const tangentWall = (a, r, len, rows) => {
      const cx = Math.cos(a) * r, cz = Math.sin(a) * r;
      const tx = -Math.sin(a), tz = Math.cos(a);
      const rotY = Math.atan2(-tz, tx);
      buildWall(cx - tx * len / 2, cz - tz * len / 2, len, rows, rotY);
    };
    [45, 135, 225, 315].forEach((d) => tangentWall((d * Math.PI) / 180, 17, 7.5, 3));
    for (let k = 0; k < 8; k++) { const a = ((k + 0.5) / 8) * Math.PI * 2; buildPillarAt(Math.cos(a) * 27, Math.sin(a) * 27, k, k % 2 ? '#ffb34a' : '#ff6b6b'); }
    [[0, 1.9], [90, 1.6], [180, 1.9], [270, 1.6]].forEach(([d, r]) => { const a = (d * Math.PI) / 180; buildRock(Math.cos(a) * 9, Math.sin(a) * 9, r); });
    [45, 135, 225, 315].forEach((d) => {
      const a = (d * Math.PI) / 180, x = Math.cos(a) * 31, z = Math.sin(a) * 31;
      const c1 = buildCrate(x, z); buildCrate(x + 1.25, z + 0.3); const top2 = buildCrate(x + 0.6, z + 0.15, 1.1); top2.support = [c1];
    });
    if (W.phys) { props.forEach((o) => { if (o.alive && !o.body) makeBody(o); }); pillars.forEach((p) => pillarBodies(p)); }
  }

  function buildCrystals() {
    const crGeo = new THREE.OctahedronGeometry(1.4, 0);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3, r = rand(68, 82);
      const col = new THREE.Color().setHSL(rand(0.5, 0.82), 0.8, 0.6);
      const m = new THREE.Mesh(crGeo, new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.7, flatShading: true, roughness: 0.3 }));
      m.scale.set(1, 1.8, 1);
      const y = rand(7, 14);
      m.position.set(Math.cos(a) * r, y, Math.sin(a) * r); decorP.add(m);
      const gl = FX.glowSprite('#' + col.getHexString(), 9); gl.position.copy(m.position); decorP.add(gl);
      crystals.push({ mesh: m, glow: gl, base: y, ph: i * 1.7 });
    }
  }

  // ---- ダメージ ----
  function chip(o, from) {
    W.stats.chips++;
    if (!(W.phys && isDynamicProp(o))) o.shake = 0.18;
    const c = o.mesh.position;
    const cols = o.kind === 'crate' ? ['#8a5c30', '#d0a070'] : ['#77706a', '#c8c0b0'];
    FX.emit(c.clone().lerp(from, 0.3), { count: 14, c1: cols[0], c2: cols[1], speed: 5, up: 3, gravity: 16, drag: 0.5, life: 0.9, size: 0.22 });
    const k = Math.max(0, o.hp / o.maxHp);
    if (o.kind === 'rock') {
      // 当たった側をけずる
      const local = o.mesh.worldToLocal(from.clone());
      const pos = o.mesh.geometry.attributes.position;
      const dir = local.clone().normalize();
      for (let i = 0; i < pos.count; i++) {
        const v = new V3(pos.getX(i), pos.getY(i), pos.getZ(i));
        const dd = v.clone().normalize().dot(dir);
        if (dd > 0.35) v.multiplyScalar(1 - (dd - 0.35) * 0.35);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      pos.needsUpdate = true; o.mesh.geometry.computeVertexNormals();
    } else if (!(W.phys && isDynamicProp(o))) {
      o.mesh.scale.copy(o.home.scale).multiplyScalar(0.92 + k * 0.08);
      o.mesh.rotation.z = o.home.rot.z + rand(-0.06, 0.06) * (1 - k);
    }
  }

  function destroyProp(o, from) {
    if (!o.alive) return;
    o.alive = false; o.respawn = o.respawnTime || 25;
    W.stats.destroyed++;
    if (o.label) o.label.visible = false;
    const c = o.mesh.position.clone();
    const away = c.clone().sub(from); away.y = 0; if (away.lengthSq() < 1e-4) away.set(0, 0, 1); away.normalize();
    if (o.kind === 'brick' && W.phys) {
      // 物理あり: レンガはそのまま本物の物体として飛んでいき、がれきとして残る（壁ごとにあとで元に戻る）
      PH.kick(o.body, { x: away.x * rand(4, 8), y: rand(3, 6), z: away.z * rand(4, 8) }, { x: rand(-5, 5), y: rand(-5, 5), z: rand(-5, 5) });
      o.wall.respawnAt = clock + (o.respawnTime || 25);
      FX.emit(c, { count: 18, c1: '#9a8a78', c2: '#d8c8b0', speed: 4, up: 2, life: 1.2, size: 0.7, alpha: 0.4, drag: 2 });
    } else if (o.kind === 'brick') {
      // レンガそのものが飛んでいく
      addDebris(o.mesh, away.clone().multiplyScalar(rand(4, 9)).add(new V3(0, rand(4, 8), 0)), 6, { half: 0.38 });
      o.mesh = o.mesh.clone(); o.mesh.visible = false;
      FX.emit(c, { count: 18, c1: '#9a8a78', c2: '#d8c8b0', speed: 4, up: 2, life: 1.2, size: 0.7, alpha: 0.4, drag: 2 });
    } else {
      if (o.body) { PH.remove(o.body); o.body = null; }
      o.mesh.visible = false;
      const stony = o.kind === 'rock' || o.kind === 'slab';
      const n = o.kind === 'slab' ? 12 : o.kind === 'rock' ? 8 : 6;
      for (let k = 0; k < n; k++) {
        let m;
        if (stony) { m = new THREE.Mesh(chunkGeo, rockMat); m.scale.setScalar(o.size * rand(0.22, 0.4)); }
        else { m = new THREE.Mesh(new THREE.BoxGeometry(o.size, 0.12, 0.22), woodMat); }
        m.position.copy(c).add(o.kind === 'slab' ? new V3(rand(-2.3, 2.3), rand(-1.6, 1.6), rand(-0.2, 0.2)) : new V3(rand(-0.5, 0.5), rand(-0.3, 0.5), rand(-0.5, 0.5)).multiplyScalar(o.size));
        const v = away.clone().multiplyScalar(rand(3, 8)).add(new V3(rand(-3, 3), rand(4, 9), rand(-3, 3)));
        addDebris(m, v, rand(4, 7), { half: stony ? m.scale.y * 0.8 : 0.08 });
      }
      FX.emit(c, { count: 40, c1: o.kind === 'crate' ? '#a87444' : '#8a8578', c2: '#e0d0b8', speed: 7, up: 3, gravity: 10, life: 1, size: 0.3 });
      FX.emit(c, { count: 16, c1: '#8a7a68', c2: '#c9b9a0', speed: 2, up: 1, life: 1.6, size: 1.4, alpha: 0.35, drag: 1.5 });
    }
    if (MG.Audio) MG.Audio.impact('earth', 2);
    // 支えを失ったものは崩れ落ちる（物理ありのときは、本物の重力で自然に崩れる）
    if (!W.phys) props.forEach((q) => {
      if (q.alive && q.support && q.support.length && q.support.every((s) => !s.alive)) setTimeout(() => destroyProp(q, q.mesh.position.clone().add(new V3(rand(-1, 1), 1, rand(-1, 1)))), 120);
    });
  }

  function hitPillar(p, dmg, from) {
    if (!p.alive) return;
    p.hp -= dmg;
    FX.emit(new V3(p.x, 3, p.z), { count: 16, c1: '#5d6380', c2: '#a0a8c8', speed: 5, up: 3, gravity: 14, life: 1, size: 0.3 });
    if (p.hp > 0) return;
    p.alive = false; p.respawn = 30;
    W.stats.destroyed++;
    const away = new V3(p.x - from.x, 0, p.z - from.z).normalize();
    (p.bodies || []).forEach((b) => PH.remove(b)); p.bodies = [];
    p.parts.forEach((part, k) => {
      const v = away.clone().multiplyScalar(2 + k * 2.2).add(new V3(rand(-1, 1), 1 + k * 0.6, rand(-1, 1)));
      addDebris(part.m, v, 30, { half: part.half * 0.8, keep: true, spin: 0.35 });
    });
    p.parts = [];
    scene.remove(p.lamp); p.glow.visible = false;
    FX.emit(new V3(p.x, 4, p.z), { count: 60, c1: '#7a7f98', c2: '#d0d4e8', speed: 4, up: 2, life: 2, size: 1.6, alpha: 0.35, drag: 1.2 });
    if (MG.Audio) MG.Audio.rumble(1.4);
  }

  // 破壊属性の魔法が当たった場所
  W.blast = function (p, radius, dmg, opts) {
    opts = opts || {};
    for (const o of props) {
      if (!o.alive) continue;
      const d = distToProp(o, p);
      if (d >= radius) continue;
      const amount = dmg * (1 - 0.5 * Math.max(0, d) / radius);
      o.hp -= amount;
      if (o.hp <= 0) destroyProp(o, p); else { chip(o, p); blastPush(o, p, radius, dmg); }
    }
    for (const pl of pillars) {
      if (!pl.alive) continue;
      const d = Math.hypot(pl.x - p.x, pl.z - p.z) - 1.2;
      if (d < radius && p.y < 9) hitPillar(pl, dmg * (1 - 0.5 * Math.max(0, d) / radius), p);
    }
    if (opts.crater !== false) {
      const gy = W.heightAt(p.x, p.z);
      if (p.y - gy < Math.max(1.5, radius * 0.6)) W.crater(p, opts.craterR || radius * 0.55);
    }
  };

  // 第43版: 守護者の部屋の入口の結界。魔法の弾だけを止める（人は通れる。押し戻さない）
  let wardBoxes = [];
  W.setWards = (list) => { wardBoxes = list || []; };
  // 弾が地形にぶつかったか
  W.collide = function (pos, r, skip) {
    for (const so of wardBoxes) if (inBox(pos, solidBox(so, r))) return so;
    for (const o of props) {
      if (!o.alive || (skip && skip.has(o))) continue;
      if (o.kind === 'slab' ? inBox(pos, slabBox(o, r)) : o.mesh.position.distanceTo(pos) < o.r + r) return o;
    }
    for (const pl of pillars) {
      if (skip && skip.has(pl)) continue;
      if (pl.alive && Math.hypot(pl.x - pos.x, pl.z - pos.z) < 1.2 + r && pos.y < 7.6) return pl;
    }
    for (const so of solids) if (inBox(pos, solidBox(so, r))) return so;
    return null;
  };

  // 視線の先にある地形までの距離
  W.raycast = function (origin, dir, maxD, owner) {
    let best = maxD;
    if (owner !== undefined) { const bh = W.barrierOnSegment(origin, origin.clone().addScaledVector(dir, maxD), 0, owner); if (bh && bh.t > 0.05) best = bh.t; }
    const test = (c, r) => {
      const oc = c.clone().sub(origin); const tca = oc.dot(dir); if (tca < 0) return;
      const d2 = oc.lengthSq() - tca * tca; if (d2 > r * r) return;
      const t = tca - Math.sqrt(r * r - d2); if (t > 0 && t < best) best = t;
    };
    for (const o of props) if (o.alive) { if (o.kind === 'slab') { const t = rayBox(origin, dir, slabBox(o, 0)); if (t != null && t > 0 && t < best) best = t; } else test(o.mesh.position, o.r); }
    for (const p of pillars) if (p.alive) for (const y of [1.2, 3.5, 5.8]) test(new V3(p.x, y, p.z), 1.3);
    for (const so of solids) { const t = solidRay(origin, dir, so); if (t != null && t > 0 && t < best) best = t; }
    return best < maxD ? best : null;
  };

  // ======================================================================
  //  上に乗れる地形（第22版）: レンガ・木箱・薄い岩壁・魔法の壁は箱、岩は形そのもの、石柱は円柱として、
  //  上面の高さ（W.floorAt）と、横からめりこまないための押し戻し（W.pushOut）を計算する
  // ======================================================================
  const barriers = [];           // 障壁の魔法で立てた壁・ドーム（game.js が作って、ここに登録する）
  W.barriers = barriers;
  const STEP = 0.45;             // この高さまでなら、足もとより少し上の面にも立てる（段差）
  const _q = new THREE.Quaternion(), _lp = new V3(), _ray = new THREE.Raycaster(), _down = new V3(0, -1, 0), _o = new V3();
  function boxHalf(o) {
    if (o.half) return o.half;
    if (o.kind === 'brick') return [0.73, 0.36, 0.4];
    if (o.kind === 'crate') return [o.size / 2, o.size / 2, o.size / 2];
    if (o.kind === 'slab') return [LANE.w / 2, LANE.h / 2, LANE.t / 2];
    return null;
  }
  // 地形の中の座標（回転と大きさを戻す）
  function toLocal(o, x, y, z) {
    const m = o.mesh; _q.copy(m.quaternion).invert();
    _lp.set(x - m.position.x, y - m.position.y, z - m.position.z).applyQuaternion(_q);
    return _lp;
  }
  const boxTop = (o, h) => o.mesh.position.y + h[1] * o.mesh.scale.y;
  // 岩の上面の高さ（真上から下へ光線を当てて調べる。けずれた形にも合う）。上にないときは null
  function rockTop(o, x, z, fromY) {
    const c = o.mesh.position;
    if (Math.hypot(x - c.x, z - c.z) > o.r * 1.25) return null;
    o.mesh.updateMatrixWorld();
    _ray.set(_o.set(x, fromY, z), _down); _ray.far = fromY + 10;
    const hit = _ray.intersectObject(o.mesh, false)[0];
    return hit ? hit.point.y : null;
  }
  function pillarTop(p) { const cap = p.parts[3]; return cap ? cap.m.position.y + 0.35 : 7.6; }
  const solidBarriers = () => barriers.filter((b) => b.alive && b.shape === 'wall');

  // (x, z) で立てる面の高さ。y は今の足の高さ（これより STEP 以上高い面には乗れない）
  W.floorAt = function (x, z, y, pad) {
    pad = pad == null ? 0.25 : pad;
    let best = W.heightAt(x, z);
    const lim = (y == null ? 1e9 : y) + STEP;
    const tryTop = (t) => { if (t != null && t <= lim && t > best) best = t; };
    const testBox = (o, h) => {
      const l = toLocal(o, x, o.mesh.position.y, z);
      if (Math.abs(l.x) <= h[0] * o.mesh.scale.x + pad && Math.abs(l.z) <= h[2] * o.mesh.scale.z + pad) tryTop(boxTop(o, h));
    };
    for (const o of props) {
      if (!o.alive || o.vanish != null) continue;
      if (o.kind === 'rock') tryTop(rockTop(o, x, z, Math.min(lim, 60)));
      else { const h = boxHalf(o); if (h) testBox(o, h); }
    }
    for (const b of solidBarriers()) testBox(b, b.half);
    for (const p of pillars) if (p.alive && p.vanish == null && p.parts.length && Math.hypot(p.x - x, p.z - z) < 1.25 + pad * 0.5) tryTop(pillarTop(p));
    for (const so of solids) if (Math.abs(x - so.x) <= so.hx + pad && Math.abs(z - so.z) <= so.hz + pad) tryTop(so.y1);
    return best;
  };

  // プレイヤー（や召喚獣）が地形にめりこまないようにする。上に乗っているときは押し戻さない
  W.pushOut = function (pos, r) {
    const boxPush = (o, h) => {
      const top = boxTop(o, h);
      if (pos.y >= top - 0.05) return;
      if (pos.y + 1.7 < o.mesh.position.y - h[1] * o.mesh.scale.y) return;
      const l = toLocal(o, pos.x, pos.y, pos.z).clone();
      const ex = h[0] * o.mesh.scale.x + r, ez = h[2] * o.mesh.scale.z + r;
      if (Math.abs(l.x) >= ex || Math.abs(l.z) >= ez) return;
      const d = new V3();
      if (ex - Math.abs(l.x) < ez - Math.abs(l.z)) d.x = (l.x >= 0 ? ex : -ex) - l.x; else d.z = (l.z >= 0 ? ez : -ez) - l.z;
      d.applyQuaternion(o.mesh.quaternion);
      pos.x += d.x; pos.z += d.z;
    };
    for (const o of props) {
      if (!o.alive || o.vanish != null) continue;
      if (o.kind !== 'rock') { const h = boxHalf(o); if (h) boxPush(o, h); continue; }
      const c = o.mesh.position;
      const dx = pos.x - c.x, dz = pos.z - c.z, d = Math.hypot(dx, dz), min = o.col + r;
      if (d >= min || d < 1e-4) continue;
      // 岩の上に乗っている（足が岩の面より上）なら押し戻さない
      const t = rockTop(o, pos.x, pos.z, pos.y + 4);
      if (t != null ? pos.y >= t - 0.1 : pos.y > c.y + o.r * 0.9) continue;
      pos.x = c.x + (dx / d) * min; pos.z = c.z + (dz / d) * min;
    }
    for (const b of solidBarriers()) boxPush(b, b.half);
    for (const p of pillars) {
      if (!p.alive || p.vanish != null || !p.parts.length || pos.y >= pillarTop(p) - 0.05) continue;
      const dx = pos.x - p.x, dz = pos.z - p.z, d = Math.hypot(dx, dz), min = 1.15 + r;
      if (d < min && d > 1e-4) { pos.x = p.x + (dx / d) * min; pos.z = p.z + (dz / d) * min; }
    }
    for (const so of solids) {
      if (pos.y >= so.y1 - 0.05 || pos.y + 1.7 < so.y0) continue;
      const lx = pos.x - so.x, lz = pos.z - so.z, ex = so.hx + r, ez = so.hz + r;
      if (Math.abs(lx) >= ex || Math.abs(lz) >= ez) continue;
      if (ex - Math.abs(lx) < ez - Math.abs(lz)) pos.x = so.x + (lx >= 0 ? ex : -ex); else pos.z = so.z + (lz >= 0 ? ez : -ez);
    }
  };

  // ---- 障壁の魔法の壁・ドーム ----
  // b = { shape: 'wall' | 'dome', mesh, half（壁の半分の大きさ）, R（ドームの半径）, owner（立てた人）, alive }
  W.addBarrier = function (b) { b.alive = true; barriers.push(b); if (!b.mesh.parent) scene.add(b.mesh); return b; };
  W.removeBarrier = function (b) { b.alive = false; const i = barriers.indexOf(b); if (i >= 0) barriers.splice(i, 1); if (b.mesh.parent) b.mesh.parent.remove(b.mesh); };
  W.clearBarriers = function () { barriers.slice().forEach((b) => W.removeBarrier(b)); };
  function wallBox(b, pad) { // 壁の中の座標での箱
    const h = b.half; return { minX: -h[0] - pad, maxX: h[0] + pad, minY: -h[1] - pad, maxY: h[1] + pad, minZ: -h[2] - pad, maxZ: h[2] + pad };
  }
  // 線分 a→b が、owner 以外の障壁にかかるか（弾が通り抜けないように、動いた分の線分で調べる）。かかった障壁と、そこまでの距離を返す
  W.barrierOnSegment = function (a, bb, r, owner) {
    let best = null;
    const d = bb.clone().sub(a), len = d.length(); if (len < 1e-6) return null; d.normalize();
    for (const b of barriers) {
      if (!b.alive || b.owner === owner || (W.allied && owner !== 'enemy')) continue; // 第39版: パーティーでは、味方の壁は味方の魔法を止めない
      let t = null;
      if (b.shape === 'wall') {
        const la = toLocal(b, a.x, a.y, a.z).clone();
        const ld = d.clone().applyQuaternion(_q.copy(b.mesh.quaternion).invert());
        t = rayBox(la, ld, wallBox(b, r));
      } else {
        // ドーム: 球の面をまたいだところ（外から内でも、内から外でも）。地面より下は無し
        const c = b.mesh.position, R = b.R;
        const da = a.distanceTo(c), db = bb.distanceTo(c);
        if ((da < R) !== (db < R)) {
          const oc = a.clone().sub(c), bq = oc.dot(d), cq = oc.lengthSq() - R * R, disc = bq * bq - cq;
          if (disc >= 0) { const s = Math.sqrt(disc); const t1 = -bq - s, t2 = -bq + s; t = t1 >= 0 && t1 <= len ? t1 : t2 >= 0 && t2 <= len ? t2 : null; }
          if (t != null && a.y + d.y * t < c.y - 0.2) t = null;
        }
      }
      if (t != null && t <= len && (!best || t < best.t)) best = { barrier: b, t };
    }
    return best;
  };
  W.barriersNear = function (p, radius) {
    return barriers.filter((b) => b.alive && (b.shape === 'wall' ? b.mesh.position.distanceTo(p) < radius + Math.max(b.half[0], b.half[1]) : Math.abs(b.mesh.position.distanceTo(p) - b.R) < radius));
  };

  // ---- 消滅領域: 球の内側にあるものを跡形なく消す ----
  // 球の中心 c（Vector3）と半径 R。地形はその場で縮んで消え（破片は出ない）、地面は球の形にえぐれる
  W.erase = function (c, R) {
    let n = 0;
    for (const o of props) {
      if (!o.alive || o.vanish != null) continue;
      if (o.mesh.position.distanceTo(c) < R) { o.vanish = 0; n++; }
    }
    for (const p of pillars) {
      if (!p.alive || p.vanish != null) continue;
      // 石柱は、球が柱の一部でも包みこめば消える
      const dxz = Math.hypot(p.x - c.x, p.z - c.z);
      if (dxz < R + 0.6 && c.y - R < 6) { p.vanish = 0; n++; }
    }
    W.carveSphere(c, R);
    W.stats.erased += n;
    return n;
  };
  W.carveSphere = function (c, R) {
    const Rg = G_SEG + 1;
    const x0 = Math.max(0, Math.floor((c.x - R + G_HALF) / G_STEP)), x1 = Math.min(G_SEG, Math.ceil((c.x + R + G_HALF) / G_STEP));
    const z0 = Math.max(0, Math.floor((c.z - R + G_HALF) / G_STEP)), z1 = Math.min(G_SEG, Math.ceil((c.z + R + G_HALF) / G_STEP));
    if (x0 > x1 || z0 > z1) return false;
    let changed = false;
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const x = -G_HALF + ix * G_STEP, z = -G_HALF + iz * G_STEP;
      const d = Math.hypot(x - c.x, z - c.z);
      if (d >= R) continue;
      const edge = Math.max(0, Math.min(1, (G_HALF - Math.max(Math.abs(x), Math.abs(z))) / 8));
      const bottom = c.y - Math.sqrt(R * R - d * d);
      const i = iz * Rg + ix;
      const target = heights[i] + (Math.min(heights[i], bottom) - heights[i]) * edge;
      if (target < heights[i]) {
        heights[i] = Math.max(-6, target); changed = true;
        // 切り口はなめらかで、少しだけ青白い
        colors[i * 3] = Math.min(colors[i * 3], 0.78); colors[i * 3 + 1] = Math.min(colors[i * 3 + 1], 0.82); colors[i * 3 + 2] = Math.min(colors[i * 3 + 2], 0.95);
      }
    }
    if (!changed) return false;
    const cx0 = Math.floor(x0 / CH_SEG), cx1 = Math.min(CH - 1, Math.floor(x1 / CH_SEG));
    const cz0 = Math.floor(z0 / CH_SEG), cz1 = Math.min(CH - 1, Math.floor(z1 / CH_SEG));
    for (let cz = Math.max(0, cz0 - (z0 % CH_SEG === 0 ? 1 : 0)); cz <= cz1; cz++) for (let cx = Math.max(0, cx0 - (x0 % CH_SEG === 0 ? 1 : 0)); cx <= cx1; cx++) {
      const ch = chunks[cz * CH + cx]; detailChunk(ch); syncChunk(ch);
    }
    W.stats.carved++;
    if (W.phys) PH.rebuildGroundSoon(W.heightAt, G_SIZE);
    return true;
  };
  function finishVanish(o) {
    o.vanish = null;
    if (o.body) { PH.remove(o.body); o.body = null; }
    o.alive = false; o.respawn = o.respawnTime || 25;
    o.mesh.visible = false;
    if (o.wall) o.wall.respawnAt = clock + (o.respawnTime || 25);
    if (o.label) o.label.visible = false;
    W.stats.destroyed++;
    // 支えを失ったものは崩れ落ちる
    props.forEach((q) => {
      if (!W.phys && q.alive && q.vanish == null && q.support && q.support.length && q.support.every((s) => !s.alive)) setTimeout(() => destroyProp(q, q.mesh.position.clone().add(new V3(rand(-1, 1), 1, rand(-1, 1)))), 120);
    });
  }

  W.resetTerrain = function () {
    resetGround();
    if (W.phys) PH.setGround(W.heightAt, G_SIZE);
    for (let i = debris.length - 1; i >= 0; i--) removeDebris(i);
    if (W.phys) props.forEach((o) => { if (isDynamicProp(o) && o.alive && o.mesh.position.distanceTo(o.home.pos) > 0.05) restoreProp(o); });
    props.forEach((o) => { if (!o.alive || o.hp < o.maxHp) restoreProp(o); });
    pillars.forEach((p) => { if (!p.alive) restorePillar(p); else p.hp = p.maxHp; });
  };

  function restoreProp(o) {
    if (o.kind === 'rock') {
      // けずれた形を作り直す
      const geo = rockGeometry(o.size, o.stretch); o.mesh.geometry.dispose(); o.mesh.geometry = geo;
    }
    if (!o.mesh.parent) scene.add(o.mesh);
    o.mesh.visible = true;
    o.mesh.position.copy(o.home.pos); o.mesh.rotation.copy(o.home.rot); o.mesh.scale.copy(o.home.scale);
    o.hp = o.maxHp; o.alive = true; o.grow = 0; o.vanish = null;
    if (W.phys) {
      o.mesh.updateMatrixWorld();
      if (o.body && o.body.alive && isDynamicProp(o)) PH.teleport(o.body, o.home.pos, o.mesh.quaternion);
      else { if (o.body) PH.remove(o.body); makeBody(o); }
    }
    if (o.label) { o.label.visible = true; o.label.scale.setScalar(0.9); }
  }
  function restorePillar(p) {
    p.hp = p.maxHp; p.alive = true; p.build(); p.rise = 0;
    if (W.phys) pillarBodies(p);
  }

  W.update = function (dt, playerPos) {
    clock += dt;
    if (timeK !== timeTarget) {
      timeK += Math.sign(timeTarget - timeK) * Math.min(Math.abs(timeTarget - timeK), dt / 1.2);
      if (Math.abs(timeK - timeTarget) < 1e-6) timeK = timeTarget;
      applyTime(timeK);
    }
    if (W.phys && playerPos) PH.step(dt);
    if (playerPos || !W.phys) updateDebris(dt);
    if (W.phys) {
      for (const o of props) {
        if (!o.alive || !isDynamicProp(o) || o.vanish != null) continue;
        if (o.mesh.position.distanceTo(o.home.pos) > 0.6) {
          o.alive = false; o.respawn = o.respawnTime || 25; W.stats.destroyed++;
          if (o.wall) o.wall.respawnAt = clock + (o.respawnTime || 25);
        }
      }
      for (const w of walls) {
        if (!w.respawnAt || clock < w.respawnAt) continue;
        const near = playerPos && w.bricks.some((b) => b.home.pos.distanceTo(playerPos) < 3);
        if (near) continue;
        w.respawnAt = 0;
        w.bricks.forEach((b) => { if (b.vanish == null) restoreProp(b); });
      }
    }
    for (const o of props) {
      if (!o.alive) {
        if (W.phys && o.kind === 'brick') continue; // レンガは壁ごとに戻す
        o.respawn -= dt;
        if (o.respawn <= 0 && (!playerPos || o.home.pos.distanceTo(playerPos) > 3)) { restoreProp(o); o.grow = 0; }
        continue;
      }
      if (o.vanish != null) {
        o.vanish += dt;
        const k = Math.max(0.001, 1 - o.vanish / 0.6);
        o.mesh.scale.copy(o.home.scale).multiplyScalar(k * k);
        if (o.label) o.label.scale.setScalar(0.9 * k);
        if (o.vanish >= 0.6) finishVanish(o);
        continue;
      }
      if (o.grow != null && o.grow < 1) { o.grow = Math.min(1, o.grow + dt * 2); o.mesh.scale.copy(o.home.scale).multiplyScalar(Math.max(0.01, o.grow)); }
      if (o.shake > 0) {
        o.shake -= dt;
        o.mesh.position.copy(o.home.pos).add(new V3(rand(-1, 1), 0, rand(-1, 1)).multiplyScalar(o.shake * 0.3));
        if (o.shake <= 0) o.mesh.position.copy(o.home.pos);
      }
    }
    for (const p of pillars) {
      if (!p.alive) { p.respawn -= dt; if (p.respawn <= 0) restorePillar(p); continue; }
      if (p.vanish != null) {
        p.vanish += dt;
        const k = Math.max(0.001, 1 - p.vanish / 0.6);
        p.parts.forEach((pt) => pt.m.scale.setScalar(k * k)); p.lamp.scale.setScalar(k); p.glow.scale.setScalar(4.5 * k);
        if (p.vanish >= 0.6) {
          p.vanish = null; p.alive = false; p.respawn = 30; W.stats.destroyed++;
          (p.bodies || []).forEach((b) => PH.remove(b)); p.bodies = [];
          p.parts.forEach((pt) => scene.remove(pt.m)); p.parts = [];
          scene.remove(p.lamp); p.glow.visible = false; p.glow.scale.setScalar(4.5);
        }
        continue;
      }
      if (p.rise < 1) { p.rise = Math.min(1, p.rise + dt * 0.8); const off = (1 - p.rise) * -8; p.parts.forEach((pt, k) => (pt.m.position.y = (k < 3 ? 1.15 + k * 2.3 : 7.25) + off)); p.lamp.position.y = 8.4 + off; }
      const y = (p.rise < 1 ? (1 - p.rise) * -8 : 0) + 8.4 + Math.sin(clock * 2 + p.ph) * 0.15;
      p.lamp.position.y = y; p.glow.position.y = y;
    }
    for (const c of W.stage === 'practice' ? crystals : []) {
      const y = c.base + Math.sin(clock * 0.6 + c.ph) * 0.8;
      c.mesh.position.y = y; c.glow.position.y = y; c.mesh.rotation.y += dt * 0.4;
    }
    W.circle.rotation.z += dt * 0.05;
    if (W.practiceGate && W.stage === 'practice') W.practiceGate.rotation.z += dt * 0.8;
    if (W.stage === 'town') for (const a of townAnim) {
      if (a.mill) { a.mill.rotation.z += dt * 0.6; continue; }
      if (a.torch) { a.torch.scale.setScalar(1.8 * (1 + Math.sin(clock * 9 + a.ph) * 0.12)); continue; }
      a.m.rotation.z += dt * a.spin; if (a.fill) a.fill.material.opacity = 0.2 + Math.sin(clock * 2) * 0.06;
    }
    if (W.stage === 'dungeon' && playerPos && dunLights.player) {
      dunLights.player.position.set(playerPos.x, playerPos.y + 1.6, playerPos.z);
      const near = dunLights.torches.map((t) => [t, (t.x - playerPos.x) ** 2 + (t.z - playerPos.z) ** 2]).sort((a, b) => a[1] - b[1]);
      dunLights.pool.forEach((l, i) => { const e = near[i]; if (!e) { l.intensity = 0; return; } const t = e[0]; l.color.set(t.col || dunLights.col || 0xff8a3e); l.position.set(t.x, t.y, t.z); l.intensity = 1.05 * (1 + Math.sin(clock * 9 + t.ph) * 0.08 + Math.sin(clock * 23 + t.ph * 2) * 0.05); });
    }
    if (W.stage === 'dungeon') { updateDoors(dt); updateIce(dt); }
    if (W.stage === 'field' && FLD.g) updateField(dt);
    if (W.stage === 'dungeon') for (const a of dunAnim) {
      if (a.torch) { a.torch.scale.setScalar(1.0 * (1 + Math.sin(clock * 9 + a.ph) * 0.1 + Math.sin(clock * 23 + a.ph) * 0.05)); continue; }
      if (a.face) { if (playerPos) a.face.rotation.y = Math.atan2(playerPos.x - a.face.position.x, playerPos.z - a.face.position.z); continue; }
      if (a.rune) { const k = 1 + Math.sin(clock * 2.2 + a.ph) * 0.25; a.rune.mat.emissiveIntensity = 1.15 * k; a.rune.glow.material.opacity = 0.32 * k; continue; } // 第48版: 隠し部屋の扉の紋様
      if (a.coin) { a.coin.material.opacity = 0.55 + Math.sin(clock * 3 + a.ph) * 0.35; continue; }
      a.m.rotation.z += dt * a.spin;
    }
    if (W.stage === 'arena') {
      for (const f of fires) { const k = 1 + Math.sin(clock * 9 + f.ph) * 0.12 + Math.sin(clock * 23 + f.ph * 2) * 0.06; f.flame.scale.setScalar(2.4 * k); f.glow.scale.setScalar(6 * k); }
      if (decor.arenaEmblem) decor.arenaEmblem.rotation.z -= dt * 0.04;
      if (Math.random() < 0.5 && fires.length) { const f = fires[(Math.random() * fires.length) | 0]; FX.emit(new V3(f.x, 2, f.z), { count: 1, c1: '#ff7a2a', c2: '#ffd24a', speed: 0.5, up: 2.2, jitter: 0.25, life: 0.7, size: 0.28, drag: 0.4 }); }
    }
    if (timeK > 0.5 && playerPos && Math.random() < 0.35 * timeK) {
      const a = rand(0, Math.PI * 2), r = rand(5, 60);
      FX.emit(new V3(playerPos.x + Math.cos(a) * r, rand(0.3, 3), playerPos.z + Math.sin(a) * r), { count: 1, c1: '#d8ff7a', c2: '#7affd8', speed: 0.4, life: rand(2, 4), size: 0.18, drag: 0.2, alpha: 0.9 });
    }
  };

  W.follow = function (camPos) { sky.position.copy(camPos); FLD.cam.copy(camPos); };

  W.info = () => ({
    barriers: barriers.filter((b) => b.alive).map((b) => ({ shape: b.shape, owner: b.owner, x: Math.round(b.mesh.position.x * 100) / 100, y: Math.round(b.mesh.position.y * 100) / 100, z: Math.round(b.mesh.position.z * 100) / 100 })),
    props: props.length, alive: props.filter((o) => o.alive).length, debris: debris.length,
    pillars: pillars.filter((p) => p.alive).length, mode: W.mode, timeK, stats: Object.assign({}, W.stats), stage: W.stage, bound: W.bound(), solids: solids.length, sky: sky ? sky.visible : true, signs: Object.assign({}, W.signs),
    minHeight: heights ? Math.min.apply(null, Array.from(heights)) : 0,
    kinds: props.reduce((a, o) => { a[o.kind] = (a[o.kind] || 0) + 1; return a; }, {}),
    skyTextured: W.skyTextured, townTrees: W.townTrees || 0, practiceTrees: W.practiceTrees || 0, groundMap: groundMat && groundMat.map && groundMat.map.image ? String(groundMat.map.image.src || 'canvas').slice(0, 15) : '',
    phys: W.phys, bodies: PH.bodyCount, active: W.phys ? PH.activeCount() : 0, physDebris: debris.filter((d) => d.body).length,
  });
  W.propList = () => props;
  // 動作確認用: 指定した場所に石を1つ落とす
  W.testDrop = function (x, y, z, r) { const m = new THREE.Mesh(chunkGeo, rockMat); m.scale.setScalar(r || 0.4); m.position.set(x, y, z); addDebris(m, new V3(0, 0, 0), 20); return m; };
  W.pillarList = () => pillars;

  // 練習場の北の端に、村へ戻る門と看板（第27版）
  function buildPracticeGate() {
    signStage = 'practice';
    const stone = new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.85, flatShading: true });
    const z = 49.5;
    [-1, 1].forEach((sd) => { const p = new THREE.Mesh(new THREE.BoxGeometry(1.2, 6, 1.2), stone); p.position.set(sd * 3.2, 3, z); decorP.add(p); });
    const top = new THREE.Mesh(new THREE.BoxGeometry(7.8, 1, 1.4), stone); top.position.set(0, 6.4, z); decorP.add(top);
    const m = new THREE.Mesh(new THREE.CircleGeometry(2.6, 40), new THREE.MeshBasicMaterial({ map: FX.circleTex, color: 0xffc860, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    m.position.set(0, 3, z); decorP.add(m); W.practiceGate = m;
    const gl = FX.glowSprite('#ffc860', 7); gl.position.set(0, 3, z); decorP.add(gl);
    const sign = makeSignboard('村へ戻る', { sub: 'TO VILLAGE', w: 3, h: 1.1, posts: 1.1 }); sign.position.set(5.6, 0, 46); sign.rotation.y = Math.PI - 0.3; decorP.add(sign);
  }
  W.build = function (sc, rd) {
    scene = sc; renderer = rd;
    scene.fog = new THREE.FogExp2(0x0a1030, 0.0145);
    decorP = new THREE.Group(); decor.practice = decorP; scene.add(decorP);
    buildSky();
    buildGround();
    makeMaterials();
    buildProps();
    buildPillars();
    buildCrystals();
    buildPracticeGate();
    if (MG.Assets && MG.Assets.modelInfo('tree1') && MG.Assets.modelInfo('tree2')) {
      let seed = 4242; const rr = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      W.practiceTrees = plantTrees(decorP, null, rr, [], (x, z) => Math.abs(x) < 9 && z > 40, [68, 28, 80]);
    }
    hemi = new THREE.HemisphereLight(0x8c9cff, 0x1a1030, 0.75); scene.add(hemi);
    dirLight = new THREE.DirectionalLight(0xb8c6ff, 0.75); scene.add(dirLight);
    amb = new THREE.AmbientLight(0x30305a, 0.35); scene.add(amb);
    applyTime(timeK);
  };
})();
