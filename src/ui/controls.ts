import type { ColorMode } from '../color/modes';
import { BUDGET_MAX_M, BUDGET_MIN_M } from '../config';
import { DEFAULT_ENGINE_OPTIONS } from '../engine/engine';
import { byId } from './dom';
import { clampBudget } from './url';

export interface Settings {
  colorMode: ColorMode;
  shading: boolean;
  groundOnly: boolean;
  hideNoise: boolean;
  pointSize: number;
  adaptiveSize: boolean;
  targetPx: number;
  /** Points. */
  budget: number;
  footprints: boolean;
  costmapOpacity: number;
}

export const DEFAULT_SETTINGS: Settings = {
  colorMode: 'elevation',
  shading: true,
  groundOnly: false,
  hideNoise: true,
  pointSize: 2,
  adaptiveSize: true,
  targetPx: DEFAULT_ENGINE_OPTIONS.targetPx,
  budget: DEFAULT_ENGINE_OPTIONS.pointBudget,
  footprints: true,
  costmapOpacity: 0.55,
};

const COLOR_MODES: readonly ColorMode[] = ['elevation', 'classification', 'intensity', 'rgb', 'project'];
const isColorMode = (v: string): v is ColorMode => (COLOR_MODES as readonly string[]).includes(v);

// --- Pure parts ---------------------------------------------------------------

/** Range of the engine's targetPx (point spacing in screen pixels; smaller is more detail). */
export const DETAIL_RANGE = { min: 1, max: 8 } as const;

/**
 * The Detail slider shows more detail on the right. The engine option is a
 * spacing (left = more detail), so the slider value is its mirror image. Pure.
 */
export function detailSliderValue(targetPx: number): number {
  return DETAIL_RANGE.min + DETAIL_RANGE.max - targetPx;
}

/** Inverse of detailSliderValue. Pure. */
export function targetPxFromSlider(value: number): number {
  return DETAIL_RANGE.min + DETAIL_RANGE.max - value;
}

/** A word for the detail level of a targetPx value. Pure. */
export function detailLabel(targetPx: number): string {
  if (targetPx <= 1.5) return 'Highest';
  if (targetPx <= 2.5) return 'High';
  if (targetPx <= 4) return 'Medium';
  if (targetPx <= 6) return 'Low';
  return 'Lowest';
}

export interface BudgetInput {
  /** New budget in millions of points, or null to keep the old value. */
  readonly millions: number | null;
  /** Text that explains a correction; empty when the value was used as typed. */
  readonly note: string;
}

/** Reads the "Max points" field: clamps it to the allowed range and explains a correction. Pure. */
export function readBudgetInput(raw: string): BudgetInput {
  const v = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(v) || v <= 0)
    return { millions: null, note: `Enter a number from ${BUDGET_MIN_M} to ${BUDGET_MAX_M}.` };
  const c = clampBudget(v);
  if (c > v) return { millions: c, note: `The minimum is ${BUDGET_MIN_M} million.` };
  if (c < v) return { millions: c, note: `The maximum is ${BUDGET_MAX_M} million.` };
  return { millions: c, note: '' };
}

export const HINT_FINE = 'Drag to move. Right-drag to turn and tilt. Scroll to zoom. Point at the data to read it.';
export const HINT_COARSE = 'Drag to move. Pinch to zoom. Turn and tilt with two fingers. Tap the data to read it.';

/** Help text for the pointer type. Pure. */
export function pointerHint(coarse: boolean): string {
  return coarse ? HINT_COARSE : HINT_FINE;
}

/** Position of a value in a range input, as a CSS percentage for the filled part of the track. Pure. */
export function rangeFill(value: number, min: number, max: number): string {
  const f = max > min ? (value - min) / (max - min) : 0;
  return `${(Math.max(0, Math.min(1, f)) * 100).toFixed(1)}%`;
}

// --- DOM ----------------------------------------------------------------------

export interface ControlHandlers {
  /** A setting changed that needs a new frame. */
  readonly changed: () => void;
  /** The engine needs new options (budget or detail). */
  readonly engine: (o: { pointBudget: number; targetPx: number }) => void;
  readonly trajectoryFile: (f: File) => Promise<void>;
  readonly costmapFile: (f: File) => Promise<void>;
  readonly sampleOverlays: () => Promise<void>;
  readonly clearOverlays: () => void;
}

