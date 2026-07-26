/* render.js — the ray tracer: primary rays into the participating medium,
   plus mirror reflection rays off the floor and the chrome obstacle, and
   volumetric shadows read straight out of the light volume. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const G = FS.glsl;

  FS.renderShader = G.build(['ATLAS', 'NOISE', 'COLOR'], `
#define MAX_ITER 384

uniform vec2  uRes;
uniform vec3  uCamPos;
uniform mat3  uCamBasis;      // columns: right, up, forward
uniform float uTanHalf, uAspect;

uniform sampler2D uDye, uVel, uLight, uOcc;
uniform vec3 uDyeGrid;   uniform vec2 uDyeTiles,   uDyeInvAtlas;
uniform vec3 uLightGrid; uniform vec2 uLightTiles, uLightInvAtlas;
uniform vec3 uOccGrid;   uniform vec2 uOccTiles,   uOccInvAtlas;

uniform vec3  uBoxHalf;
uniform vec3  uLightDir, uLightCol, uSkyTop, uSkyBot, uSunCol, uFloorTint;
uniform float uSigma, uAniso, uMultiScatter, uEmission, uAmbient, uTempScale, uLightPower;
uniform float uStepLen, uMaxSteps, uReflSteps, uSkipLen;
uniform vec4  uSphere;        // world centre + radius (<=0 disables)
uniform float uFloorY, uFloorRough, uFloorMode, uFloorReflect;
uniform float uFrame, uTime;
uniform float uAlphaMode;   // 1 = matte pass: medium only, premultiplied, with coverage in .a

out vec4 fragColor;

struct Med { vec3 L; vec3 T; };

vec3 worldToUnit(vec3 p){ return p / (2.0 * uBoxHalf) + 0.5; }

vec2 boxIntersect(vec3 ro, vec3 rd){
  vec3 inv = 1.0 / rd;
  vec3 t0 = (-uBoxHalf - ro) * inv;
  vec3 t1 = ( uBoxHalf - ro) * inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  return vec2(max(max(tn.x, tn.y), tn.z), min(min(tf.x, tf.y), tf.z));
}

float sphereIntersect(vec3 ro, vec3 rd, vec4 s){
  vec3 oc = ro - s.xyz;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - s.w * s.w;
  float h = b * b - c;
  if (h < 0.0) return -1.0;
  h = sqrt(h);
  float t = -b - h;
  if (t < 1e-4) t = -b + h;
  return t < 1e-4 ? -1.0 : t;
}

float phaseHG(float c, float g){
  float g2 = g * g;
  return (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5);
}

vec3 sky(vec3 rd){
  float h = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 c = mix(uSkyBot, uSkyTop, pow(h, 0.75));
  float d = max(dot(rd, uLightDir), 0.0);
  c += uSunCol * pow(d, 2200.0) * 55.0;   // disc
  c += uSunCol * pow(d, 90.0) * 0.22;     // softbox core — this is what the mirror sees
  c += uSunCol * pow(d, 7.0) * 0.045;     // broad falloff
  // Wide, gentle haze toward the horizon. Keep this soft: anything sharp here
  // lands exactly on the sky/floor seam and reads as a drawn line.
  c += mix(uSkyTop, uSunCol, 0.30) * exp(-abs(rd.y) * 4.5) * 0.07;
  return c;
}

/* Transmittance from the key light to a point outside the box: the light is
   directional, so it is simply whatever the light volume stored at the face
   where the ray toward the light first enters the domain. */
vec3 exteriorShadow(vec3 p){
  vec3 inv = 1.0 / uLightDir;
  vec3 t0 = (-uBoxHalf - p) * inv;
  vec3 t1 = ( uBoxHalf - p) * inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  float tNear = max(max(tn.x, tn.y), tn.z);
  float tFar  = min(min(tf.x, tf.y), tf.z);
  if (tFar <= max(tNear, 0.0)) return vec3(1.0);
  vec3 u = worldToUnit(p + uLightDir * (max(tNear, 0.0) + 1e-3));
  return texVolG(uLight, clamp(u, vec3(0.002), vec3(0.998)),
                 uLightGrid, uLightTiles, uLightInvAtlas).rgb;
}

