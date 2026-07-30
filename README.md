# Volumetric Fluid Sandbox

**[▶ Play it in your browser](https://kuzman123.github.io/Another-sim-fluid/)** — no install, no build step.

A real-time 3D fluid simulator with a volumetric ray tracer, running entirely on the GPU in
WebGL 2. The fluid is a genuine incompressible Navier–Stokes solve on a 3D grid — not a 2D
effect or a particle trick — and the image is produced by marching rays through the resulting
density field with single scattering, self-shadowing, and mirror reflections.

![presets](docs/presets.jpg)

---

## Controls

| Input | Action |
| --- | --- |
| **Drag** | Paint dye and push the fluid |
| **Right-drag** (or Alt/Shift-drag) | Orbit the camera |
| **Wheel** | Zoom · **Shift+Wheel** brush depth |
| **1–8** | Switch preset |
| **H** | Hide UI · **Space** pause · **R** reset · **C** clear |
| **E** | Toggle emitters · **G** chrome sphere · **O** auto-orbit |
| **P** | Save a PNG · **V** record WebM · **A** transparent sequence · **F** fullscreen |
| **VDB** | Export OpenVDB volumes (panel button) |

Everything in the right-hand panel is live — nothing needs a restart except the grid size.

## Presets

`Ink Bloom` · `Inferno` · `Nebula` · `Vortex Rings` · `Aurora` · `Milk & Cream` ·
`Prism Jets` · `Supernova`

## Transparent video export

`Alpha seq` renders an offline RGBA PNG sequence with a **real coverage matte** — the fluid
over nothing, ready to composite. It arrives as a zip with an ffmpeg recipe inside.

Browsers cannot record alpha directly: `MediaRecorder` composites onto black before encoding,
and no browser can write ProRes. A frame sequence is the only route to true per-pixel alpha,
so that is what this does — and because it renders offline at a fixed timestep, playback speed
is exact no matter how fast the GPU managed each frame.

```bash
# ProRes 4444 — alpha preserved, edit-friendly
ffmpeg -framerate 30 -i frame_%04d.png -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le out.mov

# VP9 / WebM with alpha — web friendly, much smaller
ffmpeg -framerate 30 -i frame_%04d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 22 out.webm
```

H.264/H.265/MP4 cannot store alpha — use one of the above.

The alpha is physically derived rather than keyed: the ray marcher already produces radiance
`L` and transmittance `T`, and the final image is `L + T·background`. That is exactly a
source-over composite, so `L` is the premultiplied colour and `1 − T` is the true coverage.
The exporter un-premultiplies to straight alpha (what PNG, ProRes 4444 and After Effects
expect) and takes alpha as `max(coverage, brightness)` so bloom and flame glow survive as
light over any background instead of being cut off at the smoke edge.

---

## OpenVDB export

`VDB` writes real `.vdb` volumes for Houdini, Blender, EmberGen, Octane, Redshift
or Arnold — a single frame, or a zipped sequence (`frame_0000.vdb`, ...).

Grids: `density` (float), `temperature` (float), `Cd` (vec3 dye albedo) and `vel`
(vec3, world units/sec, for motion blur). Voxel size and up-axis are settable.

The writer is implemented from scratch in [js/vdb.js](js/vdb.js) — sparse 5-4-3
trees (root -> 32^3 -> 16^3 -> 8^3 leaves) with per-grid compression NONE, so
there is no zlib/Blosc dependency. Two details cost real debugging time and are
worth recording:

- `io::writeCompressedValues` emits its leading metadata byte **even when the
  grid declares no compression**. Omitting it shifts every value block by a byte.
- `LeafNode::writeBuffers` **re-emits the leaf's value mask**, which already
  appeared in the topology phase. Omitting that shifts each leaf by 64 bytes and
  renders as blocky noise — the tell-tale symptom.

Output is validated against a real OpenVDB implementation (Blender's) rather
than by inspection: topology bounding boxes are checked against predicted voxel
coordinates, iso-surfaces are meshed at known thresholds and compared to
analytic predictions, and a simulated frame is rendered in Cycles.

`temperature` is normalised (~0..1.5), not Kelvin — multiply by ~1500-2500
before a blackbody input or you will see no fire.

## Running locally

Any static server works. The repo ships two conveniences:

```bash
python serve.py          # http://localhost:8181, opens a tab, no-cache
```

On Windows just double-click **`start.bat`**. Opening `index.html` straight off disk also
works — everything is classic `<script>` tags with relative paths, no bundler, no modules.

**Requires WebGL 2** with `EXT_color_buffer_float` (any modern Chrome, Edge, or Firefox on a
discrete GPU). The app reports a clear error rather than failing silently if either is missing.

---

## How it works

### Simulation

A staggered-in-spirit Eulerian solver on an `Nx × Ny × Nz` grid. WebGL 2 cannot render to a
3D texture layer without geometry shaders, so each volume is stored **flattened into a 2D tile
atlas**: the Z slices are laid out in a mosaic, hardware bilinear gives in-slice filtering for
free, and the third axis is blended by hand in `texVolG`. One draw call updates the whole
volume.

Per step:

1. **Advection** — semi-Lagrangian backtrace. Dye additionally gets a MacCormack correction
   with the Selle limiter for sharpness.
2. **Splatting** — capsule-shaped brush strokes and emitters inject dye, momentum and heat.
3. **Vorticity confinement** — restores the small-scale swirl that advection damps out.
4. **Buoyancy, drag, cooling**, plus optional divergence-free curl-noise forcing.
5. **Pressure projection** — divergence, Jacobi iterations, gradient subtract, with no-slip
   solid boundaries and an optional open lid.

Velocity is stored as `(vx, vy, vz, temperature)` in `RGBA16F`; dye as **premultiplied**
`(colour·density, density)` so trilinear advection blends colours correctly instead of
averaging against undefined empty-cell colour.

Three details that mattered more than expected:

- **MacCormack must revert, not clamp.** Clamping an out-of-range correction to the
  neighbourhood bound lets adjacent cells snap to opposite extremes, which shows up as
  cell-scale speckle. Falling back to the first-order result fixed it — dye roughness dropped
  from 0.75 to 0.17. It also runs on dye only; on velocity the correction is a
  high-frequency amplifier whose noise feeds straight back through advection.
- **Pressure needs `R32F`, not `R16F`.** With a fully closed box every boundary is Neumann,
  so the Poisson system is singular and its null-space — a constant offset — grows every
  frame. It reached a mean of 60, and differencing neighbours of that magnitude in half
  precision destroyed the gradient. A damped warm start bounds the drift; 32-bit storage
  absorbs what is left.
- **Vorticity confinement needs `g/(|g|+ε)`, not `g/max(|g|,ε)`.** Where the fluid is smooth
  the curl gradient is round-off, and `max` still yields a full-length unit vector — spraying
  grid-scale force through still fluid. I shipped that variant briefly and it tore the flame
  presets apart. Dividing by `(|g|+ε)` self-damps instead, and the cross product with the
  local vorticity damps it further where the flow is already calm.

### Rendering

Rays are cast per pixel and marched front-to-back through the medium with an analytic
`(1 − e^{−σΔ})/σ` integration step, a Henyey–Greenstein phase function, and per-channel
extinction so coloured dye tints the light passing through it.

- **Light volume.** Transmittance toward the key light is precomputed once per frame at half
  resolution. Because the key light is directional, that same volume gives *free* shadows for
  everything outside the box: the transmittance reaching an exterior point is simply the value
  stored where the light ray last entered the domain — one texture fetch, no shadow ray.
- **Empty-space skipping.** A quarter-resolution max-reduced and dilated occupancy volume lets
  the marcher stride over empty space. The dilation is what makes the long stride safe.
- **Secondary rays.** The floor and the chrome sphere trace real reflection rays back through
  the medium, so smoke appears in the reflections with correct occlusion.
- **Temporal accumulation.** Ray offsets advance by an irrational step each frame, so the
  filter *converges* rather than just averaging noise. Camera motion reopens the filter,
  which is why auto-orbit is off by default — a still camera resolves far cleaner.
- **Post** — bloom pyramid, ACES tonemap, saturation, vignette, chromatic aberration, grain,
  and dithering to kill 8-bit banding in the dark falloff.

The domain faces are feathered in both the solver and the renderer, so fluid never renders as
a flat plane pressed against an invisible wall.

### Performance

Measured on an RTX 3090 at 1280×720, with a full pipeline stall per frame (so pessimistic):

| Grid | Cells | Frame | VRAM |
| --- | --- | --- | --- |
| `high` 128×160×128 | 2.6 M | 12.4 ms | 128 MB |
| `ultra` 160×208×160 | 5.3 M | 20.7 ms | 259 MB |
| `extreme` 192×256×192 | 9.4 M | 33.7 ms | 460 MB |

The pressure solve dominates — about 4× the cost of the ray tracing — so the marcher runs at a
generous step count. An adaptive governor scales internal resolution to hold frame rate; turn
off **Auto resolution** to pin it.

## Layout

```
index.html
css/style.css
js/
  glx.js              WebGL2 helpers: programs, render targets, ping-pong
  shaders/
    common.js         tile-atlas volume addressing, noise, colour
    sim.js            advection, projection, forces, light + occupancy volumes
    render.js         the ray tracer
    post.js           temporal filter, bloom, tonemap
  sim.js              Fluid3D solver
  renderer.js         trace + post pipeline
  vdb.js              OpenVDB writer (sparse 5-4-3 trees)
  camera.js  presets.js  emitters.js  ui.js  export.js  main.js
serve.py  start.bat
```

## Licence

MIT
