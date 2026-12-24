import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Sim } from './wasm/sim';
import { Panel, type Actions } from './Panel';
import { PRESETS, START_EFFECTS, START_PRESET, START_THETA, TOUCH, defaultN } from './presets';
import { setReadout } from './store';
import { GasPass, NOISE, Orbits, buildSky } from './looks';
import { startEntrance, type Entrance } from './entrance';
import blackholeFrag from './blackhole.frag?raw';
// the interaction kit, press feel and sliders for the panel
import { installInteractions } from './ui';
import './ui/motion.css';

// physics steps per real second at 1x speed, and the most time one frame may spend on physics
// past that budget the sim slows down instead of the frame rate falling apart
const STEPS_PER_SECOND = 120;
const PHYSICS_BUDGET_MS = 12;

// how many body pairs of the energy sum to add up per frame, and how often a new sum starts
const ENERGY_PAIRS_PER_FRAME = 300_000;
const ENERGY_EVERY_MS = 1000;

// how much of a trail is left after one sixtieth of a second, the per frame amount is worked out from this
const TRAIL_KEEP_PER_60TH = 0.9;

// a tiny wasm module that uses one simd instruction, the browser only accepts it if it supports simd
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const SIMD = WebAssembly.validate(SIMD_PROBE);

// threads need shared memory, which the browser only allows on a cross-origin isolated page
// desktops use every core, on a 16 thread ryzen 16 beat 8 and 4 on every scene (results/speedups.md)
// phones get one thread, as the devices decision in the plan says
const WANT_THREADS = crossOriginIsolated && SIMD && !TOUCH ? navigator.hardwareConcurrency : 1;

