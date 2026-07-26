/* renderer.js — drives the ray-tracing pass, the temporal filter, the bloom
   pyramid and the final grade. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const gfx = FS.gfx;

  class Renderer {
    constructor(gl, canvas) {
      this.gl = gl;
      this.canvas = canvas;
      this.trace = new gfx.Program(gl, FS.renderShader, 'render.trace');
      this.post = {};
      for (const k in FS.postShaders) {
        this.post[k] = new gfx.Program(gl, FS.postShaders[k], 'post.' + k);
      }
      this.frame = 0;
      this.width = 0;
      this.height = 0;
      this.bloomMips = [];
      this._v2 = new Float32Array(2);
      this._v2b = new Float32Array(2);
    }

    v2(a, b) { this._v2[0] = a; this._v2[1] = b; return this._v2; }
    v2b(a, b) { this._v2b[0] = a; this._v2b[1] = b; return this._v2b; }

    resize(w, h) {
      if (w === this.width && h === this.height) return;
      const gl = this.gl;
      this.width = w;
      this.height = h;
      const opts = { ifmt: gl.RGBA16F, fmt: gl.RGBA, type: gl.HALF_FLOAT, filter: gl.LINEAR };
      if (this.scene) this.scene.dispose();
      if (this.history) this.history.dispose();
      for (const m of this.bloomMips) m.dispose();
      this.scene = new gfx.RT(gl, w, h, opts);
      this.history = new gfx.Swap(gl, w, h, opts);
      this.bloomMips = [];
      let mw = Math.max(2, w >> 1), mh = Math.max(2, h >> 1);
      for (let i = 0; i < 7 && mw > 8 && mh > 8; i++) {
        this.bloomMips.push(new gfx.RT(gl, mw, mh, opts));
        mw = Math.max(2, mw >> 1);
        mh = Math.max(2, mh >> 1);
      }
      this.needsHistoryReset = true;
    }

    /** opts.alpha renders the medium alone with a real coverage matte;
        opts.dest sends the graded result to a render target instead of the canvas. */
    render(sim, camera, params, dt, opts) {
      const gl = this.gl;
      const alphaMode = !!(opts && opts.alpha);
      const dest = (opts && opts.dest) || null;
      this.frame++;
      const W = this.width, H = this.height;
      const box = sim.boxHalf();
      const maxDim = Math.max(sim.grid.nx, sim.grid.ny, sim.grid.nz);
      const diag = 2 * Math.hypot(box[0], box[1], box[2]);
      const stepLen = diag / Math.max(16, params.primarySteps);

      /* ---- primary + secondary rays ---- */
      const p = this.trace.use();
      p.set('uRes', this.v2(W, H))
       .set('uCamPos', camera.pos)
       .set('uCamBasis', camera.basis)
       .set('uTanHalf', Math.tan(camera.fov * 0.5))
       .set('uAspect', W / H)
       .set('uDye', sim.dye.read)
       .set('uVel', sim.velocity.read)
       .set('uLight', sim.light)
       .set('uOcc', sim.occB)
       .setAll(sim.grid.uniforms('uDye'))
       .setAll(sim.lightGrid.uniforms('uLight'))
       .setAll(sim.occGrid.uniforms('uOcc'))
       .set('uBoxHalf', box)
       .set('uLightDir', params._lightDir)
       .set('uLightCol', params.lightColor)
       .set('uSkyTop', params.skyTop)
       .set('uSkyBot', params.skyBot)
       .set('uSunCol', params.sunColor)
       .set('uFloorTint', params.floorTint)
       .set('uSigma', params.sigma)
       .set('uAniso', params.anisotropy)
       .set('uMultiScatter', params.multiScatter)
       .set('uEmission', params.emission)
       .set('uTempScale', params.tempScale)
       .set('uAmbient', params.ambient)
       .set('uLightPower', params.lightPower)
       .set('uStepLen', stepLen)
       .set('uMaxSteps', params.primarySteps)
       .set('uReflSteps', params.reflectSteps)
       .set('uSkipLen', 4 / maxDim)
       .set('uSphere', this.sphereWorld(sim, params))
       .set('uFloorY', -box[1] - 0.045)
       .set('uFloorRough', params.floorRough)
       .set('uFloorMode', params.floor ? 1 : 0)
       .set('uFloorReflect', params.floorReflect)
       .set('uFrame', this.frame % 1024)
       .set('uTime', sim.time)
       .set('uAlphaMode', alphaMode ? 1 : 0);
      gfx.blit(gl, this.scene);

      /* ---- temporal accumulation ---- */
      let resolved = this.scene;
      if (params.temporal > 0.001) {
        // params.temporal is "how much history to keep"; camera motion forces the
        // filter back open so a moving view never smears.
        const alpha = this.needsHistoryReset
          ? 1.0
          : Math.min(1.0, Math.max(0.04, (1.0 - params.temporal) + camera.moved * 0.9));
        const t = this.post.TAA.use();
        t.set('uCurrent', this.scene)
         .set('uHistory', this.history.read)
         .set('uRes', this.v2(W, H))
         .set('uAlpha', alpha)
         .set('uClampScale', 1.35);
        gfx.blit(gl, this.history.write);
        this.history.swap();
        resolved = this.history.read;
        this.needsHistoryReset = false;
      }

      /* ---- bloom pyramid ---- */
      let bloom = null;
      if (params.bloom > 0.001 && this.bloomMips.length) {
        const m0 = this.bloomMips[0];
        const pre = this.post.BLOOM_PREFILTER.use();
        pre.set('uTex', resolved).set('uRes', this.v2(m0.w, m0.h))
           .set('uThreshold', params.bloomThreshold).set('uKnee', 0.55);
        gfx.blit(gl, m0);

        for (let i = 1; i < this.bloomMips.length; i++) {
          const src = this.bloomMips[i - 1], dst = this.bloomMips[i];
          const d = this.post.BLOOM_DOWN.use();
          d.set('uTex', src).set('uRes', this.v2(dst.w, dst.h))
           .set('uSrcTexel', this.v2b(1 / src.w, 1 / src.h));
          gfx.blit(gl, dst);
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        for (let i = this.bloomMips.length - 1; i > 0; i--) {
          const src = this.bloomMips[i], dst = this.bloomMips[i - 1];
          const u = this.post.BLOOM_UP.use();
          u.set('uTex', src).set('uRes', this.v2(dst.w, dst.h))
           .set('uSrcTexel', this.v2b(1 / src.w, 1 / src.h));
          gfx.blit(gl, dst);
        }
        gl.disable(gl.BLEND);
        bloom = this.bloomMips[0];
      }

      /* ---- grade ---- */
      const cw = dest ? dest.w : this.canvas.width;
      const ch = dest ? dest.h : this.canvas.height;
      const c = this.post.COMPOSITE.use();
      c.set('uScene', resolved)
       .set('uBloom', bloom || resolved)
       .set('uRes', this.v2(cw, ch))
       .set('uExposure', params.exposure)
       .set('uBloomAmt', bloom ? params.bloom : 0)
       .set('uSaturation', params.saturation)
       // vignette and grain are framing effects; they would bake a dark border
       // and noise into an otherwise clean matte.
       .set('uVignette', alphaMode ? 0 : params.vignette)
       .set('uGrain', alphaMode ? 0 : params.grain)
       .set('uChroma', params.chroma)
       .set('uSharpen', params.sharpen)
       .set('uAlphaOut', alphaMode ? 1 : 0)
       .set('uTime', sim.time);
      gfx.blit(gl, dest, cw, ch);
    }

    /** Render one matte frame and read it back as straight-alpha RGBA bytes. */
    grabMatte(sim, camera, params) {
      const gl = this.gl;
      const w = this.width, h = this.height;
      if (!this.matte || this.matte.w !== w || this.matte.h !== h) {
        if (this.matte) this.matte.dispose();
        this.matte = new gfx.RT(gl, w, h, {
          ifmt: gl.RGBA8, fmt: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR,
        });
      }
      this.render(sim, camera, params, 1 / 60, { alpha: true, dest: this.matte });
      const px = new Uint8Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.matte.fb);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { data: px, width: w, height: h };
    }

    sphereWorld(sim, params) {
      if (!this._sw) this._sw = new Float32Array(4);
      const box = sim.boxHalf();
      const s = sim.sphereUniform(params);
      this._sw[0] = (s[0] - 0.5) * 2 * box[0];
      this._sw[1] = (s[1] - 0.5) * 2 * box[1];
      this._sw[2] = (s[2] - 0.5) * 2 * box[2];
      this._sw[3] = s[3];
      return this._sw;
    }
  }

  FS.Renderer = Renderer;
})();
