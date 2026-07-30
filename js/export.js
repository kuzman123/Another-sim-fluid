/* export.js — transparent PNG sequence export, packed into a ZIP.

   MediaRecorder cannot carry an alpha channel (it composites onto black before
   encoding), so a frame sequence is the only route to a real matte from a
   browser. The sequence is rendered offline at a fixed timestep, so playback
   speed is exact regardless of how fast the GPU actually managed each frame. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  /* ---------------- CRC32 (for the ZIP central directory) ---------------- */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* ---------------- streaming ZIP (STORE only) ----------------
     PNG data is already deflated, so storing uncompressed costs nothing and
     keeps this dependency-free.

     Entries are written to the sink as they are produced and only a tiny
     central-directory record is retained per file, so sequence length is bounded
     by disk rather than by RAM. */
  const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];

  class ZipWriter {
    constructor(sink) {
      this.sink = sink;          // { write(chunk), close() }
      this.entries = [];
      this.offset = 0;
      this.enc = new TextEncoder();
    }

    async add(nameStr, data) {
      const name = this.enc.encode(nameStr);
      const crc = crc32(data);
      const size = data.length;
      const local = new Uint8Array([].concat(
        u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
        u32(crc), u32(size), u32(size), u16(name.length), u16(0)
      ));
      await this.sink.write(local);
      await this.sink.write(name);
      await this.sink.write(data);
      this.entries.push({ name, crc, size, offset: this.offset });
      this.offset += local.length + name.length + size;
    }

    async close() {
      let cdSize = 0;
      for (const e of this.entries) {
        const h = new Uint8Array([].concat(
          u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
          u32(e.crc), u32(e.size), u32(e.size),
          u16(e.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(e.offset)
        ));
        await this.sink.write(h);
        await this.sink.write(e.name);
        cdSize += h.length + e.name.length;
      }
      await this.sink.write(new Uint8Array([].concat(
        u32(0x06054b50), u16(0), u16(0),
        u16(this.entries.length), u16(this.entries.length),
        u32(cdSize), u32(this.offset), u16(0)
      )));
      return this.sink.close();
    }
  }

  /** Ask for a real file on disk (Chrome/Edge); null if unsupported or declined. */
  async function diskSink(suggestedName) {
    if (!window.showSaveFilePicker) return null;
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }],
      });
    } catch (e) {
      return e && e.name === 'AbortError' ? 'abort' : null;
    }
    const ws = await handle.createWritable();
    return {
      write: (c) => ws.write(c),
      close: async () => { await ws.close(); return null; },   // already on disk
    };
  }

  /** Fallback: accumulate in memory and hand back a Blob to download. */
  function memorySink() {
    const chunks = [];
    return {
      write: (c) => { chunks.push(c.slice()); },
      close: async () => new Blob(chunks, { type: 'application/zip' }),
    };
  }

  /* ---------------- RGBA bytes -> PNG blob ---------------- */
  let scratch2d = null;
  function encodePNG(frame) {
    if (!scratch2d || scratch2d.width !== frame.width || scratch2d.height !== frame.height) {
      scratch2d = document.createElement('canvas');
      scratch2d.width = frame.width;
      scratch2d.height = frame.height;
    }
    const ctx = scratch2d.getContext('2d', { willReadFrequently: false });
    const img = ctx.createImageData(frame.width, frame.height);
    // GL reads bottom-up; PNG rows run top-down.
    const w = frame.width, h = frame.height, src = frame.data, dst = img.data;
    const stride = w * 4;
    for (let y = 0; y < h; y++) {
      const s = (h - 1 - y) * stride;
      dst.set(src.subarray(s, s + stride), y * stride);
    }
    ctx.putImageData(img, 0, 0);
    return new Promise((resolve) => scratch2d.toBlob(resolve, 'image/png'));
  }

  const README = `Transparent fluid frame sequence
================================

frame_0000.png ... are straight (un-premultiplied) RGBA PNGs — the format
After Effects, Resolve, Premiere and ffmpeg all expect by default.

Turn them into a video with an alpha channel:

  # Apple ProRes 4444 (alpha preserved, edit-friendly, large)
  ffmpeg -framerate FPS -i frame_%04d.png \\
         -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le out.mov

  # VP9 / WebM with alpha (web friendly, much smaller)
  ffmpeg -framerate FPS -i frame_%04d.png \\
         -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 22 out.webm

  # QuickTime Animation (alpha, lossless, very large)
  ffmpeg -framerate FPS -i frame_%04d.png -c:v qtrle -pix_fmt argb out.mov

Note: H.264/H.265/MP4 cannot store alpha. Use one of the above.

Compositing over black reproduces the on-screen look exactly. Glow and emission
carry alpha proportional to their brightness, so they read as light over any
background rather than being cut off at the smoke edge.
`;

  /**
   * Render a transparent sequence offline.
   * opts: { seconds, fps, onProgress(done,total), shouldCancel() }
   */
  FS.exportSequence = async function (app, opts) {
    const { sim, renderer, camera, params } = app;
    const fps = opts.fps || 30;
    const total = Math.max(1, Math.round((opts.seconds || 6) * fps));
    const dt = 1 / fps;
    const suggested = 'fluid-alpha-' + Date.now() + '.zip';

    let sink = await diskSink(suggested);
    if (sink === 'abort') return { cancelled: true };
    const streamed = !!sink;
    if (!sink) sink = memorySink();

    const zip = new ZipWriter(sink);
    let bytes = 0;

    renderer.needsHistoryReset = true;
    for (let i = 0; i < total; i++) {
      if (opts.shouldCancel && opts.shouldCancel()) {
        await zip.close();
        return { cancelled: true };
      }
      app.stepOnly(dt * params.timeScale);
      // A few extra trace passes let the temporal filter settle on the first
      // frame, so the sequence does not open on a noisy image.
      if (i === 0) for (let k = 0; k < 6; k++) renderer.grabMatte(sim, camera, params);
      const frame = renderer.grabMatte(sim, camera, params);
      const blob = await encodePNG(frame);
      const data = new Uint8Array(await blob.arrayBuffer());
      bytes += data.length;
      await zip.add('frame_' + String(i).padStart(4, '0') + '.png', data);
      if (opts.onProgress) opts.onProgress(i + 1, total, bytes, streamed);
      await new Promise((r) => setTimeout(r, 0));   // keep the page responsive
    }

    await zip.add('README.txt', new TextEncoder().encode(README.replace(/FPS/g, String(fps))));
    const blob = await zip.close();
    return { blob, bytes, streamed, frames: total, name: suggested };
  };

  /* ---------------- OpenVDB export ---------------- */

  /** Turn one simulation frame into a .vdb byte array. */
  FS.buildVDB = function (sim, params) {
    const g = sim.readGrids(params);
    const dims = g.dims;
    const grids = [
      { name: 'density', comps: 1, dims, values: g.density, active: g.active,
        background: 0, gridClass: 'fog volume' },
    ];
    if (params.vdbTemperature) {
      grids.push({ name: 'temperature', comps: 1, dims, values: g.temperature,
                   active: g.active, background: 0, gridClass: 'fog volume' });
    }
    if (params.vdbColor) {
      grids.push({ name: 'Cd', comps: 3, dims, values: g.color, active: g.active,
                   gridClass: 'unknown' });
    }
    if (params.vdbVelocity) {
      grids.push({ name: 'vel', comps: 3, dims, values: g.velocity, active: g.active,
                   gridClass: 'unknown' });
    }
    return {
      bytes: FS.VDB.write(grids, {
        voxelSize: params.vdbVoxelSize || 0.02,
        upAxis: params.vdbUpAxis || 'y',
      }),
      activeVoxels: g.count,
      gridNames: grids.map((x) => x.name),
    };
  };

  const VDB_README = `OpenVDB export
==============

Grids: density (float), plus temperature (float), Cd (vec3 colour) and vel
(vec3, world units per second - hook this up for motion blur) when enabled.

Houdini  : File SOP -> point it at the .vdb, or frame_$F4.vdb for a sequence.
Blender  : Add > Volume > Import OpenVDB (tick Sequence for a frame range).
EmberGen : File > Import VDB.
Octane / Redshift / Arnold / Cycles all read .vdb volumes directly.

Written Y-up, the usual VDB convention. For a Z-up scene either re-export with
the Z-up option or rotate 90 degrees about X on import.

density is a fog volume, roughly 0..2 — push the shader's density up (8-20 in
Blender's Principled Volume) to get the look you see in the sandbox.

Cd is the dye albedo, so drive scatter/albedo with it rather than emission.

temperature is normalised (roughly 0..1.5), NOT Kelvin. Blackbody shaders want
Kelvin, so multiply it by ~1500-2500 before it reaches the blackbody input, or
you will get no visible fire.
`;

  /** Export a VDB sequence, or a single .vdb when the range is one frame. */
  FS.exportVDBSequence = async function (app, opts) {
    const { sim, params } = app;
    const fps = opts.fps || 30;
    const total = Math.max(1, Math.round((opts.seconds || 1) * fps));
    const dt = 1 / fps;

    if (total === 1) {
      const out = FS.buildVDB(sim, params);
      return { single: out.bytes, frames: 1, bytes: out.bytes.length,
               name: 'fluid-' + Date.now() + '.vdb', gridNames: out.gridNames };
    }

    const suggested = 'fluid-vdb-' + Date.now() + '.zip';
    let sink = await diskSink(suggested);
    if (sink === 'abort') return { cancelled: true };
    const streamed = !!sink;
    if (!sink) sink = memorySink();

    const zip = new ZipWriter(sink);
    let bytes = 0, gridNames = [];
    for (let i = 0; i < total; i++) {
      if (opts.shouldCancel && opts.shouldCancel()) { await zip.close(); return { cancelled: true }; }
      app.stepOnly(dt * params.timeScale);
      const out = FS.buildVDB(sim, params);
      gridNames = out.gridNames;
      bytes += out.bytes.length;
      await zip.add('frame_' + String(i).padStart(4, '0') + '.vdb', out.bytes);
      if (opts.onProgress) opts.onProgress(i + 1, total, bytes, streamed);
      await new Promise((r) => setTimeout(r, 0));
    }
    await zip.add('README.txt', new TextEncoder().encode(VDB_README));
    const blob = await zip.close();
    return { blob, bytes, streamed, frames: total, name: suggested, gridNames };
  };
})();
