import * as THREE from 'three';

// the way in: the scene's own stars hang scattered in the dark all around the camera, the heavy centers light up, and
// everything pours in to where the sim has it while the camera pulls back to the normal view.
// it's only drawing. the sim runs underneath from its real start, the stars are always heading for where it says they are

// how long it runs, and the point where it gets thrown out no matter what
const LENGTH_MS = 2800;
const LIMIT_MS = 5000;
// how fast the stars finish when someone skips it
const SKIP_MS = 180;
// remembers for this browser session that it already played
const SEEN = 'gravity-entered';

export interface Entrance {
  // moves it along, called once a frame before drawing. false once it's over
  step(now: number): boolean;
  // jumps to the end, for skips and for anything that needs the normal view right away
  finish(): void;
}

// plays on a plain first visit only: not on a refresh, not on a link that points at something, not in a hidden tab,
// and not for people who asked for less motion
function wanted() {
  if (location.search || location.hash || document.visibilityState !== 'visible') return false;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  if (sessionStorage.getItem(SEEN)) return false;
  sessionStorage.setItem(SEEN, '1');
  return true;
}

// for the camera: already moving at the start, then a long slow stop
const ease = (t: number) => 0.12 * t * (2 - t) + 0.88 * t * t * t * (t * (6 * t - 15) + 10);

// sets it up with the camera already standing at the normal starting view. onTap hears about the press that skipped it, if one did,
// and sharpen puts the picture back to its full sharpness.
// null when there's nothing to play
export function startEntrance(camera: THREE.PerspectiveCamera, uniforms: { gather: THREE.IUniform<number>; eye: THREE.IUniform<THREE.Vector3>; reach: THREE.IUniform<number>; was: THREE.IUniform<THREE.Matrix4> }, onTap: (e: Event) => void, sharpen: () => void): Entrance | null {
  if (!wanted()) return null;

  // where the camera ends up, and where it starts: close in among the lights, lower and off to one side
  const to = new THREE.Spherical().setFromCartesianCoords(camera.position.x, camera.position.z, -camera.position.y);
  const end = camera.position.clone();
  const from = new THREE.Spherical(to.radius * 0.36, to.phi + 0.42, to.theta - 0.75);
  const at = new THREE.Spherical();
  const place = (t: number) => {
    at.set(THREE.MathUtils.lerp(from.radius, to.radius, t), THREE.MathUtils.lerp(from.phi, to.phi, t), THREE.MathUtils.lerp(from.theta, to.theta, t));
    const p = new THREE.Vector3().setFromSpherical(at);
    camera.position.set(p.x, -p.z, p.y);
    camera.lookAt(0, 0, 0);
  };

  let over = false;
  let frames = 0;
  let started = 0;
  let last = 0;
  let slow = 0;
  // set by a skip: when it happened and how far along the stars were
  let skippedAt = 0;
  let skippedFrom = 0;
  const EVENTS = ['pointerdown', 'wheel', 'keydown', 'focusin'];
  let limit = 0;

  // back to full sharpness, while the last stars are still moving so nobody sees it happen
  let sharp = false;
  const fullSharp = () => {
    if (sharp) return;
    sharp = true;
    sharpen();
  };

  // hands the page over: camera at the normal view, line of text back, nothing left listening
  // only ever once: after a skip the camera belongs to the visitor, so the stars landing must not move it back
  let gone = false;
  const letGo = () => {
    if (gone) return;
    gone = true;
    camera.position.copy(end);
    document.body.classList.remove('entering', 'slowing');
    fullSharp();
    for (const e of EVENTS) window.removeEventListener(e, skip, true);
    clearTimeout(limit);
  };
  const finish = () => {
    if (over) return;
    over = true;
    letGo();
    uniforms.gather.value = 1;
  };

  // any press, scroll or key ends it, and so does focus landing on a control, which is how a screen reader moves in.
  // the camera is back in place before the event reaches the page, so a drag, a zoom or a button works on the real thing.
  // the stars take a blink to land
  const skip = (e: Event) => {
    if (over || skippedAt) return;
    skippedAt = performance.now();
    skippedFrom = uniforms.gather.value;
    letGo();
    if (e.type === 'pointerdown') onTap(e);
  };
  // the first picture: everything scattered around where the camera starts
  place(0);
  uniforms.gather.value = 0;
  uniforms.eye.value.copy(camera.position);
  // capped, so a phone's far away camera still has stars close to it
  uniforms.reach.value = Math.min(to.radius, 6.5);
  document.body.classList.add('entering');
  for (const e of EVENTS) window.addEventListener(e, skip, { capture: true, passive: true });
  limit = window.setTimeout(finish, LIMIT_MS);

  return {
    finish,
    step(now) {
      if (over) return false;
      const gap = now - last;
      last = now;
      // the clock waits for the first smooth frame, since the very first ones are slow while the shaders get built
      if (!skippedAt && !started) {
        frames++;
        if (frames < 3 || (gap > 60 && frames < 12)) return true;
        started = now;
      }
      // a machine that can't keep up gets the page instead
      if (gap > 70) slow++;
      if (slow > 5) finish();
      if (skippedAt) {
        const t = (performance.now() - skippedAt) / SKIP_MS;
        if (t >= 1) finish();
        else uniforms.gather.value = Math.max(uniforms.gather.value, THREE.MathUtils.lerp(skippedFrom, 1, t));
        return !over;
      }
      const t = (now - started) / LENGTH_MS;
      if (t >= 1) finish();
      else {
        uniforms.gather.value = t;
        // the camera a moment ago first, for the streaks, then where it is now
        place(ease(Math.max(0, t - 0.012)));
        camera.updateMatrixWorld();
        uniforms.was.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        place(ease(t));
        // the panel fades in while the camera slows down
        if (t > 0.66) document.body.classList.add('slowing');
        if (t > 0.8) fullSharp();
      }
      return !over;
    },
  };
}
