import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PRESETS, START_EFFECTS, START_PRESET, START_THETA, TOUCH, defaultN } from './presets';
import { getReadout, subscribe } from './store';
import { GlidePill, HoldButton, IconSwap, Slider } from './ui';

// what the panel can ask the sim to do, handed in by main.ts
export interface Actions {
  load(preset: number, n: number): void;
  setPaused(paused: boolean): void;
  setSpeed(speed: number): void;
  setTheta(theta: number): void;
  setGlow(on: boolean): void;
  setGas(on: boolean): void;
  setLensing(on: boolean): void;
  setTrails(on: boolean): void;
  setSpeedColors(on: boolean): void;
}

// the looks the panel can switch on and off, with the label each one shows
const EFFECTS = [
  { key: 'glow', label: 'glow' },
  { key: 'gas', label: 'gas and extra stars' },
  { key: 'trails', label: 'trails' },
  { key: 'speedColors', label: 'color by speed' },
  { key: 'lensing', label: 'black hole lensing and disk' },
] as const;
type Effect = (typeof EFFECTS)[number]['key'];

// the speed slider steps through these, as multiples of normal speed
const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

// where the code lives, linked from the panel header
const SOURCE = 'https://github.com/joshuacortes195/gravity-sandbox';

// the live numbers, the only part that re-renders twice a second
function Readouts() {
  const r = useSyncExternalStore(subscribe, getReadout);
  return (
    <dl className="readouts">
      <dt>bodies</dt>
      <dd>{r.bodies}</dd>
      <dt>fps</dt>
      <dd>{r.fps.toFixed(0)}</dd>
      <dt>physics</dt>
      <dd>{r.msPerStep.toFixed(2)} ms/step</dd>
      <dt>build</dt>
      <dd>{r.build}</dd>
      <dt>threads</dt>
      <dd>{r.threads}</dd>
      <dt>steps/s</dt>
      <dd>{r.stepsPerSecond.toFixed(0)}</dd>
      <dt>sim time</dt>
      <dd>{r.simTime.toFixed(2)}</dd>
      <dt>energy drift</dt>
      <dd>{r.drift === null ? 'measuring' : r.drift.toExponential(1)}</dd>
    </dl>
  );
}

