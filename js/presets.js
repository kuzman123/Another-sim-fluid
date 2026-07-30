/* presets.js — default parameters and the eight scene presets. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});

  FS.QUALITY = {
    low:     { nx: 64,  ny: 80,  nz: 64,  label: '64 x 80 x 64' },
    medium:  { nx: 96,  ny: 128, nz: 96,  label: '96 x 128 x 96' },
    high:    { nx: 128, ny: 160, nz: 128, label: '128 x 160 x 128' },
    ultra:   { nx: 160, ny: 208, nz: 160, label: '160 x 208 x 160' },
    extreme: { nx: 192, ny: 256, nz: 192, label: '192 x 256 x 192' },
  };

  FS.defaults = {
    // --- solver ---
    quality: 'ultra',
    timeScale: 1.0,
    pressureIterations: 34,
    macCormack: true,
    openTop: true,
    dyeDissipation: 0.28,
    velocityDamping: 0.10,
    buoyancy: 3.2,
    weight: 0.35,
    vorticity: 6.0,
    cooling: 1.1,
    gravity: 0.0,
    ambientT: 0.0,
    noiseForce: 0.0,
    noiseScale: 3.2,
    fadeTop: 3.0,
    fadeWall: 2.2,   // keeps dye off the side walls so the domain has no visible edge
    obstacle: false,
    obstacleRadius: 0.16,
    obstaclePos: [0.5, 0.40, 0.5],

    // --- brush ---
    brushRadius: 0.055,
    brushForce: 2.6,
    brushDensity: 1.5,
    brushTemp: 0.0,
    brushHardness: 0.45,
    brushDepth: 0.0,

    // --- ray tracer ---
    renderScale: 1.0,
    primarySteps: 272,
    reflectSteps: 64,
    sigma: 26.0,
    multiScatter: 0.72,
    anisotropy: 0.42,
    emission: 0.0,
    tempScale: 1.0,
    ambient: 0.60,
    lightPower: 3.6,
    lightColor: [1.0, 0.94, 0.86],
    lightAzimuth: 0.9,
    lightElevation: 0.62,
    sunColor: [1.0, 0.93, 0.8],
    skyTop: [0.030, 0.042, 0.070],
    skyBot: [0.006, 0.007, 0.013],
    floor: true,
    floorReflect: 0.92,
    floorRough: 0.05,
    floorTint: [0.05, 0.055, 0.07],
    // Off by default: with no reprojection, any camera motion throws away the
    // temporal history, and a still camera converges to a far cleaner image.
    autoOrbit: 0.0,

    // --- grade ---
    temporal: 0.92,
    exposure: 1.15,
    bloom: 0.55,
    bloomThreshold: 0.85,
    saturation: 1.10,
    vignette: 0.42,
    grain: 0.005,
    chroma: 0.22,
    sharpen: 0.08,   // higher values re-amplify the residual march noise

    // --- transparent sequence export ---
    exportSeconds: 5,
    exportFps: 30,

    // --- OpenVDB export ---
    vdbSeconds: 0,        // 0 => single frame
    vdbFps: 24,
    vdbVoxelSize: 0.02,
    vdbUpAxis: 'y',
    vdbTemperature: true,
    vdbColor: true,
    vdbVelocity: false,
  };

  const hsv = (h, s, v) => {
    h = ((h % 1) + 1) % 1;
    const i = Math.floor(h * 6), f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    switch (i % 6) {
      case 0: return [v, t, p];
      case 1: return [q, v, p];
      case 2: return [p, v, t];
      case 3: return [p, q, v];
      case 4: return [t, p, v];
      default: return [v, p, q];
    }
  };
  FS.hsv = hsv;

  /* Emitters are evaluated on the CPU each frame and turned into capsule splats.
     kind: jet | ring | drop | sheet | burst  */
  FS.PRESETS = {
    'Ink Bloom': {
      hint: 'Dense pigment curling through still water over polished stone.',
      params: {
        buoyancy: 0.5, weight: 0.5, vorticity: 6.0, dyeDissipation: 0.15,
        velocityDamping: 0.13, cooling: 2.0, emission: 0.0, sigma: 32,
        multiScatter: 0.82, anisotropy: 0.35, ambient: 0.85, lightPower: 4.2,
        openTop: false, fadeTop: 0.0, timeScale: 0.9, pressureIterations: 40,
        skyTop: [0.055, 0.072, 0.115], skyBot: [0.009, 0.011, 0.019],
        floorTint: [0.07, 0.076, 0.095], floorReflect: 0.96, floorRough: 0.03,
        bloom: 0.5, exposure: 1.3, saturation: 1.14,
      },
      camera: { dist: 1.62, pitch: 0.10 },
      emitters: [
        { kind: 'drop', pos: [0.32, 0.90, 0.44], radius: 0.052, speed: -3.0, density: 1.25, hue: 0.58, hueSpin: 0.035, sat: 0.66, everyS: 1.6, phase: 0.0 },
        { kind: 'drop', pos: [0.68, 0.92, 0.60], radius: 0.046, speed: -3.3, density: 1.15, hue: 0.90, hueSpin: 0.041, sat: 0.62, everyS: 2.1, phase: 1.1 },
        { kind: 'drop', pos: [0.52, 0.94, 0.32], radius: 0.042, speed: -2.7, density: 1.05, hue: 0.30, hueSpin: 0.029, sat: 0.58, everyS: 2.7, phase: 2.4 },
      ],
    },

    'Inferno': {
      hint: 'Blackbody combustion — hot core, sooty crown, real light bleeding into smoke.',
      params: {
        buoyancy: 8.5, weight: 0.9, vorticity: 5.5, dyeDissipation: 0.55,
        velocityDamping: 0.06, cooling: 1.35, emission: 5.5, tempScale: 1.05,
        sigma: 34, multiScatter: 0.55, anisotropy: 0.30, ambient: 0.30,
        lightPower: 1.6, lightColor: [1.0, 0.82, 0.62], openTop: true, fadeTop: 4.5,
        skyTop: [0.020, 0.017, 0.020], skyBot: [0.004, 0.003, 0.004],
        floorTint: [0.06, 0.045, 0.038], floorReflect: 0.85, floorRough: 0.10,
        bloom: 1.05, bloomThreshold: 0.7, exposure: 0.92, saturation: 1.05,
        chroma: 0.30, vignette: 0.5, timeScale: 1.15,
      },
      emitters: [
        { kind: 'jet', pos: [0.50, 0.055, 0.50], radius: 0.085, speed: 2.4, density: 0.85, temp: 1.55, color: [0.42, 0.20, 0.10], wobble: 0.035, freq: 1.7 },
        { kind: 'jet', pos: [0.38, 0.05, 0.58], radius: 0.048, speed: 1.9, density: 0.55, temp: 1.30, color: [0.40, 0.18, 0.09], wobble: 0.05, freq: 2.3 },
        { kind: 'jet', pos: [0.62, 0.05, 0.44], radius: 0.045, speed: 1.8, density: 0.5, temp: 1.25, color: [0.40, 0.18, 0.09], wobble: 0.045, freq: 1.3 },
      ],
    },

    'Nebula': {
      hint: 'Vast, slow, luminous — interstellar gas lit from a single cold star.',
      params: {
        buoyancy: 0.35, weight: 0.05, vorticity: 5.5, dyeDissipation: 0.55,
        velocityDamping: 0.05, cooling: 0.5, emission: 0.0, sigma: 22,
        multiScatter: 0.93, anisotropy: 0.55, ambient: 1.4, lightPower: 5.0,
        noiseForce: 2.3, noiseScale: 3.0, openTop: false, fadeTop: 0.0,
        timeScale: 0.55, gravity: 0.0,
        lightColor: [0.80, 0.88, 1.0], sunColor: [0.75, 0.85, 1.0],
        skyTop: [0.014, 0.016, 0.036], skyBot: [0.002, 0.002, 0.006],
        floorTint: [0.03, 0.032, 0.05], floorReflect: 0.98, floorRough: 0.02, bloom: 0.95, bloomThreshold: 0.55, exposure: 1.3,
        saturation: 1.25, chroma: 0.35,
      },
      camera: { dist: 1.85, pitch: 0.10 },
      emitters: [
        { kind: 'sheet', pos: [0.50, 0.42, 0.50], radius: 0.11, thin: 0.055, speed: 0.15, density: 0.05, hue: 0.70, hueSpin: 0.012 },
        { kind: 'jet', pos: [0.34, 0.30, 0.62], radius: 0.065, speed: 0.55, density: 0.085, hue: 0.02, hueSpin: 0.018, wobble: 0.10, freq: 0.31 },
        { kind: 'jet', pos: [0.68, 0.58, 0.40], radius: 0.060, speed: 0.45, density: 0.075, hue: 0.55, hueSpin: 0.022, wobble: 0.12, freq: 0.23 },
      ],
    },

    'Vortex Rings': {
      hint: 'Pulsed puffs that roll themselves into perfect toroidal rings.',
      params: {
        buoyancy: 0.5, weight: 0.10, vorticity: 7.0, dyeDissipation: 0.14,
        velocityDamping: 0.03, cooling: 1.6, emission: 0.0, sigma: 46,
        multiScatter: 0.78, anisotropy: 0.48, ambient: 0.8, lightPower: 4.2,
        pressureIterations: 44, openTop: true, fadeTop: 3.0, timeScale: 1.0,
        skyTop: [0.022, 0.032, 0.055], skyBot: [0.004, 0.005, 0.010],
        floorTint: [0.04, 0.05, 0.062], floorReflect: 0.95, floorRough: 0.035,
        bloom: 0.62, exposure: 1.2, saturation: 1.18,
      },
      camera: { dist: 1.75, pitch: 0.10 },
      // widely spaced pulses, otherwise consecutive puffs merge into a column
      emitters: [
        { kind: 'ring', pos: [0.50, 0.09, 0.50], radius: 0.080, speed: 3.4, density: 1.5, hue: 0.52, hueSpin: 0.09, everyS: 2.6, phase: 0.0 },
        { kind: 'ring', pos: [0.26, 0.09, 0.36], radius: 0.060, speed: 2.9, density: 1.3, hue: 0.06, hueSpin: 0.07, everyS: 3.4, phase: 1.2 },
        { kind: 'ring', pos: [0.74, 0.09, 0.64], radius: 0.060, speed: 2.9, density: 1.3, hue: 0.80, hueSpin: 0.11, everyS: 4.1, phase: 2.6 },
      ],
    },

    'Aurora': {
      hint: 'Cold curtains of light drifting on a divergence-free noise field.',
      params: {
        buoyancy: 2.4, weight: 0.02, vorticity: 5.0, dyeDissipation: 0.40,
        velocityDamping: 0.10, cooling: 0.8, emission: 0.0, sigma: 20,
        multiScatter: 0.95, anisotropy: 0.62, ambient: 1.1, lightPower: 4.6,
        noiseForce: 3.4, noiseScale: 4.4, openTop: true, fadeTop: 3.5,
        timeScale: 0.8, lightColor: [0.72, 1.0, 0.88], sunColor: [0.7, 1.0, 0.9],
        skyTop: [0.010, 0.020, 0.034], skyBot: [0.002, 0.004, 0.008],
        floorTint: [0.025, 0.04, 0.045], floorReflect: 0.98, floorRough: 0.02, bloom: 0.95, bloomThreshold: 0.5, exposure: 1.35,
        saturation: 1.3, chroma: 0.30,
      },
      camera: { dist: 1.95, pitch: 0.06 },
      emitters: [
        { kind: 'sheet', pos: [0.50, 0.12, 0.44], radius: 0.19, speed: 1.15, density: 0.20, hue: 0.36, hueSpin: 0.02, thin: 0.035 },
        { kind: 'sheet', pos: [0.50, 0.10, 0.58], radius: 0.16, speed: 1.0, density: 0.17, hue: 0.78, hueSpin: 0.017, thin: 0.030 },
      ],
    },

    'Milk & Cream': {
      hint: 'Thick, near-opaque, forward-scattering — the physical end of the dial.',
      params: {
        buoyancy: 0.55, weight: 0.75, vorticity: 6.0, dyeDissipation: 0.30,
        velocityDamping: 0.16, cooling: 2.0, emission: 0.0, sigma: 58,
        multiScatter: 0.965, anisotropy: 0.15, ambient: 1.0, lightPower: 3.4,
        openTop: false, fadeTop: 0.0, timeScale: 0.8, pressureIterations: 40,
        lightColor: [1.0, 0.96, 0.90], sunColor: [1.0, 0.95, 0.88],
        skyTop: [0.055, 0.052, 0.058], skyBot: [0.010, 0.009, 0.010],
        floorTint: [0.07, 0.066, 0.062], floorReflect: 0.9, floorRough: 0.06,
        bloom: 0.26, exposure: 0.92, saturation: 1.02, chroma: 0.12, vignette: 0.36,
      },
      camera: { dist: 1.7, pitch: 0.12 },
      emitters: [
        { kind: 'drop', pos: [0.42, 0.86, 0.50], radius: 0.05, speed: -2.6, density: 1.1, color: [1.0, 0.985, 0.96], everyS: 1.9, phase: 0.0 },
        { kind: 'drop', pos: [0.62, 0.90, 0.44], radius: 0.042, speed: -2.3, density: 1.0, color: [0.98, 0.93, 0.86], everyS: 2.6, phase: 1.0 },
      ],
    },

    'Prism Jets': {
      hint: 'Three additive primaries colliding in the middle of the tank.',
      params: {
        buoyancy: 1.0, weight: 0.10, vorticity: 6.0, dyeDissipation: 0.62,
        velocityDamping: 0.07, cooling: 1.5, emission: 0.0, sigma: 36,
        multiScatter: 0.90, anisotropy: 0.45, ambient: 0.95, lightPower: 4.4,
        openTop: true, fadeTop: 4.0, timeScale: 1.05,
        skyTop: [0.016, 0.020, 0.040], skyBot: [0.003, 0.003, 0.008],
        floorTint: [0.035, 0.04, 0.055], floorReflect: 0.97, floorRough: 0.025,
        bloom: 0.85, bloomThreshold: 0.62, exposure: 1.25, saturation: 1.28, chroma: 0.34,
      },
      camera: { dist: 1.8, pitch: 0.16 },
      emitters: [
        { kind: 'jet', pos: [0.14, 0.32, 0.50], dir: [1, 0.34, 0], radius: 0.05, speed: 2.2, density: 0.30, color: [1.0, 0.10, 0.22], wobble: 0.06, freq: 0.7 },
        { kind: 'jet', pos: [0.86, 0.32, 0.34], dir: [-1, 0.34, 0.5], radius: 0.05, speed: 2.2, density: 0.30, color: [0.12, 1.0, 0.35], wobble: 0.06, freq: 0.9 },
        { kind: 'jet', pos: [0.50, 0.32, 0.86], dir: [0, 0.34, -1], radius: 0.05, speed: 2.2, density: 0.30, color: [0.18, 0.32, 1.0], wobble: 0.06, freq: 1.1 },
      ],
    },

    'Supernova': {
      hint: 'Periodic detonations against a chrome sphere. Turn the lights off.',
      params: {
        buoyancy: 1.2, weight: 0.05, vorticity: 6.5, dyeDissipation: 0.30,
        velocityDamping: 0.05, cooling: 1.1, emission: 3.4, tempScale: 0.95,
        sigma: 30, multiScatter: 0.85, anisotropy: 0.5, ambient: 0.5,
        lightPower: 2.4, openTop: false, fadeTop: 0.0, timeScale: 1.0,
        obstacle: true, obstacleRadius: 0.115, obstaclePos: [0.5, 0.26, 0.5],
        lightColor: [0.85, 0.90, 1.0],
        skyTop: [0.010, 0.012, 0.026], skyBot: [0.002, 0.002, 0.005],
        floorTint: [0.03, 0.032, 0.045], floorReflect: 0.99, floorRough: 0.015, bloom: 1.15, bloomThreshold: 0.55, exposure: 1.15,
        saturation: 1.22, chroma: 0.40,
      },
      camera: { dist: 1.9, pitch: 0.12 },
      // fired above the sphere — injecting inside a solid cell just gets zeroed
      emitters: [
        { kind: 'burst', pos: [0.50, 0.56, 0.50], radius: 0.11, speed: 3.0, density: 1.6, temp: 1.4, hue: 0.09, hueSpin: 0.23, everyS: 2.6, rays: 8 },
      ],
    },
  };

  FS.PRESET_ORDER = [
    'Ink Bloom', 'Inferno', 'Nebula', 'Vortex Rings',
    'Aurora', 'Milk & Cream', 'Prism Jets', 'Supernova',
  ];
})();
