import { state } from './state';

export type UiElement = HTMLElement & {
  value: string;
  disabled: boolean;
  src: string;
};

export function $<T extends HTMLElement = UiElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
}

export function text(id: string, value: string): void {
  $(id).textContent = value;
}

export function strong(id: string, value: string, kind?: string | null): void {
  const el = $(id);
  el.textContent = value;
  el.className = kind || '';
}

export function pill(id: string, label: string, kind?: string | null): void {
  const el = $(id);
  el.textContent = label;
  el.className = 'pill' + (kind ? ' ' + kind : '');
}

export function fmt(value: unknown, digits?: number): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return num.toFixed(digits === undefined ? 2 : digits);
}

export function yaw(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const deg = Number(value) * 180 / Math.PI;
  if (!Number.isFinite(deg)) return '—';
  return deg.toFixed(0) + '°';
}

export function setHidden(el: HTMLElement, hidden: boolean): void {
  if (hidden) el.setAttribute('hidden', '');
  else el.removeAttribute('hidden');
}

export function setHint(message: string, kind?: string, ttl?: number): void {
  const hint = $('hint');
  hint.textContent = message;
  hint.className = 'hint' + (kind ? ' ' + kind : '');
  state.hintUntil = Date.now() + (ttl || 0);
}

export function button(
  label: string,
  kind: string | null,
  handler: (event: MouseEvent) => void,
  disabled?: boolean,
): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'btn' + (kind ? ' ' + kind : '');
  element.textContent = label;
  element.disabled = Boolean(disabled);
  element.addEventListener('click', handler);
  return element;
}