/**
 * The phone layout: a narrow screen, or a short touch screen (a phone in
 * landscape). The panel is then a sheet over the map. index.html uses the
 * same media query.
 */
const PHONE_LAYOUT_QUERY = '(max-width: 640px), (max-height: 500px) and (pointer: coarse)';

/** True while the phone layout is active. */
function isPhoneLayout(): boolean {
  return window.matchMedia(PHONE_LAYOUT_QUERY).matches;
}

/** Opens or folds the panel; set by bindControls. */
let setPanel: ((open: boolean) => void) | null = null;

/** Opens or folds the panel. Does nothing before bindControls. */
function setPanelOpen(open: boolean): void {
  setPanel?.(open);
}

/**
 * Folds the panel in the phone layout, so that the map shows the result of
 * an action (a search, a jump, the example). On a larger screen the panel
 * stays as it is.
 */
export function foldPanelOnPhone(): void {
  if (isPhoneLayout()) setPanelOpen(false);
}

/** Controls that change only how points look; the overview shows survey outlines, not points. */
const POINT_LOOK_CONTROLS = ['color-mode', 'shading', 'ground-only', 'hide-noise', 'point-size', 'adaptive-size'] as const;

let overviewShown: boolean | null = null;
let bound = false;

/**
 * Tells the panel whether the view is in the overview (below the streaming
 * zoom). Cheap when nothing changes, so the render loop can call it each frame.
 */
export function setOverview(on: boolean): void {
  if (!bound || on === overviewShown) return;
  overviewShown = on;
  for (const id of POINT_LOOK_CONTROLS) {
    const e = document.getElementById(id);
    if (e instanceof HTMLInputElement || e instanceof HTMLSelectElement) e.disabled = on;
  }
  document.getElementById('point-size-field')?.classList.toggle('disabled', on);
  const note = document.getElementById('overview-note');
  if (note) note.hidden = !on;
}

export type FileKind = 'trajectory' | 'costmap';
export type MessageLevel = 'error' | 'warn' | 'ok';

/** Shows a message under a file picker; null clears it. */
export function setFileMessage(kind: FileKind, msg: { readonly text: string; readonly level: MessageLevel } | null): void {
  const e = document.getElementById(`${kind}-msg`);
  if (!e) return;
  e.textContent = msg?.text ?? '';
  e.className = `field-msg${msg ? ` ${msg.level}` : ''}`;
}

/**
 * Shows which overlay files are loaded (file name on the picker button) and
 * enables the controls that need an overlay.
 */
export function setOverlayState(s: { readonly trajectory: string | null; readonly costmap: string | null }): void {
  const show = (kind: FileKind, name: string | null): void => {
    const label = document.getElementById(`${kind}-name`);
    const text = label?.firstElementChild;
    if (!label || !text) return;
    text.textContent = name ?? 'Choose file';
    label.title = name ? `${name}. Choose another file to replace it.` : '';
    label.parentElement?.classList.toggle('loaded', name !== null);
  };
  show('trajectory', s.trajectory);
  show('costmap', s.costmap);
  const clear = document.getElementById('clear-overlays');
  if (clear instanceof HTMLButtonElement) clear.disabled = s.trajectory === null && s.costmap === null;
  const opacity = document.getElementById('costmap-opacity');
  if (opacity instanceof HTMLInputElement) opacity.disabled = s.costmap === null;
  document.getElementById('costmap-opacity-field')?.classList.toggle('disabled', s.costmap === null);
}

/** A range input with its value shown in an <output>; `--fill` colors the track up to the thumb. */
function bindRange(
  id: string,
  initial: number,
  format: (v: number) => string,
  onInput: (v: number) => void,
  event: 'input' | 'change' = 'input',
): HTMLInputElement {
  const input = byId(id, HTMLInputElement);
  const out = document.getElementById(`${id}-value`);
  const show = (): void => {
    const v = Number(input.value);
    input.style.setProperty('--fill', rangeFill(v, Number(input.min), Number(input.max)));
    if (out) out.textContent = format(v);
    input.setAttribute('aria-valuetext', format(v));
  };
  input.value = String(initial);
  show();
  input.addEventListener('input', show);
  input.addEventListener(event, () => onInput(Number(input.value)));
  return input;
}

/**
 * Binds the panel inputs to `settings` (the UI shell owns this object and
 * changes it here) and shows the initial values.
 */
