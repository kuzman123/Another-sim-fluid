/* glx.js — minimal WebGL2 helper layer: programs, render targets, ping-pong buffers. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  // Fullscreen triangle generated from gl_VertexID — no attribute buffers needed.
  const QUAD_VS = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  function withLineNumbers(src) {
    return src.split('\n').map((l, i) => String(i + 1).padStart(4, ' ') + ' | ' + l).join('\n');
  }

  function compile(gl, type, src, label) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      console.error('[' + label + '] ' + log + '\n' + withLineNumbers(src));
      throw new Error('Shader compile failed (' + label + '): ' + log);
    }
    return s;
  }

  class Program {
    constructor(gl, fsSrc, label, vsSrc) {
      this.gl = gl;
      this.label = label || 'program';
      const p = gl.createProgram();
      const vs = compile(gl, gl.VERTEX_SHADER, vsSrc || QUAD_VS, this.label + ':vs');
      const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, this.label + ':fs');
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error('Link failed (' + this.label + '): ' + gl.getProgramInfoLog(p));
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      this.program = p;
      this.uniforms = Object.create(null);
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) {
        const info = gl.getActiveUniform(p, i);
        const name = info.name.replace(/\[0\]$/, '');
        this.uniforms[name] = {
          loc: gl.getUniformLocation(p, info.name),
          type: info.type,
          size: info.size,
        };
      }
      this.unit = 0;
    }

    use() {
      this.gl.useProgram(this.program);
      this.unit = 0;
      return this;
    }

    set(name, v) {
      const gl = this.gl;
      const u = this.uniforms[name];
      if (!u) return this; // uniform optimised out — silently ignore
      switch (u.type) {
        case gl.FLOAT:
          if (u.size > 1) gl.uniform1fv(u.loc, v); else gl.uniform1f(u.loc, v);
          break;
        case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break;
        case gl.INT:
        case gl.BOOL:
          if (u.size > 1) gl.uniform1iv(u.loc, v); else gl.uniform1i(u.loc, v);
          break;
        case gl.INT_VEC2: gl.uniform2iv(u.loc, v); break;
        case gl.INT_VEC3: gl.uniform3iv(u.loc, v); break;
        case gl.INT_VEC4: gl.uniform4iv(u.loc, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
        case gl.SAMPLER_2D: {
          const unit = this.unit++;
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, v && v.tex !== undefined ? v.tex : v);
          gl.uniform1i(u.loc, unit);
          break;
        }
        default: break;
      }
      return this;
    }

    setAll(obj) {
      for (const k in obj) this.set(k, obj[k]);
      return this;
    }
  }

  function makeTexture(gl, w, h, ifmt, fmt, type, filter) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, null);
    return t;
  }

  class RT {
    constructor(gl, w, h, opts) {
      opts = opts || {};
      this.gl = gl;
      this.w = w | 0;
      this.h = h | 0;
      const ifmt = opts.ifmt !== undefined ? opts.ifmt : gl.RGBA16F;
      const fmt = opts.fmt !== undefined ? opts.fmt : gl.RGBA;
      const type = opts.type !== undefined ? opts.type : gl.HALF_FLOAT;
      const filter = opts.filter !== undefined ? opts.filter : gl.LINEAR;
      this.tex = makeTexture(gl, this.w, this.h, ifmt, fmt, type, filter);
      this.fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Framebuffer incomplete (0x' + status.toString(16) + ') at ' + w + 'x' + h);
      }
      const channels = fmt === gl.RED ? 1 : fmt === gl.RG ? 2 : 4;
      this.bytes = this.w * this.h * channels * (type === gl.FLOAT ? 4 : 2);
    }
    dispose() {
      this.gl.deleteTexture(this.tex);
      this.gl.deleteFramebuffer(this.fb);
    }
  }

  class Swap {
    constructor(gl, w, h, opts) {
      this.a = new RT(gl, w, h, opts);
      this.b = new RT(gl, w, h, opts);
      this.w = w; this.h = h;
      this.bytes = this.a.bytes * 2;
    }
    get read() { return this.a; }
    get write() { return this.b; }
    swap() { const t = this.a; this.a = this.b; this.b = t; }
    dispose() { this.a.dispose(); this.b.dispose(); }
  }

  FS.gfx = {
    QUAD_VS,
    Program,
    RT,
    Swap,
    makeTexture,
    /** Bind a render target (or the canvas when rt is null) and draw the fullscreen triangle. */
    blit(gl, rt, vw, vh) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fb : null);
      gl.viewport(0, 0, rt ? rt.w : vw, rt ? rt.h : vh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
})();