Med marchVolume(vec3 ro, vec3 rd, float t0, float t1, float stepLen, float maxIter, float jitter){
  Med m;
  m.L = vec3(0.0);
  m.T = vec3(1.0);
  float ph = phaseHG(dot(rd, uLightDir), uAniso);
  vec3 ambientCol = mix(uSkyBot, uSkyTop, 0.65) * uAmbient;
  vec3 keyCol = uLightCol * uLightPower;
  float t = t0 + stepLen * jitter;
  for (int i = 0; i < MAX_ITER; i++){
    if (float(i) >= maxIter || t >= t1) break;
    vec3 p = ro + rd * t;
    vec3 u = worldToUnit(p);
    if (texVolG(uOcc, u, uOccGrid, uOccTiles, uOccInvAtlas).x < 0.0015){
      t += max(stepLen, uSkipLen);       // empty-space skip
      continue;
    }
    vec4 d = texVolG(uDye, u, uDyeGrid, uDyeTiles, uDyeInvAtlas);
    float temp = uEmission > 0.0
      ? texVolG(uVel, u, uDyeGrid, uDyeTiles, uDyeInvAtlas).w
      : 0.0;
    // Feather the domain faces. Fluid pressed flat against a wall would otherwise
    // render as a hard rectangle and give the whole illusion away.
    // The side walls get a wider band than the floor, which is where emitters
    // legitimately sit and must not be faded away.
    vec3 e = min(u, 1.0 - u);
    float dens = d.a * smoothstep(0.0, 0.060, min(e.x, e.z))
                     * smoothstep(0.0, 0.020, u.y)
                     * smoothstep(0.0, 0.045, 1.0 - u.y);
    if (dens > 1e-4 || temp > 0.015){
      vec3 albedo = clamp(d.rgb / max(dens, 1e-4), 0.0, 1.0);
      float sigma = dens * uSigma;
      vec3 sigE = max(sigma * (vec3(1.0) - albedo * uMultiScatter), vec3(2e-5));
      vec4 lt = texVolG(uLight, u, uLightGrid, uLightTiles, uLightInvAtlas);
      vec3 inscatter = albedo * sigma * (ph * keyCol * lt.rgb + ambientCol * lt.a);
      vec3 emission = uEmission > 0.0
        ? fireColor(temp * uTempScale) * uEmission * (0.35 + 0.65 * min(dens, 1.0))
        : vec3(0.0);
      vec3 S = exp(-sigE * stepLen);
      m.L += m.T * (inscatter + emission) * (vec3(1.0) - S) / sigE;
      m.T *= S;
      if (max(m.T.r, max(m.T.g, m.T.b)) < 0.0035) break;
    }
    t += stepLen;
  }
  return m;
}

vec3 traceSecondary(vec3 origin, vec3 dir, float jitter){
  vec2 tb = boxIntersect(origin, dir);
  float t0 = max(tb.x, 0.0);
  vec3 base = sky(dir);
  if (tb.y <= t0) return base;
  Med m = marchVolume(origin, dir, t0, tb.y, uStepLen * 1.9, uReflSteps, jitter);
  return m.L + m.T * base;
}

vec3 shadeFloor(vec3 p, vec3 rd, float jitter){
  vec3 n = vec3(0.0, 1.0, 0.0);
  vec3 R = reflect(rd, n);
  if (uFloorRough > 0.0){
    vec3 j = vec3(hash13(vec3(p.xz * 41.0, uFrame)),
                  hash13(vec3(p.zx * 67.0, uFrame + 9.1)),
                  hash13(vec3(p.xz * 23.0, uFrame + 4.7))) - 0.5;
    R = normalize(R + j * uFloorRough);
    if (R.y < 0.0) R.y = -R.y;   // fold, don't clamp: clamping piles grazing rays onto one elevation
    R = normalize(R);
  }
  vec3 mirror = traceSecondary(p + n * 1e-3, R, jitter);

  vec3 sT = exteriorShadow(p + n * 2e-3);
  float diff = max(dot(n, uLightDir), 0.0);
  vec3 base = uFloorTint * (uLightCol * uLightPower * diff * sT * 0.20
                          + mix(uSkyBot, uSkyTop, 0.7) * 0.55);

  float fres = pow(1.0 - clamp(dot(-rd, n), 0.0, 1.0), 5.0);
  float k = clamp(mix(0.06, 1.0, fres) * uFloorReflect, 0.0, 1.0);
  vec3 col = mix(base, mirror, k);

  // Ambient occlusion where the box meets the floor, then a distance haze so the
  // ground dissolves into the sky instead of ending on a hard horizon line.
  // Distance haze must converge on sky(rd) using the *actual* ray direction. As
  // r -> infinity, rd.y -> 0 from below and sky() is continuous through y = 0, so
  // the ground meets the sky with no seam.
  float r = length(p.xz);
  col *= mix(0.30, 1.0, smoothstep(0.0, 1.1, r));
  col = mix(col, sky(rd), 1.0 - exp(-r * 0.055));
  return col;
}

