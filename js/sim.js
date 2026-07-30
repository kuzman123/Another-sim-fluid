/* sim.js — Fluid3D: an Eulerian incompressible solver on a flat-3D (tile atlas) grid.
   Velocity is stored in cells/second in rgb with temperature in a; dye is stored
   premultiplied (colour * density, density) so trilinear advection blends correctly. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const gfx = FS.gfx;
  const MAX_SPLATS = 8;

  /** Choose the tile mosaic for nz slices that gives the squarest atlas. */
  function tileLayout(nx, ny, nz) {
    let best = null;
    for (let tx = 1; tx <= nz; tx++) {
      if (nz % tx) continue;
      const ty = nz / tx;
      const w = tx * nx, h = ty * ny;
      const score = Math.max(w, h) / Math.min(w, h);
      if (!best || score < best.score) best = { tx, ty, w, h, score };
    }
    return best;
  }

  class Grid {
    constructor(nx, ny, nz) {
      const t = tileLayout(nx, ny, nz);
      this.nx = nx; this.ny = ny; this.nz = nz;
      this.tx = t.tx; this.ty = t.ty;
      this.w = t.w; this.h = t.h;
      this.dims = new Float32Array([nx, ny, nz]);
      this.tiles = new Float32Array([t.tx, t.ty]);
      this.invAtlas = new Float32Array([1 / t.w, 1 / t.h]);
      this.cells = nx * ny * nz;
    }
    uniforms(prefix) {
      const o = {};
      o[prefix + 'Grid'] = this.dims;
      o[prefix + 'Tiles'] = this.tiles;
      o[prefix + 'InvAtlas'] = this.invAtlas;
      return o;
    }
  }

  class Fluid3D {
    constructor(gl, quality) {
      this.gl = gl;
      this.programs = {};
      const S = FS.simShaders;
      for (const k in S) this.programs[k] = new gfx.Program(gl, S[k], 'sim.' + k);
      this.splatBuf = {
        p0: new Float32Array(MAX_SPLATS * 3),
        p1: new Float32Array(MAX_SPLATS * 3),
        value: new Float32Array(MAX_SPLATS * 4),
        radius: new Float32Array(MAX_SPLATS * 2),
      };
      this.velSplatBuf = { value: new Float32Array(MAX_SPLATS * 4) };
      this.time = 0;
      this.resize(quality);
    }

    dispose() {
      for (const b of [this.velocity, this.dye, this.pressure]) if (b) b.dispose();
      for (const b of [this.divergence, this.scratch, this.occA, this.occB, this.light]) if (b) b.dispose();
    }

    resize(quality) {
      const gl = this.gl;
      const q = FS.QUALITY[quality] || FS.QUALITY.high;
      this.dispose();
      this.quality = quality;

      this.grid = new Grid(q.nx, q.ny, q.nz);
      this.lightGrid = new Grid(q.nx >> 1, q.ny >> 1, q.nz >> 1);
      this.occGrid = new Grid(q.nx >> 2, q.ny >> 2, q.nz >> 2);

      const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      if (this.grid.w > max || this.grid.h > max) {
        throw new Error(`Volume atlas ${this.grid.w}x${this.grid.h} exceeds this GPU's ` +
                        `${max}px texture limit — pick a lower simulation resolution.`);
      }

      const G = this.grid;
      const rgba = { ifmt: gl.RGBA16F, fmt: gl.RGBA, type: gl.HALF_FLOAT, filter: gl.LINEAR };
      const red = { ifmt: gl.R16F, fmt: gl.RED, type: gl.HALF_FLOAT, filter: gl.LINEAR };
      // Pressure is only ever texelFetch'd, so it needs precision rather than
      // filtering: the projection differences neighbouring values and half floats
      // quantise badly once the field carries any constant offset.
      const red32 = { ifmt: gl.R32F, fmt: gl.RED, type: gl.FLOAT, filter: gl.NEAREST };

      this.velocity = new gfx.Swap(gl, G.w, G.h, rgba);
      this.dye = new gfx.Swap(gl, G.w, G.h, rgba);
      this.pressure = new gfx.Swap(gl, G.w, G.h, red32);
      this.divergence = new gfx.RT(gl, G.w, G.h, red);
      this.scratch = new gfx.RT(gl, G.w, G.h, rgba);   // advection temp, then curl
      this.occA = new gfx.RT(gl, this.occGrid.w, this.occGrid.h, red);
      this.occB = new gfx.RT(gl, this.occGrid.w, this.occGrid.h, red);
      this.light = new gfx.RT(gl, this.lightGrid.w, this.lightGrid.h, rgba);

      this.vram = this.velocity.bytes + this.dye.bytes + this.pressure.bytes +
                  this.divergence.bytes + this.scratch.bytes +
                  this.occA.bytes + this.occB.bytes + this.light.bytes;
      this.clear();
    }

    fill(rt, value) {
      const p = this.programs.FILL.use();
      p.set('uValue', value);
      gfx.blit(this.gl, rt);
    }

    clear() {
      const z = new Float32Array([0, 0, 0, 0]);
      for (const s of [this.velocity, this.dye, this.pressure]) {
        this.fill(s.read, z);
        this.fill(s.write, z);
      }
      this.fill(this.divergence, z);
      this.fill(this.scratch, z);
      this.fill(this.occA, z);
      this.fill(this.occB, z);
      this.fill(this.light, new Float32Array([1, 1, 1, 1]));
      this.time = 0;
    }

    /** Uniform block shared by every pass that writes the *simulation* grid. */
    gridUniforms(p, params) {
      p.set('uGrid', this.grid.dims);
      p.set('uTiles', this.grid.tiles);
      p.set('uInvAtlas', this.grid.invAtlas);
      p.set('uSphere', this.sphereUniform(params));
      p.set('uOpenTop', params.openTop ? 1 : 0);
    }

    sphereUniform(params) {
      if (!this._sph) this._sph = new Float32Array(4);
      const s = this._sph;
      const p = params.obstaclePos || [0.5, 0.42, 0.5];
      s[0] = p[0]; s[1] = p[1]; s[2] = p[2];
      s[3] = params.obstacle ? params.obstacleRadius : 0;
      return s;
    }

    /** World-space half extents; the longest grid axis maps to 0.5. */
    boxHalf() {
      if (!this._box) this._box = new Float32Array(3);
      const g = this.grid;
      const m = Math.max(g.nx, g.ny, g.nz);
      this._box[0] = 0.5 * g.nx / m;
      this._box[1] = 0.5 * g.ny / m;
      this._box[2] = 0.5 * g.nz / m;
      return this._box;
    }

    advect(target, params, dt, dissipation, fadeTop, useMacCormack, fadeWall) {
      fadeWall = fadeWall || 0;
      const gl = this.gl;
      const vel = this.velocity.read;
      if (useMacCormack) {
        let p = this.programs.ADVECT.use();
        this.gridUniforms(p, params);
        p.set('uVelocity', vel).set('uSource', target.read)
         .set('uDt', dt).set('uDiss', 0).set('uDir', 1)
         .set('uFadeTop', 0).set('uFadeWall', 0);
        gfx.blit(gl, this.scratch);

        p = this.programs.ADVECT_MC.use();
        this.gridUniforms(p, params);
        p.set('uVelocity', vel).set('uPhiHat', this.scratch).set('uPhiOrig', target.read)
         .set('uDt', dt).set('uDiss', dissipation)
         .set('uFadeTop', fadeTop).set('uFadeWall', fadeWall);
        gfx.blit(gl, target.write);
        target.swap();
      } else {
        const p = this.programs.ADVECT.use();
        this.gridUniforms(p, params);
        p.set('uVelocity', vel).set('uSource', target.read)
         .set('uDt', dt).set('uDiss', dissipation).set('uDir', 1)
         .set('uFadeTop', fadeTop).set('uFadeWall', fadeWall);
        gfx.blit(gl, target.write);
        target.swap();
      }
    }

    applySplats(splats, params) {
      const gl = this.gl;
      const b = this.splatBuf;
      for (let base = 0; base < splats.length; base += MAX_SPLATS) {
        const n = Math.min(MAX_SPLATS, splats.length - base);
        for (let i = 0; i < n; i++) {
          const s = splats[base + i];
          b.p0[i * 3] = s.p0[0]; b.p0[i * 3 + 1] = s.p0[1]; b.p0[i * 3 + 2] = s.p0[2];
          b.p1[i * 3] = s.p1[0]; b.p1[i * 3 + 1] = s.p1[1]; b.p1[i * 3 + 2] = s.p1[2];
          b.radius[i * 2] = s.radius;
          b.radius[i * 2 + 1] = s.hardness !== undefined ? s.hardness : 0.45;
          // dye: premultiplied colour
          const a = s.amount;
          b.value[i * 4] = s.color[0] * a;
          b.value[i * 4 + 1] = s.color[1] * a;
          b.value[i * 4 + 2] = s.color[2] * a;
          b.value[i * 4 + 3] = a;
          // velocity: impulse + temperature
          this.velSplatBuf.value[i * 4] = s.vel[0];
          this.velSplatBuf.value[i * 4 + 1] = s.vel[1];
          this.velSplatBuf.value[i * 4 + 2] = s.vel[2];
          this.velSplatBuf.value[i * 4 + 3] = s.temp || 0;
        }

        const p = this.programs.SPLAT.use();
        this.gridUniforms(p, params);
        p.set('uCount', n).set('uP0', b.p0).set('uP1', b.p1).set('uRadius', b.radius)
         .set('uMaxDensity', 2.0);

        p.set('uTarget', 0).set('uValue', b.value).set('uSource', this.dye.read);
        gfx.blit(gl, this.dye.write);
        this.dye.swap();

        p.use();
        this.gridUniforms(p, params);
        p.set('uCount', n).set('uP0', b.p0).set('uP1', b.p1).set('uRadius', b.radius)
         .set('uMaxDensity', 2.0)
         .set('uTarget', 1).set('uValue', this.velSplatBuf.value).set('uSource', this.velocity.read);
        gfx.blit(gl, this.velocity.write);
        this.velocity.swap();
      }
    }

    step(dt, params, splats) {
      const gl = this.gl;
      this.time += dt;

      // Velocity stays on plain semi-Lagrangian: the MacCormack correction is a
      // high-frequency amplifier, and on the velocity field that noise feeds
      // straight back through advection. The dye is what you actually see, so it
      // gets the sharper scheme.
      this.advect(this.velocity, params, dt, 0, 0, false, 0);
      this.advect(this.dye, params, dt, params.dyeDissipation,
                  params.openTop ? params.fadeTop : 0, params.macCormack,
                  params.fadeWall);

      if (splats && splats.length) this.applySplats(splats, params);

      let p;
      if (params.vorticity > 0) {
        p = this.programs.CURL.use();
        this.gridUniforms(p, params);
        p.set('uVelocity', this.velocity.read);
        gfx.blit(gl, this.scratch);
      }

      p = this.programs.FORCES.use();
      this.gridUniforms(p, params);
      p.set('uVelocity', this.velocity.read).set('uDye', this.dye.read).set('uCurl', this.scratch)
       .set('uDt', dt).set('uBuoyancy', params.buoyancy).set('uWeight', params.weight)
       .set('uVorticity', params.vorticity).set('uCooling', params.cooling)
       .set('uDamping', params.velocityDamping).set('uGravity', params.gravity)
       .set('uAmbientT', params.ambientT)
       .set('uNoise', params.noiseForce * this.grid.ny * 0.02)
       .set('uNoiseScale', params.noiseScale).set('uTime', this.time);
      gfx.blit(gl, this.velocity.write);
      this.velocity.swap();

      p = this.programs.DIVERGENCE.use();
      this.gridUniforms(p, params);
      p.set('uVelocity', this.velocity.read);
      gfx.blit(gl, this.divergence);

      const jac = this.programs.JACOBI.use();
      this.gridUniforms(jac, params);
      const iters = params.pressureIterations | 0;
      for (let i = 0; i < iters; i++) {
        jac.use();
        this.gridUniforms(jac, params);
        // Keep most of the previous frame's solution — it is already close, which
        // is what lets the iteration count stay low. The <1 factor still bounds the
        // singular null-space drift of a fully closed box to a few units, which
        // R32F absorbs without hurting gradient precision.
        jac.set('uPressure', this.pressure.read).set('uDivergence', this.divergence)
           .set('uWarm', i === 0 ? 0.9 : 1.0);
        gfx.blit(gl, this.pressure.write);
        this.pressure.swap();
      }

      p = this.programs.GRADIENT.use();
      this.gridUniforms(p, params);
      p.set('uVelocity', this.velocity.read).set('uPressure', this.pressure.read);
      gfx.blit(gl, this.velocity.write);
      this.velocity.swap();

      this.buildAcceleration(params);
    }

    /** Pull the volumes off the GPU and un-tile the atlas into dense 3D arrays. */
    readGrids(params) {
      const gl = this.gl, G = this.grid;
      const { nx, ny, nz, w, h, tx } = G;
      const n = nx * ny * nz;

      const grab = (rt) => {
        const px = new Float32Array(w * h * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fb);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return px;
      };
      const dyeA = grab(this.dye.read);
      const velA = grab(this.velocity.read);

      const density = new Float32Array(n);
      const color = new Float32Array(n * 3);
      const temperature = new Float32Array(n);
      const velocity = new Float32Array(n * 3);
      const active = new Uint8Array(n);

      const dThr = 0.002, tThr = 0.01;
      // cells/second -> world units/second, which is what DCC motion blur expects
      const velScale = (params && params.vdbVoxelSize ? params.vdbVoxelSize : 0.02);
      let count = 0;

      for (let k = 0; k < nz; k++) {
        const tX = k % tx, tY = (k / tx) | 0;
        for (let j = 0; j < ny; j++) {
          const rowA = ((tY * ny + j) * w + tX * nx) * 4;
          const rowO = nx * (j + ny * k);
          for (let i = 0; i < nx; i++) {
            const a = rowA + i * 4, o = rowO + i;
            const d = dyeA[a + 3];
            const t = velA[a + 3];
            density[o] = d;
            temperature[o] = t;
            const inv = d > 1e-4 ? 1 / d : 0;
            color[o * 3] = dyeA[a] * inv;
            color[o * 3 + 1] = dyeA[a + 1] * inv;
            color[o * 3 + 2] = dyeA[a + 2] * inv;
            velocity[o * 3] = velA[a] * velScale;
            velocity[o * 3 + 1] = velA[a + 1] * velScale;
            velocity[o * 3 + 2] = velA[a + 2] * velScale;
            if (d > dThr || t > tThr) { active[o] = 1; count++; }
          }
        }
      }
      return { dims: [nx, ny, nz], density, color, temperature, velocity, active, count };
    }

    buildAcceleration(params) {
      const gl = this.gl;
      let p = this.programs.OCC_REDUCE.use();
      p.set('uGrid', this.occGrid.dims).set('uTiles', this.occGrid.tiles)
       .set('uInvAtlas', this.occGrid.invAtlas)
       .set('uSphere', this.sphereUniform(params)).set('uOpenTop', params.openTop ? 1 : 0)
       .set('uSrcGrid', this.grid.dims).set('uSrcTiles', this.grid.tiles)
       .set('uDye', this.dye.read).set('uVelocity', this.velocity.read)
       .set('uEmissive', params.emission > 0 ? 0.35 : 0.0);
      gfx.blit(gl, this.occA);

      p = this.programs.OCC_DILATE.use();
      p.set('uGrid', this.occGrid.dims).set('uTiles', this.occGrid.tiles)
       .set('uInvAtlas', this.occGrid.invAtlas)
       .set('uSphere', this.sphereUniform(params)).set('uOpenTop', params.openTop ? 1 : 0)
       .set('uSource', this.occA);
      gfx.blit(gl, this.occB);

      p = this.programs.LIGHT.use();
      p.set('uGrid', this.lightGrid.dims).set('uTiles', this.lightGrid.tiles)
       .set('uInvAtlas', this.lightGrid.invAtlas)
       .set('uSphere', this.sphereUniform(params)).set('uOpenTop', params.openTop ? 1 : 0)
       .setAll(this.grid.uniforms('uDye'))
       .setAll(this.occGrid.uniforms('uOcc'))
       .set('uDye', this.dye.read).set('uOcc', this.occB)
       .set('uBoxHalf', this.boxHalf())
       .set('uLightDir', params._lightDir)
       .set('uSigma', params.sigma).set('uMultiScatter', params.multiScatter)
       .set('uSteps', 40).set('uSkySteps', 16);
      gfx.blit(gl, this.light);
    }
  }

  FS.Grid = Grid;
  FS.Fluid3D = Fluid3D;
  FS.MAX_SPLATS = MAX_SPLATS;
})();
