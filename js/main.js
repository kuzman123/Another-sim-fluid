/* main.js — boot, input, the frame loop, and the perf governor. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  const $ = (s) => document.querySelector(s);
  const canvas = $('#gl');
  const hud = $('#hud');
  const presetBar = $('#presets');
  const panel = $('#panel');
  const toast = $('#toast');

  function fatal(msg, detail) {
    const el = $('#fatal');
    el.style.display = 'flex';
    el.querySelector('h2').textContent = msg;
    el.querySelector('p').textContent = detail || '';
    console.error(msg, detail);
  }

  /* ------------------------------------------------------------------ */
  /* Context                                                             */
  /* ------------------------------------------------------------------ */
  const gl = canvas.getContext('webgl2', {
    antialias: false, alpha: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    fatal('WebGL 2 is not available',
          'This sandbox needs a WebGL 2 context. Try Chrome or Edge, and make sure hardware acceleration is on.');
    return;
  }
  if (!gl.getExtension('EXT_color_buffer_float')) {
    fatal('Float render targets unavailable',
          'EXT_color_buffer_float is required to hold the velocity and dye volumes.');
    return;
  }
  gl.getExtension('OES_texture_float_linear');
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(gl.createVertexArray());

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    fatal('WebGL context lost', 'The GPU dropped the context — usually a driver reset or an out-of-memory condition. Reload to restart.');
  });

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */
  const params = Object.assign({}, FS.defaults);
  params.skyTint = [0.42, 0.58, 1.0];
  params.skyLevel = 0.07;
  params.autoQuality = true;
  params._lightDir = new Float32Array(3);
  for (const k of ['lightColor', 'sunColor', 'skyTop', 'skyBot', 'floorTint']) {
    params[k] = params[k].slice();
  }

  let sim, renderer, ui, camera;
  let paused = false;
  let adapt = 1.0;
  let presetName = FS.PRESET_ORDER[0];
  let emitters = [];
  let emittersOn = true;
  const splats = [];

  function deriveLight() {
    const el = params.lightElevation, az = params.lightAzimuth;
    const ce = Math.cos(el);
    const d = [ce * Math.sin(az), Math.sin(el), ce * Math.cos(az)];
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    params._lightDir[0] = d[0] / l;
    params._lightDir[1] = d[1] / l;
    params._lightDir[2] = d[2] / l;
  }

  function deriveSky() {
    const t = params.skyTint, L = params.skyLevel;
    const m = Math.max(t[0], t[1], t[2]) || 1;
    for (let i = 0; i < 3; i++) {
      params.skyTop[i] = (t[i] / m) * L;
      params.skyBot[i] = (t[i] / m) * L * 0.19;
    }
  }

  function applyPreset(name, keepCamera) {
    const preset = FS.PRESETS[name];
    if (!preset) return;
    presetName = name;
    const base = FS.defaults;
    for (const k in base) {
      const v = base[k];
      params[k] = Array.isArray(v) ? v.slice() : v;
    }
    for (const k in preset.params) {
      const v = preset.params[k];
      params[k] = Array.isArray(v) ? v.slice() : v;
    }
    params.quality = sim ? sim.quality : params.quality;
    // sky tint / level are the UI-facing form of skyTop
    const st = params.skyTop;
    params.skyLevel = Math.max(st[0], st[1], st[2]);
    const m = params.skyLevel || 1;
    params.skyTint = [st[0] / m, st[1] / m, st[2] / m];

    emitters = (preset.emitters || []).map((e) => Object.assign({}, e));
    deriveLight();
    deriveSky();
    if (ui) ui.sync();
    if (sim) sim.clear();
    if (renderer) renderer.needsHistoryReset = true;
    if (!keepCamera && camera) {
      const cam = preset.camera || {};
      camera.dist = cam.dist !== undefined ? cam.dist : 1.8;
      camera.pitch = cam.pitch !== undefined ? cam.pitch : 0.14;
      camera.target[1] = cam.height !== undefined ? cam.height : 0.0;
    }
    for (const b of presetBar.children) b.classList.toggle('on', b.dataset.name === name);
    showToast(name + ' — ' + preset.hint);
  }

  let toastTimer = 0;
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
  }

  /* ------------------------------------------------------------------ */
  /* Build                                                               */
  /* ------------------------------------------------------------------ */
  function rebuildSim(quality) {
    try {
      if (!sim) sim = new FS.Fluid3D(gl, quality);
      else sim.resize(quality);
      params.quality = quality;
      if (renderer) renderer.needsHistoryReset = true;
    } catch (err) {
      fatal('Could not allocate the simulation volumes', err.message);
      throw err;
    }
  }

  try {
    camera = new FS.Camera();
    rebuildSim(params.quality);
    renderer = new FS.Renderer(gl, canvas);
  } catch (err) {
    return;
  }

  // preset chips
  FS.PRESET_ORDER.forEach((name, i) => {
    const b = document.createElement('button');
    b.textContent = name;
    b.dataset.name = name;
    b.title = FS.PRESETS[name].hint + '  [' + (i + 1) + ']';
    b.addEventListener('click', () => applyPreset(name));
    presetBar.appendChild(b);
  });

  // quality selector
  const qsel = $('#quality');
  for (const k in FS.QUALITY) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = k + ' — ' + FS.QUALITY[k].label;
    qsel.appendChild(o);
  }
  qsel.value = params.quality;
  qsel.addEventListener('change', () => {
    try {
      rebuildSim(qsel.value);
      showToast('Simulation grid: ' + FS.QUALITY[qsel.value].label);
    } catch (e) { /* fatal() already shown */ }
  });

  ui = new FS.UI($('#controls'), params, (key) => {
    if (key === 'lightAzimuth' || key === 'lightElevation') deriveLight();
    if (key === 'skyTint' || key === 'skyLevel') deriveSky();
    if (renderer) renderer.needsHistoryReset = true;
  });

  applyPreset(presetName);

  /* ------------------------------------------------------------------ */
  /* Input                                                               */
  /* ------------------------------------------------------------------ */
  const pointer = { down: false, mode: 'paint', x: 0, y: 0, px: 0, py: 0, has: false, prevU: null, hue: 0 };

  function cssSize() {
    return [canvas.clientWidth || 1, canvas.clientHeight || 1];
  }

  /** Screen position -> point in [0,1]^3 volume space on the brush plane. */
  function pickVolume(mx, my) {
    const [cw, ch] = cssSize();
    const ndcX = (mx / cw) * 2 - 1;
    const ndcY = 1 - (my / ch) * 2;
    const rd = camera.ray(ndcX, ndcY, cw / ch);
    const n = camera.forward;
    const denom = n[0] * rd[0] + n[1] * rd[1] + n[2] * rd[2];
    if (Math.abs(denom) < 1e-5) return null;
    const off = params.brushDepth;
    const pp = [n[0] * off, n[1] * off, n[2] * off];
    const t = ((pp[0] - camera.pos[0]) * n[0] + (pp[1] - camera.pos[1]) * n[1] +
               (pp[2] - camera.pos[2]) * n[2]) / denom;
    if (t <= 0) return null;
    const box = sim.boxHalf();
    const u = [
      (camera.pos[0] + rd[0] * t) / (2 * box[0]) + 0.5,
      (camera.pos[1] + rd[1] * t) / (2 * box[1]) + 0.5,
      (camera.pos[2] + rd[2] * t) / (2 * box[2]) + 0.5,
    ];
    for (let i = 0; i < 3; i++) u[i] = Math.max(0.03, Math.min(0.97, u[i]));
    return u;
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointer.down = true;
    pointer.mode = (e.button === 2 || e.button === 1 || e.altKey || e.shiftKey) ? 'orbit' : 'paint';
    pointer.x = pointer.px = e.offsetX;
    pointer.y = pointer.py = e.offsetY;
    pointer.prevU = pointer.mode === 'paint' ? pickVolume(e.offsetX, e.offsetY) : null;
    pointer.has = true;
    document.body.classList.add('interacting');
  });

  window.addEventListener('pointerup', () => {
    pointer.down = false;
    pointer.prevU = null;
    document.body.classList.remove('interacting');
  });

  canvas.addEventListener('pointermove', (e) => {
    pointer.x = e.offsetX;
    pointer.y = e.offsetY;
    if (!pointer.down) return;
    if (pointer.mode === 'orbit') {
      camera.orbit((pointer.x - pointer.px) * 0.006, (pointer.y - pointer.py) * 0.006);
      pointer.px = pointer.x;
      pointer.py = pointer.y;
    }
  });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.shiftKey) {
      params.brushDepth = Math.max(-0.5, Math.min(0.5, params.brushDepth + Math.sign(e.deltaY) * 0.02));
      ui.sync();
    } else {
      camera.zoom(1 + Math.sign(e.deltaY) * 0.08);
    }
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    const k = e.key.toLowerCase();
    if (k >= '1' && k <= '8') {
      const n = FS.PRESET_ORDER[parseInt(k, 10) - 1];
      if (n) applyPreset(n);
      return;
    }
    switch (k) {
      case 'h': document.body.classList.toggle('hideui'); break;
      case ' ': paused = !paused; showToast(paused ? 'Paused' : 'Running'); e.preventDefault(); break;
      case 'r': applyPreset(presetName, true); break;
      case 'c': sim.clear(); renderer.needsHistoryReset = true; showToast('Cleared'); break;
      case 'e': emittersOn = !emittersOn; showToast('Emitters ' + (emittersOn ? 'on' : 'off')); break;
      case 'o': params.autoOrbit = params.autoOrbit ? 0 : 0.05; ui.sync(); break;
      case 'g': params.obstacle = !params.obstacle; ui.sync(); break;
      case 'p': wantShot = true; break;
      case 'v': toggleRecord(); break;
      case 'a': runExport(); break;
      case 'f':
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen();
        break;
    }
  });

  $('#btn-hide').addEventListener('click', () => document.body.classList.toggle('hideui'));
  $('#btn-clear').addEventListener('click', () => { sim.clear(); renderer.needsHistoryReset = true; });
  $('#btn-shot').addEventListener('click', () => { wantShot = true; });
  $('#btn-rec').addEventListener('click', toggleRecord);
  $('#btn-pause').addEventListener('click', () => {
    paused = !paused;
    $('#btn-pause').textContent = paused ? 'Resume' : 'Pause';
  });

  /* ------------------------------------------------------------------ */
  /* Capture                                                             */
  /* ------------------------------------------------------------------ */
  let wantShot = false;
  let recorder = null;
  let recChunks = [];

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function toggleRecord() {
    if (recorder) {
      recorder.stop();
      return;
    }
    if (!window.MediaRecorder || !canvas.captureStream) {
      showToast('Recording is not supported in this browser');
      return;
    }
    const stream = canvas.captureStream(60);
    const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mime = types.find((t) => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 24e6 });
    recChunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
    recorder.onstop = () => {
      download(new Blob(recChunks, { type: 'video/webm' }), 'fluid-' + Date.now() + '.webm');
      recorder = null;
      $('#btn-rec').textContent = 'Record';
      document.body.classList.remove('recording');
      showToast('Clip saved');
    };
    recorder.start();
    $('#btn-rec').textContent = 'Stop';
    document.body.classList.add('recording');
    showToast('Recording — press V again to stop');
  }

  /* ------------------------------------------------------------------ */
  /* Transparent sequence export                                          */
  /* ------------------------------------------------------------------ */
  let exporting = false;
  let cancelExport = false;

  async function runExport() {
    if (exporting) { cancelExport = true; showToast('Finishing current frame…'); return; }
    const btn = $('#btn-alpha');
    exporting = true;
    cancelExport = false;
    btn.textContent = 'Stop';
    document.body.classList.add('exporting');
    const t0 = performance.now();
    try {
      const res = await FS.exportSequence(FS.app, {
        seconds: params.exportSeconds,
        fps: params.exportFps,
        onProgress: (done, total, bytes, streamed) => {
          const pct = Math.round((done / total) * 100);
          showToast(`Rendering transparent frames — ${done}/${total} (${pct}%) · ` +
                    `${(bytes / 1048576).toFixed(0)} MB${streamed ? ' streamed to disk' : ''}`);
        },
        shouldCancel: () => cancelExport,
      });
      if (res && res.cancelled) {
        showToast('Export cancelled');
      } else if (res) {
        if (res.blob) download(res.blob, res.name);   // memory fallback
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        showToast(`Saved ${res.frames} RGBA frames at ${renderer.width}x${renderer.height} · ` +
                  `${(res.bytes / 1048576).toFixed(0)} MB in ${secs}s — ffmpeg recipe inside the zip`);
      }
    } catch (err) {
      showToast('Export failed: ' + err.message);
      console.error(err);
    }
    exporting = false;
    cancelExport = false;
    btn.textContent = 'Alpha seq';
    document.body.classList.remove('exporting');
    renderer.needsHistoryReset = true;
  }

  $('#btn-alpha').addEventListener('click', runExport);

  async function runVDB() {
    if (exporting) { cancelExport = true; return; }
    const btn = $('#btn-vdb');
    exporting = true;
    cancelExport = false;
    btn.textContent = '...';
    document.body.classList.add('exporting');
    const t0 = performance.now();
    try {
      const res = await FS.exportVDBSequence(FS.app, {
        seconds: params.vdbSeconds,
        fps: params.vdbFps,
        onProgress: (done, total, bytes, streamed) => {
          showToast(`Writing OpenVDB — ${done}/${total} frames · ` +
                    `${(bytes / 1048576).toFixed(0)} MB${streamed ? ' streamed to disk' : ''}`);
        },
        shouldCancel: () => cancelExport,
      });
      if (res && res.cancelled) {
        showToast('VDB export cancelled');
      } else if (res && res.single) {
        download(new Blob([res.single], { type: 'application/octet-stream' }), res.name);
        showToast(`${res.name} — grids: ${res.gridNames.join(', ')} · ` +
                  `${(res.bytes / 1048576).toFixed(1)} MB`);
      } else if (res) {
        if (res.blob) download(res.blob, res.name);
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        showToast(`${res.frames} VDB frames · grids: ${res.gridNames.join(', ')} · ` +
                  `${(res.bytes / 1048576).toFixed(0)} MB in ${secs}s`);
      }
    } catch (err) {
      showToast('VDB export failed: ' + err.message);
      console.error(err);
    }
    exporting = false;
    cancelExport = false;
    btn.textContent = 'VDB';
    document.body.classList.remove('exporting');
    renderer.needsHistoryReset = true;
  }

  $('#btn-vdb').addEventListener('click', runVDB);

  /* ------------------------------------------------------------------ */
  /* Frame loop                                                          */
  /* ------------------------------------------------------------------ */
  let last = performance.now();
  let ema = 16.7;
  let adaptTick = 0;
  let fpsAcc = 0, fpsCount = 0, fpsShown = 0;

  function resizeTargets() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const [cw, ch] = cssSize();
    const w = Math.max(2, Math.round(cw * dpr));
    const h = Math.max(2, Math.round(ch * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      renderer.needsHistoryReset = true;
    }
    const s = params.renderScale * adapt;
    renderer.resize(Math.max(2, Math.round(w * s)), Math.max(2, Math.round(h * s)));
  }

  function collectSplats(dt) {
    splats.length = 0;
    const maxDim = Math.max(sim.grid.nx, sim.grid.ny, sim.grid.nz);

    if (emittersOn) FS.updateEmitters(emitters, sim.time, dt, maxDim, splats);

    if (pointer.down && pointer.mode === 'paint') {
      const u = pickVolume(pointer.x, pointer.y);
      if (u) {
        const prev = pointer.prevU || u;
        const dv = [(u[0] - prev[0]) / dt, (u[1] - prev[1]) / dt, (u[2] - prev[2]) / dt];
        const speed = Math.hypot(dv[0], dv[1], dv[2]);
        const cap = 4.0;
        if (speed > cap) { const k = cap / speed; dv[0] *= k; dv[1] *= k; dv[2] *= k; }
        pointer.hue += dt * 0.22;
        const col = FS.hsv(pointer.hue, 0.72, 1.0);
        const f = params.brushForce * maxDim * dt * 12;
        splats.push({
          p0: prev, p1: u,
          radius: params.brushRadius,
          hardness: params.brushHardness,
          color: col,
          amount: params.brushDensity * dt * 14,
          vel: [dv[0] * f * 0.25, dv[1] * f * 0.25, dv[2] * f * 0.25],
          temp: params.brushTemp * dt * 13,
        });
        pointer.prevU = u;
      }
    }
    return splats;
  }

  function governPerf(frameMs) {
    if (!params.autoQuality) { adapt = 1; return; }
    if (++adaptTick < 24) return;
    adaptTick = 0;
    const target = 1000 / 60;
    if (ema > target * 1.35 && adapt > 0.68) adapt = Math.max(0.68, adapt - 0.04);
    else if (ema < target * 0.88 && adapt < 1.0) adapt = Math.min(1.0, adapt + 0.03);
  }

  /* Smallest orbit distance that still keeps the whole tank on screen. Without
     this a narrow or short window crops the domain instead of reframing it. */
  function fitDistance() {
    const box = sim.boxHalf();
    const [cw, ch] = cssSize();
    const t = Math.tan(camera.fov * 0.5);
    const dV = box[1] / t;
    const dH = Math.max(box[0], box[2]) / (t * Math.max(cw / ch, 0.05));
    return Math.max(dV, dH) * 1.16;
  }

  function tick(real) {
    camera.minDist = fitDistance();
    camera.autoOrbit = pointer.down ? 0 : params.autoOrbit;
    camera.update(real);

    resizeTargets();

    if (!paused) {
      const dt = real * params.timeScale;
      const s = collectSplats(dt);
      sim.step(dt, params, s);
    } else {
      sim.buildAcceleration(params);
    }
    renderer.render(sim, camera, params, real);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    let real = (now - last) / 1000;
    last = now;
    if (!isFinite(real) || real <= 0) real = 1 / 60;
    real = Math.min(real, 1 / 20);

    // The export drives the sim itself at a fixed timestep; stepping here too
    // would corrupt its timing and fight over the render targets.
    if (exporting) return;

    const t0 = performance.now();
    tick(real);

    if (wantShot) {
      wantShot = false;
      canvas.toBlob((b) => { if (b) download(b, 'fluid-' + Date.now() + '.png'); }, 'image/png');
      showToast('Frame saved');
    }

    const ms = performance.now() - t0;
    ema += (real * 1000 - ema) * 0.08;
    governPerf(ms);

    fpsAcc += real;
    fpsCount++;
    if (fpsAcc > 0.4) {
      fpsShown = Math.round(fpsCount / fpsAcc);
      fpsAcc = 0;
      fpsCount = 0;
      const q = FS.QUALITY[params.quality];
      hud.innerHTML =
        `<b>${fpsShown}</b> fps` +
        `<span>${q.nx}×${q.ny}×${q.nz} grid · ${(sim.grid.cells / 1e6).toFixed(2)} M cells</span>` +
        `<span>${renderer.width}×${renderer.height} trace · ${(adapt * params.renderScale).toFixed(2)}×</span>` +
        `<span>${(sim.vram / 1048576).toFixed(0)} MB volumes</span>`;
    }
  }

  window.addEventListener('resize', () => { renderer.needsHistoryReset = true; });

  /* Exposed for the console and for headless checks. */
  FS.app = {
    get sim() { return sim; },
    get renderer() { return renderer; },
    camera, params, tick, applyPreset,
    /** Advance the fluid without drawing — used by the offline sequence export. */
    stepOnly(dt) { sim.step(dt, params, collectSplats(dt)); },
    get presetName() { return presetName; },
    setPaused(v) { paused = v; },
    glError() { return gl.getError(); },
  };

  // Fade the intro once the user does anything.
  const intro = $('#intro');
  const dismiss = () => intro.classList.add('gone');
  setTimeout(dismiss, 9000);
  canvas.addEventListener('pointerdown', dismiss, { once: true });

  requestAnimationFrame(frame);
})();
