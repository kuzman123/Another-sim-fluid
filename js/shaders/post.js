/* post.js — temporal accumulation, bloom pyramid, tone mapping and grade. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const G = FS.glsl;
  const P = (FS.postShaders = {});

  /* Temporal filter. No motion vectors — the camera-motion term drives the blend
     factor from JS, and a neighbourhood clamp keeps fast-moving smoke from
     smearing into a trail. */
  P.TAA = G.HEAD + `
uniform sampler2D uCurrent, uHistory;
uniform vec2 uRes;
uniform float uAlpha, uClampScale;
out vec4 fragColor;
void main(){
  vec2 texel = 1.0 / uRes;
  vec2 uv = gl_FragCoord.xy * texel;
  vec3 c = texture(uCurrent, uv).rgb;
  vec3 mn = c, mx = c;
  vec3 n0 = texture(uCurrent, uv + vec2( texel.x, 0.0)).rgb;
  vec3 n1 = texture(uCurrent, uv + vec2(-texel.x, 0.0)).rgb;
  vec3 n2 = texture(uCurrent, uv + vec2(0.0,  texel.y)).rgb;
  vec3 n3 = texture(uCurrent, uv + vec2(0.0, -texel.y)).rgb;
  mn = min(mn, min(min(n0, n1), min(n2, n3)));
  mx = max(mx, max(max(n0, n1), max(n2, n3)));
  vec4 hist = texture(uHistory, uv);
  vec3 mid = 0.5 * (mn + mx);
  vec3 h = clamp(hist.rgb, mid + (mn - mid) * uClampScale, mid + (mx - mid) * uClampScale);
  // Coverage is smooth, so it accumulates without the neighbourhood clamp.
  float a = mix(hist.a, texture(uCurrent, uv).a, uAlpha);
  fragColor = vec4(mix(h, c, uAlpha), a);
}`;

  P.COPY = G.HEAD + `
uniform sampler2D uTex;
uniform vec2 uRes;
out vec4 fragColor;
void main(){ fragColor = texture(uTex, gl_FragCoord.xy / uRes); }`;

  P.BLOOM_PREFILTER = G.HEAD + `
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uThreshold, uKnee;
out vec4 fragColor;
void main(){
  vec3 c = texture(uTex, gl_FragCoord.xy / uRes).rgb;
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, br - uThreshold) / max(br, 1e-4);
  fragColor = vec4(c * w, 1.0);
}`;

  P.BLOOM_DOWN = G.HEAD + `
uniform sampler2D uTex;
uniform vec2 uRes;        // destination size
uniform vec2 uSrcTexel;   // 1 / source size
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 c = vec3(0.0);
  c += texture(uTex, uv + uSrcTexel * vec2(-1.0, -1.0)).rgb;
  c += texture(uTex, uv + uSrcTexel * vec2( 1.0, -1.0)).rgb;
  c += texture(uTex, uv + uSrcTexel * vec2(-1.0,  1.0)).rgb;
  c += texture(uTex, uv + uSrcTexel * vec2( 1.0,  1.0)).rgb;
  c += texture(uTex, uv).rgb * 4.0;
  c += texture(uTex, uv + uSrcTexel * vec2( 2.0, 0.0)).rgb;
  c += texture(uTex, uv + uSrcTexel * vec2(-2.0, 0.0)).rgb;
  c += texture(uTex, uv + uSrcTexel * vec2(0.0,  2.0)).rgb;
  c += texture(uTex, uv + uSrcTexel * vec2(0.0, -2.0)).rgb;
  fragColor = vec4(c / 12.0, 1.0);
}`;

  /* Upsample writes the tent-filtered smaller mip only; the accumulation onto the
     larger mip is done with additive blending, so no target is ever read and
     written in the same pass. */
  P.BLOOM_UP = G.HEAD + `
uniform sampler2D uTex;      // smaller mip
uniform vec2 uRes;           // destination size
uniform vec2 uSrcTexel;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 c = vec3(0.0);
  c += texture(uTex, uv + uSrcTexel * vec2(-1.0, -1.0)).rgb * 1.0;
  c += texture(uTex, uv + uSrcTexel * vec2( 0.0, -1.0)).rgb * 2.0;
  c += texture(uTex, uv + uSrcTexel * vec2( 1.0, -1.0)).rgb * 1.0;
  c += texture(uTex, uv + uSrcTexel * vec2(-1.0,  0.0)).rgb * 2.0;
  c += texture(uTex, uv).rgb * 4.0;
  c += texture(uTex, uv + uSrcTexel * vec2( 1.0,  0.0)).rgb * 2.0;
  c += texture(uTex, uv + uSrcTexel * vec2(-1.0,  1.0)).rgb * 1.0;
  c += texture(uTex, uv + uSrcTexel * vec2( 0.0,  1.0)).rgb * 2.0;
  c += texture(uTex, uv + uSrcTexel * vec2( 1.0,  1.0)).rgb * 1.0;
  fragColor = vec4(c / 16.0, 1.0);
}`;

  P.COMPOSITE = G.build(['NOISE', 'COLOR'], `
uniform sampler2D uScene, uBloom;
uniform vec2 uRes;
uniform float uExposure, uBloomAmt, uSaturation, uVignette, uGrain, uChroma, uSharpen, uTime;
uniform float uAlphaOut;   // 1 = emit straight alpha for PNG export
out vec4 fragColor;

vec3 sampleScene(vec2 uv){ return texture(uScene, uv).rgb; }

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 d = uv - 0.5;
  float r2 = dot(d, d);

  vec3 c;
  if (uChroma > 0.0){
    float k = uChroma * r2;
    c.r = sampleScene(uv - d * k * 1.0).r;
    c.g = sampleScene(uv).g;
    c.b = sampleScene(uv + d * k * 1.0).b;
  } else {
    c = sampleScene(uv);
  }

  if (uSharpen > 0.0){
    vec2 t = 1.0 / uRes;
    vec3 blur = (sampleScene(uv + vec2(t.x, 0.0)) + sampleScene(uv - vec2(t.x, 0.0)) +
                 sampleScene(uv + vec2(0.0, t.y)) + sampleScene(uv - vec2(0.0, t.y))) * 0.25;
    c += (c - blur) * uSharpen;
  }

  c += texture(uBloom, uv).rgb * uBloomAmt;
  c *= uExposure;
  c = aces(c);

  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = clamp(mix(vec3(lum), c, uSaturation), 0.0, 1.0);

  c *= 1.0 - uVignette * smoothstep(0.12, 0.78, r2);

  if (uGrain > 0.0){
    float n = hash13(vec3(gl_FragCoord.xy, floor(uTime * 60.0))) - 0.5;
    c += n * uGrain;
  }
  // ordered dither to kill 8-bit banding in the dark falloff
  c += (hash13(vec3(gl_FragCoord.xy, 7.0)) - 0.5) / 255.0;
  c = max(c, 0.0);

  if (uAlphaOut > 0.5){
    // Take alpha as the larger of medium coverage and graded brightness, so bloom
    // and emission survive as visible glow instead of being cut out by the matte.
    // Then un-premultiply: PNG (and ProRes 4444, and After Effects) want straight
    // alpha, and because a >= max(rgb) the division can never blow out.
    float cover = texture(uScene, uv).a;
    float a = clamp(max(cover, max(c.r, max(c.g, c.b))), 0.0, 1.0);
    fragColor = vec4(a > 1e-4 ? c / a : vec3(0.0), a);
    return;
  }

  fragColor = vec4(c, 1.0);
}`);
})();
