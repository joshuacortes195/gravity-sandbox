// every scene the page can load, in the same order as load_scene in the bindings
// dt and eps were picked with tools/preset_check, numbers in results/presets.md
export interface Preset {
  name: string;
  look: string; // one plain line on what to watch for, shown along the bottom of the page
  dt: number; // the one fixed timestep
  eps: number; // softening length
  n: number | null; // default body count for the slider, null for scenes with a fixed cast
  nMax: number; // top of the body count slider
  camera: number; // how far back the camera starts
  dot: number; // base point size, bigger for scenes with a handful of bodies
  spawnMass: number; // mass of a body dropped in with a click
  // only for scenes with a black hole (always body 0): the speed of light used to draw its shadow and lensing
  // the physics never uses it, gravity stays newtonian
  lightSpeed?: number;
  // how far above the orbit plane the camera starts, in degrees, when the scene wants something other than the usual
  tilt?: number;
  // looks only: how wide each body's gas puff is and how bright all the gas is together, how bright the stars are,
  // how far its made up stars sit from it, and the sim time between trail points
  puff?: number;
  gas?: number;
  shine?: number;
  spread?: number;
  trailEvery?: number;
}

export const PRESETS: Preset[] = [
  { name: 'Solar system', look: 'the closer a planet is to the sun, the faster it goes around', dt: 0.01, eps: 0.001, n: null, nMax: 0, camera: 7, dot: 40, spawnMass: 0.001, trailEvery: 0.03 },
  { name: 'Figure-eight', look: 'three equal stars chase each other along one path, held there only by their own gravity', dt: 0.005, eps: 0, n: null, nMax: 0, camera: 3, dot: 15, spawnMass: 0.3, trailEvery: 0.02 },
  // n here is stars per galaxy, so the scene has twice that plus the two centers
  { name: 'Galaxy collision', look: "as they pass, each galaxy's gravity pulls long tails of stars out of the other", dt: 0.002, eps: 0.05, n: 1000, nMax: 5000, camera: 6, dot: 8, spawnMass: 0.3, puff: 0.3, gas: 5, spread: 0.13 },
  // c = 8 puts the horizon at 2M / c^2 = 0.031, big enough to see, inside the roughly 0.05 the cluster's closest stars get to
  // the camera starts low beside the orbit plane, so the drawn disk crosses in front of the shadow
  { name: 'Black hole vs cluster', look: 'the black hole pulls hardest on the nearest stars, so the round cluster stretches into a stream', dt: 0.002, eps: 0.01, n: 1000, nMax: 5000, camera: 3.5, dot: 6, spawnMass: 0.3, lightSpeed: 8, tilt: 6, puff: 0.08, gas: 0.6, shine: 0.4, spread: 0.03 },
  { name: 'Disk galaxy', look: 'stars near the middle go around many times while the edge goes around once', dt: 0.002, eps: 0.01, n: 2000, nMax: 10000, camera: 2.7, dot: 6, spawnMass: 0.1, puff: 0.2, gas: 5, spread: 0.08 },
];

// the scene that loads first, and the tree accuracy the page starts with
export const START_PRESET = 2;
export const START_THETA = 0.7;

// true on phones and tablets, anything where the main pointer is a finger
export const TOUCH = matchMedia('(pointer: coarse)').matches;

// which looks are on when the page opens, glow starts off on phones since it costs gpu time
// trails start off because they smear the whole picture while the camera turns
// gas also brings the made up stars around each body, it's drawn small so phones can afford it
// lensing only shows up on scenes with a black hole
export const START_EFFECTS = { glow: !TOUCH, gas: true, trails: false, speedColors: true, lensing: true };

// starting body count for a scene, halved on touch devices since phones have far less to spend on physics
export function defaultN(preset: number) {
  const n = PRESETS[preset].n;
  if (n === null) return 0;
  return TOUCH ? Math.max(100, Math.round(n / 200) * 100) : n;
}