// gives up on a load that never finishes, so a stuck threaded build still falls back to the next one
function withTimeout<T>(p: Promise<T>, ms: number) {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer after ${ms} ms`)), ms))]);
}

// tries the best build this browser could run first, and only downloads the next one if that fails
async function loadSim() {
  const tries: { build: string; threads: number; load: () => Promise<Sim> }[] = [];
  if (WANT_THREADS > 1) tries.push({ build: 'simd + threads', threads: WANT_THREADS, load: async () => withTimeout((await import('./wasm/sim-mt.js')).default(), 20_000) });
  if (SIMD) tries.push({ build: 'simd', threads: 1, load: async () => (await import('./wasm/sim-simd.js')).default() });
  tries.push({ build: 'plain', threads: 1, load: async () => (await import('./wasm/sim.js')).default() });

  let lastError: unknown;
  for (const t of tries) {
    try {
      return { sim: await t.load(), build: t.build, threads: t.threads };
    } catch (err) {
      lastError = err;
      console.warn(`the ${t.build} build failed to load, trying the next one`, err);
    }
  }
  throw lastError;
}

// the message in the middle of the screen, used while loading and when something breaks
const status = document.getElementById('status')!;
function showStatus(text: string) {
  status.textContent = text;
  if (!status.isConnected) document.body.appendChild(status);
}

// the loading message stays up until the physics is ready, and says so if it never gets there
let loaded: Awaited<ReturnType<typeof loadSim>>;
try {
  loaded = await loadSim();
} catch (err) {
  showStatus('the physics failed to load in this browser');
  throw err;
}
const { sim, build: BUILD, threads: THREADS } = loaded;
sim._threads(THREADS);

// the screen's pixel density, capped at 2 since a 3x phone screen would draw 9 times the pixels for little gain
const pixelRatio = () => Math.min(window.devicePixelRatio, 2);

// renderer, scene and a camera looking down at the disk from an angle
let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false });
} catch (err) {
  showStatus('this browser could not start webgl, which the drawing needs');
  throw err;
}
renderer.setPixelRatio(pixelRatio());
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);
status.remove();

// the browser can take the gpu away (driver reset, too many tabs), say so instead of leaving a black screen
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  showStatus('the graphics card dropped the drawing, reload the page to bring it back');
});
renderer.domElement.addEventListener('webglcontextrestored', () => status.remove());

// film style curve at the very end: a crowd of stars rolls off toward white instead of clipping into a flat blob
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.01, 200);
camera.up.set(0, 0, 1);

// drag to orbit, scroll or pinch to zoom, works with mouse and touch
// zooming stops well before the far end of the camera's view, so the scene never gets cut off
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxDistance = 60;

// one instance per body, the shader builds each position from the three separate x, y, z arrays.
// each instance is a few points: the first is the body itself, the rest are faint made up stars around it that only fill
// out the picture, the way one body in a galaxy sim stands for a whole crowd of stars
const CROWD = 9;
// how long a falling star's streak reaches back, as a share of the entrance
const SHUTTER = '0.012';
const geometry = new THREE.InstancedBufferGeometry();
geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(CROWD * 3), 3));
// the gas puffs read the same arrays, one point per body
const puffGeometry = new THREE.InstancedBufferGeometry();
puffGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));

// one color per body for the scenes drawn as suns and planets, in body order: the sun, then the planets. bodies past the
// end of the list start over from the front
const BODY_COLORS = ['#ffd9a0', '#c9b29b', '#e8c27a', '#5b9bd8', '#d9704a', '#d8b48a', '#8fd0d8', '#7f8fe0', '#c8a0d8', '#a0d8a8', '#e0a0a0', '#d0d0d0'].map((c) => new THREE.Color(c));
const COLORS = BODY_COLORS.length;
const STAR_COLORS = ['#ffb067', '#8fb8ff', '#ff7f8a'].map((c) => new THREE.Color(c));
const material = new THREE.ShaderMaterial({
  uniforms: {
    size: { value: 1 },
    total: { value: 1 },
    // a typical speed for the scene, a star moving at it draws white
    typicalSpeed: { value: 1 },
    // 1 colors stars by speed, 0 keeps them all one blue
    speedColors: { value: START_EFFECTS.speedColors ? 1 : 0 },
    // 1 tints heavy bodies warm, 0 for scenes where every body weighs the same and none stands out
    heavyTint: { value: 1 },
    // bodies this heavy or heavier are not drawn, so a black hole shows as its shadow and not a glowing dot
    hideMass: { value: Infinity },
    // how far the made up stars sit from their body, 0 draws none
    spread: { value: 0 },
    // 1 draws lit planets and suns, for scenes with a handful of bodies
    few: { value: 0 },
    bodyColors: { value: BODY_COLORS },
    // 1 when no body is the sun, then every one of them shines
    allSuns: { value: 0 },
    sunAt: { value: new THREE.Vector3() },
    seconds: { value: 0 },
    // dims every star, for scenes that pack a thousand of them into a small spot
    shine: { value: 1 },
    // the entrance: how far along it is, 1 when there is none. where the camera starts, and how far out the stars hang around it
    gather: { value: 1 },
    // how sharp the picture is right now next to normal, the entrance draws big screens a little softer
    sharp: { value: 1 },
    eye: { value: new THREE.Vector3() },
    reach: { value: 1 },
    // the camera a moment ago and the picture's size in pixels, for drawing falling stars as streaks
    was: { value: new THREE.Matrix4() },
    screen: { value: new THREE.Vector2(1, 1) },
    color: { value: new THREE.Color(0.55, 0.7, 1.0) },
    slowColor: { value: new THREE.Color(1.0, 0.45, 0.2) },
    midColor: { value: new THREE.Color(1.0, 0.92, 0.82) },
    fastColor: { value: new THREE.Color(0.45, 0.65, 1.0) },
    heavyColor: { value: new THREE.Color(1.0, 0.85, 0.6) },
  },
  vertexShader: /* glsl */ `
    attribute float px;
    attribute float py;
    attribute float pz;
    attribute float vx;
    attribute float vy;
    attribute float vz;
    attribute float m;
    uniform float size;
    uniform float total;
    uniform float typicalSpeed;
    uniform float hideMass;
    uniform float spread;
    uniform float few;
    uniform float allSuns;
    uniform vec3 sunAt;
    uniform float shine;
    uniform float gather;
    uniform float sharp;
    uniform vec3 eye;
    uniform float reach;
    uniform mat4 was;
    uniform vec2 screen;
    varying vec4 run;
    uniform vec3 bodyColors[${COLORS}];
    varying float heavy;
    varying float fast;
    varying float bright;
    varying float sun;
    varying vec3 own;
    varying vec3 toSun;
    // three steady random numbers for a star, from its place in the list
    vec3 pick3(float i) {
      vec3 p = fract(vec3(i) * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yzx + 33.33);
      return fract((p.xxy + p.yzz) * p.zyx);
    }
    // where a star is in the entrance at a given moment, on its way from its place in the dark to where the sim has it
    vec3 fall(vec3 home, vec3 pick, float when, out float landed) {
      float t = clamp((when - 0.04 - 0.28 * pick.x) / 0.66, 0.0, 1.0);
      // slow to let go, fastest on the way in, then caught by its orbit
      landed = 1.0 - pow(1.0 - pow(t, 2.5), 1.9);
      float turn = 6.2831853 * pick.y, up = 2.0 * pick.z - 1.0;
      vec3 way = vec3(sqrt(1.0 - up * up) * vec2(cos(turn), sin(turn)), up);
      // all around, but more of them where the camera is looking
      way = normalize(way + 0.75 * normalize(-eye));
      vec3 off = eye + way * reach * (0.04 + 0.7 * pow(fract(pick.x * 71.0 + pick.z * 13.0), 1.5)) - home;
      // the small part is there from the first frame, so nothing ever hangs still
      float bend = 0.35 * when + 1.5 * landed;
      off.xy = mat2(cos(bend), sin(bend), -sin(bend), cos(bend)) * off.xy;
      return home + off * (1.0 - landed);
    }
    void main() {
      vec3 pick = pick3(float(gl_InstanceID * ${CROWD} + gl_VertexID) + 1.0);
      bool extra = gl_VertexID > 0;
      // a hidden body goes outside the view with no size, so nothing of it gets drawn
      if (m >= hideMass || (extra && (spread == 0.0 || m > 0.02 * total))) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
      vec3 at = vec3(px, py, pz);
      // the made up stars sit in a flattened cloud around their body, most of them close to it
      if (extra) at += (pick - 0.5) * vec3(2.0, 2.0, 0.7) * spread * (0.3 + 1.4 * fract(pick.x * 57.0));
      // the entrance: every star starts somewhere around the camera, each lets go at its own moment and falls in along a
      // curve, turning the way the galaxies turn. heavy centers stay put and light up first
      float landed = 1.0;
      vec3 before = at;
      if (gather < 1.0) {
        if (m > 0.02 * total) landed = smoothstep(0.05, 0.24, gather);
        else {
          before = fall(at, pick, gather - ${SHUTTER}, landed);
          at = fall(at, pick, gather, landed);
        }
      }
      vec4 mv = modelViewMatrix * vec4(at, 1.0);
      gl_Position = projectionMatrix * mv;
      // every star gets its own steady brightness, most of them faint and a few bright, like a real crowd of stars
      bright = extra ? 0.1 + 0.3 * pick.y * pick.y : 0.6 + 1.7 * pow(pick.z, 5.0);
      // share of the total mass, cube rooted so a sun and a planet both stay visible
      heavy = pow(m / total, 1.0 / 3.0);
      // how fast this star goes next to a typical one, 0 at half speed or slower, 0.5 at typical, 1 at double or faster
      // the floor keeps log2 away from 0 for a body dropped in at rest
      float speed = max(length(vec3(vx, vy, vz)), 1e-6);
      fast = clamp(0.5 + 0.5 * log2(speed / typicalSpeed), 0.0, 1.0);
      // the small scenes: which bodies shine by themselves, their colors, and which way the sun is for the ones that don't
      sun = max(allSuns, step(0.8, heavy));
      own = bodyColors[gl_InstanceID % ${COLORS}];
      toSun = normalize((viewMatrix * vec4(sunAt, 1.0)).xyz - mv.xyz + vec3(0.0, 0.0, 1e-4));
      // heavier bodies draw bigger, farther ones smaller. the dot is a soft glow that fades toward its edge,
      // so it is drawn wider than the hard dot it replaced
      float across = 1.7 * size * (1.0 + 8.0 * heavy) / -mv.z;
      if (few > 0.5) across *= sun > 0.5 ? (allSuns > 0.5 ? 2.2 : 1.7) : 2.6;
      else across *= extra ? 0.5 : 0.75 + 0.6 * pow(pick.z, 5.0);
      // stars drifting right past the camera in the entrance stay points of light instead of big blobs
      if (gather < 1.0) across = m > 0.02 * total ? across * landed : min(across, mix((extra ? 0.8 : 1.9) * size, across, landed));
      gl_PointSize = max((extra ? 2.0 : 3.0) * sharp, across);
      // a star too small to draw gets dimmer instead, so zooming out doesn't pile light up into a white blob
      bright *= few > 0.5 ? 1.0 : min(1.0, across * across / (gl_PointSize * gl_PointSize) + 0.15) * (heavy > 0.3 ? 1.0 : shine);
      // hanging stars are brighter than landed ones, so the dark is full of lights before anything moves
      if (m > 0.02 * total) bright *= landed;
      else if (gather < 1.0) bright = mix(max(bright, extra ? 0.22 : 0.7), bright, landed);
      // stretched along the way it just moved on screen, so a fast star is a streak
      run = vec4(1.0, 0.0, 0.0, gl_PointSize);
      if (gather < 1.0 && m <= 0.02 * total) {
        vec4 old = was * vec4(before, 1.0);
        vec2 moved = old.w > 0.05 && gl_Position.w > 0.05 ? (gl_Position.xy / gl_Position.w - old.xy / old.w) * 0.5 * screen : vec2(0.0);
        float far = length(moved);
        if (far > 1.0) {
          run.xy = vec2(moved.x, -moved.y) / far;
          run.z = min(far, (extra ? 0.03 : 0.07) * screen.y);
          // the sprite covers head to tail, with the star itself at the front
          gl_Position.xy -= moved / far * run.z / screen * gl_Position.w;
          gl_PointSize += run.z;
          // the same light spread over more of the screen, so fast stars don't turn into a wall of white
          bright *= pow(run.w / (run.w + run.z), 0.75);
        }
      }
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 color;
    uniform vec3 slowColor;
    uniform vec3 midColor;
    uniform vec3 fastColor;
    uniform vec3 heavyColor;
    uniform float speedColors;
    uniform float heavyTint;
    uniform float few;
    uniform float seconds;
    varying float heavy;
    varying float fast;
    varying float bright;
    varying float sun;
    varying vec3 own;
    varying vec3 toSun;
    varying vec4 run;
    ${NOISE}
    // a sun: a bright ball with a slowly boiling surface, darker toward its edge, and light streaming off it
    vec4 drawSun(vec2 p) {
      float d = length(p);
      const float R = 0.34;
      vec3 c = own * 0.3 * exp(-6.5 * max(d - R, 0.0) / (1.0 - R)) * (1.0 - smoothstep(0.7, 1.0, d));
      // rays that differ by direction, so the glow isn't a perfect circle
      float a = atan(p.y, p.x);
      c *= 0.75 + 0.6 * bumps(vec3(cos(a) * 3.0, sin(a) * 3.0, seconds * 0.15));
      float ball = 1.0 - smoothstep(R - 0.02, R + 0.01, d);
      if (ball > 0.0) {
        vec3 n = vec3(p / R, sqrt(max(0.0, 1.0 - d * d / (R * R))));
        float boil = fbm(n * 5.0 + vec3(0.0, 0.0, seconds * 0.12));
        c = mix(c, own * own * (0.3 + 2.4 * boil * boil + 0.6 * boil) * (0.45 + 0.75 * n.z), ball);
      }
      return vec4(c, ball);
    }
    // a planet: a ball lit from the sun's side, with bands or blotches and a thin bright rim of air
    vec4 drawPlanet(vec2 p) {
      float d = length(p);
      const float R = 0.72;
      vec3 air = own * 0.25 * exp(-14.0 * max(d - R, 0.0)) * (1.0 - smoothstep(0.85, 1.0, d));
      vec3 n = vec3(p / R, sqrt(max(0.0, 1.0 - d * d / (R * R))));
      float day = smoothstep(-0.12, 0.9, dot(normalize(n), toSun));
      float seed = own.r * 40.0 + own.b * 17.0;
      float marks = fbm(vec3(n.x * 1.5 + seconds * 0.05, n.y * 6.0, n.z * 1.5) + seed);
      vec3 ground = own * (0.45 + 1.1 * marks) * (0.05 + 1.05 * day) + own * pow(1.0 - n.z, 3.0) * day * 0.7;
      float ball = 1.0 - smoothstep(R - 0.05, R + 0.03, d);
      return vec4(mix(air * (0.2 + day), ground, ball), ball);
    }
    void main() {
      vec2 p = vec2(2.0, -2.0) * (gl_PointCoord - 0.5);
      float d = length(p);
      float fade = 1.0;
      if (run.z > 0.0) {
        // a streak: how far this spot is from the line between the tail and the star, fading toward the tail
        vec2 q = (gl_PointCoord - 0.5) * (run.z + run.w);
        float along = clamp(dot(q, run.xy) / run.z + 0.5, 0.0, 1.0);
        d = 2.0 * length(q - run.xy * (along - 0.5) * run.z) / run.w;
        fade = along * along;
      }
      if (d >= 1.0) discard;
      gl_FragDepth = gl_FragCoord.z;
      if (few > 0.5) {
        gl_FragColor = sun > 0.5 ? drawSun(p) : drawPlanet(p);
        // the glow round a ball doesn't hide what's behind it, only the ball does
        if (gl_FragColor.a < 0.5) gl_FragDepth = 1.0;
      } else {
        // a star of light: a tight bright core with a faint halo around it, fading smoothly to nothing at the edge of the dot
        float a = fade * bright * (exp(-d * d * 9.0) + 0.22 * exp(-d * d * 2.2)) * (1.0 - d * d);
        // slow stars orange, typical ones white, fast ones blue
        vec3 bySpeed = fast < 0.5 ? mix(slowColor, midColor, fast * 2.0) : mix(midColor, fastColor, fast * 2.0 - 1.0);
        vec3 star = mix(color, bySpeed, speedColors);
        // heavy bodies warm white either way
        gl_FragColor = vec4(mix(star, heavyColor, clamp(heavy * 2.0, 0.0, 1.0) * heavyTint) * a, 0.0);
      }
      // turns the color into the screen's color space, so it looks the same with the effects on or off
      #include <colorspace_fragment>
    }
  `,
  // overlapping stars add up and glow, their alpha is 0 so nothing behind them gets covered. suns and planets are solid
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  transparent: true,
  depthWrite: false,
});
const points = new THREE.Points(geometry, material);

// three.js cannot size up three separate arrays, so skip the on screen check and always draw
points.frustumCulled = false;
// after the orbit trails, so a trail ends behind its planet
points.renderOrder = 1;
scene.add(points);

// the gas puffs, one per body, drawn by their own pass (see GasPass in looks.ts)
const puffs = new THREE.Points(
  puffGeometry,
  new THREE.ShaderMaterial({
    // the scene settings are shared with the stars, so both always agree
    uniforms: { ...material.uniforms, puff: { value: 0 }, dim: { value: 0 }, height: { value: 1 }, most: { value: 220 } },
    vertexShader: /* glsl */ `
      attribute float px;
      attribute float py;
      attribute float pz;
      attribute float vx;
      attribute float vy;
      attribute float vz;
      attribute float m;
      uniform float total;
      uniform float typicalSpeed;
      uniform float hideMass;
      uniform float puff;
      uniform float dim;
      uniform float height;
      uniform float most;
      uniform float speedColors;
      uniform float gather;
      uniform float sharp;
      varying vec3 tint;
      varying float soft;
      void main() {
        vec4 mv = modelViewMatrix * vec4(px, py, pz, 1.0);
        gl_Position = projectionMatrix * mv;
        float pick = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5453);
        // a galaxy's heavy middle gets a wide warm bulge, a hidden black hole gets nothing
        bool middle = m > 0.02 * total;
        if (m >= hideMass) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        // as wide on screen as a cloud of that size would be at that distance
        gl_PointSize = min(puff * (middle ? 2.2 : 0.7 + 0.8 * pick) * height * projectionMatrix[1][1] / -mv.z, most * sharp);
        float speed = max(length(vec3(vx, vy, vz)), 1e-6);
        float fast = clamp(0.5 + 0.5 * log2(speed / typicalSpeed), 0.0, 1.0);
        // slow gas dusty rose, fast gas blue. about one in fifteen is a small pink cloud where new stars light up the gas
        tint = mix(vec3(0.2, 0.32, 0.75), mix(vec3(0.75, 0.3, 0.2), vec3(0.22, 0.42, 1.0), fast), speedColors) * dim;
        if (middle) tint = vec3(1.0, 0.72, 0.42) * 0.1;
        else if (fract(pick * 91.7) > 0.935) {
          tint = vec3(1.0, 0.22, 0.42) * dim * 5.0;
          gl_PointSize *= 0.3;
        }
        // in the entrance the gas only shows up as the stars land
        // and the glow round a center starts as a soft haze, since on its own the normal one looks like a flat disc
        soft = middle ? 1.0 - smoothstep(0.6, 1.0, gather) : 0.0;
        tint *= middle ? smoothstep(0.05, 0.4, gather) : smoothstep(0.5, 1.0, gather);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 tint;
      varying float soft;
      void main() {
        float d = 2.0 * length(gl_PointCoord - 0.5);
        if (d >= 1.0) discard;
        gl_FragColor = vec4(tint * mix(exp(-4.0 * d * d), exp(-5.5 * d) * (1.0 - d), soft) * (1.0 - d * d), 1.0);
      }
    `,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
  }),
);
puffs.frustumCulled = false;

// the night sky behind everything, and the trails behind planets
const sky = buildSky(renderer, pixelRatio());
scene.add(sky);
const orbits = new Orbits();
scene.add(orbits.group);

// the drawn gas disk, its outer edge in M and its hottest ring in kelvin, the same look as event-horizon's cinematic mode
const DISK_OUTER = 20;
const DISK_PEAK = 3500;

// draws the black hole over the finished picture: traced light near it, bent light further out and a glowing gas disk
// the disk is only drawn, it has no mass and the sim never sees it (see physics-notes, drawing the black hole)
const lens = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    camPos: { value: new THREE.Vector3() },
    camRot: { value: new THREE.Matrix3() },
    tanHalf: { value: new THREE.Vector2() },
    viewProj: { value: new THREE.Matrix4() },
    bTrace: { value: 0 },
    smooth4: { value: true },
    outer: { value: DISK_OUTER },
    peak: { value: DISK_PEAK },
    time: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: blackholeFrag,
});
lens.enabled = false;

// the effects run after the scene is drawn: trails first, so the streaks glow too, then the black hole,
// then the glow, so the gas disk glows too
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const trails = new AfterimagePass(TRAIL_KEEP_PER_60TH);
trails.enabled = START_EFFECTS.trails;
composer.addPass(trails);
// the gas goes in before the black hole, so its light gets bent too
const gas = new GasPass(puffs, camera);
// whether the panel has the gas on. scenes drawn as planets have none, whatever the switch says
let wantGas = START_EFFECTS.gas;
composer.addPass(gas);
composer.addPass(lens);
// strength, how far it spreads, and how bright a spot has to be before it glows
// a wider, slightly gentler glow than a tight one, so bright stars get a soft halo and not a hard bright blob
const glow = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.7, 0.42, 0.3);
glow.enabled = START_EFFECTS.glow;
composer.addPass(glow);
// the last pass turns light into screen colors. a pinch of noise under one step of brightness goes in with it, which hides
// the rings you'd otherwise see in a glow this dark
const output = new OutputPass();
output.material.fragmentShader = output.material.fragmentShader.replace(
  /}\s*$/,
  'gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0; }',
);
composer.addPass(output);

// set when the trails should start clean, so old streaks from before a switch or a new scene do not show up
let trailsFresh = true;

// points the three attributes straight at the x, y, z arrays inside wasm memory, no copy
// has to run again whenever the body count changes, since the arrays may have moved. fresh is true for a new scene
function attachViews(fresh: boolean) {
  // frees the gpu copies of the old arrays before swapping in new ones
  geometry.dispose();
  puffGeometry.dispose();
  const n = sim._body_count();
  const buffer = sim.HEAPF32.buffer;
  const masses = new Float32Array(buffer, sim._mass(), n);
  const arrays = { px: sim._pos_x(), py: sim._pos_y(), pz: sim._pos_z(), vx: sim._vel_x(), vy: sim._vel_y(), vz: sim._vel_z(), m: sim._mass() };
  // the stars and the gas share each array, so it only goes to the gpu once
  for (const [name, at] of Object.entries(arrays)) {
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(buffer, at, n), 1);
    geometry.setAttribute(name, attribute);
    puffGeometry.setAttribute(name, attribute);
  }
  geometry.instanceCount = puffGeometry.instanceCount = n;

  // total mass, for sizing dots and for the speed of spawned bodies
  material.uniforms.total.value = masses.reduce((a, b) => a + b, 0);

  // when every body weighs the same (the figure-eight) none of them is the heavy one, so skip the warm tint
  let lightest = Infinity;
  let heaviest = 0;
  for (const m of masses) {
    lightest = Math.min(lightest, m);
    heaviest = Math.max(heaviest, m);
  }
  material.uniforms.heavyTint.value = heaviest > lightest * 1.001 ? 1 : 0;

  // scenes with a fixed cast get drawn as suns and planets with trails, the ones made of thousands as stars and gas.
  // whether they're all suns is settled when the scene loads, a body dropped in later doesn't change what the others are
  const few = preset.n === null;
  const suns = few && (fresh ? heaviest <= lightest * 1.001 : material.uniforms.allSuns.value === 1);
  material.uniforms.few.value = few ? 1 : 0;
  // planets hide each other and the sun hides a planet behind it, stars never do
  material.depthWrite = few;
  material.uniforms.shine.value = preset.shine ?? 1;
  material.uniforms.allSuns.value = suns ? 1 : 0;
  const colors = BODY_COLORS.map((c, i) => (suns ? STAR_COLORS[i % STAR_COLORS.length] : c));
  material.uniforms.bodyColors.value = colors;
  orbits.setBodies(few ? Array.from({ length: n }, (_, i) => colors[i % COLORS]) : [], fresh);
  puffs.material.uniforms.puff.value = few ? 0 : (preset.puff ?? 0);
  // the biggest a puff may get, smaller when there are more of them, so zooming into 10,000 stars can't bury the gpu in
  // see through pixels
  puffs.material.uniforms.most.value = Math.min(220, Math.sqrt(25e6 / n));
  // more bodies, less light from each, so the slider changes the detail and not the brightness
  puffs.material.uniforms.dim.value = few ? 0 : (preset.gas ?? 0) / n;
  // a gentler glow round planets, so it doesn't swallow the ones close to the sun
  glow.strength = few ? 0.35 : 0.5;
  crowd();
}

// the made up stars go with the gas switch, off means only the real bodies are drawn
function crowd() {
  gas.enabled = wantGas && !material.uniforms.few.value;
  material.uniforms.spread.value = gas.enabled ? (preset.spread ?? 0) : 0;
}

// the root mean square speed of every body, the white point for the speed colors
// only worked out when a scene loads, so a star's color means the same thing all run long
function typicalSpeed() {
  const n = sim._body_count();
  const buffer = sim.HEAPF32.buffer;
  const vx = new Float32Array(buffer, sim._vel_x(), n);
  const vy = new Float32Array(buffer, sim._vel_y(), n);
  const vz = new Float32Array(buffer, sim._vel_z(), n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += vx[i] * vx[i] + vy[i] * vy[i] + vz[i] * vz[i];
  return Math.sqrt(sum / Math.max(1, n)) || 1;
}

// whether the panel has lensing on, it only does anything on a scene with a black hole
let lensing = START_EFFECTS.lensing;
const hole = new THREE.Vector3();

// finds the black hole (body 0) each frame and hands the shader the camera as the hole sees it, in units of M
function updateLens() {
  const c = preset.lightSpeed;
  const masses = geometry.getAttribute('m').array as Float32Array;
  // its mass in length units, GM / c^2 with G = 1, the M in every black hole formula
  const m = c ? masses[0] / (c * c) : 0;
  hole.set(
    (geometry.getAttribute('px').array as Float32Array)[0],
    (geometry.getAttribute('py').array as Float32Array)[0],
    (geometry.getAttribute('pz').array as Float32Array)[0],
  );

  // off when the switch is off, the scene has no hole, or the camera is nearly inside it
  lens.enabled = lensing && c !== undefined && camera.position.distanceTo(hole) > 4 * m;
  material.uniforms.hideMass.value = lens.enabled ? masses[0] : Infinity;
  if (!lens.enabled || !c) return;

  camera.updateMatrixWorld();
  const u = lens.uniforms;
  u.camPos.value.subVectors(camera.position, hole).divideScalar(m);
  u.camRot.value.setFromMatrix4(camera.matrixWorld);
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  u.tanHalf.value.set(t * camera.aspect, t);
  u.viewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  // the bend formula leaves out a 128 M^3 / 3b^3 term, so it's only used where that's under half a pixel
  const pixel = (2 * t) / renderer.domElement.height;
  u.bTrace.value = Math.max(Math.cbrt(128 / 3 / (pixel / 2)), DISK_OUTER + 5);
  // four rays per pixel only while the ring is small on screen. up close its detail is wider than a pixel anyway
  u.smooth4.value = (DISK_OUTER * m) / camera.position.distanceTo(hole) / pixel < 130;
  // the gas turns with sim time, so it holds still while paused. one sim time unit is c / M in units of M
  u.time.value = (simTime * c) / m;
}

// what the panel has picked, read by the loop every frame
let preset = PRESETS[START_PRESET];
let theta = START_THETA;
let speed = 1;
let paused = false;
let simTime = 0;

// energy readout: a sum in progress, the energy everything is compared against, and the latest drift
let energyRunning = false;
let energyStarted = 0;
let baseline: number | null = null;
let drift: number | null = null;

// freezes the bodies and starts a fresh energy sum, the loop finishes it a few rows per frame
function startEnergy(now: number) {
  sim._energy_begin();
  energyRunning = true;
  energyStarted = now;
}

// forgets the old baseline, so the next finished sum becomes the new zero for the drift readout
function resetBaseline() {
  baseline = null;
  drift = null;
  startEnergy(performance.now());
}

// the way in, only there while it plays
let entrance: Entrance | null = null;
// the most pixels a frame of the entrance may have. falling streaks cost a lot on a big sharp screen, and nobody can tell
// how sharp a moving star is
const ENTRANCE_PIXELS = 1.8e6;

// draws everything at the given pixel ratio, with stars and dots keeping their size on screen
function drawAt(ratio: number) {
  renderer.setPixelRatio(ratio);
  composer.setPixelRatio(ratio);
  const sharp = ratio / pixelRatio();
  material.uniforms.size.value = preset.dot * ratio;
  material.uniforms.sharp.value = sharp;
  ((sky.children[1] as THREE.Points).material as THREE.ShaderMaterial).uniforms.sharp.value = sharp;
}
// where the camera stands when a scene opens
const startView = new THREE.Vector3();
// true while the finger or button that skipped it is still down
let skipTap = false;

// builds a preset at the given body count, points the camera at it and restarts the readouts
function load(which: number, n: number) {
  // picking a scene in the middle of the entrance ends it
  entrance?.finish();
  entrance = null;
  preset = PRESETS[which];
  sim._load_scene(which, n, 1, preset.eps, theta);
  attachViews(true);
  material.uniforms.typicalSpeed.value = typicalSpeed();
  material.uniforms.size.value = preset.dot * pixelRatio();
  // tall narrow screens see less side to side, so the camera backs off until the scene fits across
  const back = preset.camera * Math.max(1, 1 / camera.aspect);
  // tipped up from the orbit plane by the scene's tilt, about 37 degrees unless the scene says otherwise
  const tilt = THREE.MathUtils.degToRad(preset.tilt ?? 36.87);
  camera.position.set(0, -Math.cos(tilt) * back, Math.sin(tilt) * back);
  startView.copy(camera.position);
  controls.target.set(0, 0, 0);
  simTime = 0;
  trailsFresh = true;
  resetBaseline();
}

// the plain starting picture, for when the entrance broke halfway
function dropEntrance() {
  // its own clean-up first, so no listener or timer of it stays behind
  entrance?.finish();
  entrance = null;
  material.uniforms.gather.value = 1;
  drawAt(pixelRatio());
  document.body.classList.remove('entering', 'slowing');
  camera.position.copy(startView);
}

// what the panel is allowed to change
const actions: Actions = {
  load,
  setPaused: (p) => (paused = p),
  setSpeed: (s) => (speed = s),
  setTheta: (t) => (theta = t),
  setGlow: (on) => (glow.enabled = on),
  setGas: (on) => {
    wantGas = on;
    crowd();
  },
  setLensing: (on) => (lensing = on),
  setTrails: (on) => {
    trails.enabled = on;
    trailsFresh = true;
  },
  setSpeedColors: (on) => {
    material.uniforms.speedColors.value = on ? 1 : 0;
    // the velocities were not being sent to the gpu while this was off, so send them now
    for (const name of ['vx', 'vy', 'vz']) geometry.getAttribute(name).needsUpdate = true;
  },
};
load(START_PRESET, defaultN(START_PRESET));
// plays the way in over the scene that just loaded. if anything about it breaks the page carries on without it
try {
  entrance = startEntrance(camera, material.uniforms as unknown as Parameters<typeof startEntrance>[1], (e) => {
    // a tap on the scene that only skipped the entrance doesn't drop a body, since the scene moved under it
    skipTap = e.target === renderer.domElement;
  }, () => drawAt(pixelRatio()));
  // softer only while it plays, and never under one pixel per pixel. phones are small enough to stay as they are
  if (entrance) drawAt(Math.min(pixelRatio(), Math.max(1, Math.sqrt(ENTRANCE_PIXELS / (window.innerWidth * window.innerHeight)))));
} catch (err) {
  console.warn('the entrance could not play', err);
  dropEntrance();
}
// turns on the press pulse and the other kit touches before the panel shows up
installInteractions();
createRoot(document.getElementById('panel')!).render(createElement(Panel, { actions }));

// keeps the picture the right shape and sharpness when the window changes size or moves to another screen
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  drawAt(pixelRatio());
});

// a click or tap that did not turn into a drag drops a body where the pointer meets the flat z = 0 plane
const raycaster = new THREE.Raycaster();
const ground = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
let downX = 0;
let downY = 0;
// fingers on the screen right now, and whether a second one joined, which makes it a pinch and not a tap
const pointersDown = new Set<number>();
let pinched = false;
renderer.domElement.addEventListener('pointerdown', (e) => {
  pointersDown.add(e.pointerId);
  if (pointersDown.size > 1) pinched = true;
  if (e.button !== 0 || !e.isPrimary) return;
  downX = e.clientX;
  downY = e.clientY;
});
// a finger that slides off the page or gets taken by the browser never spawns anything
renderer.domElement.addEventListener('pointercancel', (e) => {
  pointersDown.delete(e.pointerId);
  if (pointersDown.size === 0) pinched = false;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  pointersDown.delete(e.pointerId);
  const wasPinch = pinched;
  const wasSkip = skipTap;
  skipTap = false;
  if (pointersDown.size === 0) pinched = false;

  // only a plain left click or a one finger tap, the other buttons pan the camera
  if (wasPinch || wasSkip || e.button !== 0 || !e.isPrimary) return;
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;

  // turns the screen point into a ray and finds where it crosses the plane
  const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.ray.intersectPlane(ground, new THREE.Vector3());
  if (!hit) return;

  // starts it on a circular orbit around everything, counterclockwise like the disks, instead of falling straight in
  const r = Math.hypot(hit.x, hit.y);
  const v = r > 0.01 ? Math.sqrt(material.uniforms.total.value / r) : 0;
  const vx = r > 0.01 ? (-v * hit.y) / r : 0;
  const vy = r > 0.01 ? (v * hit.x) / r : 0;
  sim._spawn(hit.x, hit.y, 0, vx, vy, 0, preset.spawnMass, preset.eps, theta);

  // the arrays may have moved and the energy jumped, so new views and a new baseline
  attachViews(false);
  resetBaseline();
});

// numbers for the readout, reset every half second
let frames = 0;
let stepsDone = 0;
let physicsMs = 0;
let windowStart = performance.now();

// real time that has passed but has not been simulated yet
let backlog = 0;
let last = performance.now();

// runs once per screen refresh: catch the physics up in fixed steps, work on the energy sum, then draw
function frame(now: number) {
  const elapsed = Math.max(0, now - last) / 1000;
  backlog = paused ? 0 : backlog + elapsed;
  last = now;

  // as many whole steps as the backlog covers at the chosen speed
  const stepsPerSecond = STEPS_PER_SECOND * speed;
  const steps = Math.floor(backlog * stepsPerSecond);
  backlog -= steps / stepsPerSecond;

  // one step at a time until done or out of time, then drop what is left so a slow frame cannot snowball
  if (steps > 0) {
    const t0 = performance.now();
    let done = 0;
    const few = material.uniforms.few.value === 1;
    const [x, y, z] = ['px', 'py', 'pz'].map((name) => geometry.getAttribute(name).array as Float32Array);
    while (done < steps && performance.now() - t0 < PHYSICS_BUDGET_MS) {
      sim._advance(1, preset.dt, preset.eps, theta);
      done++;
      if (few) orbits.mark(simTime + done * preset.dt, preset.trailEvery ?? 0.02, x, y, z);
    }
    if (done < steps) backlog = 0;
    physicsMs += performance.now() - t0;
    stepsDone += done;
    simTime += done * preset.dt;

    // tell three.js the positions changed so it sends them to the gpu again, velocities only when the colors use them
    for (const name of ['px', 'py', 'pz']) geometry.getAttribute(name).needsUpdate = true;
    if (material.uniforms.speedColors.value) for (const name of ['vx', 'vy', 'vz']) geometry.getAttribute(name).needsUpdate = true;
  }

  // a slice of the energy sum, sized so a big scene spreads it over more frames
  if (energyRunning) {
    const rows = Math.max(1, Math.floor(ENERGY_PAIRS_PER_FRAME / sim._body_count()));
    if (sim._energy_work(rows, preset.eps)) {
      const e = sim._energy_value();
      // the first sum after a reset only sets the baseline, so the readout keeps saying measuring
      if (baseline === null) baseline = e;
      else drift = (e - baseline) / Math.abs(baseline);
      energyRunning = false;
    }
  } else if (now - energyStarted >= ENERGY_EVERY_MS) {
    startEnergy(now);
  }

  // trails fade by real time, so they are the same length on a 60 Hz and a 180 Hz screen
  // a fresh start keeps nothing from before, so no old streaks flash up
  trails.damp = trailsFresh ? 0 : Math.pow(TRAIL_KEEP_PER_60TH, Math.min(elapsed, 0.25) * 60);
  if (trails.enabled) trailsFresh = false;

  // the way in moves the camera until it lands or gets skipped
  if (entrance) {
    try {
      if (!entrance.step(now)) entrance = null;
    } catch (err) {
      console.warn('the entrance broke, showing the page', err);
      dropEntrance();
    }
  }
  controls.update();
  // the background stars ride along with the camera so they always look infinitely far away
  sky.position.copy(camera.position);
  material.uniforms.seconds.value = now / 1000;
  renderer.getDrawingBufferSize(material.uniforms.screen.value);
  puffs.material.uniforms.height.value = renderer.domElement.height / 4;
  // the small scenes: where the sun is, for the light on the planets, and the trails
  if (material.uniforms.few.value) {
    const [x, y, z] = ['px', 'py', 'pz'].map((name) => geometry.getAttribute(name).array as Float32Array);
    material.uniforms.sunAt.value.set(x[0], y[0], z[0]);
    orbits.draw(x, y, z);
  }
  updateLens();
  // always through the composer, even with every effect off, since its last pass does the film curve
  composer.render();

  // sends fresh numbers to the panel twice a second
  frames++;
  if (now - windowStart >= 500) {
    const seconds = (now - windowStart) / 1000;
    setReadout({
      bodies: sim._body_count(),
      fps: frames / seconds,
      msPerStep: stepsDone ? physicsMs / stepsDone : 0,
      stepsPerSecond: stepsDone / seconds,
      simTime,
      drift,
      threads: THREADS,
      build: BUILD,
    });
    frames = 0;
    stepsDone = 0;
    physicsMs = 0;
    windowStart = now;
  }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
