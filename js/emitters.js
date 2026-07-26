/* emitters.js — turns the declarative emitter list on a preset into per-frame
   capsule splats, so a scene is alive without anyone touching the mouse. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  const INFLOW = 11.0;    // dye units injected per second at density 1
  const RESPONSE = 13.0;  // how fast an emitter drags the fluid to its target speed

  function norm3(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  function colorOf(e, time) {
    if (e.color) return e.color;
    const h = (e.hue || 0) + time * (e.hueSpin || 0);
    return FS.hsv(h, e.sat !== undefined ? e.sat : 0.70, 1.0);
  }

  /** True during the short active window of a periodic emitter. */
  function pulse(time, everyS, phase, duration) {
    if (!everyS) return 1;
    const t = (time + (phase || 0)) % everyS;
    return t < duration ? 1 : 0;
  }

  FS.updateEmitters = function (emitters, time, dt, maxDim, out) {
    if (!emitters) return out;
    const vScale = maxDim * dt * RESPONSE;
    const dScale = dt * INFLOW;

    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      const col = colorOf(e, time);
      const base = e.pos;
      const wob = e.wobble || 0;
      const fq = e.freq || 0.5;

      switch (e.kind) {
        case 'jet': {
          const d = norm3(e.dir || [0, 1, 0]);
          const px = base[0] + Math.sin(time * fq * 1.7 + i) * wob;
          const pz = base[2] + Math.cos(time * fq * 1.3 + i * 2.1) * wob;
          const py = base[1];
          const len = 0.035;
          out.push({
            p0: [px, py, pz],
            p1: [px + d[0] * len, py + d[1] * len, pz + d[2] * len],
            radius: e.radius,
            hardness: 0.55,
            color: col,
            amount: e.density * dScale,
            vel: [d[0] * e.speed * vScale, d[1] * e.speed * vScale, d[2] * e.speed * vScale],
            temp: (e.temp || 0) * dt * RESPONSE,
          });
          break;
        }

        case 'ring': {
          if (!pulse(time, e.everyS, e.phase, 0.13)) break;
          const d = norm3(e.dir || [0, 1, 0]);
          out.push({
            p0: base.slice(),
            p1: [base[0] + d[0] * 0.02, base[1] + d[1] * 0.02, base[2] + d[2] * 0.02],
            radius: e.radius,
            hardness: 0.75,          // sharp edge → strong shear → the puff rolls into a ring
            color: col,
            amount: e.density * dScale * 1.5,
            vel: [d[0] * e.speed * vScale, d[1] * e.speed * vScale, d[2] * e.speed * vScale],
            temp: (e.temp || 0) * dt * RESPONSE,
          });
          break;
        }

        case 'drop': {
          if (!pulse(time, e.everyS, e.phase, 0.10)) break;
          out.push({
            p0: base.slice(),
            p1: [base[0], base[1] - 0.02, base[2]],
            radius: e.radius,
            hardness: 0.8,
            color: col,
            amount: e.density * dScale * 1.3,
            vel: [0, e.speed * vScale, 0],
            temp: 0,
          });
          break;
        }

        case 'sheet': {
          const r = e.radius;
          const drift = Math.sin(time * 0.31 + i * 2.0) * 0.10;
          const drift2 = Math.cos(time * 0.23 + i * 1.3) * 0.10;
          out.push({
            p0: [base[0] - r, base[1] + drift2 * 0.3, base[2] + drift],
            p1: [base[0] + r, base[1] - drift2 * 0.3, base[2] - drift],
            radius: e.thin || 0.10,
            hardness: 0.3,
            color: col,
            amount: e.density * dScale,
            vel: [0, e.speed * vScale, 0],
            temp: (e.temp || 0) * dt * RESPONSE,
          });
          break;
        }

        case 'burst': {
          if (!pulse(time, e.everyS, e.phase, 0.16)) break;
          const n = e.rays || 6;
          const seed = Math.floor((time + (e.phase || 0)) / e.everyS);
          for (let k = 0; k < n; k++) {
            // deterministic-per-burst spherical fan
            const a = (k + 0.5) / n;
            const phi = Math.acos(1 - 2 * a);
            const theta = 2.39996 * k + seed * 1.7;
            const d = [
              Math.sin(phi) * Math.cos(theta),
              Math.cos(phi) * 0.75 + 0.2,
              Math.sin(phi) * Math.sin(theta),
            ];
            const dn = norm3(d);
            out.push({
              p0: base.slice(),
              p1: [base[0] + dn[0] * 0.07, base[1] + dn[1] * 0.07, base[2] + dn[2] * 0.07],
              radius: e.radius * 0.55,
              hardness: 0.6,
              color: FS.hsv((e.hue || 0) + seed * (e.hueSpin || 0) + k * 0.02, 0.8, 1.0),
              amount: e.density * dScale * 1.2,
              vel: [dn[0] * e.speed * vScale, dn[1] * e.speed * vScale, dn[2] * e.speed * vScale],
              temp: (e.temp || 0) * dt * RESPONSE,
            });
          }
          break;
        }
      }
    }
    return out;
  };
})();