// the control panel in the corner: scene picker, sliders and the readouts
export function Panel({ actions }: { actions: Actions }) {
  const [preset, setPreset] = useState(START_PRESET);
  const [n, setN] = useState(defaultN(START_PRESET));
  const [paused, setPaused] = useState(false);
  // phones start with the panel folded up so the sim gets the whole screen
  const [open, setOpen] = useState(!TOUCH);
  const [speedIndex, setSpeedIndex] = useState(2);
  const [theta, setTheta] = useState(START_THETA);
  const [effects, setEffects] = useState(START_EFFECTS);
  const p = PRESETS[preset];
  // the scene tabs row, the glide pill measures the picked tab inside it
  const sceneRow = useRef<HTMLDivElement>(null);

  // flips one look on or off in both the panel and the renderer
  function toggleEffect(key: Effect) {
    const on = !effects[key];
    setEffects({ ...effects, [key]: on });
    if (key === 'glow') actions.setGlow(on);
    else if (key === 'gas') actions.setGas(on);
    else if (key === 'lensing') actions.setLensing(on);
    else if (key === 'trails') actions.setTrails(on);
    else actions.setSpeedColors(on);
  }

  // flips pause in both the panel and the sim
  function togglePause() {
    setPaused(!paused);
    actions.setPaused(!paused);
  }

  // space bar pauses and plays, unless a control has focus and wants the key itself (a checkbox ticks with space)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target;
      const wantsSpace = t instanceof HTMLSelectElement || t instanceof HTMLButtonElement || (t instanceof HTMLInputElement && t.type === 'checkbox');
      if (e.code !== 'Space' || wantsSpace) return;
      e.preventDefault();
      togglePause();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // switching scenes puts the body count back to that scene's default
  function pickPreset(i: number) {
    const count = defaultN(i);
    setPreset(i);
    setN(count);
    actions.load(i, count);
  }

  // a new body count rebuilds the scene from scratch
  function pickN(count: number) {
    setN(count);
    actions.load(preset, count);
  }

  return (
    <>
    {/* the panel wipes in from the top when the page loads */}
    <div className="panel reveal-mask" data-open={open}>
      {/* title, a link to the code and the button that folds the panel away */}
      <header>
        <h1>Gravity Sandbox</h1>
        <a href={SOURCE} target="_blank" rel="noreferrer">
          code
        </a>
        {/* folds the panel, the label blurs over when it flips */}
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          <IconSwap swapKey={open ? 'hide' : 'show'}>{open ? 'hide' : 'show'}</IconSwap>
        </button>
      </header>

      {/* everything under the header, left out while the panel is folded */}
      {open ? (
        <>
          {/* the scrolling part, so on short screens the hint at the bottom stays put */}
          <div className="panel-body">
            {/* scene picker, a row of tabs with a pill that slides to the picked scene */}
            <div ref={sceneRow} className="scene-tabs" role="tablist" aria-label="scene">
              {PRESETS.map((s, i) => (
                <button key={s.name} type="button" role="tab" aria-selected={preset === i} onClick={() => pickPreset(i)}>
                  {s.name}
                </button>
              ))}
              <GlidePill hostRef={sceneRow} activeKey={preset} className="scene-pill" />
            </div>

            {/* pause and restart, play/pause is the main action so it gets the most room */}
            <div className="buttons">
              {/* play and pause, the magnetic lean is for mouse only */}
              <button data-magnetic onClick={togglePause}>
                <IconSwap swapKey={paused ? 'play' : 'pause'}>{paused ? 'play' : 'pause'}</IconSwap>
              </button>
              {/* restart throws the scene away, so it takes a hold instead of a tap */}
              <HoldButton label="Hold to restart the scene" onConfirm={() => actions.load(preset, n)}>
                restart
              </HoldButton>
            </div>

            {/* how many physics steps run per second, the timestep itself never changes */}
            <div className="field">
              <span>speed {SPEEDS[speedIndex]}x</span>
              <Slider
                label="simulation speed"
                valueText={`${SPEEDS[speedIndex]}x`}
                value={speedIndex}
                max={SPEEDS.length - 1}
                step={1}
                onChange={(i) => {
                  setSpeedIndex(i);
                  actions.setSpeed(SPEEDS[i]);
                }}
              />
            </div>

            {/* tree accuracy, smaller is more exact and slower, bigger is faster and rougher */}
            {/* stops at 0.2 because 0 is brute force, and one step of that at 10,000 stars froze the page for seconds */}
            <div className="field">
              <span>theta {theta.toFixed(2)}</span>
              <Slider
                label="tree accuracy theta"
                valueText={theta.toFixed(2)}
                value={theta}
                min={0.2}
                max={1.2}
                step={0.05}
                onChange={(v) => {
                  // rounds away the float noise the slider's steps leave behind
                  const t = Math.round(v * 100) / 100;
                  setTheta(t);
                  actions.setTheta(t);
                }}
              />
            </div>

            {/* body count, only for scenes that are made of many stars */}
            {p.n !== null ? (
              <div className="field">
                <span>
                  {preset === 2 ? 'stars per galaxy' : 'stars'} {n}
                </span>
                <Slider label={preset === 2 ? 'stars per galaxy' : 'stars'} valueText={String(n)} value={n} min={100} max={p.nMax} step={100} onChange={(v) => pickN(v)} />
              </div>
            ) : null}

            {/* switches for the looks, none of them touch the physics */}
            <div className="effects">
              {/* lensing only means something on a scene with a black hole, and gas only where there are thousands of stars */}
              {EFFECTS.filter((e) => (e.key !== 'lensing' || p.lightSpeed !== undefined) && (e.key !== 'gas' || p.n !== null)).map((e) => (
                <label key={e.key}>
                  <input type="checkbox" checked={effects[e.key]} onChange={() => toggleEffect(e.key)} />
                  {e.label}
                </label>
              ))}
            </div>

            <Readouts />
            </div>
          {/* how to use the sim, pinned under the scrolling part */}
          <p className="hint">
            {TOUCH ? 'drag to turn, pinch to zoom, tap to drop in a body' : 'drag to turn, scroll to zoom, click to drop in a body, space to pause'}
          </p>
        </>
      ) : TOUCH ? (
        // phones start folded, so the one thing worth knowing stays visible under the header
        <p className="hint">tap to drop in a body</p>
      ) : null}
    </div>
    {/* what to look for in the picked scene, along the bottom. taps go straight through it */}
    <p className="look" aria-live="polite">
      {p.look}
    </p>
    </>
  );
}
