/* ui.js — declarative control panel. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  const SPEC = [
    {
      group: 'Flow', open: true, items: [
        { k: 'timeScale', label: 'Time scale', min: 0, max: 2.5, step: 0.01 },
        { k: 'buoyancy', label: 'Buoyancy', min: 0, max: 16, step: 0.05 },
        { k: 'weight', label: 'Dye weight', min: 0, max: 3, step: 0.01 },
        { k: 'vorticity', label: 'Vorticity', min: 0, max: 20, step: 0.05 },
        { k: 'noiseForce', label: 'Curl noise', min: 0, max: 6, step: 0.02 },
        { k: 'dyeDissipation', label: 'Dye decay', min: 0, max: 2, step: 0.005 },
        { k: 'velocityDamping', label: 'Drag', min: 0, max: 1.5, step: 0.005 },
        { k: 'cooling', label: 'Cooling', min: 0, max: 6, step: 0.02 },
        { k: 'gravity', label: 'Gravity', min: -4, max: 8, step: 0.02 },
        { k: 'pressureIterations', label: 'Pressure iters', min: 6, max: 80, step: 1 },
        { k: 'macCormack', label: 'MacCormack advection', type: 'bool' },
        { k: 'openTop', label: 'Open lid', type: 'bool' },
        { k: 'fadeWall', label: 'Wall fade', min: 0, max: 8, step: 0.05 },
        { k: 'obstacle', label: 'Chrome sphere', type: 'bool' },
        { k: 'obstacleRadius', label: 'Sphere radius', min: 0.04, max: 0.3, step: 0.005 },
      ],
    },
    {
      group: 'Brush', items: [
        { k: 'brushRadius', label: 'Radius', min: 0.01, max: 0.2, step: 0.002 },
        { k: 'brushForce', label: 'Force', min: 0, max: 12, step: 0.05 },
        { k: 'brushDensity', label: 'Dye', min: 0, max: 6, step: 0.02 },
        { k: 'brushTemp', label: 'Heat', min: 0, max: 2.5, step: 0.01 },
        { k: 'brushHardness', label: 'Hardness', min: 0, max: 1, step: 0.01 },
        { k: 'brushDepth', label: 'Depth offset', min: -0.5, max: 0.5, step: 0.005 },
      ],
    },
    {
      group: 'Medium & light', open: true, items: [
        { k: 'sigma', label: 'Optical density', min: 2, max: 160, step: 0.5 },
        { k: 'multiScatter', label: 'Multi-scatter', min: 0, max: 0.99, step: 0.005 },
        { k: 'anisotropy', label: 'Forward scatter', min: -0.6, max: 0.9, step: 0.005 },
        { k: 'emission', label: 'Emission', min: 0, max: 12, step: 0.05 },
        { k: 'tempScale', label: 'Flame temp', min: 0.2, max: 2, step: 0.01 },
        { k: 'ambient', label: 'Ambient', min: 0, max: 3, step: 0.01 },
        { k: 'lightPower', label: 'Key light', min: 0, max: 12, step: 0.05 },
        { k: 'lightColor', label: 'Key colour', type: 'color' },
        { k: 'lightAzimuth', label: 'Light azimuth', min: -3.15, max: 3.15, step: 0.01 },
        { k: 'lightElevation', label: 'Light height', min: -0.4, max: 1.5, step: 0.01 },
        { k: 'skyTint', label: 'Sky colour', type: 'color' },
        { k: 'skyLevel', label: 'Sky level', min: 0, max: 0.4, step: 0.002 },
        { k: 'floor', label: 'Reflective floor', type: 'bool' },
        { k: 'floorReflect', label: 'Floor mirror', min: 0, max: 1, step: 0.005 },
        { k: 'floorRough', label: 'Floor roughness', min: 0, max: 0.5, step: 0.002 },
        { k: 'floorTint', label: 'Floor tint', type: 'color' },
      ],
    },
    {
      group: 'Image', items: [
        { k: 'renderScale', label: 'Render scale', min: 0.4, max: 2.0, step: 0.05 },
        { k: 'autoQuality', label: 'Auto resolution', type: 'bool' },
        { k: 'primarySteps', label: 'Primary steps', min: 32, max: 320, step: 4 },
        { k: 'reflectSteps', label: 'Reflection steps', min: 0, max: 160, step: 2 },
        { k: 'temporal', label: 'Temporal blend', min: 0, max: 0.95, step: 0.01 },
        { k: 'exposure', label: 'Exposure', min: 0.1, max: 4, step: 0.01 },
        { k: 'bloom', label: 'Bloom', min: 0, max: 2.5, step: 0.01 },
        { k: 'bloomThreshold', label: 'Bloom threshold', min: 0, max: 3, step: 0.01 },
        { k: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01 },
        { k: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.01 },
        { k: 'chroma', label: 'Chromatic ab.', min: 0, max: 1.5, step: 0.01 },
        { k: 'grain', label: 'Grain', min: 0, max: 0.1, step: 0.001 },
        { k: 'sharpen', label: 'Sharpen', min: 0, max: 1, step: 0.01 },
        { k: 'autoOrbit', label: 'Auto orbit', min: -0.4, max: 0.4, step: 0.005 },
      ],
    },
    {
      group: 'Transparent export', items: [
        { k: 'exportSeconds', label: 'Duration (s)', min: 1, max: 120, step: 0.5 },
        { k: 'exportFps', label: 'Frames / second', min: 12, max: 60, step: 1 },
      ],
    },
    {
      group: 'OpenVDB export', items: [
        { k: 'vdbSeconds', label: 'Duration (0 = 1 frame)', min: 0, max: 30, step: 0.5 },
        { k: 'vdbFps', label: 'Frames / second', min: 12, max: 60, step: 1 },
        { k: 'vdbVoxelSize', label: 'Voxel size', min: 0.002, max: 0.2, step: 0.002 },
        { k: 'vdbTemperature', label: 'temperature grid', type: 'bool' },
        { k: 'vdbColor', label: 'Cd colour grid', type: 'bool' },
        { k: 'vdbVelocity', label: 'vel grid (motion blur)', type: 'bool' },
      ],
    },
  ];

  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  function toHex(c) {
    const f = (v) => Math.round(clamp01(Math.pow(clamp01(v), 1 / 2.2)) * 255)
      .toString(16).padStart(2, '0');
    return '#' + f(c[0]) + f(c[1]) + f(c[2]);
  }
  function fromHex(hex) {
    const n = parseInt(hex.slice(1), 16);
    const g = (v) => Math.pow(v / 255, 2.2);
    return [g((n >> 16) & 255), g((n >> 8) & 255), g(n & 255)];
  }

  class UI {
    constructor(root, params, onChange) {
      this.root = root;
      this.params = params;
      this.onChange = onChange;
      this.widgets = [];
      this.build();
    }

    build() {
      const p = this.params;
      const frag = document.createDocumentFragment();

      for (const sec of SPEC) {
        const details = document.createElement('details');
        details.className = 'sec';
        if (sec.open) details.open = true;
        const sum = document.createElement('summary');
        sum.textContent = sec.group;
        details.appendChild(sum);

        for (const item of sec.items) {
          const row = document.createElement('div');
          row.className = 'row';
          const lab = document.createElement('label');
          lab.textContent = item.label;
          row.appendChild(lab);

          if (item.type === 'bool') {
            const inp = document.createElement('input');
            inp.type = 'checkbox';
            inp.className = 'chk';
            inp.checked = !!p[item.k];
            inp.addEventListener('change', () => {
              p[item.k] = inp.checked;
              this.onChange(item.k);
            });
            row.appendChild(inp);
            this.widgets.push({ item, sync: () => { inp.checked = !!p[item.k]; } });
          } else if (item.type === 'color') {
            const inp = document.createElement('input');
            inp.type = 'color';
            inp.className = 'col';
            inp.value = toHex(p[item.k]);
            inp.addEventListener('input', () => {
              const c = fromHex(inp.value);
              p[item.k][0] = c[0]; p[item.k][1] = c[1]; p[item.k][2] = c[2];
              this.onChange(item.k);
            });
            row.appendChild(inp);
            this.widgets.push({ item, sync: () => { inp.value = toHex(p[item.k]); } });
          } else {
            const val = document.createElement('span');
            val.className = 'val';
            const inp = document.createElement('input');
            inp.type = 'range';
            inp.min = item.min; inp.max = item.max; inp.step = item.step;
            inp.value = p[item.k];
            const show = () => {
              const d = item.step >= 1 ? 0 : (item.step >= 0.05 ? 2 : 3);
              val.textContent = Number(p[item.k]).toFixed(d);
            };
            inp.addEventListener('input', () => {
              p[item.k] = parseFloat(inp.value);
              show();
              this.onChange(item.k);
            });
            show();
            row.appendChild(val);
            row.appendChild(inp);
            this.widgets.push({ item, sync: () => { inp.value = p[item.k]; show(); } });
          }
          details.appendChild(row);
        }
        frag.appendChild(details);
      }
      this.root.appendChild(frag);
    }

    sync() {
      for (const w of this.widgets) w.sync();
    }
  }

  FS.UI = UI;
})();
