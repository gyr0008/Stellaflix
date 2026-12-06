const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./dynamicIconImports-QNdEpfn5.js","./stellaflix-Dc7mYcP5.js","./rolldown-runtime-hePW80VL.js","./lucide-icons-aP5xn2Wy.js","./react-dom-DN2UaBPF.js","./useStatusMessageStore-BztJTNWR.js","./i18nInstance-DuAUdJZQ.js","./react-Tx0ErFIy.js","./AnimatePresence-CLf9AF1f.js","./proxy-BR3NOm_A.js","./value-jNKkcUOO.js","./storagePrimitives-Btzn46vH.js","./useReducedMotionFor-CMuEqdl2.js","./colorMix-08vn8-lY.js","./providerRegistry-mKnh5YOK.js","./usePlayerOverlayLayout-Vc2UPwtm.js","./use-motion-value-mZ_nC3qt.js","./use-motion-value-event-DomnzBxs.js","./visualizerModes-y4GDa6Ng.js","./fontStacks-B82fOosa.js","./urlBackground-A2YVaQuU.js","./urlBackground-QTgsb78Q.css","./playerBottomBarLayout-5YTE8fgy.js","./motionSignals-BQDV2LVX.js","./estimatedLineTiming--tt1-mYt.js","./graphemeTiming-BhIjEJVM.js","./lyricRenderQuality-MuCcCtwi.js","./tuningDefinition-DQj_YwpU.js","./beatEffects-xqsIvxiP.js","./visualizerSeedHash-B_9OLhx6.js","./stellaflix-BKkQSeGP.css","./stageLayerView-ChuauEAN.js","./alternateText-BieoZVFZ.js","./subtitleOverlayLayout-CgroAjP4.js","./dto-ZM786hsS.js","./renderHints-BsHrVSjt.js","./wordSegmentation-Cn9kq07E.js"])))=>i.map(i=>d[i]);
import{n as e,r as t}from"./rolldown-runtime-hePW80VL.js";import{O as n,T as r,_ as i,a,h as o,l as s,r as c,s as l}from"./lucide-icons-aP5xn2Wy.js";import{a as u,i as d,m as f,r as p}from"./useStatusMessageStore-BztJTNWR.js";import{n as m,t as h}from"./AnimatePresence-CLf9AF1f.js";import{t as g}from"./react-Tx0ErFIy.js";import{a as _,n as v,t as y}from"./storagePrimitives-Btzn46vH.js";import{t as b}from"./useReducedMotionFor-CMuEqdl2.js";import{Y as x,t as S}from"./proxy-BR3NOm_A.js";import{a as C,c as w,n as T,o as E,r as ee,s as D}from"./usePlayerOverlayLayout-Vc2UPwtm.js";import{C as O,F as k,a as te,g as A,m as ne,t as re,v as ie}from"./visualizerModes-y4GDa6Ng.js";import{i as ae,r as oe}from"./fontStacks-B82fOosa.js";import{n as se,r as ce,t as j}from"./colorMix-08vn8-lY.js";import{C as M,E as le,T as ue,_ as de,a as N,b as P,c as fe,d as pe,g as me,i as F,l as he,n as ge,o as I,p as _e,t as ve,u as ye,w as be,x as xe,y as Se}from"./urlBackground-A2YVaQuU.js";import{a as Ce,i as we,r as Te}from"./motionSignals-BQDV2LVX.js";import{n as Ee}from"./beatEffects-xqsIvxiP.js";import{Gt as De,Un as Oe,Ut as ke,Wt as Ae,Xt as je,Zt as Me,en as Ne,kn as Pe,on as Fe,rn as Ie,rr as Le}from"./stellaflix-Dc7mYcP5.js";import{c as Re,d as ze,g as Be,h as L,i as R,l as Ve,m as He,n as Ue,o as We,p as Ge,r as Ke,s as qe,t as Je,u as Ye}from"./paperShaderUniforms-B6zrpbEA.js";var z=t(n(),1),B=x(),Xe=e=>Math.max(0,Math.min(1,e)),Ze=(e,t)=>t>=1?1:Xe((e-t)/(1-t)),Qe={maxColorCount:10},$e=`#version 300 es
precision mediump float;

uniform float u_time;

uniform vec4 u_colors[${Qe.maxColorCount}];
uniform float u_colorsCount;

uniform float u_distortion;
uniform float u_swirl;
uniform float u_grainMixer;
uniform float u_grainOverlay;

in vec2 v_objectUV;
out vec4 fragColor;

${We}
${Ye}
${Ve}

float valueNoise(vec2 st) {
  vec2 i = floor(st);
  vec2 f = fract(st);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  float x1 = mix(a, b, u.x);
  float x2 = mix(c, d, u.x);
  return mix(x1, x2, u.y);
}

float noise(vec2 n, vec2 seedOffset) {
  return valueNoise(n + seedOffset);
}

vec2 getPosition(int i, float t) {
  float a = float(i) * .37;
  float b = .6 + fract(float(i) / 3.) * .9;
  float c = .8 + fract(float(i + 1) / 4.);

  float x = sin(t * b + a);
  float y = cos(t * c + a * 1.5);

  return .5 + .5 * vec2(x, y);
}

void main() {
  vec2 uv = v_objectUV;
  uv += .5;
  vec2 grainUV = uv * 1000.;

  float grain = noise(grainUV, vec2(0.));
  float mixerGrain = .4 * u_grainMixer * (grain - .5);

  const float firstFrameOffset = 41.5;
  float t = .5 * (u_time + firstFrameOffset);

  float radius = smoothstep(0., 1., length(uv - .5));
  float center = 1. - radius;
  for (float i = 1.; i <= 2.; i++) {
    uv.x += u_distortion * center / i * sin(t + i * .4 * smoothstep(.0, 1., uv.y)) * cos(.2 * t + i * 2.4 * smoothstep(.0, 1., uv.y));
    uv.y += u_distortion * center / i * cos(t + i * 2. * smoothstep(.0, 1., uv.x));
  }

  vec2 uvRotated = uv;
  uvRotated -= vec2(.5);
  float angle = 3. * u_swirl * radius;
  uvRotated = rotate(uvRotated, -angle);
  uvRotated += vec2(.5);

  vec3 color = vec3(0.);
  float opacity = 0.;
  float totalWeight = 0.;

  for (int i = 0; i < ${Qe.maxColorCount}; i++) {
    if (i >= int(u_colorsCount)) break;

    vec2 pos = getPosition(i, t) + mixerGrain;
    vec3 colorFraction = u_colors[i].rgb * u_colors[i].a;
    float opacityFraction = u_colors[i].a;

    float dist = length(uvRotated - pos);

    dist = pow(dist, 3.5);
    float weight = 1. / (dist + 1e-3);
    color += colorFraction * weight;
    opacity += opacityFraction * weight;
    totalWeight += weight;
  }

  color /= max(1e-4, totalWeight);
  opacity /= max(1e-4, totalWeight);

  float grainOverlay = valueNoise(rotate(grainUV, 1.) + vec2(3.));
  grainOverlay = mix(grainOverlay, valueNoise(rotate(grainUV, 2.) + vec2(-1.)), .5);
  grainOverlay = pow(grainOverlay, 1.3);

  float grainOverlayV = grainOverlay * 2. - 1.;
  vec3 grainOverlayColor = vec3(step(0., grainOverlayV));
  float grainOverlayStrength = u_grainOverlay * abs(grainOverlayV);
  grainOverlayStrength = pow(grainOverlayStrength, .8);
  color = mix(color, grainOverlayColor, .35 * grainOverlayStrength);

  opacity += .5 * grainOverlayStrength;
  opacity = clamp(opacity, 0., 1.);

  fragColor = vec4(color, opacity);
}
`,et=`#version 300 es
precision mediump float;

uniform float u_time;

uniform vec2 u_resolution;
uniform float u_pixelRatio;
uniform float u_originX;
uniform float u_originY;
uniform float u_worldWidth;
uniform float u_worldHeight;
uniform float u_fit;
uniform float u_scale;
uniform float u_rotation;
uniform float u_offsetX;
uniform float u_offsetY;

uniform float u_pxSize;
uniform vec4 u_colorBack;
uniform vec4 u_colorFront;
uniform float u_shape;
uniform float u_type;

out vec4 fragColor;

${ze}
${We}
${Re}
${Ve}

float getSimplexNoise(vec2 uv, float t) {
  float noise = .5 * snoise(uv - vec2(0., .3 * t));
  noise += .5 * snoise(2. * uv + vec2(0., .32 * t));

  return noise;
}

const int bayer2x2[4] = int[4](0, 2, 3, 1);
const int bayer4x4[16] = int[16](
0, 8, 2, 10,
12, 4, 14, 6,
3, 11, 1, 9,
15, 7, 13, 5
);

const int bayer8x8[64] = int[64](
0, 32, 8, 40, 2, 34, 10, 42,
48, 16, 56, 24, 50, 18, 58, 26,
12, 44, 4, 36, 14, 46, 6, 38,
60, 28, 52, 20, 62, 30, 54, 22,
3, 35, 11, 43, 1, 33, 9, 41,
51, 19, 59, 27, 49, 17, 57, 25,
15, 47, 7, 39, 13, 45, 5, 37,
63, 31, 55, 23, 61, 29, 53, 21
);

float getBayerValue(vec2 uv, int size) {
  ivec2 pos = ivec2(fract(uv / float(size)) * float(size));
  int index = pos.y * size + pos.x;

  if (size == 2) {
    return float(bayer2x2[index]) / 4.0;
  } else if (size == 4) {
    return float(bayer4x4[index]) / 16.0;
  } else if (size == 8) {
    return float(bayer8x8[index]) / 64.0;
  }
  return 0.0;
}


void main() {
  float t = .5 * u_time;

  float pxSize = u_pxSize * u_pixelRatio;
  vec2 pxSizeUV = gl_FragCoord.xy - .5 * u_resolution;
  pxSizeUV /= pxSize;
  vec2 canvasPixelizedUV = (floor(pxSizeUV) + .5) * pxSize;
  vec2 normalizedUV = canvasPixelizedUV / u_resolution;

  vec2 ditheringNoiseUV = canvasPixelizedUV;
  vec2 shapeUV = normalizedUV;

  vec2 boxOrigin = vec2(.5 - u_originX, u_originY - .5);
  vec2 givenBoxSize = vec2(u_worldWidth, u_worldHeight);
  givenBoxSize = max(givenBoxSize, vec2(1.)) * u_pixelRatio;
  float r = u_rotation * PI / 180.;
  mat2 graphicRotation = mat2(cos(r), sin(r), -sin(r), cos(r));
  vec2 graphicOffset = vec2(-u_offsetX, u_offsetY);

  float patternBoxRatio = givenBoxSize.x / givenBoxSize.y;
  vec2 boxSize = vec2(
  (u_worldWidth == 0.) ? u_resolution.x : givenBoxSize.x,
  (u_worldHeight == 0.) ? u_resolution.y : givenBoxSize.y
  );
  
  if (u_shape > 3.5) {
    vec2 objectBoxSize = vec2(0.);
    // fit = none
    objectBoxSize.x = min(boxSize.x, boxSize.y);
    if (u_fit == 1.) { // fit = contain
      objectBoxSize.x = min(u_resolution.x, u_resolution.y);
    } else if (u_fit == 2.) { // fit = cover
      objectBoxSize.x = max(u_resolution.x, u_resolution.y);
    }
    objectBoxSize.y = objectBoxSize.x;
    vec2 objectWorldScale = u_resolution.xy / objectBoxSize;

    shapeUV *= objectWorldScale;
    shapeUV += boxOrigin * (objectWorldScale - 1.);
    shapeUV += vec2(-u_offsetX, u_offsetY);
    shapeUV /= u_scale;
    shapeUV = graphicRotation * shapeUV;
  } else {
    vec2 patternBoxSize = vec2(0.);
    // fit = none
    patternBoxSize.x = patternBoxRatio * min(boxSize.x / patternBoxRatio, boxSize.y);
    float patternWorldNoFitBoxWidth = patternBoxSize.x;
    if (u_fit == 1.) { // fit = contain
      patternBoxSize.x = patternBoxRatio * min(u_resolution.x / patternBoxRatio, u_resolution.y);
    } else if (u_fit == 2.) { // fit = cover
      patternBoxSize.x = patternBoxRatio * max(u_resolution.x / patternBoxRatio, u_resolution.y);
    }
    patternBoxSize.y = patternBoxSize.x / patternBoxRatio;
    vec2 patternWorldScale = u_resolution.xy / patternBoxSize;

    shapeUV += vec2(-u_offsetX, u_offsetY) / patternWorldScale;
    shapeUV += boxOrigin;
    shapeUV -= boxOrigin / patternWorldScale;
    shapeUV *= u_resolution.xy;
    shapeUV /= u_pixelRatio;
    if (u_fit > 0.) {
      shapeUV *= (patternWorldNoFitBoxWidth / patternBoxSize.x);
    }
    shapeUV /= u_scale;
    shapeUV = graphicRotation * shapeUV;
    shapeUV += boxOrigin / patternWorldScale;
    shapeUV -= boxOrigin;
    shapeUV += .5;
  }

  float shape = 0.;
  if (u_shape < 1.5) {
    // Simplex noise
    shapeUV *= .001;

    shape = 0.5 + 0.5 * getSimplexNoise(shapeUV, t);
    shape = smoothstep(0.3, 0.9, shape);

  } else if (u_shape < 2.5) {
    // Warp
    shapeUV *= .003;

    for (float i = 1.0; i < 6.0; i++) {
      shapeUV.x += 0.6 / i * cos(i * 2.5 * shapeUV.y + t);
      shapeUV.y += 0.6 / i * cos(i * 1.5 * shapeUV.x + t);
    }

    shape = .15 / max(0.001, abs(sin(t - shapeUV.y - shapeUV.x)));
    shape = smoothstep(0.02, 1., shape);

  } else if (u_shape < 3.5) {
    // Dots
    shapeUV *= .05;

    float stripeIdx = floor(2. * shapeUV.x / TWO_PI);
    float rand = hash11(stripeIdx * 10.);
    rand = sign(rand - .5) * pow(.1 + abs(rand), .4);
    shape = sin(shapeUV.x) * cos(shapeUV.y - 5. * rand * t);
    shape = pow(abs(shape), 6.);

  } else if (u_shape < 4.5) {
    // Sine wave
    shapeUV *= 4.;

    float wave = cos(.5 * shapeUV.x - 2. * t) * sin(1.5 * shapeUV.x + t) * (.75 + .25 * cos(3. * t));
    shape = 1. - smoothstep(-1., 1., shapeUV.y + wave);

  } else if (u_shape < 5.5) {
    // Ripple

    float dist = length(shapeUV);
    float waves = sin(pow(dist, 1.7) * 7. - 3. * t) * .5 + .5;
    shape = waves;

  } else if (u_shape < 6.5) {
    // Swirl

    float l = length(shapeUV);
    float angle = 6. * atan(shapeUV.y, shapeUV.x) + 4. * t;
    float twist = 1.2;
    float offset = 1. / pow(max(l, 1e-6), twist) + angle / TWO_PI;
    float mid = smoothstep(0., 1., pow(l, twist));
    shape = mix(0., fract(offset), mid);

  } else {
    // Sphere
    shapeUV *= 2.;

    float d = 1. - pow(length(shapeUV), 2.);
    vec3 pos = vec3(shapeUV, sqrt(max(0., d)));
    vec3 lightPos = normalize(vec3(cos(1.5 * t), .8, sin(1.25 * t)));
    shape = .5 + .5 * dot(lightPos, pos);
    shape *= step(0., d);
  }


  int type = int(floor(u_type));
  float dithering = 0.0;

  switch (type) {
    case 1: {
      dithering = step(hash21(ditheringNoiseUV), shape);
    } break;
    case 2:
    dithering = getBayerValue(pxSizeUV, 2);
    break;
    case 3:
    dithering = getBayerValue(pxSizeUV, 4);
    break;
    default :
    dithering = getBayerValue(pxSizeUV, 8);
    break;
  }

  dithering -= .5;
  float res = step(.5, shape + dithering);

  vec3 fgColor = u_colorFront.rgb * u_colorFront.a;
  float fgOpacity = u_colorFront.a;
  vec3 bgColor = u_colorBack.rgb * u_colorBack.a;
  float bgOpacity = u_colorBack.a;

  vec3 color = fgColor * res;
  float opacity = fgOpacity * res;

  color += bgColor * (1. - opacity);
  opacity += bgOpacity * (1. - opacity);

  fragColor = vec4(color, opacity);
}
`,tt={simplex:1,warp:2,dots:3,wave:4,ripple:5,swirl:6,sphere:7},nt={random:1,"2x2":2,"4x4":3,"8x8":4},rt=`#version 300 es
precision mediump float;

uniform vec2 u_resolution;
uniform float u_pixelRatio;

uniform vec4 u_colorFront;
uniform vec4 u_colorBack;

uniform sampler2D u_image;
uniform float u_imageAspectRatio;

uniform float u_contrast;
uniform float u_roughness;
uniform float u_fiber;
uniform float u_fiberSize;
uniform float u_crumples;
uniform float u_crumpleSize;
uniform float u_folds;
uniform float u_foldCount;
uniform float u_drops;
uniform float u_seed;
uniform float u_fade;

uniform sampler2D u_noiseTexture;

in vec2 v_imageUV;

out vec4 fragColor;

float getUvFrame(vec2 uv) {
  float aax = 2. * fwidth(uv.x);
  float aay = 2. * fwidth(uv.y);

  float left   = smoothstep(0., aax, uv.x);
  float right = 1. - smoothstep(1. - aax, 1., uv.x);
  float bottom = smoothstep(0., aay, uv.y);
  float top = 1. - smoothstep(1. - aay, 1., uv.y);

  return left * right * bottom * top;
}

${We}
${Ye}
${Ge}
float valueNoise(vec2 st) {
  vec2 i = floor(st);
  vec2 f = fract(st);
  float a = randomR(i);
  float b = randomR(i + vec2(1.0, 0.0));
  float c = randomR(i + vec2(0.0, 1.0));
  float d = randomR(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  float x1 = mix(a, b, u.x);
  float x2 = mix(c, d, u.x);
  return mix(x1, x2, u.y);
}
float fbm(vec2 n) {
  float total = 0.0, amplitude = .4;
  for (int i = 0; i < 3; i++) {
    total += valueNoise(n) * amplitude;
    n *= 1.99;
    amplitude *= 0.65;
  }
  return total;
}


float randomG(vec2 p) {
  vec2 uv = floor(p) / 50. + .5;
  return texture(u_noiseTexture, fract(uv)).g;
}
float roughness(vec2 p) {
  p *= .1;
  float o = 0.;
  for (float i = 0.; ++i < 4.; p *= 2.1) {
    vec4 w = vec4(floor(p), ceil(p));
    vec2 f = fract(p);
    o += mix(
    mix(randomG(w.xy), randomG(w.xw), f.y),
    mix(randomG(w.zy), randomG(w.zw), f.y),
    f.x);
    o += .2 / exp(2. * abs(sin(.2 * p.x + .5 * p.y)));
  }
  return o / 3.;
}

${qe}

vec2 randomGB(vec2 p) {
  vec2 uv = floor(p) / 50. + .5;
  return texture(u_noiseTexture, fract(uv)).gb;
}
float crumpledNoise(vec2 t, float pw) {
  vec2 p = floor(t);
  float wsum = 0.;
  float cl = 0.;
  for (int y = -1; y < 2; y += 1) {
    for (int x = -1; x < 2; x += 1) {
      vec2 b = vec2(float(x), float(y));
      vec2 q = b + p;
      vec2 q2 = q - floor(q / 8.) * 8.;
      vec2 c = q + randomGB(q2);
      vec2 r = c - t;
      float w = pow(smoothstep(0., 1., 1. - abs(r.x)), pw) * pow(smoothstep(0., 1., 1. - abs(r.y)), pw);
      cl += (.5 + .5 * sin((q2.x + q2.y * 5.) * 8.)) * w;
      wsum += w;
    }
  }
  return pow(wsum != 0.0 ? cl / wsum : 0.0, .5) * 2.;
}
float crumplesShape(vec2 uv) {
  return crumpledNoise(uv * .25, 16.) * crumpledNoise(uv * .5, 2.);
}


vec2 folds(vec2 uv) {
  vec3 pp = vec3(0.);
  float l = 9.;
  for (float i = 0.; i < 15.; i++) {
    if (i >= u_foldCount) break;
    vec2 rand = randomGB(vec2(i, i * u_seed));
    float an = rand.x * TWO_PI;
    vec2 p = vec2(cos(an), sin(an)) * rand.y;
    float dist = distance(uv, p);
    l = min(l, dist);

    if (l == dist) {
      pp.xy = (uv - p.xy);
      pp.z = dist;
    }
  }
  return mix(pp.xy, vec2(0.), pow(pp.z, .25));
}

float drops(vec2 uv) {
  vec2 iDropsUV = floor(uv);
  vec2 fDropsUV = fract(uv);
  float dropsMinDist = 1.;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 neighbor = vec2(float(i), float(j));
      vec2 offset = randomGB(iDropsUV + neighbor);
      offset = .5 + .5 * sin(10. * u_seed + TWO_PI * offset);
      vec2 pos = neighbor + offset - fDropsUV;
      float dist = length(pos);
      dropsMinDist = min(dropsMinDist, dropsMinDist*dist);
    }
  }
  return 1. - smoothstep(.05, .09, pow(dropsMinDist, .5));
}

float lst(float edge0, float edge1, float x) {
  return clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
}

void main() {

  vec2 imageUV = v_imageUV;
  vec2 patternUV = v_imageUV - .5;
  patternUV = 5. * (patternUV * vec2(u_imageAspectRatio, 1.));

  vec2 roughnessUv = 1.5 * (gl_FragCoord.xy - .5 * u_resolution) / u_pixelRatio;
  float roughness = roughness(roughnessUv + vec2(1., 0.)) - roughness(roughnessUv - vec2(1., 0.));

  vec2 crumplesUV = fract(patternUV * .02 / u_crumpleSize - u_seed) * 32.;
  float crumples = u_crumples * (crumplesShape(crumplesUV + vec2(.05, 0.)) - crumplesShape(crumplesUV));

  vec2 fiberUV = 2. / u_fiberSize * patternUV;
  float fiber = fiberNoise(fiberUV, vec2(0.));
  fiber = .5 * u_fiber * (fiber - 1.);

  vec2 normal = vec2(0.);
  vec2 normalImage = vec2(0.);

  vec2 foldsUV = patternUV * .12;
  foldsUV = rotate(foldsUV, 4. * u_seed);
  vec2 w = folds(foldsUV);
  foldsUV = rotate(foldsUV + .007 * cos(u_seed), .01 * sin(u_seed));
  vec2 w2 = folds(foldsUV);

  float drops = u_drops * drops(patternUV * 2.);

  float fade = u_fade * fbm(.17 * patternUV + 10. * u_seed);
  fade = clamp(8. * fade * fade * fade, 0., 1.);

  w = mix(w, vec2(0.), fade);
  w2 = mix(w2, vec2(0.), fade);
  crumples = mix(crumples, 0., fade);
  drops = mix(drops, 0., fade);
  fiber *= mix(1., .5, fade);
  roughness *= mix(1., .5, fade);

  normal.xy += u_folds * min(5. * u_contrast, 1.) * 4. * max(vec2(0.), w + w2);
  normalImage.xy += u_folds * 2. * w;

  normal.xy += crumples;
  normalImage.xy += 1.5 * crumples;

  normal.xy += 3. * drops;
  normalImage.xy += .2 * drops;

  normal.xy += u_roughness * 1.5 * roughness;
  normal.xy += fiber;

  normalImage += u_roughness * .75 * roughness;
  normalImage += .2 * fiber;

  vec3 lightPos = vec3(1., 2., 1.);
  float res = dot(normalize(vec3(normal, 9.5 - 9. * pow(u_contrast, .1))), normalize(lightPos));

  vec3 fgColor = u_colorFront.rgb * u_colorFront.a;
  float fgOpacity = u_colorFront.a;
  vec3 bgColor = u_colorBack.rgb * u_colorBack.a;
  float bgOpacity = u_colorBack.a;

  imageUV += .02 * normalImage;
  float frame = getUvFrame(imageUV);
  vec4 image = texture(u_image, imageUV);
  image.rgb += .6 * pow(u_contrast, .4) * (res - .7);

  frame *= image.a;

  vec3 color = fgColor * res;
  float opacity = fgOpacity * res;

  color += bgColor * (1. - opacity);
  opacity += bgOpacity * (1. - opacity);
  opacity = mix(opacity, 1., frame);

  color -= .007 * drops;

  color.rgb = mix(color, image.rgb, frame);

  fragColor = vec4(color, opacity);
}
`,it=`#version 300 es
precision mediump float;

uniform vec2 u_resolution;
uniform float u_pixelRatio;
uniform float u_rotation;

uniform vec4 u_colorBack;
uniform vec4 u_colorShadow;
uniform vec4 u_colorHighlight;

uniform sampler2D u_image;
uniform float u_imageAspectRatio;

uniform float u_size;
uniform float u_shadows;
uniform float u_angle;
uniform float u_stretch;
uniform float u_shape;
uniform float u_distortion;
uniform float u_highlights;
uniform float u_distortionShape;
uniform float u_shift;
uniform float u_blur;
uniform float u_edges;
uniform float u_marginLeft;
uniform float u_marginRight;
uniform float u_marginTop;
uniform float u_marginBottom;
uniform float u_grainMixer;
uniform float u_grainOverlay;

in vec2 v_imageUV;

out vec4 fragColor;

${We}
${Ye}
${Ve}

float valueNoise(vec2 st) {
  vec2 i = floor(st);
  vec2 f = fract(st);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  float x1 = mix(a, b, u.x);
  float x2 = mix(c, d, u.x);
  return mix(x1, x2, u.y);
}

float getUvFrame(vec2 uv, float softness) {
  float aax = 2. * fwidth(uv.x);
  float aay = 2. * fwidth(uv.y);
  float left   = smoothstep(0., aax + softness, uv.x);
  float right  = 1. - smoothstep(1. - softness - aax, 1., uv.x);
  float bottom = smoothstep(0., aay + softness, uv.y);
  float top    = 1. - smoothstep(1. - softness - aay, 1., uv.y);
  return left * right * bottom * top;
}

const int MAX_RADIUS = 50;
vec4 samplePremultiplied(sampler2D tex, vec2 uv) {
  vec4 c = texture(tex, uv);
  c.rgb *= c.a;
  return c;
}
vec4 getBlur(sampler2D tex, vec2 uv, vec2 texelSize, vec2 dir, float sigma) {
  if (sigma <= .5) return texture(tex, uv);
  int radius = int(min(float(MAX_RADIUS), ceil(3.0 * sigma)));

  float twoSigma2 = 2.0 * sigma * sigma;
  float gaussianNorm = 1.0 / sqrt(TWO_PI * sigma * sigma);

  vec4 sum = samplePremultiplied(tex, uv) * gaussianNorm;
  float weightSum = gaussianNorm;

  for (int i = 1; i <= MAX_RADIUS; i++) {
    if (i > radius) break;

    float x = float(i);
    float w = exp(-(x * x) / twoSigma2) * gaussianNorm;

    vec2 offset = dir * texelSize * x;
    vec4 s1 = samplePremultiplied(tex, uv + offset);
    vec4 s2 = samplePremultiplied(tex, uv - offset);

    sum += (s1 + s2) * w;
    weightSum += 2.0 * w;
  }

  vec4 result = sum / weightSum;
  if (result.a > 0.) {
    result.rgb /= result.a;
  }

  return result;
}

vec2 rotateAspect(vec2 p, float a, float aspect) {
  p.x *= aspect;
  p = rotate(p, a);
  p.x /= aspect;
  return p;
}

float smoothFract(float x) {
  float f = fract(x);
  float w = fwidth(x);

  float edge = abs(f - 0.5) - 0.5;
  float band = smoothstep(-w, w, edge);

  return mix(f, 1.0 - f, band);
}

void main() {

  float patternRotation = -u_angle * PI / 180.;
  float patternSize = mix(200., 5., u_size);

  vec2 uv = v_imageUV;

  vec2 uvMask = gl_FragCoord.xy / u_resolution.xy;
  vec2 sw = vec2(.005);
  vec4 margins = vec4(u_marginLeft, u_marginTop, u_marginRight, u_marginBottom);
  float mask =
  smoothstep(margins[0], margins[0] + sw.x, uvMask.x + sw.x) *
  smoothstep(margins[2], margins[2] + sw.x, 1.0 - uvMask.x + sw.x) *
  smoothstep(margins[1], margins[1] + sw.y, uvMask.y + sw.y) *
  smoothstep(margins[3], margins[3] + sw.y, 1.0 - uvMask.y + sw.y);
  float maskOuter =
  smoothstep(margins[0] - sw.x, margins[0], uvMask.x + sw.x) *
  smoothstep(margins[2] - sw.x, margins[2], 1.0 - uvMask.x + sw.x) *
  smoothstep(margins[1] - sw.y, margins[1], uvMask.y + sw.y) *
  smoothstep(margins[3] - sw.y, margins[3], 1.0 - uvMask.y + sw.y);
  float maskStroke = maskOuter - mask;
  float maskInner =
  smoothstep(margins[0] - 2. * sw.x, margins[0], uvMask.x) *
  smoothstep(margins[2] - 2. * sw.x, margins[2], 1.0 - uvMask.x) *
  smoothstep(margins[1] - 2. * sw.y, margins[1], uvMask.y) *
  smoothstep(margins[3] - 2. * sw.y, margins[3], 1.0 - uvMask.y);
  float maskStrokeInner = maskInner - mask;

  uv -= .5;
  uv *= patternSize;
  uv = rotateAspect(uv, patternRotation, u_imageAspectRatio);

  float curve = 0.;
  float patternY = uv.y / u_imageAspectRatio;
  if (u_shape > 4.5) {
    // pattern
    curve = .5 + .5 * sin(.5 * PI * uv.x) * cos(.5 * PI * patternY);
  } else if (u_shape > 3.5) {
    // zigzag
    curve = 10. * abs(fract(.1 * patternY) - .5);
  } else if (u_shape > 2.5) {
    // wave
    curve = 4. * sin(.23 * patternY);
  } else if (u_shape > 1.5) {
    // lines irregular
    curve = .5 + .5 * sin(.5 * uv.x) * sin(1.7 * uv.x);
  } else {
    // lines
  }

  vec2 UvToFract = uv + curve;
  vec2 fractOrigUV = fract(uv);
  vec2 floorOrigUV = floor(uv);

  float x = smoothFract(UvToFract.x);
  float xNonSmooth = fract(UvToFract.x) + .0001;

  float highlightsWidth = 2. * max(.001, fwidth(UvToFract.x));
  highlightsWidth += 2. * maskStrokeInner;
  float highlights = smoothstep(0., highlightsWidth, xNonSmooth);
  highlights *= smoothstep(1., 1. - highlightsWidth, xNonSmooth);
  highlights = 1. - highlights;
  highlights *= u_highlights;
  highlights = clamp(highlights, 0., 1.);
  highlights *= mask;

  float shadows = pow(x, 1.3);
  float distortion = 0.;
  float fadeX = 1.;
  float frameFade = 0.;

  float aa = fwidth(xNonSmooth);
  aa = max(aa, fwidth(uv.x));
  aa = max(aa, fwidth(UvToFract.x));
  aa = max(aa, .0001);

  if (u_distortionShape == 1.) {
    distortion = -pow(1.5 * x, 3.);
    distortion += (.5 - u_shift);

    frameFade = pow(1.5 * x, 3.);
    aa = max(.2, aa);
    aa += mix(.2, 0., u_size);
    fadeX = smoothstep(0., aa, xNonSmooth) * smoothstep(1., 1. - aa, xNonSmooth);
    distortion = mix(.5, distortion, fadeX);
  } else if (u_distortionShape == 2.) {
    distortion = 2. * pow(x, 2.);
    distortion -= (.5 + u_shift);

    frameFade = pow(abs(x - .5), 4.);
    aa = max(.2, aa);
    aa += mix(.2, 0., u_size);
    fadeX = smoothstep(0., aa, xNonSmooth) * smoothstep(1., 1. - aa, xNonSmooth);
    distortion = mix(.5, distortion, fadeX);
    frameFade = mix(1., frameFade, .5 * fadeX);
  } else if (u_distortionShape == 3.) {
    distortion = pow(2. * (xNonSmooth - .5), 6.);
    distortion -= .25;
    distortion -= u_shift;

    frameFade = 1. - 2. * pow(abs(x - .4), 2.);
    aa = .15;
    aa += mix(.1, 0., u_size);
    fadeX = smoothstep(0., aa, xNonSmooth) * smoothstep(1., 1. - aa, xNonSmooth);
    frameFade = mix(1., frameFade, fadeX);

  } else if (u_distortionShape == 4.) {
    x = xNonSmooth;
    distortion = sin((x + .25) * TWO_PI);
    shadows = .5 + .5 * asin(distortion) / (.5 * PI);
    distortion *= .5;
    distortion -= u_shift;
    frameFade = .5 + .5 * sin(x * TWO_PI);
  } else if (u_distortionShape == 5.) {
    distortion -= pow(abs(x), .2) * x;
    distortion += .33;
    distortion -= 3. * u_shift;
    distortion *= .33;

    frameFade = .3 * (smoothstep(.0, 1., x));
    shadows = pow(x, 2.5);

    aa = max(.1, aa);
    aa += mix(.1, 0., u_size);
    fadeX = smoothstep(0., aa, xNonSmooth) * smoothstep(1., 1. - aa, xNonSmooth);
    distortion *= fadeX;
  }

  vec2 dudx = dFdx(v_imageUV);
  vec2 dudy = dFdy(v_imageUV);
  vec2 grainUV = v_imageUV - .5;
  grainUV *= (.8 / vec2(length(dudx), length(dudy)));
  grainUV += .5;
  float grain = valueNoise(grainUV);
  grain = smoothstep(.4, .7, grain);
  grain *= u_grainMixer;
  distortion = mix(distortion, 0., grain);

  shadows = min(shadows, 1.);
  shadows += maskStrokeInner;
  shadows *= mask;
  shadows = min(shadows, 1.);
  shadows *= pow(u_shadows, 2.);
  shadows = clamp(shadows, 0., 1.);

  distortion *= 3. * u_distortion;
  frameFade *= u_distortion;

  fractOrigUV.x += distortion;
  floorOrigUV = rotateAspect(floorOrigUV, -patternRotation, u_imageAspectRatio);
  fractOrigUV = rotateAspect(fractOrigUV, -patternRotation, u_imageAspectRatio);

  uv = (floorOrigUV + fractOrigUV) / patternSize;
  uv += pow(maskStroke, 4.);

  uv += vec2(.5);

  uv = mix(v_imageUV, uv, smoothstep(0., .7, mask));
  float blur = mix(0., 50., u_blur);
  blur = mix(0., blur, smoothstep(.5, 1., mask));

  float edgeDistortion = mix(.0, .04, u_edges);
  edgeDistortion += .06 * frameFade * u_edges;
  edgeDistortion *= mask;
  float frame = getUvFrame(uv, edgeDistortion);

  float stretch = 1. - smoothstep(0., .5, xNonSmooth) * smoothstep(1., 1. - .5, xNonSmooth);
  stretch = pow(stretch, 2.);
  stretch *= mask;
  stretch *= getUvFrame(uv, .1 + .05 * mask * frameFade);
  uv.y = mix(uv.y, .5, u_stretch * stretch);

  vec4 image = getBlur(u_image, uv, 1. / u_resolution / u_pixelRatio, vec2(0., 1.), blur);
  image.rgb *= image.a;
  vec4 backColor = u_colorBack;
  backColor.rgb *= backColor.a;
  vec4 highlightColor = u_colorHighlight;
  highlightColor.rgb *= highlightColor.a;
  vec4 shadowColor = u_colorShadow;

  vec3 color = highlightColor.rgb * highlights;
  float opacity = highlightColor.a * highlights;

  shadows = mix(shadows * shadowColor.a, 0., highlights);
  color = mix(color, shadowColor.rgb * shadowColor.a, .5 * shadows);
  color += .5 * pow(shadows, .5) * shadowColor.rgb;
  opacity += shadows;
  color = clamp(color, vec3(0.), vec3(1.));
  opacity = clamp(opacity, 0., 1.);

  color += image.rgb * (1. - opacity) * frame;
  opacity += image.a * (1. - opacity) * frame;

  color += backColor.rgb * (1. - opacity);
  opacity += backColor.a * (1. - opacity);

  float grainOverlay = valueNoise(rotate(grainUV, 1.) + vec2(3.));
  grainOverlay = mix(grainOverlay, valueNoise(rotate(grainUV, 2.) + vec2(-1.)), .5);
  grainOverlay = pow(grainOverlay, 1.3);

  float grainOverlayV = grainOverlay * 2. - 1.;
  vec3 grainOverlayColor = vec3(step(0., grainOverlayV));
  float grainOverlayStrength = u_grainOverlay * abs(grainOverlayV);
  grainOverlayStrength = pow(grainOverlayStrength, .8);
  grainOverlayStrength *= mask;
  color = mix(color, grainOverlayColor, .35 * grainOverlayStrength);

  opacity += .5 * grainOverlayStrength;
  opacity = clamp(opacity, 0., 1.);

  fragColor = vec4(color, opacity);
}
`,at={lines:1,linesIrregular:2,wave:3,zigzag:4,pattern:5},ot={prism:1,lens:2,contour:3,cascade:4,flat:5},st=`#version 300 es
precision mediump float;

uniform vec2 u_resolution;
uniform float u_pixelRatio;
uniform float u_originX;
uniform float u_originY;
uniform float u_worldWidth;
uniform float u_worldHeight;
uniform float u_fit;

uniform float u_scale;
uniform float u_rotation;
uniform float u_offsetX;
uniform float u_offsetY;

uniform vec4 u_colorFront;
uniform vec4 u_colorBack;
uniform vec4 u_colorHighlight;

uniform sampler2D u_image;
uniform float u_imageAspectRatio;

uniform float u_type;
uniform float u_pxSize;
uniform bool u_originalColors;
uniform bool u_inverted;
uniform float u_colorSteps;

out vec4 fragColor;


${Ve}
${We}

float getUvFrame(vec2 uv, vec2 pad) {
  float aa = 0.0001;

  float left   = smoothstep(-pad.x, -pad.x + aa, uv.x);
  float right  = smoothstep(1.0 + pad.x, 1.0 + pad.x - aa, uv.x);
  float bottom = smoothstep(-pad.y, -pad.y + aa, uv.y);
  float top    = smoothstep(1.0 + pad.y, 1.0 + pad.y - aa, uv.y);

  return left * right * bottom * top;
}

vec2 getImageUV(vec2 uv) {
  vec2 boxOrigin = vec2(.5 - u_originX, u_originY - .5);
  float r = u_rotation * PI / 180.;
  mat2 graphicRotation = mat2(cos(r), sin(r), -sin(r), cos(r));
  vec2 graphicOffset = vec2(-u_offsetX, u_offsetY);

  vec2 imageBoxSize;
  if (u_fit == 1.) { // contain
    imageBoxSize.x = min(u_resolution.x / u_imageAspectRatio, u_resolution.y) * u_imageAspectRatio;
  } else if (u_fit == 2.) { // cover
    imageBoxSize.x = max(u_resolution.x / u_imageAspectRatio, u_resolution.y) * u_imageAspectRatio;
  } else {
    imageBoxSize.x = min(10.0, 10.0 / u_imageAspectRatio * u_imageAspectRatio);
  }
  imageBoxSize.y = imageBoxSize.x / u_imageAspectRatio;
  vec2 imageBoxScale = u_resolution.xy / imageBoxSize;

  vec2 imageUV = uv;
  imageUV *= imageBoxScale;
  imageUV += boxOrigin * (imageBoxScale - 1.);
  imageUV += graphicOffset;
  imageUV /= u_scale;
  imageUV.x *= u_imageAspectRatio;
  imageUV = graphicRotation * imageUV;
  imageUV.x /= u_imageAspectRatio;

  imageUV += .5;
  imageUV.y = 1. - imageUV.y;

  return imageUV;
}

const int bayer2x2[4] = int[4](0, 2, 3, 1);
const int bayer4x4[16] = int[16](
0, 8, 2, 10,
12, 4, 14, 6,
3, 11, 1, 9,
15, 7, 13, 5
);

const int bayer8x8[64] = int[64](
0, 32, 8, 40, 2, 34, 10, 42,
48, 16, 56, 24, 50, 18, 58, 26,
12, 44, 4, 36, 14, 46, 6, 38,
60, 28, 52, 20, 62, 30, 54, 22,
3, 35, 11, 43, 1, 33, 9, 41,
51, 19, 59, 27, 49, 17, 57, 25,
15, 47, 7, 39, 13, 45, 5, 37,
63, 31, 55, 23, 61, 29, 53, 21
);

float getBayerValue(vec2 uv, int size) {
  ivec2 pos = ivec2(fract(uv / float(size)) * float(size));
  int index = pos.y * size + pos.x;

  if (size == 2) {
    return float(bayer2x2[index]) / 4.0;
  } else if (size == 4) {
    return float(bayer4x4[index]) / 16.0;
  } else if (size == 8) {
    return float(bayer8x8[index]) / 64.0;
  }
  return 0.0;
}


void main() {

  float pxSize = u_pxSize * u_pixelRatio;
  vec2 pxSizeUV = gl_FragCoord.xy - .5 * u_resolution;
  pxSizeUV /= pxSize;
  vec2 canvasPixelizedUV = (floor(pxSizeUV) + .5) * pxSize;
  vec2 normalizedUV = canvasPixelizedUV / u_resolution;

  vec2 imageUV = getImageUV(normalizedUV);
  vec2 ditheringNoiseUV = canvasPixelizedUV;
  vec4 image = texture(u_image, imageUV);
  float frame = getUvFrame(imageUV, pxSize / u_resolution);

  int type = int(floor(u_type));
  float dithering = 0.0;

  float lum = dot(vec3(.2126, .7152, .0722), image.rgb);
  lum = u_inverted ? (1. - lum) : lum;

  switch (type) {
    case 1: {
      dithering = step(hash21(ditheringNoiseUV), lum);
    } break;
    case 2:
    dithering = getBayerValue(pxSizeUV, 2);
    break;
    case 3:
    dithering = getBayerValue(pxSizeUV, 4);
    break;
    default :
    dithering = getBayerValue(pxSizeUV, 8);
    break;
  }

  float colorSteps = max(floor(u_colorSteps), 1.);
  vec3 color = vec3(0.0);
  float opacity = 1.;

  dithering -= .5;
  float brightness = clamp(lum + dithering / colorSteps, 0.0, 1.0);
  brightness = mix(0.0, brightness, frame);
  brightness = mix(0.0, brightness, image.a);
  float quantLum = floor(brightness * colorSteps + 0.5) / colorSteps;
  quantLum = mix(0.0, quantLum, frame);

  if (u_originalColors == true) {
    vec3 normColor = image.rgb / max(lum, 0.001);
    color = normColor * quantLum;

    float quantAlpha = floor(image.a * colorSteps + 0.5) / colorSteps;
    opacity = mix(quantLum, 1., quantAlpha);
  } else {
    vec3 fgColor = u_colorFront.rgb * u_colorFront.a;
    float fgOpacity = u_colorFront.a;
    vec3 bgColor = u_colorBack.rgb * u_colorBack.a;
    float bgOpacity = u_colorBack.a;
    vec3 hlColor = u_colorHighlight.rgb * u_colorHighlight.a;
    float hlOpacity = u_colorHighlight.a;

    fgColor = mix(fgColor, hlColor, step(1.02 - .02 * u_colorSteps, brightness));
    fgOpacity = mix(fgOpacity, hlOpacity, step(1.02 - .02 * u_colorSteps, brightness));

    color = fgColor * quantLum;
    opacity = fgOpacity * quantLum;
    color += bgColor * (1.0 - opacity);
    opacity += bgOpacity * (1.0 - opacity);
  }

  fragColor = vec4(color, opacity);
}
`,ct=`#version 300 es
precision mediump float;

uniform sampler2D u_image;
uniform float u_imageAspectRatio;
uniform float u_spread;
uniform float u_bias;
uniform float u_angle;
uniform float u_perspective;
uniform float u_count;
uniform float u_dispersion;
uniform float u_dispersionShift;
uniform float u_dispersionColor;
uniform float u_focusCenter;
uniform float u_focusEdges;
uniform float u_swirl;
uniform float u_noise;
uniform float u_noiseFrequency;
uniform float u_noiseOffset;
uniform float u_lensBulge;
uniform float u_lensCircle;
uniform float u_grainMixer;
uniform float u_grainOverlay;
uniform float u_imageX;
uniform float u_imageY;

in vec2 v_imageUV;

out vec4 fragColor;

${We}
${Ve}
${Ye}

float valueNoise(vec2 st) {
  vec2 i = floor(st);
  vec2 f = fract(st);
  float a = hash21(i);
  float b = hash21(i + vec2(1., 0.));
  float c = hash21(i + vec2(0., 1.));
  float d = hash21(i + vec2(1., 1.));
  vec2 u = f * f * (3. - 2. * f);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float getUvFrame(vec2 uv) {
  vec2 invAA = 1. / clamp(fwidth(uv), 1e-5, .02);
  vec2 lo = clamp(uv * invAA + .5, 0., 1.);
  vec2 hi = clamp((1. - uv) * invAA + .5, 0., 1.);
  return lo.x * hi.x * lo.y * hi.y;
}

vec4 sampleOverWhite(vec2 uv) {
  vec4 img = texture(u_image, uv);
  float cover = img.a * getUvFrame(uv);
  vec3 colorOverWhite = mix(vec3(1.), img.rgb, cover);
  return vec4(colorOverWhite, cover);
}

vec3 hueColor(float hue) {
  vec3 rgb = clamp(abs(mod(hue * 6. + vec3(0., 4., 2.), 6.) - 3.) - 1., 0., 1.);
  rgb = rgb * rgb * (3. - 2. * rgb);
  return rgb;
}
                                            
float boxInradius() {
  return .5 * min(u_imageAspectRatio, 1.);
}

float boxOutradius() {
  return .5 * length(vec2(u_imageAspectRatio, 1.));
}

float spreadReach() {
  return .7 * pow(u_spread, 1.3 + 2.7 * u_spread);
}

float innerCircleMask(float radius, float inradius) {
  return 1. - smoothstep(.5 * inradius, 1.1 * inradius, radius);
}

float dispersionCurve(float t, float biasPow) {
  float mirroredT = u_bias < 0. ? 1. - t : t;
  float curved = pow(mirroredT, biasPow);
  return u_bias < 0. ? 1. - curved : curved;
}

vec2 getSpread(vec2 fromCenter, float radius, vec2 warpedUV, float edgeAA, float inradius, float outradius, float reach, out float outStrength) {
  float angleRad = radians(u_angle);
  vec2 uniformDir = vec2(cos(angleRad), sin(angleRad));

  float invInradius = 1. / inradius;
  vec2 radialDir = fromCenter * invInradius;
  float maxLen = (outradius + reach) * invInradius;
  float radialLen = radius * invInradius;
  if (radialLen > maxLen) radialDir *= maxLen / radialLen;
  vec2 spreadDir = mix(uniformDir, radialDir, u_perspective);

  float bandProximity = smoothstep(inradius * .8, inradius, radius);
  float lensCircleMaxing = bandProximity * u_lensCircle * u_lensCircle * u_lensCircle;
  spreadDir = mix(spreadDir, radialDir, lensCircleMaxing);

  vec2 warpedAbs = abs(warpedUV - .5);
  float inner = mix(1., smoothstep(0., mix(inradius, outradius, u_focusCenter), radius), u_focusCenter);
  float boxDist = max(warpedAbs.x, warpedAbs.y) * 2.;
  float outer = mix(1., 1. - min(boxDist, 1.), u_focusEdges);
  float strength = inner * outer;

  strength *= mix(1., mix(.15, .03, max(-u_lensBulge, 0.)), lensCircleMaxing);

  vec2 outside = max(warpedAbs - .5, 0.);
  float margin = max(reach * length(spreadDir) * (1. - u_lensCircle), edgeAA);
  strength *= 1. - smoothstep(0., margin, length(outside));

  outStrength = strength;
  vec2 axis = spreadDir * (reach * strength);

  if (u_noise > 0.) {
    float turn = (valueNoise(fromCenter * u_noiseFrequency * 18. + u_noiseOffset * 30.) - .5) * 2. * u_noise;
    float cs = cos(turn), sn = sin(turn);
    axis = mat2(cs, -sn, sn, cs) * axis;
  }

  axis.x /= u_imageAspectRatio;
  return axis;
}

vec2 lensWarp(vec2 fromCenter, float radius, float inradius, out float bulgeFade) {
  bulgeFade = 1.;
  if (u_lensBulge == 0. && u_lensCircle <= 0.) return fromCenter;
  if (radius < 1e-5) return fromCenter;
  
  float r = radius;

  if (u_lensBulge != 0.) {
    float rn = radius / inradius;
    float bulge = abs(u_lensBulge) * (u_lensBulge > 0. ? 1.4 : 1.2);
    if (u_lensBulge > 0.) bulgeFade = 1. - smoothstep(1.45, 1.53, rn * bulge);
    float map = u_lensBulge > 0.
      ? tan(min(rn * bulge, 1.53)) / tan(bulge)
      : atan(rn * tan(bulge)) / bulge;
    float bulgeScale = map / rn;
    fromCenter *= bulgeScale;
    r *= bulgeScale;
  }

  if (u_lensCircle > 0.) {
    vec2 dir = fromCenter / max(r, 1e-5);
    vec2 halfBox = vec2(u_imageAspectRatio, 1.) * .5;
    float rBox = min(halfBox.x / max(abs(dir.x), 1e-4), halfBox.y / max(abs(dir.y), 1e-4));
    float band = inradius * mix(.03, .2, .5 * (u_lensBulge + 1.));
    float innerEdge = inradius - band;
    float over = smoothstep(0., 1., (r - innerEdge) / band);
    float g = r + (rBox - inradius) * pow(over, 14.);
    fromCenter = dir * mix(r, g, u_lensCircle);
  }

  return fromCenter;
}

void main() {
  vec2 uv = v_imageUV;

  float invAspect = 1. / u_imageAspectRatio;
  float inradius = boxInradius();
  float outradius = boxOutradius();
  float reach = spreadReach();

  vec2 fromCenter = uv - .5;
  fromCenter.x *= u_imageAspectRatio;
  float radius = length(fromCenter);

  float bulgeFade;
  vec2 warpedFromCenter = lensWarp(fromCenter, radius, inradius, bulgeFade);
  vec2 baseUV = vec2(warpedFromCenter.x * invAspect, warpedFromCenter.y) + .5;

  vec2 baseDerivative = fwidth(baseUV);
  float edgeAA = clamp(2. * max(baseDerivative.x, baseDerivative.y), .001, .02);

  float spreadStrength;
  vec2 spreadAxis = getSpread(fromCenter, radius, baseUV, edgeAA, inradius, outradius, reach, spreadStrength);

  vec2 grainUV = vec2(0.);
  if (u_grainMixer > 0. || u_grainOverlay > 0.) {
    vec2 dudx = dFdx(v_imageUV);
    vec2 dudy = dFdy(v_imageUV);
    grainUV = (v_imageUV - .5) * (.8 / vec2(length(dudx), length(dudy))) + .5;
  }

  if (u_grainMixer > 0.) {
    float grainSeed = valueNoise(grainUV);
    vec2 jit = fract(grainSeed * vec2(157.31, 113.57)) * 2. - 1.;
    spreadAxis += jit * .3 * u_grainMixer * length(spreadAxis);
  }

  float count = floor(u_count);
  int countInteger = int(count);

  float invCount = 1. / count;
  float invSpan = 1. / max(count - 1., 1.);
  float hueBase = u_dispersionColor + .5;
  float biasPower = 1. + 2. * abs(u_bias);
  vec2 tapBias = .5 - vec2(u_imageX, u_imageY);

  float centerAmount = clamp(1. - u_dispersionShift, 0., 1.);
  float edgesAmount = clamp(1. + u_dispersionShift, 0., 1.);
  float dispersion = u_dispersion * mix(edgesAmount, centerAmount, innerCircleMask(radius, inradius));
  float dispersionPower = pow(dispersion, .8);

  float warpedRadius = length(warpedFromCenter);
  float swirlAngle = u_swirl * .4 * PI * spreadStrength * u_spread * min(1., inradius / max(warpedRadius, 1e-4));

  vec3 colorSum = vec3(0.);
  vec3 weightSum = vec3(0.);
  float coverSum = 0.;

  for (int i = 0; i < ${{maxSamples:50}.maxSamples}; i++) {
    if (i >= countInteger) break;

    float layer = float(i);
    float hue = hueBase + layer * invCount;

    float spread = layer * invSpan;
    if (u_bias != 0.) spread = dispersionCurve(spread, biasPower);

    // mix(axis, -axis, spread) is axis scaled by the signed position along the fan
    float fanPos = 1. - 2. * spread;
    vec2 tapUV = baseUV + spreadAxis * fanPos - .5;

    if (u_swirl != 0.) {
      tapUV.x *= u_imageAspectRatio;
      tapUV = rotate(tapUV, swirlAngle * fanPos);
      tapUV.x *= invAspect;
    }

    vec4 tap = sampleOverWhite(tapUV + tapBias);
    vec3 weight = 1. - dispersionPower * hueColor(hue);

    colorSum += tap.rgb * weight;
    weightSum += weight;
    coverSum += tap.a;
  }

  vec3 color = colorSum / max(weightSum, 1e-4);
  float coverAvg = coverSum * invCount;

  float ground = min(color.r, min(color.g, color.b));
  float alpha = max(coverAvg, 1. - ground);
  vec3 premult = max(color - (1. - alpha), 0.);
  fragColor = vec4(premult, alpha) * bulgeFade;

  if (u_grainOverlay > 0.) {
    float grain = valueNoise(rotate(grainUV, 1.) + vec2(3.));
    grain = mix(grain, valueNoise(rotate(grainUV, 2.) + vec2(-1.)), .5);
    grain = pow(grain, 1.3);
    float grainV = grain * 2. - 1.;
    float grainStrength = pow(u_grainOverlay * abs(grainV), .8) * fragColor.a;
    fragColor.rgb = mix(fragColor.rgb, vec3(step(0., grainV)) * fragColor.a, .35 * grainStrength);
  }
}
`,lt=`#version 300 es
precision mediump float;

uniform float u_rotation;

uniform float u_time;

uniform vec4 u_colorFront;
uniform vec4 u_colorBack;
uniform float u_radius;
uniform float u_contrast;

uniform sampler2D u_image;
uniform float u_imageAspectRatio;

uniform float u_size;
uniform float u_grainMixer;
uniform float u_grainOverlay;
uniform float u_grainSize;
uniform float u_grid;
uniform bool u_originalColors;
uniform bool u_inverted;
uniform float u_type;

in vec2 v_imageUV;

out vec4 fragColor;

${We}
${Ye}
${Ve}

float valueNoise(vec2 st) {
  vec2 i = floor(st);
  vec2 f = fract(st);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  float x1 = mix(a, b, u.x);
  float x2 = mix(c, d, u.x);
  return mix(x1, x2, u.y);
}

float lst(float edge0, float edge1, float x) {
  return clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
}

float sst(float edge0, float edge1, float x) {
  return smoothstep(edge0, edge1, x);
}

float getCircle(vec2 uv, float r, float baseR) {
  r = mix(.25 * baseR, 0., r);
  float d = length(uv - .5);
  float aa = fwidth(d);
  return 1. - smoothstep(r - aa, r + aa, d);
}

float getCell(vec2 uv) {
  float insideX = step(0.0, uv.x) * (1.0 - step(1.0, uv.x));
  float insideY = step(0.0, uv.y) * (1.0 - step(1.0, uv.y));
  return insideX * insideY;
}

float getCircleWithHole(vec2 uv, float r, float baseR) {
  float cell = getCell(uv);

  r = mix(.75 * baseR, 0., r);
  float rMod = mod(r, .5);

  float d = length(uv - .5);
  float aa = fwidth(d);
  float circle = 1. - smoothstep(rMod - aa, rMod + aa, d);
  if (r < .5) {
    return circle;
  } else {
    return cell - circle;
  }
}

float getGooeyBall(vec2 uv, float r, float baseR) {
  float d = length(uv - .5);
  float sizeRadius = .3;
  if (u_grid == 1.) {
    sizeRadius = .42;
  }
  sizeRadius = mix(sizeRadius * baseR, 0., r);
  d = 1. - sst(0., sizeRadius, d);

  d = pow(d, 2. + baseR);
  return d;
}

float getSoftBall(vec2 uv, float r, float baseR) {
  float d = length(uv - .5);
  float sizeRadius = clamp(baseR, 0., 1.);
  sizeRadius = mix(.5 * sizeRadius, 0., r);
  d = 1. - lst(0., sizeRadius, d);
  float powRadius = 1. - lst(0., 2., baseR);
  d = pow(d, 4. + 3. * powRadius);
  return d;
}

float getUvFrame(vec2 uv, vec2 pad) {
  float aa = 0.0001;

  float left   = smoothstep(-pad.x, -pad.x + aa, uv.x);
  float right  = smoothstep(1.0 + pad.x, 1.0 + pad.x - aa, uv.x);
  float bottom = smoothstep(-pad.y, -pad.y + aa, uv.y);
  float top    = smoothstep(1.0 + pad.y, 1.0 + pad.y - aa, uv.y);

  return left * right * bottom * top;
}

float sigmoid(float x, float k) {
  return 1.0 / (1.0 + exp(-k * (x - 0.5)));
}

float getLumAtPx(vec2 uv, float contrast) {
  vec4 tex = texture(u_image, uv);
  vec3 color = vec3(
  sigmoid(tex.r, contrast),
  sigmoid(tex.g, contrast),
  sigmoid(tex.b, contrast)
  );
  float lum = dot(vec3(0.2126, 0.7152, 0.0722), color);
  lum = mix(1., lum, tex.a);
  lum = u_inverted ? (1. - lum) : lum;
  return lum;
}

float getLumBall(vec2 p, vec2 pad, vec2 inCellOffset, float contrast, float baseR, float stepSize, out vec4 ballColor) {
  p += inCellOffset;
  vec2 uv_i = floor(p);
  vec2 uv_f = fract(p);
  vec2 samplingUV = (uv_i + .5 - inCellOffset) * pad + vec2(.5);
  float outOfFrame = getUvFrame(samplingUV, pad * stepSize);

  float lum = getLumAtPx(samplingUV, contrast);
  ballColor = texture(u_image, samplingUV);
  ballColor.rgb *= ballColor.a;
  ballColor *= outOfFrame;

  float ball = 0.;
  if (u_type == 0.) {
    // classic
    ball = getCircle(uv_f, lum, baseR);
  } else if (u_type == 1.) {
    // gooey
    ball = getGooeyBall(uv_f, lum, baseR);
  } else if (u_type == 2.) {
    // holes
    ball = getCircleWithHole(uv_f, lum, baseR);
  } else if (u_type == 3.) {
    // soft
    ball = getSoftBall(uv_f, lum, baseR);
  }

  return ball * outOfFrame;
}


void main() {

  float stepMultiplier = 1.;
  if (u_type == 0.) {
    // classic
    stepMultiplier = 2.;
  } else if (u_type == 1. || u_type == 3.) {
    // gooey & soft
    stepMultiplier = 6.;
  }

  float cellsPerSide = mix(300., 7., pow(u_size, .7));
  cellsPerSide /= stepMultiplier;
  float cellSizeY = 1. / cellsPerSide;
  vec2 pad = cellSizeY * vec2(1. / u_imageAspectRatio, 1.);
  if (u_type == 1. && u_grid == 1.) {
    // gooey diagonal grid works differently
    pad *= .7;
  }

  vec2 uv = v_imageUV;
  uv -= vec2(.5);
  uv /= pad;

  float contrast = mix(0., 15., pow(u_contrast, 1.5));
  float baseRadius = u_radius;
  if (u_originalColors == true) {
    contrast = mix(.1, 4., pow(u_contrast, 2.));
    baseRadius = 2. * pow(.5 * u_radius, .3);
  }

  float totalShape = 0.;
  vec3 totalColor = vec3(0.);
  float totalOpacity = 0.;

  vec4 ballColor;
  float shape;
  float stepSize = 1. / stepMultiplier;
  for (float x = -0.5; x < 0.5; x += stepSize) {
    for (float y = -0.5; y < 0.5; y += stepSize) {
      vec2 offset = vec2(x, y);

      if (u_grid == 1.) {
        float rowIndex = floor((y + .5) / stepSize);
        float colIndex = floor((x + .5) / stepSize);
        if (stepSize == 1.) {
          rowIndex = floor(uv.y + y + 1.);
          if (u_type == 1.) {
            colIndex = floor(uv.x + x + 1.);
          }
        }
        if (u_type == 1.) {
          if (mod(rowIndex + colIndex, 2.) == 1.) {
            continue;
          }
        } else {
          if (mod(rowIndex, 2.) == 1.) {
            offset.x += .5 * stepSize;
          }
        }
      }

      shape = getLumBall(uv, pad, offset, contrast, baseRadius, stepSize, ballColor);
      totalColor   += ballColor.rgb * shape;
      totalShape   += shape;
      totalOpacity += shape;
    }
  }

  const float eps = 1e-4;

  totalColor /= max(totalShape, eps);
  totalOpacity /= max(totalShape, eps);

  float finalShape = 0.;
  if (u_type == 0.) {
    finalShape = min(1., totalShape);
  } else if (u_type == 1.) {
    float aa = fwidth(totalShape);
    float th = .5;
    finalShape = smoothstep(th - aa, th + aa, totalShape);
  } else if (u_type == 2.) {
    finalShape = min(1., totalShape);
  } else if (u_type == 3.) {
    finalShape = totalShape;
  }

  vec2 grainSize = mix(2000., 200., u_grainSize) * vec2(1., 1. / u_imageAspectRatio);
  vec2 grainUV = v_imageUV - .5;
  grainUV *= grainSize;
  grainUV += .5;
  float grain = valueNoise(grainUV);
  grain = smoothstep(.55, .7 + .2 * u_grainMixer, grain);
  grain *= u_grainMixer;
  finalShape = mix(finalShape, 0., grain);

  vec3 color = vec3(0.);
  float opacity = 0.;

  if (u_originalColors == true) {
    color = totalColor * finalShape;
    opacity = totalOpacity * finalShape;

    vec3 bgColor = u_colorBack.rgb * u_colorBack.a;
    color = color + bgColor * (1. - opacity);
    opacity = opacity + u_colorBack.a * (1. - opacity);
  } else {
    vec3 fgColor = u_colorFront.rgb * u_colorFront.a;
    float fgOpacity = u_colorFront.a;
    vec3 bgColor = u_colorBack.rgb * u_colorBack.a;
    float bgOpacity = u_colorBack.a;

    color = fgColor * finalShape;
    opacity = fgOpacity * finalShape;
    color += bgColor * (1. - opacity);
    opacity += bgOpacity * (1. - opacity);
  }

  float grainOverlay = valueNoise(rotate(grainUV, 1.) + vec2(3.));
  grainOverlay = mix(grainOverlay, valueNoise(rotate(grainUV, 2.) + vec2(-1.)), .5);
  grainOverlay = pow(grainOverlay, 1.3);

  float grainOverlayV = grainOverlay * 2. - 1.;
  vec3 grainOverlayColor = vec3(step(0., grainOverlayV));
  float grainOverlayStrength = u_grainOverlay * abs(grainOverlayV);
  grainOverlayStrength = pow(grainOverlayStrength, .8);
  color = mix(color, grainOverlayColor, .5 * grainOverlayStrength);

  opacity += .5 * grainOverlayStrength;
  opacity = clamp(opacity, 0., 1.);

  fragColor = vec4(color, opacity);
}
`,ut={classic:0,gooey:1,holes:2,soft:3},dt={square:0,hex:1};function ft(e,t){if(Object.keys(e).length!==Object.keys(t).length)return!1;for(let n in e){if(n===`colors`){let n=Array.isArray(e.colors),r=Array.isArray(t.colors);if(!n||!r){if(Object.is(e.colors,t.colors)===!1)return!1;continue}if(e.colors?.length!==t.colors?.length||!e.colors?.every((e,n)=>e===t.colors?.[n]))return!1;continue}if(Object.is(e[n],t[n])===!1)return!1}return!0}var V={name:`Default`,params:{...L,speed:1,frame:0,colors:[`#e0eaff`,`#241d9a`,`#f75092`,`#9f50d3`],distortion:.8,swirl:.1,grainMixer:0,grainOverlay:0}};({...L}),{...L},{...L};var pt=(0,z.memo)(function({speed:e=V.params.speed,frame:t=V.params.frame,colors:n=V.params.colors,distortion:r=V.params.distortion,swirl:i=V.params.swirl,grainMixer:a=V.params.grainMixer,grainOverlay:o=V.params.grainOverlay,fit:s=V.params.fit,rotation:c=V.params.rotation,scale:l=V.params.scale,originX:u=V.params.originX,originY:d=V.params.originY,offsetX:f=V.params.offsetX,offsetY:p=V.params.offsetY,worldWidth:m=V.params.worldWidth,worldHeight:h=V.params.worldHeight,...g}){let _={u_colors:n.map(R),u_colorsCount:n.length,u_distortion:r,u_swirl:i,u_grainMixer:a,u_grainOverlay:o,u_fit:He[s],u_rotation:c,u_scale:l,u_offsetX:f,u_offsetY:p,u_originX:u,u_originY:d,u_worldWidth:m,u_worldHeight:h};return(0,B.jsx)(Ue,{...g,speed:e,frame:t,fragmentShader:$e,uniforms:_})},ft),H={name:`Default`,params:{...Be,speed:1,frame:0,scale:.6,colorBack:`#000000`,colorFront:`#00b2ff`,shape:`sphere`,type:`4x4`,size:2}};({...Be}),{...Be},{...L},{...L},{...L};var mt=(0,z.memo)(function({speed:e=H.params.speed,frame:t=H.params.frame,colorBack:n=H.params.colorBack,colorFront:r=H.params.colorFront,shape:i=H.params.shape,type:a=H.params.type,pxSize:o,size:s=o===void 0?H.params.size:o,fit:c=H.params.fit,scale:l=H.params.scale,rotation:u=H.params.rotation,originX:d=H.params.originX,originY:f=H.params.originY,offsetX:p=H.params.offsetX,offsetY:m=H.params.offsetY,worldWidth:h=H.params.worldWidth,worldHeight:g=H.params.worldHeight,..._}){let v={u_colorBack:R(n),u_colorFront:R(r),u_shape:tt[i],u_type:nt[a],u_pxSize:s,u_fit:He[c],u_scale:l,u_rotation:u,u_offsetX:p,u_offsetY:m,u_originX:d,u_originY:f,u_worldWidth:h,u_worldHeight:g};return(0,B.jsx)(Ue,{..._,speed:e,frame:t,fragmentShader:et,uniforms:v})}),U={name:`Default`,params:{...L,fit:`cover`,scale:.6,speed:0,frame:0,colorFront:`#9fadbc`,colorBack:`#ffffff`,contrast:.3,roughness:.4,fiber:.3,fiberSize:.2,crumples:.3,crumpleSize:.35,folds:.65,foldCount:5,fade:0,drops:.2,seed:5.8}};({...L}),{...L},{...L};var ht=(0,z.memo)(function({speed:e=U.params.speed,frame:t=U.params.frame,colorFront:n=U.params.colorFront,colorBack:r=U.params.colorBack,image:i=``,contrast:a=U.params.contrast,roughness:o=U.params.roughness,fiber:s=U.params.fiber,crumples:c=U.params.crumples,folds:l=U.params.folds,drops:u=U.params.drops,seed:d=U.params.seed,fiberScale:f,fiberSize:p=f===void 0?U.params.fiberSize:.2/f,crumplesScale:m,crumpleSize:h=m===void 0?U.params.crumpleSize:.2/m,blur:g,fade:_=g===void 0?U.params.fade:g,foldsNumber:v,foldCount:y=v===void 0?U.params.foldCount:v,fit:b=U.params.fit,scale:x=U.params.scale,rotation:S=U.params.rotation,originX:C=U.params.originX,originY:w=U.params.originY,offsetX:T=U.params.offsetX,offsetY:E=U.params.offsetY,worldWidth:ee=U.params.worldWidth,worldHeight:D=U.params.worldHeight,...O}){let k=typeof window<`u`&&{u_noiseTexture:Ke()},te={u_image:i,u_colorFront:R(n),u_colorBack:R(r),u_contrast:a,u_roughness:o,u_fiber:s,u_fiberSize:p,u_crumples:c,u_crumpleSize:h,u_foldCount:y,u_folds:l,u_fade:_,u_drops:u,u_seed:d,...k,u_fit:He[b],u_scale:x,u_rotation:S,u_offsetX:T,u_offsetY:E,u_originX:C,u_originY:w,u_worldWidth:ee,u_worldHeight:D};return(0,B.jsx)(Ue,{...O,speed:e,frame:t,fragmentShader:rt,mipmaps:[`u_image`],uniforms:te})},ft),W={name:`Default`,params:{...L,fit:`cover`,speed:0,frame:0,colorBack:`#00000000`,colorShadow:`#000000`,colorHighlight:`#ffffff`,shadows:.25,size:.5,angle:0,distortionShape:`prism`,highlights:.1,shape:`lines`,distortion:.5,shift:0,blur:0,edges:.25,stretch:0,margin:0,marginLeft:0,marginRight:0,marginTop:0,marginBottom:0,grainMixer:0,grainOverlay:0}};({...L}),{...L},{...L};var gt=(0,z.memo)(function({speed:e=W.params.speed,frame:t=W.params.frame,colorBack:n=W.params.colorBack,colorShadow:r=W.params.colorShadow,colorHighlight:i=W.params.colorHighlight,image:a=``,shadows:o=W.params.shadows,angle:s=W.params.angle,distortion:c=W.params.distortion,distortionShape:l=W.params.distortionShape,highlights:u=W.params.highlights,shape:d=W.params.shape,shift:f=W.params.shift,blur:p=W.params.blur,edges:m=W.params.edges,margin:h,marginLeft:g=h??W.params.marginLeft,marginRight:_=h??W.params.marginRight,marginTop:v=h??W.params.marginTop,marginBottom:y=h??W.params.marginBottom,grainMixer:b=W.params.grainMixer,grainOverlay:x=W.params.grainOverlay,stretch:S=W.params.stretch,count:C,size:w=C===void 0?W.params.size:(1/(C*1.6))**(1/6)/.7-.5,fit:T=W.params.fit,scale:E=W.params.scale,rotation:ee=W.params.rotation,originX:D=W.params.originX,originY:O=W.params.originY,offsetX:k=W.params.offsetX,offsetY:te=W.params.offsetY,worldWidth:A=W.params.worldWidth,worldHeight:ne=W.params.worldHeight,...re}){let ie={u_image:a,u_colorBack:R(n),u_colorShadow:R(r),u_colorHighlight:R(i),u_shadows:o,u_size:w,u_angle:s,u_distortion:c,u_shift:f,u_blur:p,u_edges:m,u_stretch:S,u_distortionShape:ot[l],u_highlights:u,u_shape:at[d],u_marginLeft:g,u_marginRight:_,u_marginTop:v,u_marginBottom:y,u_grainMixer:b,u_grainOverlay:x,u_fit:He[T],u_scale:E,u_rotation:ee,u_offsetX:k,u_offsetY:te,u_originX:D,u_originY:O,u_worldWidth:A,u_worldHeight:ne};return(0,B.jsx)(Ue,{...re,speed:e,frame:t,fragmentShader:it,mipmaps:[`u_image`],uniforms:ie})}),G={name:`Default`,params:{...L,fit:`cover`,speed:0,frame:0,colorFront:`#94ffaf`,colorBack:`#000c38`,colorHighlight:`#eaff94`,type:`8x8`,size:2,colorSteps:2,originalColors:!1,inverted:!1}};({...L}),{...L},{...L};var _t=(0,z.memo)(function({speed:e=G.params.speed,frame:t=G.params.frame,colorFront:n=G.params.colorFront,colorBack:r=G.params.colorBack,colorHighlight:i=G.params.colorHighlight,image:a=``,type:o=G.params.type,colorSteps:s=G.params.colorSteps,originalColors:c=G.params.originalColors,inverted:l=G.params.inverted,pxSize:u,size:d=u===void 0?G.params.size:u,fit:f=G.params.fit,scale:p=G.params.scale,rotation:m=G.params.rotation,originX:h=G.params.originX,originY:g=G.params.originY,offsetX:_=G.params.offsetX,offsetY:v=G.params.offsetY,worldWidth:y=G.params.worldWidth,worldHeight:b=G.params.worldHeight,...x}){let S={u_image:a,u_colorFront:R(n),u_colorBack:R(r),u_colorHighlight:R(i),u_type:nt[o],u_pxSize:d,u_colorSteps:s,u_originalColors:c,u_inverted:l,u_fit:He[f],u_rotation:m,u_scale:p,u_offsetX:_,u_offsetY:v,u_originX:h,u_originY:g,u_worldWidth:y,u_worldHeight:b};return(0,B.jsx)(Ue,{...x,speed:e,frame:t,fragmentShader:st,uniforms:S})},ft),K={name:`Default`,params:{...L,scale:1,fit:`contain`,speed:0,frame:0,spread:.6,bias:1,angle:0,perspective:.1,count:35,dispersion:1,dispersionShift:0,dispersionColor:.6,focusCenter:.8,focusEdges:1,swirl:.35,noise:0,noiseFrequency:.25,noiseOffset:0,lensBulge:0,lensCircle:0,grainMixer:0,grainOverlay:0,imageX:0,imageY:0}};({...L}),{...L},{...L};var vt=(0,z.memo)(function({speed:e=K.params.speed,frame:t=K.params.frame,image:n=``,spread:r=K.params.spread,bias:i=K.params.bias,angle:a=K.params.angle,perspective:o=K.params.perspective,count:s=K.params.count,dispersion:c=K.params.dispersion,dispersionShift:l=K.params.dispersionShift,dispersionColor:u=K.params.dispersionColor,focusCenter:d=K.params.focusCenter,focusEdges:f=K.params.focusEdges,swirl:p=K.params.swirl,noise:m=K.params.noise,noiseFrequency:h=K.params.noiseFrequency,noiseOffset:g=K.params.noiseOffset,lensBulge:_=K.params.lensBulge,lensCircle:v=K.params.lensCircle,grainMixer:y=K.params.grainMixer,grainOverlay:b=K.params.grainOverlay,imageX:x=K.params.imageX,imageY:S=K.params.imageY,fit:C=K.params.fit,scale:w=K.params.scale,rotation:T=K.params.rotation,originX:E=K.params.originX,originY:ee=K.params.originY,offsetX:D=K.params.offsetX,offsetY:O=K.params.offsetY,worldWidth:k=K.params.worldWidth,worldHeight:te=K.params.worldHeight,...A}){let ne={u_image:n,u_spread:r,u_bias:i,u_angle:a,u_perspective:o,u_count:s,u_dispersion:c,u_dispersionShift:l,u_dispersionColor:u,u_focusCenter:d,u_focusEdges:f,u_swirl:p,u_noise:m,u_noiseFrequency:h,u_noiseOffset:g,u_lensBulge:_,u_lensCircle:v,u_grainMixer:y,u_grainOverlay:b,u_imageX:x,u_imageY:S,u_fit:He[C],u_rotation:T,u_scale:w,u_offsetX:D,u_offsetY:O,u_originX:E,u_originY:ee,u_worldWidth:k,u_worldHeight:te};return(0,B.jsx)(Ue,{...A,speed:e,frame:t,fragmentShader:ct,mipmaps:[`u_image`],uniforms:ne})},ft),q={name:`Default`,params:{...L,fit:`cover`,speed:0,frame:0,colorBack:`#f2f1e8`,colorFront:`#2b2b2b`,size:.5,radius:1.25,contrast:.4,originalColors:!1,inverted:!1,grainMixer:.2,grainOverlay:.2,grainSize:.5,grid:`hex`,type:`gooey`}};({...L}),{...L},{...L};var yt=(0,z.memo)(function({speed:e=q.params.speed,frame:t=q.params.frame,colorFront:n=q.params.colorFront,colorBack:r=q.params.colorBack,image:i=``,size:a=q.params.size,radius:o=q.params.radius,contrast:s=q.params.contrast,originalColors:c=q.params.originalColors,inverted:l=q.params.inverted,grainMixer:u=q.params.grainMixer,grainOverlay:d=q.params.grainOverlay,grainSize:f=q.params.grainSize,grid:p=q.params.grid,type:m=q.params.type,fit:h=q.params.fit,scale:g=q.params.scale,rotation:_=q.params.rotation,originX:v=q.params.originX,originY:y=q.params.originY,offsetX:b=q.params.offsetX,offsetY:x=q.params.offsetY,worldWidth:S=q.params.worldWidth,worldHeight:C=q.params.worldHeight,...w}){let T={u_image:i,u_colorFront:R(n),u_colorBack:R(r),u_size:a,u_radius:o,u_contrast:s,u_originalColors:c,u_inverted:l,u_grainMixer:u,u_grainOverlay:d,u_grainSize:f,u_grid:dt[p],u_type:ut[m],u_fit:He[h],u_rotation:_,u_scale:g,u_offsetX:b,u_offsetY:x,u_originX:v,u_originY:y,u_worldWidth:S,u_worldHeight:C};return(0,B.jsx)(Ue,{...w,speed:e,frame:t,fragmentShader:lt,uniforms:T})},ft),bt=e=>e,xt={id:`bg-common`,titleKey:`options.visualizerBackgroundModeCommon`},St={id:`bg-common-cover`,titleKey:`options.previewCoverBackgroundSettings`},Ct=({config:e,actions:t,t:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a=e?.common,o=t?.common,s=a?.useCoverColorBg??!1;return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsxs)(P,{def:xt,bare:!0,children:[(0,B.jsx)(N,{label:n(`options.disableVisualizerVignette`),note:n(`options.disableVisualizerVignetteDesc`),checked:a?.disableVignette??!1,onChange:e=>o?.onDisableVignetteChange?.(e)}),(0,B.jsx)(N,{label:n(`options.disableVisualizerGeometricBackground`),note:n(`options.disableVisualizerGeometricBackgroundDesc`),checked:a?.disableGeometricBackground??!1,onChange:e=>o?.onDisableGeometricChange?.(e)})]}),(0,B.jsxs)(P,{def:St,children:[(0,B.jsx)(N,{label:n(`theme.addCoverColor`),note:n(`options.coverColorBackgroundDesc`),checked:s,onChange:e=>o?.onCoverColorChange?.(e)}),(0,B.jsx)(be,{when:s,children:(0,B.jsx)(F,{sub:!0,label:n(`options.previewCoverBackgroundOpacity`),value:a?.opacity??.75,min:0,max:1,step:.05,format:I,onChange:e=>o?.onOpacityChange?.(e),onDragStart:r,onDragEnd:i})})]})]})},wt=`data-picture-arriving`,Tt=(0,z.createContext)(null),Et=()=>{let e=(0,z.useContext)(Tt);return(0,z.useLayoutEffect)(()=>{e?.claim()},[e]),(0,z.useCallback)(()=>e?.drawn(),[e])},Dt=(0,z.createContext)(!1),Ot=()=>(0,z.useContext)(Dt),kt=e=>1-(1-e)**3,At=(e,t)=>e.length===t.length&&e.every((e,n)=>e===t[n]),jt=(e,t,n)=>{let r=e.join(`|`),i=(0,z.useMemo)(()=>r.split(`|`),[r]),[a,o]=(0,z.useState)(i),s=(0,z.useRef)(i);return(0,z.useEffect)(()=>{let e=s.current,r=e=>{s.current=e,o(e)};if(At(e,i))return;if(t<=0||e.length!==i.length){r(i);return}let a=t=>t>=1?i:i.map((n,r)=>se(e[r],n,t)),c=n?.get()??1;if(n&&c<1)return n.on(`change`,e=>r(a(Ze(e,c))));let l=performance.now(),u=0,d=e=>{let n=Math.min(1,(e-l)/t);r(a(n>=1?1:kt(n))),n<1&&(u=requestAnimationFrame(d))};return u=requestAnimationFrame(d),()=>cancelAnimationFrame(u)},[i,t,n]),t<=0?i:a},Mt=24,Nt=96,Pt=()=>{if(typeof navigator>`u`)return!1;let e=navigator.userAgent,t=/iPad|iPhone|iPod/i.test(e)||navigator.platform===`MacIntel`&&navigator.maxTouchPoints>1,n=/WebKit/i.test(e),r=/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser|GSA/i.test(e);return t&&n&&!r},Ft=e=>new Promise(t=>{if(typeof document>`u`){t(null);return}let n=new Image;n.crossOrigin=`anonymous`,n.decoding=`async`,n.onload=()=>{try{let e=document.createElement(`canvas`),r=document.createElement(`canvas`);e.width=Mt,e.height=Mt,r.width=Nt,r.height=Nt;let i=e.getContext(`2d`),a=r.getContext(`2d`);if(!i||!a){t(null);return}let o=n.naturalWidth||n.width,s=n.naturalHeight||n.height,c=Math.min(o,s),l=Math.max(0,(o-c)/2),u=Math.max(0,(s-c)/2);i.imageSmoothingEnabled=!0,i.imageSmoothingQuality=`high`,i.drawImage(n,l,u,c,c,0,0,Mt,Mt),a.imageSmoothingEnabled=!0,a.imageSmoothingQuality=`high`,a.globalAlpha=1,a.drawImage(e,0,0,Mt,Mt,0,0,Nt,Nt),[{x:-8,y:-8,size:112,alpha:.22},{x:6,y:0,size:Nt,alpha:.14},{x:0,y:6,size:Nt,alpha:.14}].forEach(({x:t,y:n,size:r,alpha:i})=>{a.globalAlpha=i,a.drawImage(e,0,0,Mt,Mt,t,n,r,r)}),a.globalAlpha=1,t(r.toDataURL(`image/jpeg`,.72))}catch(e){console.warn(`[FluidBackground] Failed to build soft focus cover`,e),t(null)}},n.onerror=()=>t(null),n.src=e}),It=320,Lt=640,Rt=1e3,zt=(e,t)=>{e.fillStyle=`#000`,e.fillStyle=t;let n=String(e.fillStyle),[r,i,a]=n.startsWith(`#`)?[1,3,5].map(e=>parseInt(n.slice(e,e+2),16)):n.match(/[\d.]+/g)??[`0`,`0`,`0`];return[n,`rgba(${r}, ${i}, ${a}, 0)`]},Bt=(e,t)=>{let n=document.createElement(`canvas`);return n.width=e,n.height=t,n},Vt=null,Ht=()=>{if(Vt!==null)return Vt;try{let e=Bt(4,1).getContext(`2d`,{willReadFrequently:!0});!e||typeof e.filter!=`string`?Vt=!1:(e.filter=`blur(1px)`,e.fillStyle=`#fff`,e.fillRect(2,0,1,1),Vt=e.getImageData(1,0,1,1).data[3]>0)}catch{Vt=!1}return Vt},Ut=(e,t)=>{let{width:n,height:r}=e,i=n/Math.max(1,t*2.5),a=[],o=n,s=r;for(;o/2>=i&&o>2&&s>2;)o=Math.ceil(o/2),s=Math.ceil(s/2),a.push([o,s]);let c=[...a,...a.slice(0,-1).reverse(),[n,r]],l=e;for(let[e,t]of c){let n=Bt(e,t),r=n.getContext(`2d`);if(!r)return l;r.imageSmoothingEnabled=!0,r.imageSmoothingQuality=`high`,r.drawImage(l,0,0,e,t),l=n}return l},Wt=(e,t,n,r)=>{let i=Bt(t,n),a=i.getContext(`2d`);if(!a)return null;let o=Math.max(t/e.width,n/e.height)*1.5,s=e.width*o,c=e.height*o,l=60*t/r,u=Ht();return u&&(a.filter=`blur(${l}px)`),a.imageSmoothingEnabled=!0,a.imageSmoothingQuality=`high`,a.drawImage(e,(t-s)/2,(n-c)/2,s,c),u?i:Ut(i,l)},Gt=(e,t,n,r)=>{let i=e.getContext(`2d`);if(!i)return;let{width:a,height:o}=e;if(i.clearRect(0,0,a,o),!t)return;i.drawImage(t,0,0,a,o);let s=Math.hypot(a,o),c=a*o/s,l=o/s*c,u=a/s*c,d=i.createLinearGradient(a/2-l,o/2-u,a/2+l,o/2+u),[f,p]=zt(i,n),[m,h]=zt(i,r);d.addColorStop(0,f),d.addColorStop(.5,p),d.addColorStop(.5,h),d.addColorStop(1,m),i.globalCompositeOperation=`overlay`,i.globalAlpha=.4,i.fillStyle=d,i.fillRect(0,0,a,o),i.globalCompositeOperation=`source-over`,i.globalAlpha=1},Kt=({image:e,primaryColor:t,secondaryColor:n,onDrawn:r})=>{let i=(0,z.useRef)(null),[a,o]=(0,z.useState)(null);(0,z.useLayoutEffect)(()=>{let e=i.current;if(!e)return;let t=()=>{let t=e.clientWidth,n=e.clientHeight;o(e=>e&&e.width===t&&e.height===n?e:{width:t,height:n})};if(t(),typeof ResizeObserver>`u`)return;let n=new ResizeObserver(t);return n.observe(e),()=>n.disconnect()},[]);let s=(0,z.useRef)(r);(0,z.useLayoutEffect)(()=>{s.current=r});let c=(0,z.useRef)(!1),l=(0,z.useRef)(null);return(0,z.useLayoutEffect)(()=>{let r=i.current;if(!r||!a)return;if(a.width>0&&a.height>0){let i=Math.max(1,Math.round(It*a.height/a.width));(r.width!==It||r.height!==i)&&(r.width=It,r.height=i);let o=l.current;e?(!o||o.image!==e||o.width!==r.width||o.height!==r.height||o.cssWidth!==a.width)&&(o={image:e,width:r.width,height:r.height,cssWidth:a.width,canvas:Wt(e,r.width,r.height,a.width)}):o=null,l.current=o,Gt(r,o?.canvas??null,t,n)}if(c.current)return;let o=requestAnimationFrame(()=>{c.current=!0,s.current()});return()=>cancelAnimationFrame(o)},[a,e,t,n]),(0,B.jsx)(`canvas`,{ref:i,"aria-hidden":`true`,className:`absolute inset-0 w-full h-full`})},qt=(0,z.memo)(({coverUrl:e,theme:t})=>{let n=(0,z.useMemo)(Pt,[]),[r,i]=(0,z.useState)(null),[a,o]=jt([t.primaryColor,t.secondaryColor],Rt);(0,z.useEffect)(()=>{let t=!1;return!n||!e?(i(null),()=>{t=!0}):(i(null),Ft(e).then(e=>{t||i(e)}),()=>{t=!0})},[e,n]);let s=Et(),c=(0,z.useRef)(0),[l,u]=(0,z.useState)([]),[d,f]=(0,z.useState)(()=>new Set),p=(0,z.useRef)(new Set);(0,z.useEffect)(()=>{let e=new Set(l.map(e=>e.image));p.current.forEach(t=>{e.has(t)||(t.close(),p.current.delete(t))})},[l]),(0,z.useEffect)(()=>()=>{p.current.forEach(e=>e.close()),p.current.clear()},[]),(0,z.useEffect)(()=>{if(n)return;if(!e){u([]);return}let t=!1,r=new Image;return r.decoding=`async`,r.src=e,r.decode().then(()=>{let e=Math.min(1,Lt/Math.max(r.naturalWidth,r.naturalHeight));return createImageBitmap(r,{resizeWidth:Math.max(1,Math.round(r.naturalWidth*e)),resizeHeight:Math.max(1,Math.round(r.naturalHeight*e)),resizeQuality:`high`})}).then(n=>{if(t){n.close();return}p.current.add(n),u(t=>{let r=t[t.length-1];return r&&r.sourceCover===e?t:(c.current+=1,[...r?[r]:[],{image:n,sourceCover:e,key:c.current}])})},()=>{t||(u(t=>t.length>0?t:(c.current+=1,[{image:null,sourceCover:e,key:c.current}])),s())}),()=>{t=!0}},[e,n,s]);let m=Ot(),h=(0,z.useRef)(m);(0,z.useLayoutEffect)(()=>{h.current=m});let[g,_]=(0,z.useState)(null);(0,z.useEffect)(()=>{(!e||n)&&s()},[e,n,s]);let v=(0,z.useCallback)(e=>{h.current&&_(e),f(t=>t.has(e)?t:new Set(t).add(e)),s()},[s]),[y,b]=(0,z.useState)(null),x=l[l.length-1],C=!!e&&!n&&!(x&&x.sourceCover===e&&x.key===y),w=n?r??e??null:null,T=n&&!!r,E=(0,z.useMemo)(()=>({transform:`scale(${T?1.28:1.2}) translateZ(0)`,opacity:T?.94:.3,willChange:`transform, opacity`,backfaceVisibility:`hidden`,WebkitBackfaceVisibility:`hidden`}),[T]);return(0,B.jsxs)(`div`,{className:`absolute inset-0 w-full h-full overflow-hidden pointer-events-none z-0`,style:{isolation:`isolate`,contain:`paint`,transform:`translateZ(0)`},...C?{[wt]:``}:{},children:[e?(0,B.jsxs)(B.Fragment,{children:[n?(0,B.jsx)(`img`,{src:w??e,alt:``,"aria-hidden":`true`,draggable:!1,decoding:`async`,className:`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ease-out`,style:E}):(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`div`,{className:`absolute inset-0 w-full h-full transition-colors duration-1000`,style:{backgroundColor:t.backgroundColor,opacity:.8}}),l.map((e,t)=>{let n=t===l.length-1,r=d.has(e.key);return(0,B.jsx)(S.div,{className:`absolute inset-0 w-full h-full`,style:{willChange:`opacity`},initial:{opacity:+!n},animate:{opacity:n&&!r?0:1},transition:{duration:e.key===g?0:1.5,ease:`easeInOut`},onAnimationComplete:()=>{n&&r&&(u(t=>t.filter(t=>t.key===e.key)),f(t=>t.has(e.key)?new Set([e.key]):t),b(e.key))},children:(0,B.jsx)(Kt,{image:e.image,primaryColor:a,secondaryColor:o,onDrawn:()=>v(e.key)})},e.key)})]}),n&&(0,B.jsxs)(B.Fragment,{children:[!T&&(0,B.jsx)(`img`,{src:e,alt:``,"aria-hidden":`true`,draggable:!1,decoding:`async`,className:`absolute inset-0 w-full h-full object-cover`,style:{transform:`scale(1.36) translateZ(0)`,opacity:.12,willChange:`transform, opacity`,backfaceVisibility:`hidden`,WebkitBackfaceVisibility:`hidden`}}),(0,B.jsx)(`div`,{className:`absolute inset-0 w-full h-full`,style:{backgroundColor:t.backgroundColor,opacity:.28}}),(0,B.jsx)(`div`,{className:`absolute inset-0 w-full h-full`,style:{background:`radial-gradient(circle at 20% 20%, ${t.accentColor}55 0%, transparent 42%), radial-gradient(circle at 80% 28%, ${t.secondaryColor}50 0%, transparent 44%), radial-gradient(circle at 50% 78%, ${t.primaryColor}28 0%, transparent 52%)`,opacity:T?.52:.7}})]})]}):(0,B.jsx)(`div`,{className:`absolute inset-0 w-full h-full transition-colors duration-1000`,style:{backgroundColor:t.backgroundColor,opacity:.8}}),(!e||n||x&&!x.image)&&(0,B.jsx)(`div`,{className:`absolute inset-0 w-full h-full`,style:{background:`linear-gradient(to bottom right, ${a}, transparent, ${o})`,opacity:n?.2:.4,mixBlendMode:n?`normal`:`overlay`}})]})},(e,t)=>{if(e.coverUrl!==t.coverUrl)return!1;let n=e.theme,r=t.theme;return n.backgroundColor===r.backgroundColor&&n.primaryColor===r.primaryColor&&n.secondaryColor===r.secondaryColor}),Jt=null,Yt=null,Xt=!1,Zt=new Map,Qt=new Map,$t=new Set,en=new Set,tn=0,nn=e=>typeof e==`object`&&!!e&&`$$typeof`in e&&`render`in e,rn=e=>e.replace(/(?:^|-)(\w)/g,(e,t)=>t.toUpperCase()),an=e=>{let t=new Map,n=new Map,r=Object.keys(e);return[e=>e,e=>`${e}Icon`,e=>`Lucide${e}`].forEach(e=>{r.forEach(r=>{let i=e(rn(r));t.has(i)||(t.set(i,r),n.has(i.toLowerCase())||n.set(i.toLowerCase(),i))})}),{loaders:e,keysByName:t,namesByLowercase:n}},on=()=>{tn+=1,en.forEach(e=>e())},sn=()=>(Yt??=Ne(()=>import(`./dynamicIconImports-QNdEpfn5.js`).then(e=>(Jt=an(e.default),Xt=!1,on(),Jt)),__vite__mapDeps([0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30]),import.meta.url).catch(e=>{throw Yt=null,Xt=!0,on(),e}),Yt),cn=(e,t)=>{if(Zt.has(t))return Promise.resolve();let n=Qt.get(t);return n||(n=e.loaders[t]().then(e=>{nn(e.default)&&(Zt.set(t,e.default),$t.delete(t),on())}).catch(()=>{$t.add(t),on()}).finally(()=>Qt.delete(t)),Qt.set(t,n)),n},ln=e=>typeof e==`string`?e.trim():``,un=async e=>{let t=(e??[]).map(ln).filter(Boolean);if(t.length===0)return;let n;try{n=await sn()}catch{return}await Promise.all(t.map(e=>{let t=n.keysByName.has(e)?e:n.namesByLowercase.get(e.toLowerCase()),r=t?n.keysByName.get(t):void 0;return r?cn(n,r):void 0}))},dn=e=>{let t=Jt?.keysByName.get(ln(e));return t?Zt.get(t)??null:null},fn=e=>{let t=dn(e);if(!t||typeof t.render!=`function`)return null;try{let e=t.render({},null),n=e?.props?.iconNode??e?.props?.icon?.node;return Array.isArray(n)?n:null}catch{return null}},pn=e=>{let t=ln(e);if(!t)return`missing`;if(!Jt)return Xt?`missing`:`loading`;let n=Jt.keysByName.get(t);return n?Zt.has(n)?`ready`:$t.has(n)?`missing`:`loading`:`missing`},mn=e=>[...new Set((e??[]).map(e=>typeof e==`string`?Jt?.namesByLowercase.get(e.trim().toLowerCase()):void 0).filter(e=>e!==void 0&&dn(e)!==null))],hn=e=>(en.add(e),()=>{en.delete(e)}),gn=()=>tn,_n=e=>{let t=e?.join(`
`)??``;return(0,z.useEffect)(()=>{t&&un(t.split(`
`))},[t]),(0,z.useSyncExternalStore)(hn,gn,gn)},vn=e=>{switch(e.type){case`circle`:return`bass`;case`square`:return`lowMid`;case`triangle`:return`mid`;case`cross`:return`treble`;default:return`default`}},yn=e=>e===`triangle`?`polygon(50% 0%, 0% 100%, 100% 100%)`:e===`cross`?`polygon(20% 0%, 0% 20%, 30% 50%, 0% 80%, 20% 100%, 50% 70%, 80% 100%, 100% 80%, 70% 50%, 100% 20%, 80% 0%, 50% 30%)`:`none`,bn=(e,t)=>{let n=(e.type===`circle`||e.type===`square`)&&!e.filled;return{border:n?`1px solid ${t.secondaryColor}`:`none`,backgroundColor:n?`transparent`:t.secondaryColor,borderRadius:e.type===`circle`?`50%`:`0%`,opacity:e.opacity,clipPath:yn(e.type)}},xn=e=>({left:`${e.initialX}%`,top:`${e.initialY}%`,width:e.size,height:e.size,animationDuration:`${e.duration}s`,animationDelay:`${e.delay}s`,"--geometric-dir":e.reverse?-1:1,"--geometric-rotate":`${e.initialRotation}deg`}),Sn=(e,t)=>{if(e.iconSlot===null||t.length===0)return null;let n=t[Math.floor(e.iconSlot*t.length)];return pn(n)===`loading`?`loading`:dn(n)},Cn=({disabled:e=!1})=>e?null:(0,B.jsx)(`div`,{className:`absolute inset-0 pointer-events-none`,style:{background:`radial-gradient(circle, transparent 40%, rgba(0,0,0,0.6) 100%)`}}),wn=({theme:e,audioPower:t,audioBands:n,shapes:r,particles:i,hideShapes:a,disableVignette:o,paused:s})=>{let c=e=>{let n=C(e||t,{stiffness:300,damping:30});return E(n,[10,200],[.95,1.45])},l={bass:c(n?.bass),lowMid:c(n?.lowMid),mid:c(n?.mid),vocal:c(n?.vocal),treble:c(n?.treble),default:c(t)},u=e.lyricsIcons||[];return(0,B.jsxs)(`div`,{className:s?`absolute inset-0 geometric-paused`:`absolute inset-0`,children:[!a&&(0,B.jsxs)(B.Fragment,{children:[r.map(t=>{let n=Sn(t,u),r=n===`loading`?null:n;return(0,B.jsxs)(`div`,{className:`absolute geometric-drift`,style:xn(t),children:[(0,B.jsx)(S.div,{className:`w-full h-full transition-[color,background-color,border-color,opacity] duration-1000`,style:{...bn(t,e),...n===null?{}:{opacity:0},scale:l[vn(t)]}}),t.iconSlot!==null&&(0,B.jsx)(`div`,{className:`absolute inset-0 transition-opacity duration-1000`,style:{opacity:+!!r},children:(0,B.jsx)(S.div,{className:`w-full h-full flex items-center justify-center geometric-pulse transition-colors duration-1000`,style:{color:e.secondaryColor,scale:l.vocal,animationDuration:`${t.duration*.5}s`,animationDelay:`${t.delay}s`,"--geometric-peak":t.opacity*3},children:r&&(0,B.jsx)(r,{size:t.size,strokeWidth:1,absoluteStrokeWidth:!0})})})]},t.id)}),i.map(t=>(0,B.jsx)(`div`,{className:`absolute rounded-full geometric-rise transition-colors duration-1000`,style:{backgroundColor:e.accentColor,width:t.size,height:t.size,left:`${t.left}%`,top:`${t.top}%`,animationDuration:`${t.duration}s`,animationDelay:`${t.delay}s`,"--geometric-peak":t.opacity}},`p-${t.id}`))]}),(0,B.jsx)(Cn,{disabled:o})]})},Tn=({theme:e,audioPower:t,audioBands:n,seed:r,hideShapes:i=!1,disableVignette:a=!1,paused:o=!1})=>{_n(e.lyricsIcons);let s=(0,z.useMemo)(()=>{let e=[`circle`,`square`,`triangle`,`cross`],t=0;return Array.from({length:15}).map((n,r)=>{let i=t<6&&Math.random()>.7?Math.random():null;return i!==null&&(t+=1),{id:r,type:e[Math.floor(Math.random()*e.length)],iconSlot:i,initialX:Math.random()*100,initialY:Math.random()*100,size:40+Math.random()*100,duration:i===null?30+Math.random()*30:20+Math.random()*20,delay:Math.random()*5,opacity:.11+Math.random()*.08,reverse:Math.random()>.5,filled:Math.random()<.3,initialRotation:Math.random()*360}})},[r]),c=(0,z.useMemo)(()=>Array.from({length:20}).map((e,t)=>({id:t,size:Math.random()*4+1,left:Math.random()*100,top:Math.random()*100,opacity:Math.random()*.3,duration:15+Math.random()*20,delay:Math.random()*10})),[r]);return(0,B.jsx)(S.div,{className:`absolute inset-0`,initial:!1,animate:{opacity:1},exit:{opacity:0},transition:{duration:.6,ease:`easeInOut`},children:(0,B.jsx)(wn,{theme:e,audioPower:t,audioBands:n,shapes:s,particles:c,hideShapes:i,disableVignette:a,paused:o})})},En=z.memo(e=>{let t=String(e.seed??`default`);return(0,B.jsx)(`div`,{className:`absolute inset-0 overflow-hidden pointer-events-none`,children:(0,B.jsx)(h,{mode:`sync`,children:(0,B.jsx)(Tn,{...e},t)})})},(e,t)=>{if(e.seed!==t.seed||e.audioPower!==t.audioPower||e.hideShapes!==t.hideShapes||e.disableVignette!==t.disableVignette||e.paused!==t.paused)return!1;let n=e.audioBands,r=t.audioBands;if(!n!=!r)return!1;let i=!0;if(n&&r&&(i=n.bass===r.bass&&n.lowMid===r.lowMid&&n.mid===r.mid&&n.vocal===r.vocal&&n.treble===r.treble),!i)return!1;let a=e.theme,o=t.theme,s=a.backgroundColor===o.backgroundColor&&a.primaryColor===o.primaryColor&&a.secondaryColor===o.secondaryColor&&a.accentColor===o.accentColor,c=!!(a.lyricsIcons===o.lyricsIcons||a.lyricsIcons?.length===o.lyricsIcons?.length&&a.lyricsIcons?.every((e,t)=>e===o.lyricsIcons?.[t]));return s&&c}),Dn=e({default:()=>On}),On=bt({mode:`common`,order:10,labelKey:`options.visualizerBackgroundModeCommon`,labelFallback:`Common`,glyph:(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`path`,{d:`M4 17l5-8 5 8z`}),(0,B.jsx)(`circle`,{cx:`17.5`,cy:`8.5`,r:`3`,opacity:`0.55`})]}),command:{title:`Background: Common`,description:`Switch background to general layout`,keywords:[`background general`,`common`,`general`,`通用背景`,`ty`,`背景切换到 通用`,`背景切换到通用`]},song:({config:e,coverUrl:t,seed:n,staticMode:r})=>[r?null:n??null,e?.common?.useCoverColorBg?t??null:null],render:({config:e,theme:t,coverUrl:n,audioPower:r,audioBands:i,seed:a,staticMode:o,paused:s})=>{let c=e?.common,l=c?.useCoverColorBg??!1;return(0,B.jsxs)(B.Fragment,{children:[l&&(0,B.jsx)(`div`,{className:`absolute inset-0 z-0`,children:(0,B.jsx)(qt,{coverUrl:n,theme:t})}),(0,B.jsx)(`div`,{className:`absolute inset-0 z-0 transition-all duration-1000`,style:{backgroundColor:t.backgroundColor,opacity:l?c?.opacity??.75:1}}),!o&&(0,B.jsx)(`div`,{className:`absolute inset-0 z-0`,children:(0,B.jsx)(En,{theme:t,audioPower:r,audioBands:i,seed:a,hideShapes:c?.disableGeometricBackground??!1,disableVignette:c?.disableVignette??!1,paused:s})})]})},renderSettingsPanel:e=>(0,B.jsx)(Ct,{...e}),renderQuickControls:({config:e,actions:t,t:n})=>{let i=e?.common?.useCoverColorBg??!1,a=!(e?.common?.disableVignette??!1);return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(he,{active:i,label:n(i?`theme.addCoverColor`:`theme.useDefaultColor`),onToggle:()=>t?.common?.onCoverColorChange?.(!i),children:(0,B.jsx)(o,{size:14})}),(0,B.jsx)(he,{active:a,label:n(`options.visualizerVignette`),onToggle:()=>t?.common?.onDisableVignetteChange?.(a),children:(0,B.jsx)(r,{size:14})})]})},resetSettings:e=>{e?.common?.onOpacityChange?.(.75),e?.common?.onCoverColorChange?.(!1),e?.common?.onDisableVignetteChange?.(!1),e?.common?.onDisableGeometricChange?.(!1)}}),kn=4,An=128,jn=(e,t)=>{let n=255,r=0;for(let i of e)n=Math.min(n,i[t]),r=Math.max(r,i[t]);return r-n},Mn=e=>{if(e.colors.length<2)return null;let t={r:jn(e.colors,`r`),g:jn(e.colors,`g`),b:jn(e.colors,`b`)},n=Object.keys(t).reduce((e,n)=>t[n]>t[e]?n:e,`r`),r=[...e.colors].sort((e,t)=>e[n]-t[n]),i=e.weight/2,a=0,o=1;for(let e=0;e<r.length-1&&(a+=r[e].weight,o=e+1,!(a>=i));e+=1);let s=r.slice(0,o),c=r.slice(o);return[{colors:s,weight:s.reduce((e,t)=>e+t.weight,0)},{colors:c,weight:c.reduce((e,t)=>e+t.weight,0)}]},Nn=e=>{let t=e.colors.reduce((e,t)=>({r:e.r+t.r*t.weight,g:e.g+t.g*t.weight,b:e.b+t.b*t.weight}),{r:0,g:0,b:0});return{r:Math.round(t.r/e.weight),g:Math.round(t.g/e.weight),b:Math.round(t.b/e.weight),weight:e.weight}},Pn=({r:e,g:t,b:n})=>`#${e.toString(16).padStart(2,`0`)}${t.toString(16).padStart(2,`0`)}${n.toString(16).padStart(2,`0`)}`,Fn=(e,t=5)=>{if(t<=0)return[];let n=new Map;for(let t=0;t<e.length;t+=4){if(e[t+3]<An)continue;let r=e[t],i=e[t+1],a=e[t+2],o=r>>kn<<8|i>>kn<<4|a>>kn,s=n.get(o);s?(s.r+=r,s.g+=i,s.b+=a,s.weight+=1):n.set(o,{r,g:i,b:a,weight:1})}let r=[...n.values()].map(e=>({r:Math.round(e.r/e.weight),g:Math.round(e.g/e.weight),b:Math.round(e.b/e.weight),weight:e.weight}));if(r.length===0)return[];let i=[{colors:r,weight:r.reduce((e,t)=>e+t.weight,0)}];for(;i.length<Math.min(t,r.length);){let e=-1,t=-1;for(let n=0;n<i.length;n+=1){let r=i[n];if(r.colors.length<2)continue;let a=Math.max(jn(r.colors,`r`),jn(r.colors,`g`),jn(r.colors,`b`))*Math.sqrt(r.weight);a>t&&(t=a,e=n)}if(e<0)break;let n=Mn(i[e]);if(!n)break;i.splice(e,1,...n)}return i.map(Nn).sort((e,t)=>t.weight-e.weight).map(Pn)},In=(e,{silent:t=!1}={})=>new Promise(n=>{let r=new Image;r.crossOrigin=`Anonymous`,r.onload=()=>{let e=document.createElement(`canvas`),i=e.getContext(`2d`);if(!i){n(null);return}e.width=50,e.height=50;try{i.imageSmoothingEnabled=!0,i.imageSmoothingQuality=`high`,i.drawImage(r,0,0,50,50),n(i.getImageData(0,0,50,50).data)}catch(e){t||console.warn(`Failed to read image pixels for color extraction`,e),n(null)}},r.onerror=e=>{t||console.warn(`Failed to load image for color extraction`,e),n(null)},r.src=e}),Ln=async(e,t=5)=>{let n=await In(e);return n?Fn(n,t):[]},Rn=Object.freeze({antialias:!1,depth:!1}),zn=e=>(t=>{if(e.current=t,t)return()=>{e.current=null;let n=t.paperShaderMount?.canvasElement;if(!n)return;let r=n.getContext(`webgl2`);queueMicrotask(()=>{!r||n.isConnected||r.isContextLost()||r.getExtension(`WEBGL_lose_context`)?.loseContext()})}}),Bn=.35,Vn=(e,t)=>e?.rhythmic===!1?0:!e||e.impact===void 0?t:(Bn+.65*e.impact)*t,Hn=(e=[],t=1)=>({events:e,trackScale:t,lastBeat:null,lastDownbeat:null,cursor:0,lastTime:null,beatImpact:0,downbeatImpact:0,rotationSign:1,firedBeats:0,firedDownbeats:0,lastFiredT:null}),Un=(()=>{try{return typeof localStorage<`u`&&localStorage.getItem(`folia.dev.beatFxDebug`)===`1`}catch{return!1}})()?{beats:0,downbeats:0,lastT:null,heardT:null,source:`none`,note:null,trackKey:null,eventCount:0,latencyMs:0,beatImpact:0,downbeatImpact:0}:null;Un&&typeof window<`u`&&(window.__foliaBeatFx=Un);var Wn=Hn(),Gn=null,Kn=0,qn=!1,Jn=null,Yn={beat:1,downbeat:1},Xn=.5,Zn={beats:0,downbeats:0},Qn=()=>Yn,$n={},er=e=>$n[e]??0,tr=e=>e in $n,nr=()=>Zn,rr=()=>Gn!==null&&(Wn.events.length>0||Kn>0&&performance.now()<Kn),ir=()=>qn,ar=()=>({key:Gn,time:Jn}),or=()=>Wn.lastBeat,sr=()=>Wn.lastDownbeat,cr=()=>Wn.events,lr=()=>Xn,ur=()=>Wn.trackScale,dr=()=>Wn.rotationSign,fr=921600,pr=.12,mr=300,hr=e=>Math.min(1,Math.max(0,e/255)),gr=e=>Math.min(2,Math.max(0,e)),_r=e=>Math.min(1,Math.max(0,e)),vr=(e,t,n)=>e+(t-e)*n,yr=(e,t,n,r,i)=>(hr(e)*.22+hr(t)*.18+hr(n)*.22+hr(r)*.28+hr(i)*.1)**.55,br=(e,t,n)=>Math.max(n*.84,_r((e-t)*7)),xr=(e,t)=>_r(e*.42+t*.85),Sr=(e,t)=>Math.max(e,t),Cr=(e,t,n)=>n?xr(e,t):_r(e),wr=(e,t,n,r)=>gr(r?e*pr:vr(e,t,n)),Tr=(e,t,n)=>{let r=e[0]??t.secondaryColor;if(n===`cover-only`){let t=e[1]??r,n=e[2]??t;return{ditheringBack:n,ditheringFront:r,mesh:[r,t,n,e[3]??r,e[4]??t,e[5]??n]}}let i=e[1]??t.primaryColor,a=e[2]??r,o=e[3]??i;return{ditheringBack:t.backgroundColor,ditheringFront:r,mesh:[r,i,a,o,t.backgroundColor,t.accentColor]}},Er=z.memo(({theme:e,coverUrl:t,audioPower:n,audioBands:r,staticMode:i,paused:a,tuning:o,blendMs:s=0,blendProgress:c})=>{let l=(0,z.useRef)(null),u=(0,z.useRef)(null),d=(0,z.useMemo)(()=>zn(l),[]),f=(0,z.useMemo)(()=>zn(u),[]),p=(0,z.useRef)(null),m=(0,z.useRef)(null),h=(0,z.useRef)(a),g=(0,z.useRef)(+!a),[_,v]=(0,z.useState)([]),y=o??ne,b=y.displayMode!==`mesh`,x=y.displayMode!==`dithering`;h.current=a;let S=Et();(0,z.useEffect)(()=>{let e=!0;return t?(Ln(t,6).then(t=>{e&&(v(t),S())}),()=>{e=!1}):(v([]),S(),()=>{e=!1})},[t,S]);let C=(0,z.useMemo)(()=>Tr(_,e,y.colorSource),[_,e,y.colorSource]),w=jt([e.backgroundColor,C.ditheringBack,C.ditheringFront,...C.mesh],s,c),[T,E,ee]=w,D=(0,z.useMemo)(()=>({ditheringBack:E,ditheringFront:ee,mesh:w.slice(3)}),[w,E,ee]);return(0,z.useEffect)(()=>{let e=l.current?.paperShaderMount,t=u.current?.paperShaderMount;if(i){e?.setSpeed(0),t?.setSpeed(0);return}let a=0,o=new WeakMap,s=(e,t,n)=>{let r=o.get(e);r||(r={},o.set(e,r)),r[t]!==n&&(r[t]=n,e.style[t]=n)},c=0,d=0,f=0,_=0,v=0,b=0,S=null,C=(e,t)=>vr(wr(e,t,_,!0),wr(e,t,_,!1),g.current),w=e=>{a=requestAnimationFrame(w);let t=h.current,i=S===null?0:1-Math.exp((S-e)/mr);S=e,g.current=vr(g.current,+!t,i);let o=t?0:hr(n.get()),T=t?0:hr(r.bass.get()),E=t?0:yr(r.bass.get(),r.lowMid.get(),r.mid.get(),r.vocal.get(),r.treble.get()),ee=t?0:hr(Math.max(r.mid.get(),r.vocal.get()));c=vr(c,o,.12),d=vr(d,T,.16),f=vr(f,ee,.13),b=y.enhancedBeatResponse?br(E,v,b):0,v=E;let D=!t&&rr()&&er(Ee.latentPulse)>0?xr(E,Sr(Te.get(),Ce.get())):Cr(E,b,y.enhancedBeatResponse);_=vr(_,D,D>_?.42:.14);let O=l.current?.paperShaderMount,k=u.current?.paperShaderMount;if(O){let e=C(y.ditheringSpeed,y.ditheringAudioSpeed);O.setSpeed(e),Je(O,{u_pxSize:Math.max(.5,y.ditheringSize-d*y.ditheringSize*.34)},e!==0)}if(k){let e=C(y.meshSpeed,y.meshAudioSpeed);k.setSpeed(e),Je(k,{u_distortion:y.meshDistortion+c*.62,u_swirl:y.meshSwirl+f*.38},e!==0)}p.current&&(s(p.current,`opacity`,x?`${Math.min(1,y.ditheringOpacity+d*.25)}`:`1`),s(p.current,`transform`,`scale(${1.015+d*.025})`)),m.current&&(s(m.current,`filter`,`saturate(${1.04+f*.34}) brightness(${.94+c*.16})`),s(m.current,`transform`,`scale(${1.025+c*.018})`))};return a=requestAnimationFrame(w),()=>cancelAnimationFrame(a)},[r,n,x,i,y]),(0,B.jsxs)(`div`,{className:`absolute inset-0 z-0 overflow-hidden`,style:{backgroundColor:T,pointerEvents:`none`},children:[x&&(0,B.jsx)(`div`,{ref:m,className:`absolute inset-0`,style:{transform:`scale(1.025)`,transformOrigin:`center`},children:(0,B.jsx)(pt,{ref:f,width:`100%`,height:`100%`,colors:D.mesh,distortion:y.meshDistortion,swirl:y.meshSwirl,grainMixer:0,grainOverlay:.01,speed:i?0:y.meshSpeed,minPixelRatio:1,maxPixelCount:fr,webGlContextAttributes:Rn,style:{width:`100%`,height:`100%`}})}),b&&(0,B.jsx)(`div`,{ref:p,className:`absolute inset-0`,style:{mixBlendMode:x?`soft-light`:`normal`,opacity:x?y.ditheringOpacity:1,transform:`scale(1.015)`,transformOrigin:`center`},children:(0,B.jsx)(mt,{ref:d,width:`100%`,height:`100%`,colorBack:D.ditheringBack,colorFront:D.ditheringFront,shape:`warp`,type:`4x4`,size:y.ditheringSize,speed:i?0:y.ditheringSpeed,minPixelRatio:1,maxPixelCount:fr,webGlContextAttributes:Rn,style:{width:`100%`,height:`100%`}})}),y.overlayEnabled&&y.overlayOpacity>0&&(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{backgroundColor:T,opacity:y.overlayOpacity}})]})}),Dr={id:`bg-latent`,titleKey:`options.latentBackgroundSettings`},Or={id:`bg-latent-dithering`,titleKey:`options.latentDitheringGroup`},kr={id:`bg-latent-mesh`,titleKey:`options.latentMeshGroup`},Ar=e=>e.toFixed(1),jr=e=>e.toFixed(2),Mr=({t:e,tuning:t,onTuningChange:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a={onDragStart:r,onDragEnd:i};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsxs)(P,{def:Dr,children:[(0,B.jsx)(M,{label:e(`options.latentDisplayMode`),children:(0,B.jsx)(me,{value:t.displayMode,options:[{value:`dithering`,label:e(`options.latentDisplayDithering`)},{value:`mesh`,label:e(`options.latentDisplayMesh`)},{value:`both`,label:e(`options.latentDisplayBoth`)}],onChange:e=>n?.({displayMode:e})})}),(0,B.jsx)(M,{label:e(`options.latentColorSource`),children:(0,B.jsx)(me,{value:t.colorSource,options:[{value:`cover-theme`,label:e(`options.latentColorSourceCoverTheme`)},{value:`cover-only`,label:e(`options.latentColorSourceCoverOnly`)}],onChange:e=>n?.({colorSource:e})})}),(0,B.jsx)(N,{label:e(`options.latentDynamicOnlyInPlayer`),note:e(`options.latentDynamicOnlyInPlayerDesc`),checked:t.dynamicOnlyInPlayer,onChange:e=>n?.({dynamicOnlyInPlayer:e})}),(0,B.jsx)(N,{label:e(`options.latentEnhancedBeatResponse`),note:e(`options.latentEnhancedBeatResponseDesc`),checked:t.enhancedBeatResponse,onChange:e=>n?.({enhancedBeatResponse:e})}),(0,B.jsx)(N,{label:e(`options.nomandBackgroundOverlay`),note:e(`options.nomandBackgroundOverlayDesc`),checked:t.overlayEnabled,onChange:e=>n?.({overlayEnabled:e})}),(0,B.jsx)(be,{when:t.overlayEnabled,children:(0,B.jsx)(F,{...a,sub:!0,label:e(`options.nomandBackgroundOverlayOpacity`),value:t.overlayOpacity,min:0,max:1,step:.05,format:I,onChange:e=>n?.({overlayOpacity:e})})})]}),(0,B.jsxs)(P,{def:Or,children:[(0,B.jsx)(F,{...a,label:e(`options.latentBaseSpeed`),value:t.ditheringSpeed,min:0,max:2,step:.1,format:Ar,onChange:e=>n?.({ditheringSpeed:e})}),(0,B.jsx)(F,{...a,label:e(`options.latentAudioSpeed`),value:t.ditheringAudioSpeed,min:0,max:2,step:.1,format:Ar,onChange:e=>n?.({ditheringAudioSpeed:e})}),(0,B.jsx)(F,{...a,label:e(`options.latentDitheringSize`),value:t.ditheringSize,min:.5,max:8,step:.25,format:jr,onChange:e=>n?.({ditheringSize:e})}),(0,B.jsx)(F,{...a,label:e(`options.latentDitheringOpacity`),value:t.ditheringOpacity,min:0,max:1,step:.05,format:I,onChange:e=>n?.({ditheringOpacity:e})})]}),(0,B.jsxs)(P,{def:kr,children:[(0,B.jsx)(F,{...a,label:e(`options.latentBaseSpeed`),value:t.meshSpeed,min:0,max:2,step:.1,format:Ar,onChange:e=>n?.({meshSpeed:e})}),(0,B.jsx)(F,{...a,label:e(`options.latentAudioSpeed`),value:t.meshAudioSpeed,min:0,max:2,step:.1,format:Ar,onChange:e=>n?.({meshAudioSpeed:e})}),(0,B.jsx)(F,{...a,label:e(`options.latentMeshDistortion`),value:t.meshDistortion,min:0,max:2,step:.05,format:jr,onChange:e=>n?.({meshDistortion:e})}),(0,B.jsx)(F,{...a,label:e(`options.latentMeshSwirl`),value:t.meshSwirl,min:0,max:1,step:.05,format:jr,onChange:e=>n?.({meshSwirl:e})})]})]})},Nr=e({default:()=>Rr}),Pr=[`dithering`,`mesh`,`both`],Fr={dithering:`options.latentDisplayDithering`,mesh:`options.latentDisplayMesh`,both:`options.latentDisplayBoth`},Ir=[`cover-theme`,`cover-only`],Lr={"cover-theme":`options.latentColorSourceCoverTheme`,"cover-only":`options.latentColorSourceCoverOnly`},Rr=bt({mode:`latent`,order:35,labelKey:`options.visualizerBackgroundModeLatent`,labelFallback:`Latent`,glyph:(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`path`,{d:`M4.5 7.5h.01M9 7.5h.01M13.5 7.5h.01M18 7.5h.01`,strokeWidth:`2.2`,opacity:`0.55`}),(0,B.jsx)(`path`,{d:`M3 15c3-3.5 6-3.5 9 0s6 3.5 9 0`})]}),command:{title:`Background: Latent`,description:`Switch background to cover-colored audio-reactive shaders`,keywords:[`latent`,`latent background`,`shader background`,`隐现`,`隐现背景`,`音频响应背景`]},beatEffects:[{id:Ee.latentPulse,nameKey:`options.beatEffect_latentPulse`,descKey:`options.beatEffect_latentPulseDesc`,source:`beats`,retired:!0}],render:({config:e,theme:t,coverUrl:n,audioPower:r,audioBands:i,staticMode:a,paused:o,blendMs:s,blendProgress:c})=>(0,B.jsx)(Er,{theme:t,coverUrl:n,audioPower:r,audioBands:i,staticMode:a,paused:o,tuning:e?.latent?.tuning,blendMs:s,blendProgress:c}),renderSettingsPanel:({config:e,actions:t,...n})=>(0,B.jsx)(Mr,{...n,tuning:e?.latent?.tuning??ne,onTuningChange:t?.latent?.onTuningChange}),renderQuickControls:({config:e,actions:t,t:n})=>{let r=e?.latent?.tuning??ne,i=n(Fr[r.displayMode]),a=n(Lr[r.colorSource]);return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(fe,{label:i,title:`${n(`options.latentDisplayMode`)}: ${i}`,onClick:()=>t?.latent?.onTuningChange?.({displayMode:ye(Pr,r.displayMode)})}),(0,B.jsx)(fe,{label:a,title:`${n(`options.latentColorSource`)}: ${a}`,onClick:()=>t?.latent?.onTuningChange?.({colorSource:ye(Ir,r.colorSource)})}),(0,B.jsx)(he,{active:r.overlayEnabled,label:n(`options.nomandBackgroundOverlay`),onToggle:()=>t?.latent?.onTuningChange?.({overlayEnabled:!r.overlayEnabled}),children:(0,B.jsx)(s,{size:14})})]})},resetSettings:e=>e?.latent?.onResetTuning?.()});function zr(){return(zr=Object.assign||function(e){for(var t=1;t<arguments.length;t++){var n=arguments[t];for(var r in n)Object.prototype.hasOwnProperty.call(n,r)&&(e[r]=n[r])}return e}).apply(this,arguments)}function Br(e,t){if(e==null)return{};var n,r,i={},a=Object.keys(e);for(r=0;r<a.length;r++)t.indexOf(n=a[r])>=0||(i[n]=e[n]);return i}function Vr(e){var t=(0,z.useRef)(e),n=(0,z.useRef)(function(e){t.current&&t.current(e)});return t.current=e,n.current}var Hr=function(e,t,n){return t===void 0&&(t=0),n===void 0&&(n=1),e>n?n:e<t?t:e},Ur=function(e){return`touches`in e},Wr=function(e){return e&&e.ownerDocument.defaultView||self},Gr=function(e,t,n){var r=e.getBoundingClientRect(),i=Ur(t)?function(e,t){for(var n=0;n<e.length;n++)if(e[n].identifier===t)return e[n];return e[0]}(t.touches,n):t;return{left:Hr((i.pageX-(r.left+Wr(e).pageXOffset))/r.width),top:Hr((i.pageY-(r.top+Wr(e).pageYOffset))/r.height)}},Kr=function(e){!Ur(e)&&e.preventDefault()},qr=z.memo(function(e){var t=e.onMove,n=e.onKey,r=e.onEnd,i=Br(e,[`onMove`,`onKey`,`onEnd`]),a=(0,z.useRef)(null),o=Vr(t),s=Vr(n),c=Vr(r),l=(0,z.useRef)(null),u=(0,z.useRef)(!1),d=(0,z.useMemo)(function(){var e=function(e){Kr(e),(Ur(e)?e.touches.length>0:e.buttons>0)&&a.current?o(Gr(a.current,e,l.current)):(n(!1),c())},t=function(){n(!1),c()};function n(n){var r=u.current,i=Wr(a.current),o=n?i.addEventListener:i.removeEventListener;o(r?`touchmove`:`mousemove`,e),o(r?`touchend`:`mouseup`,t)}return[function(e){var t=e.nativeEvent,r=a.current;if(r&&(Kr(t),!function(e,t){return t&&!Ur(e)}(t,u.current)&&r)){if(Ur(t)){u.current=!0;var i=t.changedTouches||[];i.length&&(l.current=i[0].identifier)}r.focus(),o(Gr(r,t,l.current)),n(!0)}},function(e){var t=e.which||e.keyCode;t<37||t>40||(e.preventDefault(),s({left:t===39?.05:t===37?-.05:0,top:t===40?.05:t===38?-.05:0}))},function(e){var t=e.which||e.keyCode;t>=37&&t<=40&&c()},n]},[s,o,c]),f=d[0],p=d[1],m=d[2],h=d[3];return(0,z.useEffect)(function(){return h},[h]),z.createElement(`div`,zr({},i,{onTouchStart:f,onMouseDown:f,className:`react-colorful__interactive`,ref:a,onKeyDown:p,onKeyUp:m,tabIndex:0,role:`slider`}))}),Jr=function(e){return e.filter(Boolean).join(` `)},Yr=function(e){var t=e.color,n=e.left,r=e.top,i=r===void 0?.5:r,a=Jr([`react-colorful__pointer`,e.className]);return z.createElement(`div`,{className:a,style:{top:100*i+`%`,left:100*n+`%`}},z.createElement(`div`,{className:`react-colorful__pointer-fill`,style:{backgroundColor:t}}))},J=function(e,t,n){return t===void 0&&(t=0),n===void 0&&(n=10**t),Math.round(n*e)/n},Xr=function(e){return ii(Zr(e))},Zr=function(e){return e[0]===`#`&&(e=e.substring(1)),e.length<6?{r:parseInt(e[0]+e[0],16),g:parseInt(e[1]+e[1],16),b:parseInt(e[2]+e[2],16),a:e.length===4?J(parseInt(e[3]+e[3],16)/255,2):1}:{r:parseInt(e.substring(0,2),16),g:parseInt(e.substring(2,4),16),b:parseInt(e.substring(4,6),16),a:e.length===8?J(parseInt(e.substring(6,8),16)/255,2):1}},Qr=function(e){return ri(ti(e))},$r=function(e){var t=e.s,n=e.v,r=e.a,i=(200-t)*n/100;return{h:J(e.h),s:J(i>0&&i<200?t*n/100/(i<=100?i:200-i)*100:0),l:J(i/2),a:J(r,2)}},ei=function(e){var t=$r(e);return`hsl(`+t.h+`, `+t.s+`%, `+t.l+`%)`},ti=function(e){var t=e.h,n=e.s,r=e.v,i=e.a;t=t/360*6,n/=100,r/=100;var a=Math.floor(t),o=r*(1-n),s=r*(1-(t-a)*n),c=r*(1-(1-t+a)*n),l=a%6;return{r:J(255*[r,s,o,o,c,r][l]),g:J(255*[c,r,r,s,o,o][l]),b:J(255*[o,o,c,r,r,s][l]),a:J(i,2)}},ni=function(e){var t=e.toString(16);return t.length<2?`0`+t:t},ri=function(e){var t=e.r,n=e.g,r=e.b,i=e.a,a=i<1?ni(J(255*i)):``;return`#`+ni(t)+ni(n)+ni(r)+a},ii=function(e){var t=e.r,n=e.g,r=e.b,i=e.a,a=Math.max(t,n,r),o=a-Math.min(t,n,r),s=o?a===t?(n-r)/o:a===n?2+(r-t)/o:4+(t-n)/o:0;return{h:60*(s<0?s+6:s),s:a?o/a*100:0,v:a/255*100,a:i}},ai=z.memo(function(e){var t=e.hue,n=e.onChange,r=e.onChangeEnd,i=Jr([`react-colorful__hue`,e.className]);return z.createElement(`div`,{className:i},z.createElement(qr,{onMove:function(e){n({h:360*e.left})},onKey:function(e){n({h:Hr(t+360*e.left,0,360)})},onEnd:r,"aria-label":`Hue`,"aria-valuenow":J(t),"aria-valuemax":`360`,"aria-valuemin":`0`},z.createElement(Yr,{className:`react-colorful__hue-pointer`,left:t/360,color:ei({h:t,s:100,v:100,a:1})})))}),oi=z.memo(function(e){var t=e.hsva,n=e.onChange,r=e.onChangeEnd,i={backgroundColor:ei({h:t.h,s:100,v:100,a:1})};return z.createElement(`div`,{className:`react-colorful__saturation`,style:i},z.createElement(qr,{onMove:function(e){n({s:100*e.left,v:100-100*e.top})},onKey:function(e){n({s:Hr(t.s+100*e.left,0,100),v:Hr(t.v-100*e.top,0,100)})},onEnd:r,"aria-label":`Color`,"aria-valuetext":`Saturation `+J(t.s)+`%, Brightness `+J(t.v)+`%`},z.createElement(Yr,{className:`react-colorful__saturation-pointer`,top:1-t.v/100,left:t.s/100,color:ei(t)})))}),si=function(e,t){if(e===t)return!0;for(var n in e)if(e[n]!==t[n])return!1;return!0},ci=function(e,t){return e.toLowerCase()===t.toLowerCase()||si(Zr(e),Zr(t))};function li(e,t,n,r){var i=Vr(n),a=Vr(r),o=(0,z.useState)(function(){return e.toHsva(t)}),s=o[0],c=o[1],l=(0,z.useRef)({color:t,hsva:s}),u=(0,z.useRef)(!1);return(0,z.useEffect)(function(){if(!e.equal(t,l.current.color)){var n=e.toHsva(t);l.current={hsva:n,color:t},c(n),u.current=!1}},[t,e]),(0,z.useEffect)(function(){var t;si(s,l.current.hsva)||e.equal(t=e.fromHsva(s),l.current.color)||(l.current={hsva:s,color:t},i(t),u.current=!0)},[s,e,i]),[s,(0,z.useCallback)(function(e){c(function(t){return Object.assign({},t,e)})},[]),(0,z.useCallback)(function(){u.current&&(u.current=!1,a(l.current.color))},[a])]}var ui=typeof window<`u`?z.useLayoutEffect:z.useEffect,di=function(){return typeof __webpack_nonce__<`u`?__webpack_nonce__:void 0},fi=new WeakMap,pi=function(e){ui(function(){var t=e.current;if(typeof document<`u`&&t){var n=t.getRootNode?t.getRootNode():t.ownerDocument,r=n&&(`head`in n||`host`in n)?n:t.ownerDocument;if(!fi.has(r)){var i=`head`in r?r.head:r,a=(i.ownerDocument||document).createElement(`style`);a.innerHTML=`.react-colorful{position:relative;display:flex;flex-direction:column;width:200px;height:200px;-webkit-user-select:none;-moz-user-select:none;-ms-user-select:none;user-select:none;cursor:default}.react-colorful__saturation{position:relative;flex-grow:1;border-color:transparent;border-bottom:12px solid #000;border-radius:8px 8px 0 0;background-image:linear-gradient(0deg,#000,transparent),linear-gradient(90deg,#fff,hsla(0,0%,100%,0))}.react-colorful__alpha-gradient,.react-colorful__pointer-fill{content:"";position:absolute;left:0;top:0;right:0;bottom:0;pointer-events:none;border-radius:inherit}.react-colorful__alpha-gradient,.react-colorful__saturation{box-shadow:inset 0 0 0 1px rgba(0,0,0,.05)}.react-colorful__alpha,.react-colorful__hue{position:relative;height:24px}.react-colorful__hue{background:linear-gradient(90deg,red 0,#ff0 17%,#0f0 33%,#0ff 50%,#00f 67%,#f0f 83%,red)}.react-colorful__last-control{border-radius:0 0 8px 8px}.react-colorful__interactive{position:absolute;left:0;top:0;right:0;bottom:0;border-radius:inherit;outline:none;touch-action:none}.react-colorful__pointer{position:absolute;z-index:1;box-sizing:border-box;width:28px;height:28px;transform:translate(-50%,-50%);background-color:#fff;border:2px solid #fff;border-radius:50%;box-shadow:0 2px 4px rgba(0,0,0,.2)}.react-colorful__interactive:focus .react-colorful__pointer{transform:translate(-50%,-50%) scale(1.1)}.react-colorful__alpha,.react-colorful__alpha-pointer{background-color:#fff;background-image:url('data:image/svg+xml;charset=utf-8,<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill-opacity=".05"><path d="M8 0h8v8H8zM0 8h8v8H0z"/></svg>')}.react-colorful__saturation-pointer{z-index:3}.react-colorful__hue-pointer{z-index:2}`;var o=di();o&&a.setAttribute(`nonce`,o),fi.set(r,a),i.appendChild(a)}}},[])},mi=function(e){var t=e.className,n=e.colorModel,r=e.color,i=r===void 0?n.defaultColor:r,a=e.onChange,o=e.onChangeEnd,s=Br(e,[`className`,`colorModel`,`color`,`onChange`,`onChangeEnd`]),c=(0,z.useRef)(null);pi(c);var l=li(n,i,a,o),u=l[0],d=l[1],f=l[2],p=Jr([`react-colorful`,t]);return z.createElement(`div`,zr({},s,{ref:c,className:p}),z.createElement(oi,{hsva:u,onChange:d,onChangeEnd:f}),z.createElement(ai,{hue:u.h,onChange:d,onChangeEnd:f,className:`react-colorful__last-control`}))},hi={defaultColor:`000`,toHsva:Xr,fromHsva:function(e){return Qr({h:e.h,s:e.s,v:e.v,a:1})},equal:ci},gi=function(e){return z.createElement(mi,zr({},e,{colorModel:hi}))},_i={id:`bg-monet-source`,titleKey:`options.monetGroupBackgroundSource`},vi={id:`bg-monet-layout`,titleKey:`options.monetGroupLayoutPosition`},yi={id:`bg-monet-filters`,titleKey:`options.monetGroupFiltersPostProcessing`},bi={id:`bg-monet-tint`,titleKey:`options.monetGroupColorTintWash`},xi=(e,t,n,r)=>Number.isFinite(e)?Math.min(n,Math.max(t,e)):r,Si=e=>{let t=e.trim().replace(/^#/,``);return/^[0-9a-fA-F]{6}$/.test(t)?`#${t.toLowerCase()}`:null},Ci=e=>(0,B.jsx)(`span`,{className:`absolute inset-0`,style:{backgroundImage:e===`full-overlay`?`linear-gradient(var(--st-t3), var(--st-t3))`:`linear-gradient(90deg, var(--st-t3) 30%, transparent 62%)`}}),wi=({t:e,tuning:t=A,onTuningChange:n,monetBackgroundImage:r,onUploadMonetBackgroundImage:i,onClearMonetBackgroundImage:a,isLoadingMonetBackgroundImage:o=!1,onSliderPointerDown:s,onSliderCommit:c})=>{let l=(0,z.useRef)(null),[u,d]=(0,z.useState)(null),f={backgroundSource:t.backgroundSource??A.backgroundSource,backgroundLayout:t.backgroundLayout??A.backgroundLayout,backgroundBlurPx:xi(t.backgroundBlurPx??A.backgroundBlurPx,0,60,A.backgroundBlurPx),backgroundOverlayOpacity:xi(t.backgroundOverlayOpacity??A.backgroundOverlayOpacity,0,1,A.backgroundOverlayOpacity),backgroundGrayscale:xi(t.backgroundGrayscale??A.backgroundGrayscale,0,1,A.backgroundGrayscale),backgroundSaturation:xi(t.backgroundSaturation??A.backgroundSaturation,0,2,A.backgroundSaturation),backgroundWash:xi(t.backgroundWash??A.backgroundWash,0,1,A.backgroundWash),backgroundHalfPaneOffsetX:xi(t.backgroundHalfPaneOffsetX??A.backgroundHalfPaneOffsetX,-40,40,A.backgroundHalfPaneOffsetX),backgroundWashColorMode:t.backgroundWashColorMode??A.backgroundWashColorMode,backgroundWashCustomColor:Si(t.backgroundWashCustomColor)??A.backgroundWashCustomColor,backgroundDriftEnabled:t.backgroundDriftEnabled??A.backgroundDriftEnabled,backgroundDriftStrength:xi(t.backgroundDriftStrength??A.backgroundDriftStrength,0,1,A.backgroundDriftStrength),backgroundStreaksEnabled:t.backgroundStreaksEnabled??A.backgroundStreaksEnabled},p={onDragStart:s,onDragEnd:c},m=async t=>{let r=Array.from(t.target.files??[]);if(t.target.value=``,d(null),!r.length||!i)return;let a=await i(r);a.ok?(n?.({backgroundSource:`uploaded-global`}),d(r[0].name)):d(a.error||e(`options.monetUploadBackground`))};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsxs)(P,{def:_i,children:[(0,B.jsx)(M,{label:e(`options.monetBackgroundSource`),children:(0,B.jsx)(me,{value:f.backgroundSource,options:[{value:`cover-derived`,label:e(`options.monetBackgroundSourceCover`)},{value:`uploaded-global`,label:e(`options.monetBackgroundSourceUploaded`),disabled:!r&&!o}],onChange:e=>n?.({backgroundSource:e})})}),(0,B.jsxs)(M,{label:e(`options.monetUploadBackground`),hint:u||r?.name||`-`,children:[(0,B.jsx)(xe,{icon:Oe,onClick:()=>l.current?.click(),disabled:o||!i,children:e(`options.monetUploadBackground`)}),(0,B.jsx)(xe,{icon:Fe,onClick:()=>void a?.(),disabled:!r||!a,children:e(`options.monetClearBackground`)}),(0,B.jsx)(`input`,{ref:l,type:`file`,accept:`.png,.jpg,.jpeg,.gif,.webp,.svg,image/*`,className:`hidden`,onChange:e=>void m(e)})]})]}),(0,B.jsxs)(P,{def:vi,children:[(0,B.jsx)(M,{label:e(`options.monetBackgroundLayout`),below:(0,B.jsx)(de,{className:`-mx-4`,columns:4,label:e(`options.monetBackgroundLayout`),value:f.backgroundLayout,options:[{value:`half-pane-gradient`,label:e(`options.monetLayoutHalfPane`)},{value:`full-overlay`,label:e(`options.monetLayoutFullOverlay`)}],picture:Ci,onChange:e=>n?.({backgroundLayout:e})})}),(0,B.jsx)(be,{when:f.backgroundLayout===`half-pane-gradient`,children:(0,B.jsx)(F,{...p,sub:!0,label:e(`options.monetHalfPaneOffsetX`),value:f.backgroundHalfPaneOffsetX,min:-40,max:40,step:2,format:e=>`${Math.round(e)}%`,onChange:e=>n?.({backgroundHalfPaneOffsetX:e})})}),(0,B.jsx)(N,{label:e(`options.monetBackgroundDriftEnabled`),note:e(`options.monetBackgroundDriftEnabledDesc`),checked:f.backgroundDriftEnabled,onChange:e=>n?.({backgroundDriftEnabled:e})}),(0,B.jsx)(be,{when:f.backgroundDriftEnabled,children:(0,B.jsx)(F,{...p,sub:!0,label:e(`options.monetBackgroundDriftStrength`),value:f.backgroundDriftStrength,min:0,max:1,step:.05,format:I,onChange:e=>n?.({backgroundDriftStrength:e})})})]}),(0,B.jsxs)(P,{def:yi,children:[(0,B.jsx)(F,{...p,label:e(`options.monetBackgroundBlur`),value:f.backgroundBlurPx,min:0,max:60,step:2,format:e=>`${Math.round(e)}px`,onChange:e=>n?.({backgroundBlurPx:e})}),(0,B.jsx)(F,{...p,label:e(`options.monetBackgroundSaturation`),value:f.backgroundSaturation,min:0,max:2,step:.05,format:I,onChange:e=>n?.({backgroundSaturation:e})}),(0,B.jsx)(F,{...p,label:e(`options.monetBackgroundGrayscale`),value:f.backgroundGrayscale,min:0,max:1,step:.02,format:I,onChange:e=>n?.({backgroundGrayscale:e})})]}),(0,B.jsxs)(P,{def:bi,children:[(0,B.jsx)(F,{...p,label:e(`options.monetBackgroundOverlayOpacity`),value:f.backgroundOverlayOpacity,min:0,max:1,step:.02,format:I,onChange:e=>n?.({backgroundOverlayOpacity:e})}),(0,B.jsx)(F,{...p,label:e(`options.monetBackgroundWash`),value:f.backgroundWash,min:0,max:1,step:.02,format:I,onChange:e=>n?.({backgroundWash:e})}),(0,B.jsx)(N,{label:e(`options.monetBackgroundStreaksEnabled`),note:e(`options.monetBackgroundStreaksEnabledDesc`),checked:f.backgroundStreaksEnabled,onChange:e=>n?.({backgroundStreaksEnabled:e})}),(0,B.jsx)(M,{label:e(`options.monetBackgroundWashColorMode`),children:(0,B.jsx)(me,{value:f.backgroundWashColorMode,options:[{value:`theme`,label:e(`options.monetBackgroundWashTheme`)},{value:`custom`,label:e(`options.monetBackgroundWashCustom`)}],onChange:e=>n?.({backgroundWashColorMode:e})})}),(0,B.jsx)(be,{when:f.backgroundWashColorMode===`custom`,children:(0,B.jsxs)(M,{sub:!0,label:e(`options.monetBackgroundWashCustomColor`),below:(0,B.jsx)(gi,{color:f.backgroundWashCustomColor,onChange:e=>n?.({backgroundWashCustomColor:e}),style:{width:`100%`,height:180}}),children:[(0,B.jsx)(`span`,{className:`h-4 w-4 rounded-full shadow-[0_0_0_1px_var(--st-line)]`,style:{backgroundColor:f.backgroundWashCustomColor}}),(0,B.jsx)(pe,{children:f.backgroundWashCustomColor.toUpperCase()})]})})]})]})},Ti=new Map,Ei=(e,t,n)=>Math.min(n,Math.max(t,e)),Di=({coverUrl:e,monetBackgroundImage:t,tuning:n})=>n.backgroundSource===`uploaded-global`?t?.url??e??null:e??t?.url??null,Oi=async e=>{let t=new Image;!e.startsWith(`blob:`)&&!e.startsWith(`data:`)&&(t.crossOrigin=`anonymous`),t.decoding=`async`;let n=new Promise((n,r)=>{t.onload=()=>n(),t.onerror=()=>r(Error(`Failed to load image: ${e}`))});t.src=e;try{await t.decode()}catch{await n}return t},ki=({coverUrl:e,monetBackgroundImage:t,theme:n,tuning:r})=>JSON.stringify({sourceUrl:Di({coverUrl:e,monetBackgroundImage:t,tuning:r}),uploadedId:r.backgroundSource===`uploaded-global`?t?.id??null:null,theme:{backgroundColor:n.backgroundColor,primaryColor:n.primaryColor,accentColor:n.accentColor},tuning:{backgroundSource:r.backgroundSource,backgroundBlurPx:r.backgroundBlurPx,backgroundOverlayOpacity:r.backgroundOverlayOpacity,backgroundGrayscale:r.backgroundGrayscale,backgroundSaturation:r.backgroundSaturation,backgroundWash:r.backgroundWash,backgroundWashColorMode:r.backgroundWashColorMode,backgroundWashCustomColor:r.backgroundWashCustomColor,backgroundStreaksEnabled:r.backgroundStreaksEnabled}}),Ai=null,ji=()=>{if(Ai!==null)return Ai;if(typeof document>`u`)return!1;try{let e=document.createElement(`canvas`);e.width=2,e.height=2;let t=e.getContext(`2d`);return!t||typeof t.filter!=`string`?(Ai=!1,!1):(t.fillStyle=`#000000`,t.fillRect(0,0,2,2),t.filter=`blur(1px)`,t.fillStyle=`#ffffff`,t.fillRect(0,0,1,1),Ai=t.getImageData(1,1,1,1).data[0]>0,Ai)}catch{return Ai=!1,!1}},Mi=null,Ni=0,Pi=null,Fi=[],Ii=()=>{for(;!Pi&&Fi.length>0;){let e=Fi.shift();if(!e.wanted()){e.request.image.close(),e.settle(void 0);continue}let t=Ni+=1;Pi={...e,id:t};try{Ri().postMessage({...e.request,id:t},{transfer:[e.request.image]})}catch{Pi=null,e.request.image.close(),e.settle(null)}}},Li=e=>{let t=Pi;Pi=null,t?.settle(e),Ii()},Ri=()=>{if(Mi)return Mi;let e=new Worker(new URL(new URL(`monetBackground.worker-BdbhyxNv.js`,import.meta.url).href,``+import.meta.url),{type:`module`});return e.onmessage=e=>{e.data.id===Pi?.id&&(`error`in e.data&&console.warn(`[MonetBackground] The worker could not paint the picture:`,e.data.error),Li(`picture`in e.data?e.data.picture:null))},e.onerror=()=>{e.terminate(),Mi=null,Li(null)},Mi=e,e},zi=(e,t)=>new Promise(n=>{Fi.push({request:e,wanted:t,settle:n}),Ii()}),Bi=async({coverUrl:e,monetBackgroundImage:t,theme:n,tuning:r},i)=>{let a=Di({coverUrl:e,monetBackgroundImage:t,tuning:r});if(!a)return null;let o=await zi({image:await createImageBitmap(await Oi(a)),colors:{backgroundColor:n.backgroundColor,primaryColor:n.primaryColor,accentColor:n.accentColor},tuning:r,blurPx:ji()?Ei(r.backgroundBlurPx,0,60):null},i);if(!o)return o;let s=URL.createObjectURL(o),c=new Image;c.src=s;try{await c.decode()}catch(e){throw URL.revokeObjectURL(s),e}return s},Vi=e=>{let t=ki(e),n=Ti.get(t);if(!n){let r={url:Promise.resolve(null),holders:0},i=()=>r.holders>0||(Ti.get(t)===r&&Ti.delete(t),!1),a=()=>{Ti.get(t)===r&&Ti.delete(t)};r.url=Bi(e,i).then(e=>(e===null&&a(),e??null),e=>(console.warn(`[MonetBackground] The picture could not be made:`,e),a(),null)),Ti.set(t,r),n=r}let r=n;r.holders+=1;let i=!1;return{url:r.url,release:()=>{i||(i=!0,--r.holders)}}},Hi=240,Ui=76,Wi=156,Gi=3.4,Ki=.035,qi=.01,Ji=12.9898,Yi=78.233,Xi=39.425,Zi=(e,t)=>(e%t+t)%t,Qi=(e,t)=>{let n=Math.sin(e*127.1+t*311.7)*43758.5453;return n-Math.floor(n)},$i=e=>e*e*(3-2*e),ea=(e,t,n)=>{let r=Math.floor(e),i=Qi(Zi(r,t),n);return i+(Qi(Zi(r+1,t),n)-i)*$i(e-r)},ta=(e,t)=>{let n=ea(e,Ui,t),r=ea(e*2,152,t+17.31);return(n*.68+r*.32)*2-1},na=e=>{let t=e.reduce((e,t)=>Math.max(e,Math.abs(t)),0);return t>0?e.map(e=>e/t):e},ra=e=>{let t=Math.min(1,Math.max(0,e)),n=Gi*t,r=1+n/100*2+qi,i=Ki*t,a=[],o=[],s=[];for(let e=0;e<=Wi;e+=1){let t=Ui*e/Wi;a.push(ta(t,Ji)),o.push(ta(t,Yi)),s.push(ta(t,Xi))}let c=na(a),l=na(o),u=na(s);return{keyframes:c.map((e,t)=>({transform:`translate3d(${(e*n).toFixed(4)}%, ${(l[t]*n).toFixed(4)}%, 0) scale(${(r+i*((u[t]+1)/2)).toFixed(5)})`})),durationMs:Hi*1e3,maxTravelPercent:n,minScale:r}},ia=180,aa=(e,t,n)=>Math.min(n,Math.max(t,e)),oa=(e,t,n,r)=>{(0,z.useEffect)(()=>{let i=e.current;if(!i||!t||n<=0||typeof i.animate!=`function`||r)return;let a=ra(n),o=i.animate(a.keyframes,{duration:a.durationMs,iterations:1/0,easing:`linear`});return()=>o.cancel()},[t,e,n,r])},sa=(e,t,n)=>n.backgroundSource===`uploaded-global`?t?.url??e??null:e??t?.url??null,ca=({coverUrl:e,monetBackgroundImage:t,theme:n,isDaylight:r=!1,tuning:i=A,transparentBackground:a=!1,staticMode:o=!1})=>{let[s,c]=(0,z.useState)(null),[l,u]=(0,z.useState)(!1),d=sa(e,t,i),f=Et(),[p,m]=(0,z.useState)(null),g=(0,z.useRef)(null),_=(0,z.useMemo)(()=>`linear-gradient(135deg, ${j(n.accentColor,.22)}, ${j(n.backgroundColor,.96)} 50%, ${j(n.primaryColor,.18)})`,[n]),v=(0,z.useMemo)(()=>`linear-gradient(90deg, ${j(n.backgroundColor,.18)} 0%, ${j(n.backgroundColor,.32)} 34%, ${j(n.backgroundColor,.66)} 70%, ${j(n.backgroundColor,.82)} 100%)`,[n]),y=(0,z.useMemo)(()=>ki({coverUrl:e,monetBackgroundImage:t,theme:n,tuning:i}),[e,t,n,i]);(0,z.useEffect)(()=>{let r=!1,o;if(!d||a)return c(null),u(!1),f(),()=>{r=!0};u(!0);let s={coverUrl:e,monetBackgroundImage:t,theme:n,tuning:i},l=d===g.current?null:Vi(s),p=null;return o=window.setTimeout(()=>{p=Vi(s),p.url.then(e=>{r||(c(t=>t===e?t:e),u(!1),g.current=d,e&&m(t=>t??e),f())})},ia),()=>{r=!0,o!==void 0&&window.clearTimeout(o),l?.release(),p?.release()}},[y,d,a,f]);let x=(0,z.useRef)(null),C=aa(i.backgroundDriftStrength??0,0,1),w=!!i.backgroundDriftEnabled&&!o&&C>0;oa(x,w,C,b(`monetBackground`));let T=(0,z.useMemo)(()=>w?{willChange:`transform`}:void 0,[w]),E=(0,z.useMemo)(()=>ji(),[])?0:i.backgroundBlurPx,ee=(0,z.useMemo)(()=>E<=0?{}:{filter:`blur(${E}px)`,WebkitFilter:`blur(${E}px)`,transform:`scale(1.1) translateZ(0)`},[E]);if(a)return null;let D=s?`url(${s})`:d?`linear-gradient(135deg, ${j(n.accentColor,.2)}, ${j(n.backgroundColor,.78)}), url(${d})`:_,O=l?{[wt]:``}:{},k=s||d||`fallback`,te=k!==p&&{opacity:0};if(i.backgroundLayout===`full-overlay`)return(0,B.jsxs)(`div`,{className:`absolute inset-0 z-0 overflow-hidden`,...O,children:[(0,B.jsx)(`div`,{ref:x,className:`absolute inset-0`,style:T,children:(0,B.jsx)(h,{initial:!1,children:(0,B.jsx)(S.div,{initial:te,animate:{opacity:1},exit:{opacity:0},transition:{duration:.8,ease:`easeInOut`},className:`absolute inset-0`,style:{backgroundColor:n.backgroundColor,backgroundImage:D,backgroundSize:`cover`,backgroundPosition:`center`,...ee}},k)})}),(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{background:v}})]});let ne=(r?.7:.3)+aa(i.backgroundOverlayOpacity,0,1)*.16,re=aa(50+i.backgroundHalfPaneOffsetX,10,90);return(0,B.jsxs)(`div`,{className:`absolute inset-0 z-0 overflow-hidden`,...O,children:[(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{backgroundColor:n.backgroundColor,backgroundImage:_}}),(0,B.jsx)(h,{initial:!1,children:s||d?(0,B.jsx)(`div`,{className:`absolute inset-y-0 left-0 w-[72%] sm:w-[68%] lg:w-[60%] overflow-hidden`,style:{WebkitMaskImage:`linear-gradient(90deg, rgba(0,0,0,1) 0%, rgba(0,0,0,0.94) 48%, rgba(0,0,0,0.46) 74%, rgba(0,0,0,0) 100%)`,maskImage:`linear-gradient(90deg, rgba(0,0,0,1) 0%, rgba(0,0,0,0.94) 48%, rgba(0,0,0,0.46) 74%, rgba(0,0,0,0) 100%)`},children:(0,B.jsx)(`div`,{ref:x,className:`absolute inset-0`,style:T,children:(0,B.jsx)(S.div,{initial:te,animate:{opacity:ne},exit:{opacity:0},transition:{duration:.8,ease:`easeInOut`},className:`absolute inset-0`,style:{backgroundImage:D,backgroundRepeat:`no-repeat`,backgroundSize:`cover`,backgroundPosition:`${re}% center`,...ee}},k)})}):null}),(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{background:`linear-gradient(90deg, ${j(n.backgroundColor,.14)} 0%, ${j(n.backgroundColor,.28)} 28%, ${j(n.backgroundColor,.62)} 64%, ${j(n.backgroundColor,.86)} 100%)`}}),(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{backgroundImage:`radial-gradient(circle at 18% 34%, ${j(n.accentColor,.18)}, transparent 36%)`,backgroundSize:`cover`,backgroundPosition:`center`}}),(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{background:v}})]})},la=e({default:()=>fa}),ua={"cover-derived":`options.monetBackgroundSourceCover`,"uploaded-global":`options.monetBackgroundSourceUploaded`},da=e=>e&&D(e),fa=bt({mode:`monet`,order:20,labelKey:`options.visualizerBackgroundModeMonet`,labelFallback:`Monet`,glyph:(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`rect`,{x:`3.5`,y:`4.5`,width:`17`,height:`15`,rx:`2`}),(0,B.jsx)(`path`,{d:`M20.5 8.5L8 19.5`,opacity:`0.55`})]}),song:({config:e,coverUrl:t})=>[sa(da(t),e?.customImage,e?.monet?.tuning??A)],render:({config:e,coverUrl:t,theme:n,isDaylight:r,staticMode:i})=>(0,B.jsx)(ca,{coverUrl:da(t),monetBackgroundImage:e?.customImage,theme:n,isDaylight:r,tuning:e?.monet?.tuning,transparentBackground:e?.transparent,staticMode:i}),renderSettingsPanel:({config:e,actions:t,t:n,onSliderPointerDown:r,onSliderCommit:i})=>(0,B.jsx)(wi,{t:n,tuning:e?.monet?.tuning??A,onTuningChange:t?.monet?.onTuningChange,monetBackgroundImage:e?.customImage,onUploadMonetBackgroundImage:t?.customImage?.onUpload,onClearMonetBackgroundImage:t?.customImage?.onClear,isLoadingMonetBackgroundImage:t?.customImage?.isLoading,onSliderPointerDown:r,onSliderCommit:i}),renderQuickControls:({config:e,actions:t,t:n})=>{let r=e?.monet?.tuning??A,a=r.backgroundLayout===`full-overlay`,o=n(a?`options.monetLayoutFullOverlay`:`options.monetLayoutHalfPane`),s=e=>t?.monet?.onTuningChange?.(e),l=r.backgroundSource,u=n(ua[l]),d=!!e?.customImage;return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(fe,{label:o,title:`${n(`options.monetBackgroundLayout`)}: ${o}`,onClick:()=>s({backgroundLayout:a?`half-pane-gradient`:`full-overlay`})}),(0,B.jsx)(fe,{label:u,title:`${n(`options.monetBackgroundSource`)}: ${u}`,disabled:!d&&l===`cover-derived`,onClick:()=>s({backgroundSource:d&&l===`cover-derived`?`uploaded-global`:`cover-derived`})}),(0,B.jsx)(he,{active:r.backgroundStreaksEnabled,label:n(`options.monetBackgroundStreaksEnabled`),onToggle:()=>s({backgroundStreaksEnabled:!r.backgroundStreaksEnabled}),children:(0,B.jsx)(i,{size:14})}),(0,B.jsx)(he,{active:r.backgroundDriftEnabled,label:n(`options.monetBackgroundDriftEnabled`),onToggle:()=>s({backgroundDriftEnabled:!r.backgroundDriftEnabled}),children:(0,B.jsx)(c,{size:14})})]})},resetSettings:e=>e?.monet?.onResetTuning?.()}),pa=1.8,ma=.01,ha=16/9,ga={fiberSize:.2,crumples:.35,crumpleSize:.35,folds:.65,foldCount:5,drops:.2,seed:5.8},_a={perspective:.4,count:20,focusCenter:.55,focusEdges:.8,swirl:.08,lensCircle:.1},va=e=>Math.min(1,Math.max(0,e)),ya=e=>Math.min(pa,Math.max(1,e)),ba=e=>e<=1?1:ya(e+ma),xa=e=>ba(1/(1-2*Math.min(Math.max(e,0),.45))),Sa=(e,t,n)=>n&&!t?!e:e,Ca=(e,t,n)=>Sa(!e,t,n),wa=(e,t)=>{let{folds:n,crumples:r,drops:i}=ga;return xa(.02*(2*n+1.5*r+.2*i+.75*va(e)+.1*va(t)))},Ta=(e,t)=>{let n=.5*Math.hypot(ha,1),r=va(t),i=.7*r**(1.3+2.7*r)*(1-_a.focusEdges),a=Math.max(.35,1-i/n);if(e<=0)return ba(1/a);let o=Math.min(e,1)*1.4,s=e=>{let t=2*n/e;return Math.tan(t*o)/Math.tan(o)/t},c=Math.max(1,2*n*o/1.45);if(c>=pa||s(pa)>pa*a)return pa;if(c===1&&s(1)<=a)return ba(1/a);let l=pa;for(let e=0;e<32;e+=1){let e=(c+l)/2;s(e)>e*a?c=e:l=e}return ba(l)},Ea=(e,t)=>{let n=Et();(0,z.useEffect)(()=>{if(t===null){n();return}let r=0,i=()=>{r=requestAnimationFrame(e.current?.paperShaderMount?n:i)};return i(),()=>cancelAnimationFrame(r)},[e,t,n])},Da=(e,t,n)=>n.imageSource===`uploaded-global`?t?.url??e:e??t?.url,Oa=z.memo(({coverUrl:e,monetBackgroundImage:t,tuning:n,theme:r,isDaylight:i})=>{let a={...ie,...n},o=Da(e,t,a),s=(0,z.useRef)(null);return Ea(s,o?`${o}:${a.effect}`:null),o?(0,B.jsxs)(`div`,{className:`absolute inset-0 z-0 overflow-hidden`,style:{backgroundColor:r.backgroundColor,pointerEvents:`none`},children:[(()=>{let e={width:`100%`,height:`100%`,ref:s,image:o,fit:`cover`,minPixelRatio:1,maxPixelCount:2073600,webGlContextAttributes:Rn,style:{width:`100%`,height:`100%`}};switch(a.effect){case`fluted-glass`:return(0,B.jsx)(gt,{...e,colorBack:r.backgroundColor,colorShadow:r.secondaryColor,colorHighlight:r.primaryColor,shadows:.25,size:a.flutedGlassSize,distortion:a.flutedGlassDistortion,blur:a.flutedGlassBlur,shape:`lines`,distortionShape:`prism`,highlights:.1,edges:.25},`${o}:fluted-glass`);case`paper-texture`:return(0,B.jsx)(ht,{...e,...ga,colorFront:r.accentColor,colorBack:r.backgroundColor,contrast:a.paperTextureContrast,roughness:a.paperTextureRoughness,fiber:a.paperTextureFiber,scale:wa(a.paperTextureRoughness,a.paperTextureFiber)},`${o}:paper-texture`);case`halftone-dots`:return(0,B.jsx)(yt,{...e,colorBack:r.backgroundColor,colorFront:r.accentColor,size:a.halftoneDotsSize,radius:a.halftoneDotsRadius,contrast:a.halftoneDotsContrast,originalColors:a.halftoneDotsOriginalColors,inverted:Ca(a.halftoneDotsInverted,a.halftoneDotsOriginalColors,i),grid:`hex`,type:`gooey`,grainMixer:.12,grainOverlay:.06,grainSize:.5},`${o}:halftone-dots`);case`lens-distortion`:return(0,B.jsx)(vt,{...e,..._a,spread:a.lensDistortionSpread,dispersion:a.lensDistortionDispersion,lensBulge:a.lensDistortionBulge,scale:Ta(a.lensDistortionBulge,a.lensDistortionSpread)},`${o}:lens-distortion`);default:return(0,B.jsx)(_t,{...e,colorBack:r.backgroundColor,colorFront:r.accentColor,colorHighlight:r.primaryColor,originalColors:a.originalColors,inverted:Sa(a.inverted,a.originalColors,i),type:a.ditheringType,size:a.size,colorSteps:a.colorSteps},`${o}:dithering`)}})(),a.overlayEnabled&&a.overlayOpacity>0&&(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{backgroundColor:r.backgroundColor,opacity:a.overlayOpacity}})]}):(0,B.jsx)(`div`,{className:`absolute inset-0 z-0`,style:{backgroundColor:r.backgroundColor}})}),ka=[`2x2`,`4x4`,`8x8`],Aa=({t:e,tuning:t,onTuningChange:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a={onDragStart:r,onDragEnd:i};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(M,{label:e(`options.nomandBackgroundDitheringType`),children:(0,B.jsx)(me,{value:t.ditheringType,options:ka.map(e=>({value:e,label:e})),onChange:e=>n?.({ditheringType:e})})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundSize`),value:t.size,min:.5,max:20,step:.5,format:e=>e.toFixed(1),onChange:e=>n?.({size:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundColorSteps`),value:t.colorSteps,min:1,max:7,step:1,format:e=>String(Math.round(e)),onChange:e=>n?.({colorSteps:e})}),(0,B.jsx)(N,{label:e(`options.nomandBackgroundOriginalColors`),checked:t.originalColors,onChange:e=>n?.({originalColors:e})}),(0,B.jsx)(N,{label:e(`options.nomandBackgroundInverted`),checked:t.inverted,onChange:e=>n?.({inverted:e})})]})},ja=e=>e.toFixed(2),Ma=({t:e,tuning:t,onTuningChange:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a={onDragStart:r,onDragEnd:i};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundFlutedGlassSize`),value:t.flutedGlassSize,min:.1,max:1,step:.05,format:ja,onChange:e=>n?.({flutedGlassSize:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundFlutedGlassDistortion`),value:t.flutedGlassDistortion,min:0,max:1,step:.05,format:I,onChange:e=>n?.({flutedGlassDistortion:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundFlutedGlassBlur`),value:t.flutedGlassBlur,min:0,max:1,step:.01,format:I,onChange:e=>n?.({flutedGlassBlur:e})})]})},Na=({t:e,tuning:t,onTuningChange:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a={onDragStart:r,onDragEnd:i};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundHalftoneDotsSize`),value:t.halftoneDotsSize,min:.1,max:1,step:.05,format:ja,onChange:e=>n?.({halftoneDotsSize:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundHalftoneDotsRadius`),value:t.halftoneDotsRadius,min:.1,max:2,step:.05,format:ja,onChange:e=>n?.({halftoneDotsRadius:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundHalftoneDotsContrast`),value:t.halftoneDotsContrast,min:0,max:1,step:.05,format:I,onChange:e=>n?.({halftoneDotsContrast:e})}),(0,B.jsx)(N,{label:e(`options.nomandBackgroundOriginalColors`),checked:t.halftoneDotsOriginalColors,onChange:e=>n?.({halftoneDotsOriginalColors:e})}),(0,B.jsx)(N,{label:e(`options.nomandBackgroundInverted`),checked:t.halftoneDotsInverted,onChange:e=>n?.({halftoneDotsInverted:e})})]})},Pa=({t:e,tuning:t,onTuningChange:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a={onDragStart:r,onDragEnd:i};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundLensDistortionSpread`),value:t.lensDistortionSpread,min:0,max:1,step:.05,format:I,onChange:e=>n?.({lensDistortionSpread:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundLensDistortionBulge`),value:t.lensDistortionBulge,min:-1,max:1,step:.05,format:ja,onChange:e=>n?.({lensDistortionBulge:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundLensDistortionDispersion`),value:t.lensDistortionDispersion,min:0,max:1,step:.05,format:I,onChange:e=>n?.({lensDistortionDispersion:e})})]})},Fa=({t:e,tuning:t,onTuningChange:n,onSliderPointerDown:r,onSliderCommit:i})=>{let a={onDragStart:r,onDragEnd:i};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundPaperTextureContrast`),value:t.paperTextureContrast,min:0,max:1,step:.01,format:I,onChange:e=>n?.({paperTextureContrast:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundPaperTextureRoughness`),value:t.paperTextureRoughness,min:0,max:1,step:.01,format:I,onChange:e=>n?.({paperTextureRoughness:e})}),(0,B.jsx)(F,{...a,label:e(`options.nomandBackgroundPaperTextureFiber`),value:t.paperTextureFiber,min:0,max:1,step:.05,format:I,onChange:e=>n?.({paperTextureFiber:e})})]})},Ia={id:`bg-nomand-effect`,titleKey:`options.nomandBackgroundEffect`},La=[`dithering`,`fluted-glass`,`paper-texture`,`halftone-dots`,`lens-distortion`],Ra={dithering:`options.nomandBackgroundEffectDithering`,"fluted-glass":`options.nomandBackgroundEffectFlutedGlass`,"paper-texture":`options.nomandBackgroundEffectPaperTexture`,"halftone-dots":`options.nomandBackgroundEffectHalftoneDots`,"lens-distortion":`options.nomandBackgroundEffectLensDistortion`},za={dithering:{backgroundImage:`conic-gradient(var(--st-t2) 25%, transparent 0 50%, var(--st-t2) 0 75%, transparent 0)`,backgroundSize:`8px 8px`},"fluted-glass":{backgroundImage:`repeating-linear-gradient(90deg, transparent 0 2px, var(--st-t2) 5px, transparent 8px)`},"paper-texture":{backgroundImage:`repeating-linear-gradient(37deg, transparent 0 3px, var(--st-t3) 3px 4px), repeating-linear-gradient(-58deg, transparent 0 5px, var(--st-t3) 5px 6px)`},"halftone-dots":{backgroundImage:`radial-gradient(var(--st-t2) 32%, transparent 36%)`,backgroundSize:`8px 8px`},"lens-distortion":{backgroundImage:`radial-gradient(circle at 50% 50%, transparent 0 22%, var(--st-t2) 24% 28%, transparent 30% 46%, var(--st-t3) 48% 52%, transparent 54%)`}},Ba=e=>(0,B.jsx)(`span`,{className:`absolute inset-0`,style:za[e]}),Va=e=>{let{t,tuning:n}=e;return(0,B.jsxs)(P,{def:Ia,children:[(0,B.jsx)(M,{below:(0,B.jsx)(de,{className:`-mx-4`,columns:3,label:t(`options.nomandBackgroundEffect`),value:n.effect,options:La.map(e=>({value:e,label:t(Ra[e])})),picture:Ba,onChange:t=>e.onTuningChange?.({effect:t})})}),n.effect===`dithering`&&(0,B.jsx)(Aa,{...e}),n.effect===`fluted-glass`&&(0,B.jsx)(Ma,{...e}),n.effect===`paper-texture`&&(0,B.jsx)(Fa,{...e}),n.effect===`halftone-dots`&&(0,B.jsx)(Na,{...e}),n.effect===`lens-distortion`&&(0,B.jsx)(Pa,{...e})]})},Ha={id:`bg-nomand`,titleKey:`options.nomandBackgroundSettings`},Ua=({t:e,tuning:t,onTuningChange:n,monetBackgroundImage:r,onUploadMonetBackgroundImage:i,onClearMonetBackgroundImage:a,isLoadingMonetBackgroundImage:o=!1,onSliderPointerDown:s,onSliderCommit:c})=>{let l={...ie,...t},u=(0,z.useRef)(null),[d,f]=(0,z.useState)(``),p=e=>{n?.({imageSource:e})},m=async t=>{if(!t.length||!i)return;let n=await i(t);f(n.ok?e(`options.nomandBackgroundUploadSuccess`):n.error??e(`options.nomandBackgroundUploadFailed`)),n.ok&&p(`uploaded-global`)};return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsxs)(P,{def:Ha,children:[(0,B.jsx)(M,{label:e(`options.nomandBackgroundSource`),children:(0,B.jsx)(me,{value:l.imageSource,options:[{value:`cover-derived`,label:e(`options.monetBackgroundSourceCover`)},{value:`uploaded-global`,label:e(`options.monetBackgroundSourceUploaded`),disabled:!r&&!o}],onChange:p})}),(0,B.jsxs)(M,{label:e(`options.monetUploadBackground`),hint:d||r?.name||`-`,children:[(0,B.jsx)(xe,{icon:Ie,disabled:o||!i,onClick:()=>u.current?.click(),children:e(`options.monetUploadBackground`)}),(0,B.jsx)(xe,{icon:Fe,disabled:!r||!a,onClick:()=>void a?.(),children:e(`options.monetClearBackground`)}),(0,B.jsx)(`input`,{ref:u,type:`file`,accept:`image/png,image/jpeg,image/webp,image/gif`,className:`hidden`,onChange:e=>{m(Array.from(e.target.files??[])),e.target.value=``}})]}),(0,B.jsx)(N,{label:e(`options.nomandBackgroundOverlay`),note:e(`options.nomandBackgroundOverlayDesc`),checked:l.overlayEnabled,onChange:e=>n?.({overlayEnabled:e})}),(0,B.jsx)(be,{when:l.overlayEnabled,children:(0,B.jsx)(F,{sub:!0,label:e(`options.nomandBackgroundOverlayOpacity`),value:l.overlayOpacity,min:0,max:1,step:.05,format:I,onChange:e=>n?.({overlayOpacity:e}),onDragStart:s,onDragEnd:c})})]}),(0,B.jsx)(Va,{t:e,tuning:l,onTuningChange:n,onSliderPointerDown:s,onSliderCommit:c})]})},Wa=e({default:()=>qa}),Ga={"cover-derived":`options.monetBackgroundSourceCover`,"uploaded-global":`options.monetBackgroundSourceUploaded`},Ka=e=>e&&D(e),qa=bt({mode:`nomand`,order:30,labelKey:`options.visualizerBackgroundModeNomand`,labelFallback:`Nomand`,glyph:(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`rect`,{x:`4`,y:`4`,width:`6.5`,height:`6.5`,rx:`0.8`}),(0,B.jsx)(`rect`,{x:`13.5`,y:`4`,width:`6.5`,height:`6.5`,rx:`0.8`,opacity:`0.45`}),(0,B.jsx)(`rect`,{x:`4`,y:`13.5`,width:`6.5`,height:`6.5`,rx:`0.8`,opacity:`0.45`}),(0,B.jsx)(`rect`,{x:`13.5`,y:`13.5`,width:`6.5`,height:`6.5`,rx:`0.8`})]}),command:{title:`Background: Nomand`,description:`Switch background to theme-colored image dithering`,keywords:[`nomand`,`dithering`,`dither`,`shader background`,`漫游`,`像素画`,`像素画背景`,`抖动背景`,`网点背景`,`主题色背景`]},song:({config:e,coverUrl:t})=>[Da(Ka(t),e?.customImage,{...ie,...e?.nomand?.tuning})??null],render:({config:e,coverUrl:t,theme:n,isDaylight:r})=>(0,B.jsx)(Oa,{coverUrl:Ka(t),monetBackgroundImage:e?.customImage,tuning:e?.nomand?.tuning,theme:n,isDaylight:r}),renderSettingsPanel:({config:e,actions:t,...n})=>(0,B.jsx)(Ua,{...n,tuning:e?.nomand?.tuning??ie,onTuningChange:t?.nomand?.onTuningChange,monetBackgroundImage:e?.customImage,onUploadMonetBackgroundImage:t?.customImage?.onUpload,onClearMonetBackgroundImage:t?.customImage?.onClear,isLoadingMonetBackgroundImage:t?.customImage?.isLoading}),renderQuickControls:({config:e,actions:t,t:n})=>{let r=e?.nomand?.tuning??ie,i=e=>t?.nomand?.onTuningChange?.(e),a=r.imageSource,o=n(Ga[a]),c=!!e?.customImage,l=n(Ra[r.effect]);return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(fe,{label:o,title:`${n(`options.nomandBackgroundSource`)}: ${o}`,disabled:!c&&a===`cover-derived`,onClick:()=>i({imageSource:c&&a===`cover-derived`?`uploaded-global`:`cover-derived`})}),(0,B.jsx)(fe,{label:l,title:`${n(`options.nomandBackgroundEffect`)}: ${l}`,onClick:()=>i({effect:ye(La,r.effect)})}),(0,B.jsx)(he,{active:r.overlayEnabled,label:n(`options.nomandBackgroundOverlay`),onToggle:()=>i({overlayEnabled:!r.overlayEnabled}),children:(0,B.jsx)(s,{size:14})})]})},resetSettings:e=>e?.nomand?.onResetTuning?.()}),Ja=5120,Ya=5121,Xa=5122,Za=5123,Qa=5124,$a=5125,eo=5126,to=32819,no=32820,ro=33635,io=5131,ao=33640,oo=35899,so=35902,co=36269,lo=34042,uo={};{let e=uo;e[Ja]=Int8Array,e[Ya]=Uint8Array,e[Xa]=Int16Array,e[Za]=Uint16Array,e[Qa]=Int32Array,e[$a]=Uint32Array,e[eo]=Float32Array,e[to]=Uint16Array,e[no]=Uint16Array,e[ro]=Uint16Array,e[io]=Uint16Array,e[ao]=Uint32Array,e[oo]=Uint32Array,e[so]=Uint32Array,e[co]=Uint32Array,e[lo]=Uint32Array}function fo(e){if(e instanceof Int8Array)return Ja;if(e instanceof Uint8Array||e instanceof Uint8ClampedArray)return Ya;if(e instanceof Int16Array)return Xa;if(e instanceof Uint16Array)return Za;if(e instanceof Int32Array)return Qa;if(e instanceof Uint32Array)return $a;if(e instanceof Float32Array)return eo;throw Error(`unsupported typed array type`)}function po(e){if(e===Int8Array)return Ja;if(e===Uint8Array||e===Uint8ClampedArray)return Ya;if(e===Int16Array)return Xa;if(e===Uint16Array)return Za;if(e===Int32Array)return Qa;if(e===Uint32Array)return $a;if(e===Float32Array)return eo;throw Error(`unsupported typed array type`)}function mo(e){let t=uo[e];if(!t)throw Error(`unknown gl type`);return t}var ho=typeof SharedArrayBuffer<`u`?function(e){return e&&e.buffer&&(e.buffer instanceof ArrayBuffer||e.buffer instanceof SharedArrayBuffer)}:function(e){return e&&e.buffer&&e.buffer instanceof ArrayBuffer};function go(...e){console.error(...e)}function _o(...e){console.warn(...e)}var vo=new Map;function yo(e,t){if(!e||typeof e!=`object`)return!1;let n=vo.get(t);n||(n=new WeakMap,vo.set(t,n));let r=n.get(e);if(r===void 0){let i=Object.prototype.toString.call(e);r=i.substring(8,i.length-1)===t,n.set(e,r)}return r}function bo(e,t){return typeof WebGLBuffer<`u`&&yo(t,`WebGLBuffer`)}function xo(e,t){return typeof WebGLTexture<`u`&&yo(t,`WebGLTexture`)}var So=35044,Co=34962,wo=34963,To=34660,Eo=5120,Do=5121,Oo=5122,ko=5123,Ao=5124,jo=5125,Mo=5126,No={attribPrefix:``};function Po(e,t,n,r,i){e.bindBuffer(t,n),e.bufferData(t,r,i||So)}function Fo(e,t,n,r){if(bo(e,t))return t;n||=Co;let i=e.createBuffer();return Po(e,n,i,t,r),i}function Io(e){return e===`indices`}function Lo(e){return e===Int8Array||e===Uint8Array}function Ro(e){return e.length?e:e.data}var zo=/coord|texture/i,Bo=/color|colour/i;function Vo(e,t){let n;if(n=zo.test(e)?2:Bo.test(e)?4:3,t%n>0)throw Error(`Can not guess numComponents for attribute '${e}'. Tried ${n} but ${t} values is not evenly divisible by ${n}. You should specify it.`);return n}function Ho(e,t,n){return e.numComponents||e.size||Vo(t,n||Ro(e).length)}function Uo(e,t){if(ho(e))return e;if(ho(e.data))return e.data;Array.isArray(e)&&(e={data:e});let n=e.type?Go(e.type):void 0;return n||=Io(t)?Uint16Array:Float32Array,new n(e.data)}function Wo(e){return typeof e==`number`?e:e?po(e):Mo}function Go(e){return typeof e==`number`?mo(e):e||Float32Array}function Ko(e,t){return{buffer:t.buffer,numValues:24,type:Wo(t.type),arrayType:Go(t.type)}}function qo(e,t){let n=t.data||t,r=Go(t.type),i=n*r.BYTES_PER_ELEMENT,a=e.createBuffer();return e.bindBuffer(Co,a),e.bufferData(Co,i,t.drawType||So),{buffer:a,numValues:n,type:po(r),arrayType:r}}function Jo(e,t,n){let r=Uo(t,n);return{arrayType:r.constructor,buffer:Fo(e,r,void 0,t.drawType),type:fo(r),numValues:0}}function Yo(e,t){let n={};return Object.keys(t).forEach(function(r){if(!Io(r)){let i=t[r],a=i.attrib||i.name||i.attribName||No.attribPrefix+r;if(i.value){if(!Array.isArray(i.value)&&!ho(i.value))throw Error(`array.value is not array or typedarray`);n[a]={value:i.value}}else{let t;t=i.buffer&&i.buffer instanceof WebGLBuffer?Ko:typeof i==`number`||typeof i.data==`number`?qo:Jo;let{buffer:o,type:s,numValues:c,arrayType:l}=t(e,i,r),u=i.normalize===void 0?Lo(l):i.normalize,d=Ho(i,r,c);n[a]={buffer:o,numComponents:d,type:s,normalize:u,stride:i.stride||0,offset:i.offset||0,divisor:i.divisor===void 0?void 0:i.divisor,drawType:i.drawType}}}}),e.bindBuffer(Co,null),n}function Xo(e,t){return t===Eo||t===Do?1:t===Oo||t===ko?2:t===Ao||t===jo||t===Mo?4:0}var Zo=[`position`,`positions`,`a_position`];function Qo(e,t){let n,r=0;for(;r<Zo.length&&(n=Zo[r],!(n in t||(n=No.attribPrefix+n,n in t)));++r);r===Zo.length&&(n=Object.keys(t)[0]);let i=t[n];if(!i.buffer)return 1;e.bindBuffer(Co,i.buffer);let a=e.getBufferParameter(Co,To);e.bindBuffer(Co,null);let o=a/Xo(e,i.type),s=i.numComponents||i.size,c=o/s;if(c%1!=0)throw Error(`numComponents ${s} not correct for length ${length}`);return c}function $o(e,t,n){let r=Yo(e,t),i=Object.assign({},n||{});i.attribs=Object.assign({},n?n.attribs:{},r);let a=t.indices;if(a){let t=Uo(a,`indices`);i.indices=Fo(e,t,wo),i.numElements=t.length,i.elementType=fo(t)}else i.numElements||=Qo(e,i.attribs);return i}function es(e){return!!e.texStorage2D}var ts=function(){let e={},t={};function n(n){let r=n.constructor.name;if(!e[r]){for(let e in n)if(typeof n[e]==`number`){let r=t[n[e]];t[n[e]]=r?`${r} | ${e}`:e}e[r]=!0}}return function(e,r){return n(e),t[r]||(typeof r==`number`?`0x${r.toString(16)}`:r)}}();new Uint8Array([128,192,255,255]);var ns=6406,rs=6407,is=6408,as=6409,os=6410,ss=6402,cs=34041,ls=33319,us=33320,ds=6403,fs=36244,ps=36248,ms=36249,hs={};{let e=hs;e[ns]={numColorComponents:1},e[as]={numColorComponents:1},e[os]={numColorComponents:2},e[rs]={numColorComponents:3},e[is]={numColorComponents:4},e[ds]={numColorComponents:1},e[fs]={numColorComponents:1},e[ls]={numColorComponents:2},e[us]={numColorComponents:2},e[rs]={numColorComponents:3},e[ps]={numColorComponents:3},e[is]={numColorComponents:4},e[ms]={numColorComponents:4},e[ss]={numColorComponents:1},e[cs]={numColorComponents:2}}var gs=go;function _s(e){return typeof document<`u`&&document.getElementById?document.getElementById(e):null}var vs=33984,ys=34962,bs=34963,xs=35713,Ss=35714,Cs=35632,ws=35633,Ts=35981,Es=35718,Ds=35721,Os=35971,ks=35382,As=35396,js=35398,Ms=35392,Ns=35395,Ps=5126,Fs=35664,Is=35665,Ls=35666,Rs=5124,zs=35667,Bs=35668,Vs=35669,Hs=35670,Us=35671,Ws=35672,Gs=35673,Ks=35674,qs=35675,Js=35676,Ys=35678,Xs=35680,Zs=35679,Qs=35682,$s=35685,ec=35686,tc=35687,nc=35688,rc=35689,ic=35690,ac=36289,oc=36292,sc=36293,cc=5125,lc=36294,uc=36295,dc=36296,fc=36298,pc=36299,mc=36300,hc=36303,gc=36306,_c=36307,vc=36308,yc=36311,bc=3553,xc=34067,Sc=32879,Cc=35866,Y={};function wc(e,t){return Y[t].bindPoint}function Tc(e,t){return function(n){e.uniform1f(t,n)}}function Ec(e,t){return function(n){e.uniform1fv(t,n)}}function Dc(e,t){return function(n){e.uniform2fv(t,n)}}function Oc(e,t){return function(n){e.uniform3fv(t,n)}}function kc(e,t){return function(n){e.uniform4fv(t,n)}}function Ac(e,t){return function(n){e.uniform1i(t,n)}}function jc(e,t){return function(n){e.uniform1iv(t,n)}}function Mc(e,t){return function(n){e.uniform2iv(t,n)}}function Nc(e,t){return function(n){e.uniform3iv(t,n)}}function Pc(e,t){return function(n){e.uniform4iv(t,n)}}function Fc(e,t){return function(n){e.uniform1ui(t,n)}}function Ic(e,t){return function(n){e.uniform1uiv(t,n)}}function Lc(e,t){return function(n){e.uniform2uiv(t,n)}}function Rc(e,t){return function(n){e.uniform3uiv(t,n)}}function zc(e,t){return function(n){e.uniform4uiv(t,n)}}function Bc(e,t){return function(n){e.uniformMatrix2fv(t,!1,n)}}function Vc(e,t){return function(n){e.uniformMatrix3fv(t,!1,n)}}function Hc(e,t){return function(n){e.uniformMatrix4fv(t,!1,n)}}function Uc(e,t){return function(n){e.uniformMatrix2x3fv(t,!1,n)}}function Wc(e,t){return function(n){e.uniformMatrix3x2fv(t,!1,n)}}function Gc(e,t){return function(n){e.uniformMatrix2x4fv(t,!1,n)}}function Kc(e,t){return function(n){e.uniformMatrix4x2fv(t,!1,n)}}function qc(e,t){return function(n){e.uniformMatrix3x4fv(t,!1,n)}}function Jc(e,t){return function(n){e.uniformMatrix4x3fv(t,!1,n)}}function X(e,t,n,r){let i=wc(e,t);return es(e)?function(t){let a,o;!t||xo(e,t)?(a=t,o=null):(a=t.texture,o=t.sampler),e.uniform1i(r,n),e.activeTexture(vs+n),e.bindTexture(i,a),e.bindSampler(n,o)}:function(t){e.uniform1i(r,n),e.activeTexture(vs+n),e.bindTexture(i,t)}}function Z(e,t,n,r,i){let a=wc(e,t),o=new Int32Array(i);for(let e=0;e<i;++e)o[e]=n+e;return es(e)?function(t){e.uniform1iv(r,o),t.forEach(function(t,r){e.activeTexture(vs+o[r]);let i,s;!t||xo(e,t)?(i=t,s=null):(i=t.texture,s=t.sampler),e.bindSampler(n,s),e.bindTexture(a,i)})}:function(t){e.uniform1iv(r,o),t.forEach(function(t,n){e.activeTexture(vs+o[n]),e.bindTexture(a,t)})}}Y[Ps]={Type:Float32Array,size:4,setter:Tc,arraySetter:Ec},Y[Fs]={Type:Float32Array,size:8,setter:Dc,cols:2},Y[Is]={Type:Float32Array,size:12,setter:Oc,cols:3},Y[Ls]={Type:Float32Array,size:16,setter:kc,cols:4},Y[Rs]={Type:Int32Array,size:4,setter:Ac,arraySetter:jc},Y[zs]={Type:Int32Array,size:8,setter:Mc,cols:2},Y[Bs]={Type:Int32Array,size:12,setter:Nc,cols:3},Y[Vs]={Type:Int32Array,size:16,setter:Pc,cols:4},Y[cc]={Type:Uint32Array,size:4,setter:Fc,arraySetter:Ic},Y[lc]={Type:Uint32Array,size:8,setter:Lc,cols:2},Y[uc]={Type:Uint32Array,size:12,setter:Rc,cols:3},Y[dc]={Type:Uint32Array,size:16,setter:zc,cols:4},Y[Hs]={Type:Uint32Array,size:4,setter:Ac,arraySetter:jc},Y[Us]={Type:Uint32Array,size:8,setter:Mc,cols:2},Y[Ws]={Type:Uint32Array,size:12,setter:Nc,cols:3},Y[Gs]={Type:Uint32Array,size:16,setter:Pc,cols:4},Y[Ks]={Type:Float32Array,size:32,setter:Bc,rows:2,cols:2},Y[qs]={Type:Float32Array,size:48,setter:Vc,rows:3,cols:3},Y[Js]={Type:Float32Array,size:64,setter:Hc,rows:4,cols:4},Y[$s]={Type:Float32Array,size:32,setter:Uc,rows:2,cols:3},Y[ec]={Type:Float32Array,size:32,setter:Gc,rows:2,cols:4},Y[tc]={Type:Float32Array,size:48,setter:Wc,rows:3,cols:2},Y[nc]={Type:Float32Array,size:48,setter:qc,rows:3,cols:4},Y[rc]={Type:Float32Array,size:64,setter:Kc,rows:4,cols:2},Y[ic]={Type:Float32Array,size:64,setter:Jc,rows:4,cols:3},Y[Ys]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:bc},Y[Xs]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:xc},Y[Zs]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Sc},Y[Qs]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:bc},Y[ac]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Cc},Y[oc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Cc},Y[sc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:xc},Y[fc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:bc},Y[pc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Sc},Y[mc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:xc},Y[hc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Cc},Y[gc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:bc},Y[_c]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Sc},Y[vc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:xc},Y[yc]={Type:null,size:0,setter:X,arraySetter:Z,bindPoint:Cc};function Yc(e,t){return function(n){if(n.value)switch(e.disableVertexAttribArray(t),n.value.length){case 4:e.vertexAttrib4fv(t,n.value);break;case 3:e.vertexAttrib3fv(t,n.value);break;case 2:e.vertexAttrib2fv(t,n.value);break;case 1:e.vertexAttrib1fv(t,n.value);break;default:throw Error(`the length of a float constant value must be between 1 and 4!`)}else e.bindBuffer(ys,n.buffer),e.enableVertexAttribArray(t),e.vertexAttribPointer(t,n.numComponents||n.size,n.type||Ps,n.normalize||!1,n.stride||0,n.offset||0),e.vertexAttribDivisor&&e.vertexAttribDivisor(t,n.divisor||0)}}function Xc(e,t){return function(n){if(n.value){if(e.disableVertexAttribArray(t),n.value.length===4)e.vertexAttrib4iv(t,n.value);else throw Error(`The length of an integer constant value must be 4!`)}else e.bindBuffer(ys,n.buffer),e.enableVertexAttribArray(t),e.vertexAttribIPointer(t,n.numComponents||n.size,n.type||Rs,n.stride||0,n.offset||0),e.vertexAttribDivisor&&e.vertexAttribDivisor(t,n.divisor||0)}}function Zc(e,t){return function(n){if(n.value){if(e.disableVertexAttribArray(t),n.value.length===4)e.vertexAttrib4uiv(t,n.value);else throw Error(`The length of an unsigned integer constant value must be 4!`)}else e.bindBuffer(ys,n.buffer),e.enableVertexAttribArray(t),e.vertexAttribIPointer(t,n.numComponents||n.size,n.type||cc,n.stride||0,n.offset||0),e.vertexAttribDivisor&&e.vertexAttribDivisor(t,n.divisor||0)}}function Qc(e,t,n){let r=n.size,i=n.count;return function(n){e.bindBuffer(ys,n.buffer);let a=n.size||n.numComponents||r,o=a/i,s=n.type||Ps,c=Y[s].size*a,l=n.normalize||!1,u=n.offset||0,d=c/i;for(let r=0;r<i;++r)e.enableVertexAttribArray(t+r),e.vertexAttribPointer(t+r,o,s,l,c,u+d*r),e.vertexAttribDivisor&&e.vertexAttribDivisor(t+r,n.divisor||0)}}var Q={};Q[Ps]={size:4,setter:Yc},Q[Fs]={size:8,setter:Yc},Q[Is]={size:12,setter:Yc},Q[Ls]={size:16,setter:Yc},Q[Rs]={size:4,setter:Xc},Q[zs]={size:8,setter:Xc},Q[Bs]={size:12,setter:Xc},Q[Vs]={size:16,setter:Xc},Q[cc]={size:4,setter:Zc},Q[lc]={size:8,setter:Zc},Q[uc]={size:12,setter:Zc},Q[dc]={size:16,setter:Zc},Q[Hs]={size:4,setter:Xc},Q[Us]={size:8,setter:Xc},Q[Ws]={size:12,setter:Xc},Q[Gs]={size:16,setter:Xc},Q[Ks]={size:4,setter:Qc,count:2},Q[qs]={size:9,setter:Qc,count:3},Q[Js]={size:16,setter:Qc,count:4};var $c=/ERROR:\s*\d+:(\d+)/gi;function el(e,t=``,n=0){let r=[...t.matchAll($c)],i=new Map(r.map((e,n)=>{let i=parseInt(e[1]),a=r[n+1],o=a?a.index:t.length,s=t.substring(e.index,o);return[i-1,s]}));return e.split(`
`).map((e,t)=>{let r=i.get(t);return`${t+1+n}: ${e}${r?`\n\n^^^ ${r}`:``}`}).join(`
`)}var tl=/^[ \t]*\n/;function nl(e){let t=0;return tl.test(e)&&(t=1,e=e.replace(tl,``)),{lineOffset:t,shaderSource:e}}function rl(e,t){return e.errorCallback(t),e.callback&&setTimeout(()=>{e.callback(`${t}\n${e.errors.join(`
`)}`)}),null}function il(e,t,n,r){if(r||=gs,!e.getShaderParameter(n,xs)){let i=e.getShaderInfoLog(n),{lineOffset:a,shaderSource:o}=nl(e.getShaderSource(n)),s=`${el(o,i,a)}\nError compiling ${ts(e,t)}: ${i}`;return r(s),s}return``}function al(e,t,n){let r,i,a;if(typeof t==`function`&&(n=t,t=void 0),typeof e==`function`)n=e,e=void 0;else if(e&&!Array.isArray(e)){let t=e;n=t.errorCallback,e=t.attribLocations,r=t.transformFeedbackVaryings,i=t.transformFeedbackMode,a=t.callback}let o=n||gs,s=[],c={errorCallback(e,...t){s.push(e),o(e,...t)},transformFeedbackVaryings:r,transformFeedbackMode:i,callback:a,errors:s};{let n={};Array.isArray(e)?e.forEach(function(e,r){n[e]=t?t[r]:r}):n=e||{},c.attribLocations=n}return c}var ol=[`VERTEX_SHADER`,`FRAGMENT_SHADER`];function sl(e,t){if(t.indexOf(`frag`)>=0)return Cs;if(t.indexOf(`vert`)>=0)return ws}function cl(e,t,n){let r=e.getAttachedShaders(t);for(let t of r)n.has(t)||e.deleteShader(t);e.deleteProgram(t)}var ll=(e=0)=>new Promise(t=>setTimeout(t,e));function ul(e,t,n){let r=e.createProgram(),{attribLocations:i,transformFeedbackVaryings:a,transformFeedbackMode:o}=al(n);for(let n=0;n<t.length;++n){let i=t[n];if(typeof i==`string`){let t=_s(i),r=t?t.text:i,a=e[ol[n]];t&&t.type&&(a=sl(e,t.type)||a),i=e.createShader(a),e.shaderSource(i,nl(r).shaderSource),e.compileShader(i)}e.attachShader(r,i)}Object.entries(i).forEach(([t,n])=>e.bindAttribLocation(r,n,t));{let t=a;t&&(t.attribs&&(t=t.attribs),Array.isArray(t)||(t=Object.keys(t)),e.transformFeedbackVaryings(r,t,o||Ts))}return e.linkProgram(r),r}function dl(e,t,n,r,i){let a=al(n,r,i),o=new Set(t),s=ul(e,t,a);function c(e,t){let n=pl(e,t,a.errorCallback);return n&&cl(e,t,o),n}if(a.callback){fl(e,s).then(()=>{let t=c(e,s);a.callback(t,t?void 0:s)});return}return c(e,s)?void 0:s}async function fl(e,t){let n=e.getExtension(`KHR_parallel_shader_compile`),r=n?(e,t)=>e.getProgramParameter(t,n.COMPLETION_STATUS_KHR):()=>!0,i=0;do await ll(i),i=1e3/60;while(!r(e,t))}function pl(e,t,n){if(n||=gs,!e.getProgramParameter(t,Ss)){let r=e.getProgramInfoLog(t);return n(`Error in program linking: ${r}`),`${r}\n${e.getAttachedShaders(t).map(t=>il(e,e.getShaderParameter(t,e.SHADER_TYPE),t,n)).filter(e=>e).join(`
`)}`}}function ml(e,t,n,r,i){return dl(e,t,n,r,i)}function hl(e){let t=e.name;return t.startsWith(`gl_`)||t.startsWith(`webgl_`)}var gl=/(\.|\[|]|\w+)/g,_l=e=>e>=`0`&&e<=`9`;function vl(e,t,n,r){let i=e.split(gl).filter(e=>e!==``),a=0,o=``;for(;;){let e=i[a++];o+=e;let s=_l(e[0]),c=s?parseInt(e):e;if(s&&(o+=i[a++]),a===i.length){n[c]=t;break}{let e=i[a++],t=e===`[`,s=n[c]||(t?[]:{});n[c]=s,n=s,r[o]=r[o]||function(e){return function(t){Sl(e,t)}}(s),o+=e}}}function yl(e,t){let n=0;function r(t,r,i){let a=r.name.endsWith(`[0]`),o=r.type,s=Y[o];if(!s)throw Error(`unknown type: 0x${o.toString(16)}`);let c;if(s.bindPoint){let t=n;n+=r.size,c=a?s.arraySetter(e,o,t,i,r.size):s.setter(e,o,t,i,r.size)}else c=s.arraySetter&&a?s.arraySetter(e,i):s.setter(e,i);return c.location=i,c}let i={},a={},o=e.getProgramParameter(t,Es);for(let n=0;n<o;++n){let o=e.getActiveUniform(t,n);if(hl(o))continue;let s=o.name;s.endsWith(`[0]`)&&(s=s.substr(0,s.length-3));let c=e.getUniformLocation(t,o.name);if(c){let e=r(t,o,c);i[s]=e,vl(s,e,a,i)}}return i}function bl(e,t){let n={},r=e.getProgramParameter(t,Os);for(let i=0;i<r;++i){let r=e.getTransformFeedbackVarying(t,i);n[r.name]={index:i,type:r.type,size:r.size}}return n}function xl(e,t){let n=e.getProgramParameter(t,Es),r=[],i=[];for(let a=0;a<n;++a){i.push(a),r.push({});let n=e.getActiveUniform(t,a);r[a].name=n.name}[[`UNIFORM_TYPE`,`type`],[`UNIFORM_SIZE`,`size`],[`UNIFORM_BLOCK_INDEX`,`blockNdx`],[`UNIFORM_OFFSET`,`offset`]].forEach(function(n){let a=n[0],o=n[1];e.getActiveUniforms(t,i,e[a]).forEach(function(e,t){r[t][o]=e})});let a={},o=e.getProgramParameter(t,ks);for(let n=0;n<o;++n){let r=e.getActiveUniformBlockName(t,n),i={index:e.getUniformBlockIndex(t,r),usedByVertexShader:e.getActiveUniformBlockParameter(t,n,As),usedByFragmentShader:e.getActiveUniformBlockParameter(t,n,js),size:e.getActiveUniformBlockParameter(t,n,Ms),uniformIndices:e.getActiveUniformBlockParameter(t,n,Ns)};i.used=i.usedByVertexShader||i.usedByFragmentShader,a[r]=i}return{blockSpecs:a,uniformData:r}}function Sl(e,t){for(let n in t){let r=e[n];typeof r==`function`?r(t[n]):Sl(e[n],t[n])}}function Cl(e,...t){let n=e.uniformSetters||e,r=t.length;for(let e=0;e<r;++e){let r=t[e];if(Array.isArray(r)){let e=r.length;for(let t=0;t<e;++t)Cl(n,r[t])}else for(let e in r){let t=n[e];t&&t(r[e])}}}function wl(e,t){let n={},r=e.getProgramParameter(t,Ds);for(let i=0;i<r;++i){let r=e.getActiveAttrib(t,i);if(hl(r))continue;let a=e.getAttribLocation(t,r.name),o=Q[r.type],s=o.setter(e,a,o);s.location=a,n[r.name]=s}return n}function Tl(e,t){for(let n in t){let r=e[n];r&&r(t[n])}}function El(e,t,n){n.vertexArrayObject?e.bindVertexArray(n.vertexArrayObject):(Tl(t.attribSetters||t,n.attribs),n.indices&&e.bindBuffer(bs,n.indices))}function Dl(e,t){let n=yl(e,t),r=wl(e,t),i={program:t,uniformSetters:n,attribSetters:r,uniformLocations:Object.fromEntries(Object.entries(n).map(([e,t])=>[e,t.location])),attribLocations:Object.fromEntries(Object.entries(r).map(([e,t])=>[e,t.location]))};return es(e)&&(i.uniformBlockSpec=xl(e,t),i.transformFeedbackInfo=bl(e,t)),i}var Ol=/\s|{|}|;/;function kl(e,t,n,r,i){let a=al(n,r,i),o=[];if(t=t.map(function(e){if(!Ol.test(e)){let t=_s(e);if(t)e=t.text;else{let t=`no element with id: ${e}`;a.errorCallback(t),o.push(t)}}return e}),o.length)return rl(a,``);let s=a.callback;s&&(a.callback=(t,n)=>{s(t,t?void 0:Dl(e,n))});let c=ml(e,t,a);return c?Dl(e,c):null}var Al=4,jl=5123;function Ml(e,t,n,r,i,a){n=n===void 0?Al:n;let o=t.indices,s=t.elementType,c=r===void 0?t.numElements:r;i=i===void 0?0:i,s||o?a===void 0?e.drawElements(n,c,s===void 0?jl:t.elementType,i):e.drawElementsInstanced(n,c,s===void 0?jl:t.elementType,i,a):a===void 0?e.drawArrays(n,i,c):e.drawArraysInstanced(n,i,c,a)}var Nl=6402,Pl=33190,Fl=36012,Il=35056,Ll=36013,Rl=32854,zl=32855,Bl=36194,Vl=33189,Hl=6401,Ul=36168,Wl=34041,Gl=36096,Kl=36128,ql=33306,$={};$[Wl]=ql,$[Hl]=Kl,$[Ul]=Kl,$[Nl]=Gl,$[Vl]=Gl,$[Pl]=Gl,$[Fl]=Gl,$[Il]=ql,$[Ll]=ql;var Jl={};Jl[Rl]=!0,Jl[zl]=!0,Jl[Bl]=!0,Jl[Wl]=!0,Jl[Vl]=!0,Jl[Hl]=!0,Jl[Ul]=!0;var Yl={addExtensionsToContext:!0},Xl=/^(.*?)_/;function Zl(e,t){ts(e,0);let n=e.getExtension(t);if(n){let r={},i=Xl.exec(t)[1],a=`_`+i;for(let t in n){let o=n[t],s=typeof o==`function`,c=s?i:a,l=t;t.endsWith(c)&&(l=t.substring(0,t.length-c.length)),e[l]===void 0?s?e[l]=function(e){return function(){return e.apply(n,arguments)}}(o):(e[l]=o,r[l]=o):!s&&e[l]!==o&&_o(l,e[l],o,t)}r.constructor={name:n.constructor.name},ts(r,0)}return n}var Ql=`ANGLE_instanced_arrays.EXT_blend_minmax.EXT_color_buffer_float.EXT_color_buffer_half_float.EXT_disjoint_timer_query.EXT_disjoint_timer_query_webgl2.EXT_frag_depth.EXT_sRGB.EXT_shader_texture_lod.EXT_texture_compression_bptc.EXT_texture_compression_rgtc.EXT_texture_filter_anisotropic.OES_element_index_uint.OES_standard_derivatives.OES_texture_float.OES_texture_float_linear.OES_texture_half_float.OES_texture_half_float_linear.OES_vertex_array_object.WEBGL_color_buffer_float.WEBGL_compressed_texture_atc.WEBGL_compressed_texture_etc1.WEBGL_compressed_texture_etc.WEBGL_compressed_texture_pvrtc.WEBGL_compressed_texture_s3tc.WEBGL_compressed_texture_s3tc_srgb.WEBGL_depth_texture.WEBGL_draw_buffers`.split(`.`);function $l(e){for(let t=0;t<Ql.length;++t)Zl(e,Ql[t])}function eu(e,t){let n=[`webgl2`,`webgl`,`experimental-webgl`],r=null;for(let i=0;i<n.length;++i)if(r=e.getContext(n[i],t),r){Yl.addExtensionsToContext&&$l(r);break}return r}function tu(e,t){return eu(e,t)}function nu(e,t){t||=1,t=Math.max(0,t);let n=e.clientWidth*t|0,r=e.clientHeight*t|0;return e.width!==n||e.height!==r?(e.width=n,e.height=r,!0):!1}var ru=150,iu=`
attribute float a_index;
uniform vec2 u_resolution;
uniform float u_time;
varying float v_color_type;
varying float v_intensity_base;

float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
  float seed = a_index * 123.456;
  
  float speed_rand = hash2(vec2(seed, 1.1));
  float size_rand = hash2(vec2(seed, 2.2));
  float y_rand = hash2(vec2(seed, 3.3));
  float x_rand = hash2(vec2(seed, 4.4));
  float blink_rand = hash2(vec2(seed, 5.5));
  float color_type_rand = hash2(vec2(seed, 6.6));

  float aspect = u_resolution.x / u_resolution.y;
  float speed = 0.008 + speed_rand * 0.024;
  float size = 0.0006 + 0.0032 * pow(size_rand, 3.8);
  
  float y = -0.45 + y_rand * 0.9;
  
  float margin = 0.05;
  float width = aspect + margin * 2.0;
  float x = fract(x_rand + u_time * speed);
  x = x * width - (aspect * 0.5 + margin);
  
  float wave = sin(u_time * 0.3 + y_rand * 6.283) * 0.005;
  
  float ndc_x = x / (aspect * 0.5);
  float ndc_y = (y + wave) / 0.5;
  
  gl_Position = vec4(ndc_x, ndc_y, 0.0, 1.0);
  
  // Point size in pixels. 
  float pointSize = size * u_resolution.y * 3.5;
  gl_PointSize = max(2.0, pointSize);
  
  float blink = 0.3 + 0.7 * sin(u_time * (1.0 + blink_rand * 2.5) + x_rand * 6.283);
  v_intensity_base = blink;
  v_color_type = color_type_rand;
}
`,au=`
precision mediump float;
uniform vec3 u_particle_color;
uniform vec3 u_particle_accent_color;

varying float v_color_type;
varying float v_intensity_base;

void main() {
  vec2 pc = gl_PointCoord - 0.5;
  float dist = length(pc);
  
  float alpha = smoothstep(0.5, 0.1, dist) * v_intensity_base;
  if (alpha < 0.01) discard;
  
  vec3 baseColor = v_color_type > 0.90 ? u_particle_accent_color : u_particle_color;
  
  // Pre-multiplied alpha blending
  gl_FragColor = vec4(baseColor * alpha, alpha);
}
`,ou=({theme:e,isDaylight:t,paused:n=!1,blendMs:r=0,blendProgress:i})=>{let a=(0,z.useRef)(null),o=(0,z.useRef)(null),s=(0,z.useRef)(0),c=(0,z.useRef)(null),[l,u]=jt([e.primaryColor,e.accentColor],r,i),d=ce(l)||(t?{r:0,g:0,b:0}:{r:255,g:255,b:255}),f=[d.r/255,d.g/255,d.b/255],p=ce(u)||d,m=[p.r/255,p.g/255,p.b/255],h=t?[1,1,1]:[0,0,0],g=(0,z.useRef)(n),_=(0,z.useRef)(f),v=(0,z.useRef)(m),y=(0,z.useRef)(h);return g.current=n,_.current=f,v.current=m,y.current=h,(0,z.useEffect)(()=>{let e=a.current;if(!e)return;let t=tu(e,{alpha:!1,depth:!1,antialias:!1});if(!t)return;let n=kl(t,[iu,au],e=>{console.error(`SoraBackground twgl program error:`,e)});if(!n)return;let r=new Float32Array(ru);for(let e=0;e<ru;e++)r[e]=e;let i=$o(t,{a_index:{numComponents:1,data:r}}),l=null,u=()=>{o.current===null&&(o.current=requestAnimationFrame(d))},d=r=>{if(o.current=null,!g.current&&l!==null){let e=(r-l)/1e3;s.current+=e}l=g.current?null:r,nu(e),t.viewport(0,0,t.canvas.width,t.canvas.height);let a=y.current;t.clearColor(a[0],a[1],a[2],1),t.clear(t.COLOR_BUFFER_BIT),t.enable(t.BLEND),t.blendFunc(t.ONE,t.ONE_MINUS_SRC_ALPHA);let c={u_resolution:[t.canvas.width,t.canvas.height],u_time:s.current,u_particle_color:_.current,u_particle_accent_color:v.current};t.useProgram(n.program),El(t,n,i),Cl(n,c),Ml(t,i,t.POINTS),g.current||u()},f=new ResizeObserver(u);return f.observe(e),c.current=u,u(),()=>{c.current=null,f.disconnect(),o.current!==null&&(cancelAnimationFrame(o.current),o.current=null),t.deleteProgram(n.program),i.attribs&&i.attribs.a_index&&i.attribs.a_index.buffer&&t.deleteBuffer(i.attribs.a_index.buffer)}},[]),(0,z.useEffect)(()=>{c.current?.()},[n,t,l,u]),(0,B.jsx)(`canvas`,{ref:a,className:`absolute inset-0 w-full h-full block pointer-events-none`,style:{width:`100%`,height:`100%`,willChange:`transform`,transform:`translateZ(0)`}})},su={id:`bg-sora`,titleKey:`options.soraBackgroundSettings`},cu=({t:e,tuning:t,onTuningChange:n})=>(0,B.jsx)(P,{def:su,children:(0,B.jsx)(N,{label:e(`options.soraBlank`),note:e(`options.soraBlankDesc`),checked:t.blank,onChange:e=>n?.({blank:e})})}),lu=e({default:()=>uu}),uu=bt({mode:`sora`,order:50,labelKey:`options.visualizerBackgroundModeSora`,labelFallback:`Sora`,glyph:(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`path`,{d:`M12 5.5l1.2 2.9 2.9 1.2-2.9 1.2L12 13.7l-1.2-2.9-2.9-1.2 2.9-1.2z`}),(0,B.jsx)(`path`,{d:`M5.5 16.5h.01M18 15.5h.01M7 7h.01`,strokeWidth:`2.2`,opacity:`0.5`})]}),command:{title:`Background: Sora`,description:`Switch background to Sora (starry sky) layout`,keywords:[`sora`,`starry sky`,`star`,`星空`,`空`,`背景切换到 空`,`背景切换到空`,`背景切换到Sora`,`背景切换到星空`]},render:({config:e,theme:t,isDaylight:n,paused:r,staticMode:i,blendMs:a,blendProgress:o})=>(0,B.jsx)(`div`,{className:`absolute inset-0 z-0`,style:{backgroundColor:n?`#ffffff`:`#000000`},children:!e?.sora?.tuning?.blank&&(0,B.jsx)(ou,{theme:t,isDaylight:n,paused:r||i,blendMs:a,blendProgress:o})}),renderSettingsPanel:({config:e,actions:t,t:n})=>(0,B.jsx)(cu,{t:n,tuning:e?.sora?.tuning??O,onTuningChange:t?.sora?.onTuningChange}),renderQuickControls:({config:e,actions:t,t:n})=>{let r=e?.sora?.tuning??O;return(0,B.jsx)(he,{active:r.blank,label:n(`options.soraBlank`),onToggle:()=>t?.sora?.onTuningChange?.({blank:!r.blank}),children:(0,B.jsx)(a,{size:14})})},resetSettings:e=>e?.sora?.onResetTuning?.()}),du=({urlBackgroundList:e=[],urlBackgroundSelectedId:t=null})=>{let n=(0,z.useMemo)(()=>ge(e.find(e=>e.id===t)),[e,t]),r=(0,z.useRef)(null),[i,a]=(0,z.useState)(!1);return(0,z.useEffect)(()=>{a(!1);let e=r.current;if(!e)return;let t=e.getBoundingClientRect();if(t.width>0&&t.height>0){a(!0);return}let n=new ResizeObserver(e=>{for(let t of e){let{width:e,height:r}=t.contentRect;e>0&&r>0&&(a(!0),n.disconnect())}});return n.observe(e),()=>{n.disconnect()}},[n]),n?.url?(0,B.jsxs)(`div`,{ref:r,className:`absolute inset-0 z-0 overflow-hidden`,children:[i&&(0,B.jsx)(`iframe`,{src:n.url,title:n.note||n.url,className:`w-full h-full border-0`,style:{pointerEvents:`none`},sandbox:`allow-scripts`,allowFullScreen:!0},n.url),(0,B.jsx)(`div`,{className:`absolute inset-0`,style:{background:`linear-gradient(to bottom, rgba(0,0,0,0.15), rgba(0,0,0,0.35))`,pointerEvents:`none`}})]}):null},fu={id:`bg-url`,titleKey:`options.urlBackgroundSettings`},pu=()=>`url-bg-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,mu=({t:e,urlBackgroundList:t=[],urlBackgroundSelectedId:n=null,onAddUrlBackgroundItem:r,onUpdateUrlBackgroundItem:i,onDeleteUrlBackgroundItem:a,onSetUrlBackgroundSelectedId:o})=>{let[s,c]=(0,z.useState)(!1),[u,d]=(0,z.useState)(null),[f,p]=(0,z.useState)(``),[m,h]=(0,z.useState)(``),g=(0,z.useCallback)(()=>{p(``),h(``),c(!1),d(null)},[]),_=(0,z.useCallback)(()=>{let e=ve(f);if(!e)return;let t={id:pu(),url:e,note:m.trim()||e};r?.(t),o?.(t.id),g()},[f,m,r,o,g]),v=(0,z.useCallback)(e=>{c(!1),d(e.id),p(e.url),h(e.note)},[]),y=(0,z.useCallback)(()=>{if(!u)return;let e=ve(f);e&&(i?.(u,{url:e,note:m.trim()||e}),g())},[u,f,m,i,g]),b=t=>(0,B.jsx)(M,{below:(0,B.jsxs)(`div`,{className:`flex flex-col gap-2 [&>input]:w-full`,children:[(0,B.jsx)(Se,{type:`url`,value:f,onChange:p,placeholder:`https://example.com`}),(0,B.jsx)(Se,{value:m,onChange:h,placeholder:e(`options.urlBackgroundNotePlaceholder`)}),(0,B.jsxs)(`div`,{className:`flex justify-end gap-2`,children:[(0,B.jsx)(xe,{onClick:g,children:e(`ui.cancel`)}),(0,B.jsx)(xe,{variant:`primary`,onClick:t,disabled:!f.trim(),children:e(`options.save`)})]})]})});return(0,B.jsxs)(P,{def:fu,foot:e(`options.urlBackgroundSettingsDesc`),children:[t.map(t=>u===t.id?(0,B.jsx)(z.Fragment,{children:b(y)},t.id):(0,B.jsxs)(M,{label:(0,B.jsxs)(`button`,{type:`button`,role:`radio`,"aria-checked":t.id===n,onClick:()=>o?.(t.id),className:`flex w-full min-w-0 items-center gap-2.5 rounded text-left`,children:[(0,B.jsx)(`span`,{"aria-hidden":!0,className:`st-t-fast h-4 w-4 shrink-0 rounded-full transition-shadow ${t.id===n?`shadow-[inset_0_0_0_5px_var(--st-accent)]`:`shadow-[inset_0_0_0_1.5px_var(--st-t3)]`}`}),(0,B.jsxs)(`span`,{className:`min-w-0`,children:[(0,B.jsx)(`span`,{className:`block truncate`,children:t.note}),(0,B.jsx)(`span`,{className:`block truncate text-xs leading-[18px] text-[color:var(--st-t2)]`,children:t.url})]})]}),children:[(0,B.jsx)(xe,{icon:l,tip:e(`options.urlBackgroundEdit`),onClick:()=>v(t)}),(0,B.jsx)(xe,{icon:Fe,tip:e(`options.urlBackgroundDelete`),onClick:()=>a?.(t.id)})]},t.id)),s?b(_):(0,B.jsx)(M,{label:t.length===0?(0,B.jsx)(_e,{children:e(`options.urlBackgroundEmpty`)}):void 0,children:(0,B.jsx)(xe,{icon:Pe,onClick:()=>{d(null),p(``),h(``),c(!0)},children:e(`options.urlBackgroundAdd`)})})]})},hu=e({default:()=>gu}),gu=bt({mode:`url`,order:40,labelKey:`options.visualizerBackgroundModeUrl`,labelFallback:`Embed`,glyph:(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(`rect`,{x:`3.5`,y:`5`,width:`17`,height:`14`,rx:`2`}),(0,B.jsx)(`path`,{d:`M3.5 9.5h17`,opacity:`0.55`})]}),command:{title:`Background: Embedded Background`,description:`Switch background to embedded webpage mode`,keywords:[`embedded background`,`embed background`,`background embed`,`background url`,`url background`,`url`,`webpage`,`嵌入背景`,`网页背景`,`背景切换到 嵌入背景`,`背景切换到嵌入背景`]},render:({config:e})=>(0,B.jsx)(du,{urlBackgroundList:e?.url?.items,urlBackgroundSelectedId:e?.url?.selectedId}),renderSettingsPanel:({config:e,actions:t,...n})=>(0,B.jsx)(mu,{...n,urlBackgroundList:e?.url?.items,urlBackgroundSelectedId:e?.url?.selectedId,onAddUrlBackgroundItem:t?.url?.onAdd,onUpdateUrlBackgroundItem:t?.url?.onUpdate,onDeleteUrlBackgroundItem:t?.url?.onDelete,onSetUrlBackgroundSelectedId:t?.url?.onSelect})}),{entries:_u,byMode:vu}=(e=>{let t=Object.entries(e).map(([e,t])=>{if(!t.default)throw Error(`[VisualizerBackgroundRegistry] Missing default export in ${e}`);return t.default}),n={};return t.forEach(e=>{if(n[e.mode])throw Error(`[VisualizerBackgroundRegistry] Duplicate background mode "${e.mode}"`);n[e.mode]=e}),{entries:[...t].sort((e,t)=>e.order-t.order),byMode:n}})(Object.assign({"./common/entry.tsx":Dn,"./latent/entry.tsx":Nr,"./monet/entry.tsx":la,"./nomand/entry.tsx":Wa,"./sora/entry.tsx":lu,"./url/entry.tsx":hu}));te(`VisualizerBackgroundRegistry`,_u.map(e=>e.mode),re);var yu=e=>vu[e]??vu.latent,bu=e=>e.config?.transparent?null:yu(e.config?.mode??`latent`).render(e),xu=`video_layer_file_handle`,Su=()=>typeof window<`u`&&typeof window.showOpenFilePicker==`function`,Cu=()=>new Promise(e=>{let t=document.createElement(`input`);t.type=`file`,t.accept=`video/*`,t.addEventListener(`change`,()=>e(t.files?.[0]??null),{once:!0}),t.addEventListener(`cancel`,()=>e(null),{once:!0}),t.click()}),wu=async()=>{let e=window.showOpenFilePicker;if(!e){let e=await Cu();return e?{file:e,handle:null}:null}try{let[t]=await e({multiple:!1,types:[{description:`Video`,accept:{"video/*":[`.mp4`,`.webm`,`.mov`,`.m4v`,`.mkv`,`.ogv`]}}]});return t?{file:await t.getFile(),handle:t}:null}catch(e){if(e instanceof DOMException&&e.name===`AbortError`)return null;throw e}},Tu=e=>u(xu,e),Eu=()=>p(xu),Du=()=>d(xu),Ou=async(e,t)=>{let n=e,r=await n.queryPermission?.({mode:`read`})??`granted`;if(r!==`granted`&&t&&n.requestPermission&&(r=await n.requestPermission({mode:`read`})),r!==`granted`)return{status:`needs-permission`};try{return{status:`ready`,file:await e.getFile()}}catch{return{status:`missing`}}},ku={min:.1,max:1},Au=.6,ju=`video_layer_enabled`,Mu=`video_layer_url`,Nu=`video_layer_opacity`,Pu=`video_layer_fit`,Fu=e=>Number.isFinite(e)?Math.max(ku.min,Math.min(ku.max,e)):Au,Iu=(e,t)=>{typeof window<`u`&&localStorage.setItem(e,t)},Lu=!1,Ru=g((e,t)=>{let n=0,r=n=>{let r=t().localFileUrl;r&&URL.revokeObjectURL(r),e({localFileUrl:URL.createObjectURL(n),localFileName:n.name,localFileStatus:`ready`})},i=()=>{let n=t().localFileUrl;n&&URL.revokeObjectURL(n),e({localFileUrl:null,localFileName:null,localFileStatus:`none`})},a=async t=>{let a=n,o=await Eu();if(!o||a!==n)return;let s;try{s=await Ou(o,t)}catch(e){console.warn(`[VideoLayer] Failed to read the stored video handle:`,e);return}a===n&&(s.status===`ready`?r(s.file):s.status===`needs-permission`?e({localFileName:o.name,localFileStatus:`needs-permission`}):(await Du(),a===n&&i()))};return{videoLayerEnabled:y(ju,!1),videoLayerUrl:v(Mu,``),videoLayerOpacity:Fu(Number(v(Nu,String(Au)))),videoLayerFit:v(Pu,`cover`)===`contain`?`contain`:`cover`,localFileUrl:null,localFileName:null,localFileStatus:`none`,canPersistLocalFile:Su(),setVideoLayerEnabled:t=>{e({videoLayerEnabled:t}),_(ju,t)},setVideoLayerUrl:t=>{let n=t.trim();e({videoLayerUrl:n}),Iu(Mu,n)},setVideoLayerOpacity:t=>{let n=Fu(t);e({videoLayerOpacity:n}),Iu(Nu,String(n))},setVideoLayerFit:t=>{e({videoLayerFit:t}),Iu(Pu,t)},pickLocalFile:async()=>{let e=await wu();return e?(n+=1,Lu=!0,e.handle?await Tu(e.handle):await Du(),r(e.file),t().setVideoLayerEnabled(!0),e.file.name):null},clearLocalFile:async()=>{n+=1,Lu=!0,i(),await Du()},restoreLocalFile:()=>a(!1),regrantLocalFile:()=>a(!0)}}),zu=()=>{Lu||(Lu=!0,Ru.getState().restoreLocalFile())},Bu=2e3,Vu=.35,Hu=1,Uu=({paused:e})=>{let t=(0,z.useRef)(null),n=(0,z.useRef)(e);n.current=e;let r=(0,z.useRef)(()=>{}),{enabled:i,url:a,opacity:o,fit:s,localFileUrl:c}=Ru(ue(e=>({enabled:e.videoLayerEnabled,url:e.videoLayerUrl,opacity:e.videoLayerOpacity,fit:e.videoLayerFit,localFileUrl:e.localFileUrl}))),l=c??(a||null),u=i&&!!l;return(0,z.useEffect)(()=>{zu()},[]),(0,z.useEffect)(()=>{let e=t.current;if(!u||!e)return;let i=()=>{if(n.current&&ke(De.getState())===k.PLAYING||!Number.isFinite(e.duration)||e.duration<=0||e.seeking)return;let t=we.get()%e.duration;Math.abs(e.currentTime-t)>Vu&&(e.currentTime=t)},a=()=>{ke(De.getState())===k.PLAYING&&!n.current?e.play().catch(()=>{}):e.pause()},o=()=>{i(),a()};r.current=i,e.addEventListener(`loadedmetadata`,o),e.readyState>=HTMLMediaElement.HAVE_METADATA&&o();let s=De.subscribe((e,t)=>{ke(e)!==ke(t)&&a(),Ae(e)!==Ae(t)&&i()}),c=we.get(),l=we.on(`change`,e=>{Math.abs(e-c)>Hu&&i(),c=e}),d=window.setInterval(i,Bu);return()=>{window.clearInterval(d),l(),s(),e.removeEventListener(`loadedmetadata`,o),e.pause()}},[u,l]),(0,z.useEffect)(()=>{let n=t.current;u&&n&&(e?n.pause():ke(De.getState())===k.PLAYING&&(r.current(),n.play().catch(()=>{})))},[u,e]),!u||!l?null:(0,B.jsx)(`video`,{ref:t,src:l,muted:!0,loop:!0,playsInline:!0,preload:`auto`,"aria-hidden":!0,className:`absolute inset-0 h-full w-full pointer-events-none`,style:{opacity:o,objectFit:s}},l)},Wu=(e,t,n)=>{let r=Math.min(1,Math.max(0,t.get()));if(r>=1)return e.playState===`paused`&&e.play(),null;let i=!0,a=()=>{i=!1,s()},o=t=>{if(!i)return;let o=Ze(t,r);if(o>=1){a(),e.finish();return}e.currentTime=o*n};e.pause();let s=t.on(`change`,o);return o(t.get()),()=>{i&&(a(),e.play())}},Gu=()=>{},Ku=e=>e.map(e=>({...e,waits:!1})),qu=(e,t,n,r)=>{let i=e[e.length-1],a=i.leaving&&e.length>1?e.slice(0,-1):e,o=a[a.length-1];if(o.value===t)return n?o.waits&&!r?Ku(e):e:e.length===1&&!o.waits?e:[{...o,waits:!1}];let s={key:i.key+1,value:t,leaving:!1,comesIn:n,waits:n&&r};if(!n)return[s];let c=a.length>1?a[a.length-2]:null;return o.waits?c?c.value===t?[{...c,leaving:!1,waits:!1}]:[{...c,waits:s.waits},s]:[s]:c?.value===t?[{...c,leaving:!1,waits:!1},{...o,leaving:!0,waits:!1}]:[{...o,leaving:!0,waits:s.waits},s]},Ju=(e,t)=>{let n=e[e.length-1];return n.key===t&&n.waits?Ku(e):e},Yu=1e3,Xu=(e,t,n)=>{let[r,i]=(0,z.useState)(()=>[{key:0,value:e,leaving:!1,comesIn:!1,waits:!1}]),a=qu(r,e,t,n);return a!==r&&i(a),[a,(0,z.useCallback)(e=>{i(t=>t.filter(t=>t.key!==e))},[]),(0,z.useCallback)(e=>{i(t=>Ju(t,e))},[])]},Zu=(e,t,n,r,i)=>{let a=(0,z.useRef)(null),o=(0,z.useRef)(null),[s]=(0,z.useState)(()=>t.comesIn&&n?{...n.enter,progress:n.progress}:null),{key:c,leaving:l,waits:u}=t;(0,z.useLayoutEffect)(()=>{let t=e.current;if(!s||!t||typeof t.animate!=`function`)return;let{from:n,delay:r,duration:c,easing:l}=s,u=t.animate([{...n,offset:0}],{delay:r,duration:c,easing:l,fill:`backwards`});a.current=u;let d=i?.();return d&&u.finished.then(d,d),()=>{o.current?.(),u.cancel(),d?.()}},[e,s,i]);let d=u&&!l,f=!!s?.progress&&n?.progress===s?.progress;(0,z.useLayoutEffect)(()=>{let e=a.current;e&&(d?e.pause():f&&s?.progress?o.current??=Wu(e,s.progress,(s.delay??0)+s.duration)??Gu:(o.current?.(),o.current=Gu,e.playState===`paused`&&e.play()))},[s,d,f]),(0,z.useLayoutEffect)(()=>{if(!l)return;let t=e.current;if(!n||!t||typeof t.animate!=`function`){r(c);return}if(u)return;let s=a.current;if(s?.playState===`running`||s?.playState===`paused`){try{s.commitStyles()}catch{}o.current?.(),s.cancel()}let{to:d,...f}=n.leave,p=t.animate([{...d,offset:1}],{...f,fill:`forwards`});p.onfinish=()=>r(c);let m=(f.delay??0)+f.duration,h=n.progress?Wu(p,n.progress,m):null,g=h?void 0:window.setTimeout(()=>r(c),m+Yu),_=i?.();return()=>{window.clearTimeout(g),h?.(),p.cancel(),_?.()}},[e,l,u,n,r,c,i])},Qu=1e3,$u=(e,t)=>t&&!e?.transparent?e?.mode??`latent`:null,ed=(e,t)=>$u(e,!0)===t?e:{...e,mode:t,transparent:!1},td=(e,t,n)=>{let r=$u(e.config,t);if(r===null)return null;let i=n?yu(r).song?.({...e,config:ed(e.config,r)})??[]:[];return JSON.stringify([r,...i])},nd=e=>JSON.parse(e)[0],rd=e=>({...e,leave:{to:{opacity:1,filter:`none`,transform:`none`},duration:(e.enter.delay??0)+e.enter.duration,easing:`linear`}}),id=({background:e,inputs:t,now:n,transition:r,styleWaits:i,onLeft:a,onStart:o,render:s})=>{let c=(0,z.useRef)(null);Zu(c,e,r,a);let{key:l,value:u,leaving:d}=e,f=d||i||u!==n,p=(0,z.useRef)(t),m=p.current,h=f?{...t,config:m.config,coverUrl:m.coverUrl,seed:m.seed,theme:m.theme}:t;(0,z.useLayoutEffect)(()=>{p.current=h});let g=e.waits&&!d,_=(0,z.useRef)(!1),v=(0,z.useRef)(i),y=(0,z.useRef)(!1),b=(0,z.useRef)(!1),x=(0,z.useCallback)(()=>{_.current&&y.current&&!v.current&&o(l)},[o,l]),S=(0,z.useMemo)(()=>({claim:()=>{b.current=!0},drawn:()=>{y.current=!0,x()}}),[x]);if((0,z.useLayoutEffect)(()=>{b.current||(y.current=!0)},[]),(0,z.useLayoutEffect)(()=>(_.current=g,v.current=i,x(),()=>{_.current=!1}),[g,i,x]),(0,z.useEffect)(()=>{if(!g)return;let e=window.setTimeout(()=>S.drawn(),Qu);return()=>window.clearTimeout(e)},[g,S]),u===null)return null;let C=nd(u);return(0,B.jsx)(`div`,{ref:c,className:`absolute inset-0`,inert:d,"data-visualizer-background":C,children:(0,B.jsx)(Tt.Provider,{value:S,children:(0,B.jsx)(Dt.Provider,{value:e.waits&&!d,children:s({...h,config:ed(h.config,C)})})})})},ad=({inputs:e,drawn:t,transition:n,waits:r,render:i})=>{let a=n!==null,o=td(e,t,a),[s,c,l]=Xu((0,z.useDeferredValue)(o),a,a),u=(0,z.useMemo)(()=>n?rd(n):null,[n]),d=s.findIndex(e=>!e.leaving),f=d>=0&&s[d].value!==null;return(0,B.jsx)(B.Fragment,{children:s.map((t,a)=>(0,B.jsx)(id,{background:t,inputs:e,now:o,transition:t.leaving&&f&&a<d?u:n,styleWaits:r,onLeft:c,onStart:l,render:i},t.key))})},od=[`player.stage.back`,`player.stage.front`,`app.overlay`],sd=je(`stageLayers`,{validate:e=>{if(!od.includes(e.slot))throw Error(`stageLayers.register: slot must be one of ${od.join(`, `)}`);if(typeof e.mount!=`function`)throw Error(`stageLayers.register: mount must be a function`);return e}}),cd=z.lazy(()=>Ne(()=>import(`./stageLayerView-ChuauEAN.js`),__vite__mapDeps([31,2,3,5,6,7,11,9,10,19,20,4,8,12,13,21,23,1,14,15,16,17,18,22,24,25,26,27,28,29,30,32,33,34,35,36]),import.meta.url)),ld=e=>Me(sd).some(t=>t.def.slot===e.slot)?(0,B.jsx)(z.Suspense,{fallback:null,children:(0,B.jsx)(cd,{...e})}):null,ud=(0,z.createContext)(null),dd=({theme:e,audioPower:t,audioBands:n,sharedProps:r,renderBackground:i,transition:a=null,waits:o=!1})=>{let s=r?.staticMode??!1,c=r?.paused??!1;return(0,B.jsxs)(B.Fragment,{children:[(0,B.jsx)(ad,{inputs:{config:r?.background,theme:e,isDaylight:r?.isDaylight??!1,coverUrl:w(r?.coverUrl,1024)||void 0,audioPower:t,audioBands:n,seed:r?.seed,staticMode:s||(r?.backgroundStaticMode??!1),paused:c,blendMs:a?(a.enter.delay??0)+a.enter.duration:0,blendProgress:a?.progress},drawn:i,transition:a,waits:o,render:e=>(0,B.jsx)(bu,{...e})}),!r?.isPreviewMode&&!s&&f&&(0,B.jsx)(Uu,{paused:c})]})},fd=null,pd=null,md=()=>(pd??=(window.electron?.hasNativeTrafficLights()??Promise.resolve(!1)).then(e=>e,()=>!1).then(e=>(fd=e,e)),pd),hd=()=>{let[e,t]=(0,z.useState)(fd??!1);return(0,z.useEffect)(()=>{if(fd!==null)return;let e=!0;return md().then(n=>{e&&t(n)}),()=>{e=!1}},[]),e},gd=()=>{let e=le(e=>e.titlebarSide),t=hd();return typeof window<`u`&&!!window.electron&&(e===`left`||t)},_d=120,vd=240,yd=200,bd=1400,xd=e=>({left:e.left,top:e.top,width:_d,height:_d}),Sd=e=>({left:e.left+e.width-vd,top:e.top+e.height-yd,width:vd,height:yd}),Cd=(e,t)=>typeof window<`u`&&e>=window.innerWidth-vd&&t>=window.innerHeight-yd,wd=(e,t=!0)=>{let{t:n}=m(),r=gd(),[i,a]=(0,z.useState)(!1),o=(0,z.useRef)(!1),s=ee(),c=(0,z.useRef)(!1),l=(0,z.useRef)(null),u=t?e?.onBack:void 0,d=e?.isPanelOpen??!1,p=t?e?.onPlayerPanelGuideHotspotChange:void 0,h=e?.alwaysShowBackButton||i,g=t&&s&&!e?.isPreviewMode&&f;T(`back-reveal`,`navigation`,xd,g&&!!u),T(`panel-reveal`,`panel`,Sd,g&&!d);let _=(0,z.useCallback)(e=>{o.current!==e&&(o.current=e,a(e))},[]),v=e=>{c.current!==e&&(c.current=e,p?.(e))},y=()=>{l.current!==null&&(window.clearTimeout(l.current),l.current=null)},b=()=>{y(),v(!0),l.current=window.setTimeout(()=>{l.current=null,v(!1)},bd)};return(0,z.useEffect)(()=>()=>{y(),c.current&&(c.current=!1,p?.(!1))},[p]),{pointer:{move:e=>{_(e.clientX<=_d&&e.clientY<=_d),v(!d&&Cd(e.clientX,e.clientY))},leave:()=>{_(!1),v(!1)},down:e=>{!d&&e.pointerType===`touch`&&Cd(e.clientX,e.clientY)&&b()},cancel:()=>{y(),v(!1)}},backButton:u?(0,B.jsx)(S.button,{type:`button`,"aria-label":n(`ui.backToHome`),initial:!1,animate:{opacity:+!!h,scale:h?1:.92,x:h?0:-6},transition:{duration:.2,ease:`easeOut`},onClick:e=>{e.stopPropagation(),u()},className:`absolute ${r?`top-12`:`top-6`} left-6 z-30 h-10 w-10 rounded-full flex items-center justify-center transition-colors backdrop-blur-md bg-black/20 hover:bg-white/10 text-white/60 pointer-events-auto`,style:{pointerEvents:h?`auto`:`none`},children:(0,B.jsx)(Le,{size:20})}):null}},Td=(0,z.forwardRef)(({theme:e,audioPower:t,audioBands:n,sharedProps:r,visualizerOpacity:i=1,renderBackground:a=!0,children:o,className:s=``},c)=>{let l=(0,z.useContext)(ud),u=l!==null,d=l?.pointerArea??null,f=r?.isDaylight??!1,p=r?.visualizerOpacity??i,m=r?.staticMode??!1,h=r?.paused??!1,g=!u&&!r?.isPreviewMode&&!m,{pointer:_,backButton:v}=wd(r),y=(0,z.useRef)(_);(0,z.useLayoutEffect)(()=>{y.current=_}),(0,z.useEffect)(()=>{if(!d)return;let e=e=>y.current.move(e),t=()=>y.current.leave(),n=e=>y.current.down(e),r=()=>y.current.cancel();return d.addEventListener(`mousemove`,e,!0),d.addEventListener(`mouseleave`,t),d.addEventListener(`pointerdown`,n),d.addEventListener(`pointercancel`,r),()=>{d.removeEventListener(`mousemove`,e,!0),d.removeEventListener(`mouseleave`,t),d.removeEventListener(`pointerdown`,n),d.removeEventListener(`pointercancel`,r),r()}},[d]);let b=e.fontStyle===`mono`?`font-mono`:e.fontStyle===`serif`?`font-serif`:`font-sans`;return(0,B.jsxs)(`div`,{ref:c,className:`w-full h-full flex flex-col items-center justify-center overflow-hidden relative ${b} transition-colors duration-1000 ${s}`.trim(),style:{backgroundColor:`transparent`,fontFamily:oe(e),fontWeight:ae(e,400),opacity:u?void 0:p,pointerEvents:u?`none`:void 0},onMouseMoveCapture:u?void 0:_.move,onMouseLeave:u?void 0:_.leave,onPointerDown:u?void 0:_.down,onPointerCancel:u?void 0:_.cancel,children:[v,!u&&(0,B.jsx)(dd,{theme:e,audioPower:t,audioBands:n,sharedProps:r,renderBackground:a}),g&&(0,B.jsx)(ld,{slot:`player.stage.back`,theme:e,isDaylight:f,paused:h}),u?(0,B.jsx)(`div`,{style:{display:`contents`,pointerEvents:`auto`},children:o}):o,g&&(0,B.jsx)(ld,{slot:`player.stage.front`,theme:e,isDaylight:f,paused:h,className:`absolute inset-0 pointer-events-none z-20`})]})});Td.displayName=`VisualizerShell`;export{mn as C,Ze as D,wt as E,dn as S,Et as T,Vn as _,cr as a,pn as b,Qn as c,dr as d,ur as f,Bn as g,rr as h,lr as i,or as l,ir as m,sd as n,nr as o,tr as p,er as r,ar as s,Td as t,sr as u,Ln as v,fn as w,un as x,_n as y};