export function bindControls(settings: Settings, h: ControlHandlers): void {
  const check = (id: string, key: 'shading' | 'groundOnly' | 'hideNoise' | 'adaptiveSize' | 'footprints'): void => {
    const input = byId(id, HTMLInputElement);
    input.checked = settings[key];
    input.onchange = () => {
      settings[key] = input.checked;
      h.changed();
    };
  };
  check('shading', 'shading');
  check('ground-only', 'groundOnly');
  check('hide-noise', 'hideNoise');
  check('adaptive-size', 'adaptiveSize');
  check('footprints', 'footprints');

  const mode = byId('color-mode', HTMLSelectElement);
  mode.value = settings.colorMode;
  mode.onchange = () => {
    if (isColorMode(mode.value)) settings.colorMode = mode.value;
    h.changed();
  };

  bindRange(
    'point-size',
    settings.pointSize,
    (v) => `${v} px`,
    (v) => {
      settings.pointSize = v;
      h.changed();
    },
  );
  bindRange(
    'costmap-opacity',
    settings.costmapOpacity,
    (v) => `${Math.round(v * 100)}%`,
    (v) => {
      settings.costmapOpacity = v;
      h.changed();
    },
  );
  // Right = more detail; the engine option is the mirror image. Changes go to the engine on release only.
  bindRange(
    'target-px',
    detailSliderValue(settings.targetPx),
    (v) => detailLabel(targetPxFromSlider(v)),
    (v) => {
      settings.targetPx = targetPxFromSlider(v);
      h.engine({ pointBudget: settings.budget, targetPx: settings.targetPx });
    },
    'change',
  );

  const budget = byId('budget', HTMLInputElement);
  const budgetNote = byId('budget-note', HTMLParagraphElement);
  budget.value = String(settings.budget / 1e6);
  budget.onchange = () => {
    const r = readBudgetInput(budget.value);
    budgetNote.textContent = r.note;
    if (r.millions !== null) {
      settings.budget = r.millions * 1e6;
      h.engine({ pointBudget: settings.budget, targetPx: settings.targetPx });
    }
    budget.value = String(settings.budget / 1e6);
  };

  // A file input keeps its value; clear it so that the same file can load again.
  const file = (id: string, load: (f: File) => Promise<void>): void => {
    const input = byId(id, HTMLInputElement);
    input.onchange = async () => {
      const f = input.files?.[0];
      input.value = '';
      if (f) await load(f);
    };
  };
  file('trajectory-file', h.trajectoryFile);
  file('costmap-file', h.costmapFile);
  const sample = byId('sample-overlays', HTMLButtonElement);
  sample.onclick = async () => {
    sample.disabled = true;
    try {
      await h.sampleOverlays();
    } finally {
      sample.disabled = false;
    }
  };
  const clear = byId('clear-overlays', HTMLButtonElement);
  clear.onclick = () => {
    const focused = document.activeElement === clear;
    h.clearOverlays();
    // The button turns itself off: the focus goes to "Load example" (or, while the example loads, to the section title), not back to the start of the page.
    if (focused && clear.disabled)
      (sample.disabled ? byId('section-data', HTMLDetailsElement).querySelector('summary')! : sample).focus({ preventScroll: true });
  };

  // Help text for mouse or touch; a laptop with a touch screen can change between them.
  const hint = byId('hint', HTMLParagraphElement);
  const coarse = window.matchMedia('(pointer: coarse)');
  const showHint = (): void => {
    hint.textContent = pointerHint(coarse.matches);
  };
  showHint();
  coarse.addEventListener('change', showHint);

  // The panel folds; in the phone layout it starts folded, so that the map shows.
  const panel = byId('panel', HTMLElement);
  const body = byId('panel-body', HTMLDivElement);
  const toggle = byId('panel-toggle', HTMLButtonElement);
  const setOpen = (open: boolean): void => {
    // The focus must not stay on a control that the fold hides: it goes to the toggle.
    const focusInBody = !open && body.contains(document.activeElement);
    panel.classList.toggle('collapsed', !open);
    toggle.textContent = open ? 'Hide' : 'Settings';
    toggle.title = open ? 'Hide the settings' : 'Show the settings';
    toggle.setAttribute('aria-expanded', String(open));
    if (focusInBody) toggle.focus({ preventScroll: true });
  };
  setOpen(!isPhoneLayout());
  setPanel = setOpen;
  toggle.onclick = () => setOpen(panel.classList.contains('collapsed'));

  bound = true;
  setOverlayState({ trajectory: null, costmap: null });
}
