import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

// the parts of the picture that are only looks: the night sky, the glowing gas around the stars and the orbit trails.
// none of it has mass and the physics never sees it

// smooth random bumps in 3d and a stack of them, shared by the sky and the planets
export const NOISE = /* glsl */ `
  float hash13(vec3 p) {
    // the small shift keeps cell 0 away from where fract wraps, rounding there made a hard edge in the clouds
    p = fract(p * 0.1031 + 0.0371);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  float bumps(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 o = vec2(0.0, 1.0);
    return mix(mix(mix(hash13(i), hash13(i + o.yxx), f.x), mix(hash13(i + o.xyx), hash13(i + o.yyx), f.x), f.y),
               mix(mix(hash13(i + o.xxy), hash13(i + o.yxy), f.x), mix(hash13(i + o.xyy), hash13(i + o.yyy), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float sum = 0.0, amp = 0.5;
    // each finer layer is turned as well as shrunk, so the grid under the noise never lines up into straight edges
    const mat3 turn = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);
    for (int i = 0; i < 6; ++i) {
      sum += amp * bumps(p);
      p = turn * p * 2.03 + 17.1;
      amp *= 0.5;
    }
    return sum;
  }
`;

// the milky way runs across the sky as a tilted band, this points out of its plane
const BAND = new THREE.Vector3(0.35, -0.42, 0.84).normalize();

