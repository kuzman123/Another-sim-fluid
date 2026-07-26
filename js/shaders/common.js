/* common.js — shared GLSL: flat-3D (tile atlas) volume addressing, noise, colour. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const G = (FS.glsl = FS.glsl || {});

  G.HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

  /* ------------------------------------------------------------------
     A 3D volume is stored as a 2D "tile atlas": the Nz slices of an
     Nx x Ny x Nz grid are laid out in a tiles.x by tiles.y mosaic.
     Hardware bilinear gives us in-slice filtering for free; we blend
     two slices by hand for the third axis.
     ------------------------------------------------------------------ */
  G.ATLAS = `
vec2 atlasUVg(vec2 xy, float slice, vec3 g, vec2 tiles, vec2 invA){
  float tx = mod(slice, tiles.x);
  float ty = floor(slice / tiles.x);
  // clamp inside the tile so neighbouring slices never bleed across the seam
  vec2 c = clamp(xy, vec2(0.5), g.xy - 0.5);
  return (vec2(tx, ty) * g.xy + c) * invA;
}

// p is normalised volume space [0,1]^3 -> trilinear sample
vec4 texVolG(sampler2D t, vec3 p, vec3 g, vec2 tiles, vec2 invA){
  vec3 c  = p * g;
  float z  = c.z - 0.5;
  float z0 = floor(z);
  float f  = z - z0;
  float s0 = clamp(z0,       0.0, g.z - 1.0);
  float s1 = clamp(z0 + 1.0, 0.0, g.z - 1.0);
  vec4 a = texture(t, atlasUVg(c.xy, s0, g, tiles, invA));
  vec4 b = texture(t, atlasUVg(c.xy, s1, g, tiles, invA));
  return mix(a, b, f);
}

ivec2 atlasTexelG(ivec3 c, ivec3 g, int TX){
  c = clamp(c, ivec3(0), g - 1);
  int ty = c.z / TX;
  int tx = c.z - ty * TX;
  return ivec2(tx * g.x + c.x, ty * g.y + c.y);
}

vec4 fetchVolG(sampler2D t, ivec3 c, ivec3 g, int TX){
  return texelFetch(t, atlasTexelG(c, g, TX), 0);
}
`;

  /* Convenience layer bound to the *output* grid of a simulation pass. */
  G.SIMGRID = `
uniform vec3 uGrid;      // Nx, Ny, Nz
uniform vec2 uTiles;     // tilesX, tilesY
uniform vec2 uInvAtlas;  // 1/atlasWidth, 1/atlasHeight
uniform vec4 uSphere;    // xyz centre in [0,1]^3, w world-space radius (<=0 disables)
uniform float uOpenTop;

vec4 texVol(sampler2D t, vec3 p){ return texVolG(t, p, uGrid, uTiles, uInvAtlas); }
vec4 fetchVol(sampler2D t, ivec3 c){ return fetchVolG(t, c, ivec3(uGrid), int(uTiles.x)); }

// Reconstruct the 3D cell this fragment owns from its atlas position.
ivec3 cellId(){
  ivec2 f = ivec2(gl_FragCoord.xy);
  ivec3 g = ivec3(uGrid);
  int tx = f.x / g.x;
  int ty = f.y / g.y;
  return ivec3(f.x - tx * g.x, f.y - ty * g.y, ty * int(uTiles.x) + tx);
}

vec3 gridAspect(){ return uGrid / max(uGrid.x, max(uGrid.y, uGrid.z)); }

// 1.0 inside a solid (wall or obstacle), 0.0 in fluid.
float solidAt(ivec3 c){
  ivec3 g = ivec3(uGrid);
  if (c.x <= 0 || c.z <= 0 || c.x >= g.x - 1 || c.z >= g.z - 1 || c.y <= 0) return 1.0;
  if (c.y >= g.y - 1 && uOpenTop < 0.5) return 1.0;
  if (uSphere.w > 0.0){
    vec3 p = (vec3(c) + 0.5) / uGrid;
    vec3 d = (p - uSphere.xyz) * gridAspect();
    if (length(d) < uSphere.w) return 1.0;
  }
  return 0.0;
}
`;

  G.NOISE = `
float hash11(float n){ return fract(sin(n) * 43758.5453123); }
float hash13(vec3 p){
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float vnoise(vec3 x){
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0,0,0)), n100 = hash13(i + vec3(1,0,0));
  float n010 = hash13(i + vec3(0,1,0)), n110 = hash13(i + vec3(1,1,0));
  float n001 = hash13(i + vec3(0,0,1)), n101 = hash13(i + vec3(1,0,1));
  float n011 = hash13(i + vec3(0,1,1)), n111 = hash13(i + vec3(1,1,1));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float fbm3(vec3 p){
  return 0.6 * vnoise(p) + 0.3 * vnoise(p * 2.03) + 0.1 * vnoise(p * 4.07);
}
// Divergence-free forcing field: curl of a value-noise vector potential.
vec3 curlNoise(vec3 p){
  const float e = 0.35;
  vec3 dx = vec3(e, 0.0, 0.0), dy = vec3(0.0, e, 0.0), dz = vec3(0.0, 0.0, e);
  float p_x0 = fbm3(p - dx), p_x1 = fbm3(p + dx);
  float p_y0 = fbm3(p - dy), p_y1 = fbm3(p + dy);
  float p_z0 = fbm3(p - dz), p_z1 = fbm3(p + dz);
  float q_x0 = fbm3(p - dx + 31.7), q_x1 = fbm3(p + dx + 31.7);
  float q_y0 = fbm3(p - dy + 31.7), q_y1 = fbm3(p + dy + 31.7);
  float q_z0 = fbm3(p - dz + 31.7), q_z1 = fbm3(p + dz + 31.7);
  vec3 g1 = vec3(p_x1 - p_x0, p_y1 - p_y0, p_z1 - p_z0) / (2.0 * e);
  vec3 g2 = vec3(q_x1 - q_x0, q_y1 - q_y0, q_z1 - q_z0) / (2.0 * e);
  return cross(g1, g2);
}
`;

  G.COLOR = `
// Stylised blackbody ramp: t in [0,1] -> HDR emission colour.
vec3 fireColor(float t){
  t = clamp(t, 0.0, 1.0);
  vec3 c = vec3(0.0);
  c += vec3(1.00, 0.10, 0.015) * smoothstep(0.04, 0.34, t);
  c += vec3(1.00, 0.42, 0.050) * smoothstep(0.28, 0.62, t);
  c += vec3(1.00, 0.84, 0.420) * smoothstep(0.58, 0.90, t);
  c += vec3(0.72, 0.86, 1.000) * smoothstep(0.88, 1.00, t);
  return c * (t * t * t) * 3.0;
}

vec3 hsv2rgb(vec3 c){
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 aces(vec3 x){
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
`;

  /** Assemble a fragment shader from the chunk names plus a body. */
  G.build = function (chunks, body) {
    let src = G.HEAD;
    for (const c of chunks) src += G[c] + '\n';
    return src + body;
  };
})();
