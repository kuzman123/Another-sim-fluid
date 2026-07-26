/* camera.js — damped orbit camera. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  function norm(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  class Camera {
    constructor() {
      this.target = [0, 0.02, 0];
      this.yaw = 0.85;
      this.pitch = 0.18;
      this.dist = 2.35;
      this._yaw = this.yaw;
      this._pitch = this.pitch;
      this._dist = this.dist;
      this.fov = 42 * Math.PI / 180;
      this.pos = [0, 0, 0];
      this.basis = new Float32Array(9);
      this.moved = 1;
      this.autoOrbit = 0.0;
      this.minDist = 0.75;   // raised each frame to keep the domain inside the viewport
      this.update(0);
    }

    orbit(dx, dy) {
      this.yaw -= dx;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy));
    }

    zoom(f) {
      this.dist = Math.max(0.75, Math.min(8.0, this.dist * f));
    }

    update(dt) {
      if (this.autoOrbit) this.yaw += this.autoOrbit * dt;
      const k = dt > 0 ? 1 - Math.exp(-dt * 11.0) : 1;
      const py = this._yaw, pp = this._pitch, pd = this._dist;
      const target = Math.max(this.dist, this.minDist);
      this._yaw += (this.yaw - this._yaw) * k;
      this._pitch += (this.pitch - this._pitch) * k;
      this._dist += (target - this._dist) * k;

      const cp = Math.cos(this._pitch), sp = Math.sin(this._pitch);
      this.pos = [
        this.target[0] + this._dist * cp * Math.sin(this._yaw),
        this.target[1] + this._dist * sp,
        this.target[2] + this._dist * cp * Math.cos(this._yaw),
      ];

      const fwd = norm([
        this.target[0] - this.pos[0],
        this.target[1] - this.pos[1],
        this.target[2] - this.pos[2],
      ]);
      const right = norm(cross(fwd, [0, 1, 0]));
      const up = cross(right, fwd);
      // mat3 columns = right, up, forward
      this.basis.set([right[0], right[1], right[2], up[0], up[1], up[2], fwd[0], fwd[1], fwd[2]]);

      const delta = Math.abs(this._yaw - py) + Math.abs(this._pitch - pp) + Math.abs(this._dist - pd) * 0.6;
      this.moved = Math.min(1, delta * 55);
      this.forward = fwd;
      this.right = right;
      this.up = up;
    }

    /** Screen NDC (-1..1) -> world ray direction. */
    ray(ndcX, ndcY, aspect) {
      const th = Math.tan(this.fov * 0.5);
      const d = [
        this.right[0] * ndcX * th * aspect + this.up[0] * ndcY * th + this.forward[0],
        this.right[1] * ndcX * th * aspect + this.up[1] * ndcY * th + this.forward[1],
        this.right[2] * ndcX * th * aspect + this.up[2] * ndcY * th + this.forward[2],
      ];
      return norm(d);
    }
  }

  FS.Camera = Camera;
})();