// the night sky: a glowing band with dust lanes and faint colored clouds, painted once into a picture so it costs nothing per
// frame, plus thousands of stars that crowd toward the band. all of it dim enough to stay under the glow threshold
export function buildSky(renderer: THREE.WebGLRenderer, pixelRatio: number) {
  const target = new THREE.WebGLRenderTarget(2048, 1024, { type: THREE.HalfFloatType, wrapS: THREE.RepeatWrapping });
  const painter = new FullScreenQuad(
    new THREE.ShaderMaterial({
      uniforms: { band: { value: BAND } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform vec3 band;
        ${NOISE}
        void main() {
          // the direction this spot of the picture stands for, the same way a three.js sphere is wrapped
          float lon = vUv.x * 6.2831853, lat = (1.0 - vUv.y) * 3.1415927;
          vec3 d = vec3(-cos(lon) * sin(lat), cos(lat), sin(lon) * sin(lat));
          // how far off the band's middle, pushed around by noise so its edge is ragged
          float off = dot(d, band) + 0.16 * (fbm(d * 3.0) - 0.5);
          float glow = exp(-off * off * 26.0);
          float core = exp(-off * off * 130.0);
          // clumpy light, and dark dust cutting through the middle of it
          float clouds = fbm(d * 5.0 + 4.0);
          float dust = smoothstep(0.42, 0.68, fbm(d * vec3(7.0) + 11.0)) * exp(-off * off * 60.0);
          vec3 c = glow * (0.25 + 1.5 * clouds * clouds) * vec3(0.018, 0.021, 0.034);
          c += core * clouds * vec3(0.042, 0.032, 0.023);
          c *= 1.0 - 0.85 * dust;
          // a few big faint clouds of blue and rose gas off the band
          float far = smoothstep(0.48, 0.8, fbm(d * 2.1 + 30.0));
          c += far * mix(vec3(0.004, 0.009, 0.019), vec3(0.014, 0.005, 0.009), smoothstep(0.42, 0.6, fbm(d * 1.6 + 50.0)));
          gl_FragColor = vec4(c + vec3(0.0004, 0.0005, 0.0011), 1.0);
        }
      `,
    }),
  );
  renderer.setRenderTarget(target);
  painter.render(renderer);
  renderer.setRenderTarget(null);
  painter.dispose();

  // the picture on the inside of a big sphere
  const sky = new THREE.Group();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(150, 48, 24),
    new THREE.MeshBasicMaterial({ map: target.texture, side: THREE.BackSide, depthWrite: false, toneMapped: false }),
  );
  dome.renderOrder = -2;

  // stars in random directions, most of them kept only if they land near the band, so it's clearly denser there
  const spots: number[] = [], colors: number[] = [], sizes: number[] = [];
  const d = new THREE.Vector3();
  while (sizes.length < 7000) {
    d.randomDirection();
    const off = d.dot(BAND);
    if (Math.random() > 0.25 + 0.75 * Math.exp(-off * off * 14)) continue;
    spots.push(d.x * 100, d.y * 100, d.z * 100);
    // most are faint and a few stand out, from warm orange to blue white like a real sky
    const level = 0.04 + 0.22 * Math.random() ** 7;
    const warm = Math.random();
    colors.push(level * (0.8 + 0.4 * warm), level * 0.98, level * (1.25 - 0.55 * warm));
    sizes.push((1.6 + 2.2 * Math.random() ** 8) * pixelRatio);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(spots, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('size', new THREE.Float32BufferAttribute(sizes, 1));
  const stars = new THREE.Points(
    geometry,
    new THREE.ShaderMaterial({
      // how sharp the picture is drawn right now next to when the sky was built, so its stars keep their size on screen
      uniforms: { sharp: { value: 1 } },
      vertexShader: /* glsl */ `
        uniform float sharp;
        attribute float size;
        attribute vec3 color;
        varying vec3 tint;
        void main() {
          tint = color;
          gl_PointSize = size * sharp;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 tint;
        void main() {
          // round and soft, so a star never looks like a square pixel
          float d = 2.0 * length(gl_PointCoord - 0.5);
          gl_FragColor = vec4(tint * smoothstep(1.0, 0.2, d), 1.0);
        }
      `,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  stars.frustumCulled = false;
  stars.renderOrder = -1;
  sky.add(dome, stars);
  return sky;
}

// the glowing gas between the stars: every body draws one big, very faint puff of light, and thousands of them add up to a
// smooth cloud that is thick where the stars are thick. it's all blur, so it's drawn at a quarter of the size and scaled up,
// which is 16 times fewer pixels to fill
export class GasPass extends Pass {
  private target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private quad = new FullScreenQuad(
    new THREE.ShaderMaterial({
      uniforms: { gas: { value: null }, texel: { value: new THREE.Vector2() } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D gas;
        uniform vec2 texel;
        void main() {
          // four soft reads, so the small picture doesn't show its pixels
          vec3 c = texture2D(gas, vUv + texel * vec2(0.5, 0.5)).rgb + texture2D(gas, vUv + texel * vec2(-0.5, 0.5)).rgb;
          c += texture2D(gas, vUv + texel * vec2(0.5, -0.5)).rgb + texture2D(gas, vUv + texel * vec2(-0.5, -0.5)).rgb;
          gl_FragColor = vec4(c * 0.25, 1.0);
        }
      `,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    }),
  );
  private scene = new THREE.Scene();

  constructor(puffs: THREE.Points, private camera: THREE.Camera) {
    super();
    this.scene.add(puffs);
    // it adds its light onto the picture that's already there instead of making a new one
    this.needsSwap = false;
  }

  setSize(w: number, h: number) {
    this.target.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const keep = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    const u = (this.quad.material as THREE.ShaderMaterial).uniforms;
    u.gas.value = this.target.texture;
    u.texel.value.set(1 / this.target.width, 1 / this.target.height);
    renderer.setRenderTarget(read);
    this.quad.render(renderer);
    renderer.autoClear = keep;
  }
}

// orbit trails for scenes with a handful of bodies: remembers where each one has been and draws it as a line that fades out
const POINTS = 260, MOST = 24;
export class Orbits {
  readonly group = new THREE.Group();
  private paths: { line: Line2; at: Float32Array; filled: number }[] = [];
  private next = 0;

  // one trail per body, up to a cap. a new scene throws the old ones away, a body dropped into this one only adds its own
  setBodies(colors: THREE.Color[], fresh: boolean) {
    if (fresh) {
      for (const p of this.paths) {
        p.line.geometry.dispose();
        p.line.material.dispose();
      }
      this.group.clear();
      this.paths = [];
      this.next = 0;
    }
    const added = colors.slice(this.paths.length, MOST).map((color) => {
      const line = new Line2(
        new LineGeometry(),
        new LineMaterial({ vertexColors: true, linewidth: 1.5, transparent: true, depthWrite: false }),
      );
      // keeps the brighter of the line and what's behind it. adding them up would leave a bead wherever two pieces overlap
      line.material.blending = THREE.CustomBlending;
      line.material.blendEquation = THREE.MaxEquation;
      line.frustumCulled = false;
      line.visible = false;
      // nothing at the old end, brightest where the body is now
      const shades = new Float32Array(POINTS * 3);
      for (let i = 0; i < POINTS; i++) color.clone().multiplyScalar(0.42 * (i / (POINTS - 1)) ** 1.6).toArray(shades, i * 3);
      line.geometry.setPositions(new Float32Array(POINTS * 3));
      line.geometry.setColors(shades);
      this.group.add(line);
      return { line, at: new Float32Array(POINTS * 3), filled: 0 };
    });
    this.paths.push(...added);
  }

  // drops a new point behind every body once enough sim time has passed. called after every physics step, so the trails stay
  // smooth curves even when a slow frame covers many steps at once
  mark(simTime: number, every: number, x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>) {
    if (simTime < this.next) return;
    this.next = simTime + every;
    this.paths.forEach((p, i) => {
      // a fresh trail starts with every point on its body
      if (p.filled === 0) for (let k = 0; k < POINTS; k++) p.at.set([x[i], y[i], z[i]], k * 3);
      p.at.copyWithin(0, 3);
      p.at.set([x[i], y[i], z[i]], (POINTS - 1) * 3);
      p.filled++;
    });
  }

  // sends the trails to the gpu, with their front end right on the body
  draw(x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>) {
    this.paths.forEach((p, i) => {
      p.at.set([x[i], y[i], z[i]], (POINTS - 1) * 3);
      p.line.geometry.setPositions(p.at);
      p.line.visible = p.filled > 1;
    });
  }
}
