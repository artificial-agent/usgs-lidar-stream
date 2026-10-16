/** DOM helpers. Text goes in through textContent only, never as HTML. */

/** The element with this id; throws when the page has no such element. */
export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`page: #${id} is missing or is not a ${type.name}`);
  return el;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** A small colour square. */
export function swatch(css: string): HTMLSpanElement {
  const s = el('span', 'sw');
  s.style.background = css;
  return s;
}

/** A colour ramp with a label under each end and one in the middle. */
export function ramp(gradient: string, lo: string, mid: string, hi: string): HTMLElement[] {
  const bar = el('div', 'ramp');
  bar.style.background = gradient;
  const ends = el('div', 'ends');
  ends.append(el('span', '', lo), el('span', '', mid), el('span', '', hi));
  return [bar, ends];
}
