import type { ColorMode } from '../color/modes';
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
  const size = byId('point-size', HTMLInputElement);
  size.value = String(settings.pointSize);
  size.oninput = () => {
    settings.pointSize = Number(size.value);
    h.changed();
  };
  const opacity = byId('costmap-opacity', HTMLInputElement);
  opacity.value = String(settings.costmapOpacity);
  opacity.oninput = () => {
    settings.costmapOpacity = Number(opacity.value);
    h.changed();
  };
  const target = byId('target-px', HTMLInputElement);
  target.value = String(settings.targetPx);
  target.onchange = () => {
    settings.targetPx = Number(target.value);
    h.engine({ pointBudget: settings.budget, targetPx: settings.targetPx });
  };
  const budget = byId('budget', HTMLInputElement);
  budget.value = String(settings.budget / 1e6);
  budget.onchange = () => {
    const v = Number(budget.value);
    if (!(v > 0)) {
      budget.value = String(settings.budget / 1e6);
      return;
    }
    settings.budget = clampBudget(v) * 1e6;
    budget.value = String(settings.budget / 1e6);
    h.engine({ pointBudget: settings.budget, targetPx: settings.targetPx });
  };

  // A file input keeps its value; clear it so that the same file can load again.
  const file = (id: string, load: (f: File) => Promise<void>): HTMLInputElement => {
    const input = byId(id, HTMLInputElement);
    input.onchange = async () => {
      const f = input.files?.[0];
      if (f) await load(f);
      input.value = '';
    };
    return input;
  };
  file('trajectory-file', h.trajectoryFile);
  file('costmap-file', h.costmapFile);
  byId('sample-overlays', HTMLButtonElement).onclick = () => void h.sampleOverlays();
  byId('clear-overlays', HTMLButtonElement).onclick = h.clearOverlays;

  // The panel folds; on a narrow screen it starts folded, so that the map shows.
  const panel = byId('panel', HTMLDivElement);
  const toggle = byId('panel-toggle', HTMLButtonElement);
  const setOpen = (open: boolean): void => {
    panel.classList.toggle('collapsed', !open);
    toggle.textContent = open ? 'Hide' : 'Settings';
    toggle.setAttribute('aria-expanded', String(open));
  };
  setOpen(!window.matchMedia('(max-width: 640px)').matches);
  toggle.onclick = () => setOpen(panel.classList.contains('collapsed'));
}
