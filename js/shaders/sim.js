/* sim.js — GLSL for the 3D incompressible-flow solver (semi-Lagrangian + MacCormack,
   Jacobi pressure projection, vorticity confinement, buoyancy) plus the acceleration
   volumes the renderer consumes (light transmittance, occupancy). */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const G = FS.glsl;
  const S = (FS.simShaders = {});

  const BASE = ['ATLAS', 'SIMGRID'];

  /* --- semi-Lagrangian advection ------------------------------------ */
  S.ADVECT = G.build(BASE, `
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform float uDt;
uniform float uDiss;      // exponential decay per second
uniform float uDir;       // +1 forward in time, -1 backward
uniform float uFadeTop;   // extra decay in the outflow band under an open lid
uniform float uFadeWall;  // extra decay near the side walls
out vec4 fragColor;

// Dye that reaches a wall spreads flat against it and renders as a hard plane,
// which gives the domain away. Decaying it in a band before the wall keeps the
// fluid reading as a free-floating cloud.
float boundaryDecay(ivec3 c){
  float d = 0.0;
  if (uFadeTop > 0.0)
    d += uFadeTop * smoothstep(uGrid.y * 0.80, uGrid.y - 1.0, float(c.y));
  if (uFadeWall > 0.0){
    // Wide band on the sides and lid, but a narrow one on the floor: burners and
    // jets legitimately sit on the floor and must not be starved of fuel.
    vec3 rel = (vec3(c) + 0.5) / uGrid;
    vec3 e = min(rel, 1.0 - rel);
    float lateral = smoothstep(0.0, 0.13, min(e.x, e.z));
    float vertical = smoothstep(0.0, 0.05, rel.y) * smoothstep(0.0, 0.13, 1.0 - rel.y);
    d += uFadeWall * (1.0 - min(lateral, vertical));
  }
  return d;
}

void main(){
  ivec3 c = cellId();
  if (solidAt(c) > 0.5){ fragColor = vec4(0.0); return; }
  vec3 pos = vec3(c) + 0.5;
  vec3 vel = fetchVol(uVelocity, c).xyz;
  vec3 src = pos - vel * uDt * uDir;
  vec4 v = texVol(uSource, src / uGrid);
  fragColor = v * exp(-(uDiss + boundaryDecay(c)) * uDt);
}`);

  /* --- MacCormack correction (second pass; first pass is ADVECT) ----- */
  S.ADVECT_MC = G.build(BASE, `
uniform sampler2D uVelocity;
uniform sampler2D uPhiHat;   // forward-advected field
uniform sampler2D uPhiOrig;  // field at the start of the step
uniform float uDt;
uniform float uDiss;
uniform float uFadeTop;
uniform float uFadeWall;
out vec4 fragColor;

float boundaryDecay(ivec3 c){
  float d = 0.0;
  if (uFadeTop > 0.0)
    d += uFadeTop * smoothstep(uGrid.y * 0.80, uGrid.y - 1.0, float(c.y));
  if (uFadeWall > 0.0){
    // Wide band on the sides and lid, but a narrow one on the floor: burners and
    // jets legitimately sit on the floor and must not be starved of fuel.
    vec3 rel = (vec3(c) + 0.5) / uGrid;
    vec3 e = min(rel, 1.0 - rel);
    float lateral = smoothstep(0.0, 0.13, min(e.x, e.z));
    float vertical = smoothstep(0.0, 0.05, rel.y) * smoothstep(0.0, 0.13, 1.0 - rel.y);
    d += uFadeWall * (1.0 - min(lateral, vertical));
  }
  return d;
}

void main(){
  ivec3 c = cellId();
  if (solidAt(c) > 0.5){ fragColor = vec4(0.0); return; }
  vec3 pos = vec3(c) + 0.5;
  vec3 vel = fetchVol(uVelocity, c).xyz;

  // Advect the forward result backwards; the round-trip error is the correction.
  vec4 back = texVol(uPhiHat, (pos + vel * uDt) / uGrid);
  vec4 hat  = fetchVol(uPhiHat, c);
  vec4 orig = fetchVol(uPhiOrig, c);
  vec4 res  = hat + 0.5 * (orig - back);

  // Limiter (Selle et al.): if the corrected value leaves the range of the eight
  // cells around the departure point, fall back to the plain semi-Lagrangian
  // result for that channel. Clamping to the bound instead would let neighbouring
  // cells snap to opposite extremes, which shows up as cell-scale speckle.
  vec3 s = pos - vel * uDt;
  ivec3 b = ivec3(floor(s - 0.5));
  vec4 mn = vec4(1e20), mx = vec4(-1e20);
  for (int i = 0; i < 8; i++){
    ivec3 o = ivec3(i & 1, (i >> 1) & 1, (i >> 2) & 1);
    vec4 q = fetchVol(uPhiOrig, b + o);
    mn = min(mn, q);
    mx = max(mx, q);
  }
  vec4 outside = clamp(step(res, mn) + step(mx, res), 0.0, 1.0);
  res = mix(res, hat, outside);

  fragColor = res * exp(-(uDiss + boundaryDecay(c)) * uDt);
}`);

  /* --- divergence ---------------------------------------------------- */
  S.DIVERGENCE = G.build(BASE, `
uniform sampler2D uVelocity;
out vec4 fragColor;

void main(){
  ivec3 c = cellId();
  if (solidAt(c) > 0.5){ fragColor = vec4(0.0); return; }
  vec3 vR = fetchVol(uVelocity, c + ivec3(1,0,0)).xyz;
  vec3 vL = fetchVol(uVelocity, c - ivec3(1,0,0)).xyz;
  vec3 vT = fetchVol(uVelocity, c + ivec3(0,1,0)).xyz;
  vec3 vB = fetchVol(uVelocity, c - ivec3(0,1,0)).xyz;
  vec3 vF = fetchVol(uVelocity, c + ivec3(0,0,1)).xyz;
  vec3 vK = fetchVol(uVelocity, c - ivec3(0,0,1)).xyz;
  // No-slip: solid neighbours contribute zero velocity.
  if (solidAt(c + ivec3(1,0,0)) > 0.5) vR = vec3(0.0);
  if (solidAt(c - ivec3(1,0,0)) > 0.5) vL = vec3(0.0);
  if (solidAt(c + ivec3(0,1,0)) > 0.5) vT = vec3(0.0);
  if (solidAt(c - ivec3(0,1,0)) > 0.5) vB = vec3(0.0);
  if (solidAt(c + ivec3(0,0,1)) > 0.5) vF = vec3(0.0);
  if (solidAt(c - ivec3(0,0,1)) > 0.5) vK = vec3(0.0);
  float div = 0.5 * ((vR.x - vL.x) + (vT.y - vB.y) + (vF.z - vK.z));
  fragColor = vec4(div, 0.0, 0.0, 1.0);
}`);

  /* --- Jacobi pressure iteration -------------------------------------
     uWarm scales the incoming pressure. With a fully closed box every
     boundary is Neumann, so the Poisson system is singular and its
     null-space (a constant offset) grows a little every frame. Damping
     the warm start on the first iteration bounds that offset instead of
     letting it march off into the range where float precision on the
     gradient falls apart.                                               */
  S.JACOBI = G.build(BASE, `
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
uniform float uWarm;
out vec4 fragColor;

float pn(ivec3 c, ivec3 o, float pc){
  return solidAt(c + o) > 0.5 ? pc : fetchVol(uPressure, c + o).x * uWarm;  // Neumann at solids
}

void main(){
  ivec3 c = cellId();
  if (solidAt(c) > 0.5){ fragColor = vec4(0.0); return; }
  // Open lid: Dirichlet p = 0 lets flow leave the domain.
  if (uOpenTop > 0.5 && c.y >= int(uGrid.y) - 1){ fragColor = vec4(0.0); return; }
  float pc = fetchVol(uPressure, c).x * uWarm;
  float sum = pn(c, ivec3( 1,0,0), pc) + pn(c, ivec3(-1,0,0), pc)
            + pn(c, ivec3(0, 1,0), pc) + pn(c, ivec3(0,-1,0), pc)
            + pn(c, ivec3(0,0, 1), pc) + pn(c, ivec3(0,0,-1), pc);
  float d = fetchVol(uDivergence, c).x;
  fragColor = vec4((sum - d) / 6.0, 0.0, 0.0, 1.0);
}`);

  /* --- project velocity onto the divergence-free field ---------------- */
  S.GRADIENT = G.build(BASE, `
uniform sampler2D uVelocity;
uniform sampler2D uPressure;
out vec4 fragColor;

void main(){
  ivec3 c = cellId();
  vec4 v = fetchVol(uVelocity, c);
  if (solidAt(c) > 0.5){ fragColor = vec4(0.0, 0.0, 0.0, v.w); return; }
  float pc = fetchVol(uPressure, c).x;
  bool sR = solidAt(c + ivec3(1,0,0)) > 0.5, sL = solidAt(c - ivec3(1,0,0)) > 0.5;
  bool sT = solidAt(c + ivec3(0,1,0)) > 0.5, sB = solidAt(c - ivec3(0,1,0)) > 0.5;
  bool sF = solidAt(c + ivec3(0,0,1)) > 0.5, sK = solidAt(c - ivec3(0,0,1)) > 0.5;
  float pR = sR ? pc : fetchVol(uPressure, c + ivec3(1,0,0)).x;
  float pL = sL ? pc : fetchVol(uPressure, c - ivec3(1,0,0)).x;
  float pT = sT ? pc : fetchVol(uPressure, c + ivec3(0,1,0)).x;
  float pB = sB ? pc : fetchVol(uPressure, c - ivec3(0,1,0)).x;
  float pF = sF ? pc : fetchVol(uPressure, c + ivec3(0,0,1)).x;
  float pK = sK ? pc : fetchVol(uPressure, c - ivec3(0,0,1)).x;
  vec3 nv = v.xyz - 0.5 * vec3(pR - pL, pT - pB, pF - pK);
  // Kill any remaining flow into a wall.
  if (sR && nv.x > 0.0) nv.x = 0.0;
  if (sL && nv.x < 0.0) nv.x = 0.0;
  if (sT && nv.y > 0.0) nv.y = 0.0;
  if (sB && nv.y < 0.0) nv.y = 0.0;
  if (sF && nv.z > 0.0) nv.z = 0.0;
  if (sK && nv.z < 0.0) nv.z = 0.0;
  fragColor = vec4(nv, v.w);
}`);

  /* --- curl (vorticity vector + magnitude) ---------------------------- */
  S.CURL = G.build(BASE, `
uniform sampler2D uVelocity;
out vec4 fragColor;

void main(){
  ivec3 c = cellId();
  vec3 vR = fetchVol(uVelocity, c + ivec3(1,0,0)).xyz;
  vec3 vL = fetchVol(uVelocity, c - ivec3(1,0,0)).xyz;
  vec3 vT = fetchVol(uVelocity, c + ivec3(0,1,0)).xyz;
  vec3 vB = fetchVol(uVelocity, c - ivec3(0,1,0)).xyz;
  vec3 vF = fetchVol(uVelocity, c + ivec3(0,0,1)).xyz;
  vec3 vK = fetchVol(uVelocity, c - ivec3(0,0,1)).xyz;
  vec3 w = 0.5 * vec3(
    (vT.z - vB.z) - (vF.y - vK.y),
    (vF.x - vK.x) - (vR.z - vL.z),
    (vR.y - vL.y) - (vT.x - vB.x));
  fragColor = vec4(w, length(w));
}`);

  /* --- body forces: vorticity confinement, buoyancy, drag, cooling ---- */
  S.FORCES = G.build(['ATLAS', 'SIMGRID', 'NOISE'], `
uniform sampler2D uVelocity;
uniform sampler2D uDye;
uniform sampler2D uCurl;
uniform float uDt, uBuoyancy, uWeight, uVorticity, uCooling, uDamping;
uniform float uGravity, uAmbientT, uNoise, uNoiseScale, uTime;
out vec4 fragColor;

void main(){
  ivec3 c = cellId();
  vec4 v = fetchVol(uVelocity, c);
  if (solidAt(c) > 0.5){ fragColor = vec4(0.0); return; }
  vec4 d = fetchVol(uDye, c);
  float T = v.w;
  vec3 acc = vec3(0.0);

  if (uVorticity > 0.0){
    vec4 w0 = fetchVol(uCurl, c);
    float wR = fetchVol(uCurl, c + ivec3(1,0,0)).w, wL = fetchVol(uCurl, c - ivec3(1,0,0)).w;
    float wT = fetchVol(uCurl, c + ivec3(0,1,0)).w, wB = fetchVol(uCurl, c - ivec3(0,1,0)).w;
    float wF = fetchVol(uCurl, c + ivec3(0,0,1)).w, wK = fetchVol(uCurl, c - ivec3(0,0,1)).w;
    vec3 g = 0.5 * vec3(wR - wL, wT - wB, wF - wK);
    // Textbook form: dividing by (|g| + eps) rather than max(|g|, eps) means a
    // near-zero gradient yields a short vector instead of a full-length unit one,
    // so smooth fluid is not sprayed with grid-scale force. The cross product
    // then scales with the local vorticity, which damps it further where the
    // flow is already calm.
    acc += uVorticity * cross(g / (length(g) + 1e-4), w0.xyz);
  }

  if (uNoise > 0.0){
    vec3 p = (vec3(c) + 0.5) / uGrid;
    acc += uNoise * curlNoise(p * uNoiseScale + vec3(0.0, -uTime * 0.35, uTime * 0.11));
  }

  acc.y += uBuoyancy * T - uWeight * d.a - uGravity;

  vec3 nv = (v.xyz + acc * uDt) * exp(-uDamping * uDt);
  T = mix(uAmbientT, T, exp(-uCooling * uDt));
  fragColor = vec4(nv, T);
}`);

  /* --- splats (capsule brush strokes, batched) ------------------------ */
  S.SPLAT = G.build(BASE, `
#define MAXS 8
uniform sampler2D uSource;
uniform int uCount;
uniform vec3 uP0[MAXS];
uniform vec3 uP1[MAXS];
uniform vec4 uValue[MAXS];   // dye: rgb colour + amount | velocity: xyz impulse + temperature
uniform vec2 uRadius[MAXS];  // x = world radius, y = hardness
uniform float uTarget;       // 0 = dye, 1 = velocity
uniform float uMaxDensity;
out vec4 fragColor;

float capsuleField(vec3 p, vec3 a, vec3 b, float r, float hard){
  vec3 asp = gridAspect();
  vec3 pa = (p - a) * asp, ba = (b - a) * asp;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  float dist = length(pa - ba * h);
  float x = dist / max(r, 1e-5);
  return exp(-x * x * mix(2.2, 7.0, hard));
}

void main(){
  ivec3 c = cellId();
  vec4 src = fetchVol(uSource, c);
  if (solidAt(c) > 0.5){ fragColor = uTarget > 0.5 ? vec4(0.0) : vec4(0.0); return; }
  vec3 p = (vec3(c) + 0.5) / uGrid;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < MAXS; i++){
    if (i >= uCount) break;
    float f = capsuleField(p, uP0[i], uP1[i], uRadius[i].x, uRadius[i].y);
    if (f < 0.002) continue;
    acc += uValue[i] * f;
  }
  if (uTarget > 0.5){
    // velocity + temperature
    fragColor = vec4(src.xyz + acc.xyz, min(src.w + acc.w, 2.5));
  } else {
    // dye is premultiplied (colour * density, density) so advection blends correctly
    vec4 o = src + acc;
    float k = o.a > uMaxDensity ? uMaxDensity / o.a : 1.0;
    fragColor = o * k;
  }
}`);

  /* --- fill --------------------------------------------------------- */
  S.FILL = G.HEAD + `
uniform vec4 uValue;
out vec4 fragColor;
void main(){ fragColor = uValue; }`;

  /* --- occupancy pyramid: 4^3 max-reduce then 3^3 dilate -------------- */
  S.OCC_REDUCE = G.build(BASE, `
uniform sampler2D uDye;
uniform sampler2D uVelocity;
uniform vec3 uSrcGrid;
uniform vec2 uSrcTiles;
uniform float uEmissive;
out vec4 fragColor;

void main(){
  ivec3 c = cellId();
  ivec3 sg = ivec3(uSrcGrid);
  int STX = int(uSrcTiles.x);
  ivec3 base = c * 4;
  float m = 0.0;
  for (int z = 0; z < 4; z++)
  for (int y = 0; y < 4; y++)
  for (int x = 0; x < 4; x++){
    ivec3 q = base + ivec3(x, y, z);
    m = max(m, fetchVolG(uDye, q, sg, STX).a);
    if (uEmissive > 0.0) m = max(m, fetchVolG(uVelocity, q, sg, STX).w * uEmissive);
  }
  fragColor = vec4(m, 0.0, 0.0, 1.0);
}`);

  S.OCC_DILATE = G.build(BASE, `
uniform sampler2D uSource;
out vec4 fragColor;
void main(){
  ivec3 c = cellId();
  float m = 0.0;
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++)
    m = max(m, fetchVol(uSource, c + ivec3(x, y, z)).x);
  fragColor = vec4(m, 0.0, 0.0, 1.0);
}`);

  /* --- light transmittance volume ------------------------------------
     For every (half-resolution) cell, integrate optical depth toward the
     key light. Because the light is directional this same volume also
     gives free shadows for anything outside the box: the transmittance
     that reaches an exterior point equals the value stored where the
     light ray last left the volume.                                     */
  S.LIGHT = G.build(BASE, `
uniform sampler2D uDye;
uniform sampler2D uOcc;
uniform vec3 uDyeGrid;  uniform vec2 uDyeTiles;  uniform vec2 uDyeInvAtlas;
uniform vec3 uOccGrid;  uniform vec2 uOccTiles;  uniform vec2 uOccInvAtlas;
uniform vec3 uBoxHalf;
uniform vec3 uLightDir;
uniform float uSigma, uMultiScatter, uSteps, uSkySteps;
out vec4 fragColor;

vec3 worldToUnit(vec3 p){ return p / (2.0 * uBoxHalf) + 0.5; }

float boxExit(vec3 ro, vec3 rd){
  vec3 inv = 1.0 / rd;
  vec3 t0 = (-uBoxHalf - ro) * inv;
  vec3 t1 = ( uBoxHalf - ro) * inv;
  vec3 tf = max(t0, t1);
  return min(min(tf.x, tf.y), tf.z);
}

vec3 opticalDepth(vec3 ro, vec3 dir, float steps){
  float tmax = max(boxExit(ro, dir), 0.0);
  if (tmax <= 1e-5) return vec3(0.0);
  float dt = tmax / steps;
  vec3 tau = vec3(0.0);
  for (int i = 0; i < 128; i++){
    if (float(i) >= steps) break;
    vec3 p = ro + dir * ((float(i) + 0.5) * dt);
    vec3 u = worldToUnit(p);
    if (texVolG(uOcc, u, uOccGrid, uOccTiles, uOccInvAtlas).x < 0.0015) continue;
    vec4 d = texVolG(uDye, u, uDyeGrid, uDyeTiles, uDyeInvAtlas);
    if (d.a <= 1e-4) continue;
    vec3 albedo = clamp(d.rgb / max(d.a, 1e-4), 0.0, 1.0);
    tau += d.a * uSigma * (vec3(1.0) - albedo * uMultiScatter) * dt;
  }
  return tau;
}

void main(){
  ivec3 c = cellId();
  vec3 u = (vec3(c) + 0.5) / uGrid;
  vec3 world = (u - 0.5) * 2.0 * uBoxHalf;
  vec3 T = exp(-opticalDepth(world, uLightDir, uSteps));
  float sky = exp(-opticalDepth(world, vec3(0.0, 1.0, 0.0), uSkySteps).g);
  fragColor = vec4(T, sky);
}`);
})();