vec3 shadeSphere(vec3 p, vec3 n, vec3 rd, float jitter){
  vec3 R = reflect(rd, n);
  vec3 mirror = traceSecondary(p + n * 1e-3, R, jitter);
  vec3 sT = exteriorShadow(p + n * 2e-3);
  float fres = pow(1.0 - clamp(dot(-rd, n), 0.0, 1.0), 5.0);
  vec3 tint = vec3(0.86, 0.89, 0.95);
  float diff = max(dot(n, uLightDir), 0.0);
  return mirror * tint * mix(0.62, 1.0, fres)
       + uLightCol * uLightPower * sT * pow(max(dot(R, uLightDir), 0.0), 220.0) * 3.0
       + tint * diff * sT * 0.015;
}

void main(){
  vec2 ndc = (gl_FragCoord.xy / uRes) * 2.0 - 1.0;
  // Low-discrepancy offsets: a per-pixel random phase advanced by an irrational
  // step each frame, so the temporal filter converges instead of just averaging noise.
  float seed = hash13(vec3(gl_FragCoord.xy, 1.0));
  float jitter = fract(seed + uFrame * 0.6180339887);
  vec2 sub = (vec2(fract(seed + uFrame * 0.7548776662),
                   fract(seed * 1.7 + uFrame * 0.5698402909)) - 0.5) / uRes * 2.0;
  ndc += sub;

  vec3 ro = uCamPos;
  vec3 rd = normalize(uCamBasis * vec3(ndc.x * uTanHalf * uAspect, ndc.y * uTanHalf, 1.0));

  /* Matte pass: march the medium across the whole domain and emit it
     premultiplied. m.L is already the "over" numerator and 1 - T is exactly the
     coverage, so compositing L + T*bg is a plain source-over — the alpha is
     physically correct rather than a keyed approximation. */
  if (uAlphaMode > 0.5){
    vec2 tbox = boxIntersect(ro, rd);
    float a0 = max(tbox.x, 0.0);
    if (tbox.y <= a0){ fragColor = vec4(0.0); return; }
    Med mm = marchVolume(ro, rd, a0, tbox.y, uStepLen, uMaxSteps, jitter);
    float cover = 1.0 - dot(mm.T, vec3(1.0 / 3.0));
    fragColor = vec4(mm.L, clamp(cover, 0.0, 1.0));
    return;
  }

  float tHit = 1e20;
  int which = 0;                                  // 0 sky | 1 sphere | 2 floor
  if (uSphere.w > 0.0){
    float ts = sphereIntersect(ro, rd, uSphere);
    if (ts > 0.0 && ts < tHit){ tHit = ts; which = 1; }
  }
  if (uFloorMode > 0.5 && rd.y < -1e-4){
    float tf = (uFloorY - ro.y) / rd.y;
    if (tf > 0.0 && tf < tHit){ tHit = tf; which = 2; }
  }

  vec2 tb = boxIntersect(ro, rd);
  float t0 = max(tb.x, 0.0);
  float t1 = min(tb.y, tHit);
  Med m;
  m.L = vec3(0.0);
  m.T = vec3(1.0);
  if (tb.y > t0 && t1 > t0) m = marchVolume(ro, rd, t0, t1, uStepLen, uMaxSteps, jitter);

  vec3 bg;
  if (which == 1){
    vec3 p = ro + rd * tHit;
    bg = shadeSphere(p, normalize(p - uSphere.xyz), rd, jitter);
  } else if (which == 2){
    bg = shadeFloor(ro + rd * tHit, rd, jitter);
  } else {
    bg = sky(rd);
  }

  fragColor = vec4(m.L + m.T * bg, 1.0);
}`);
})();
