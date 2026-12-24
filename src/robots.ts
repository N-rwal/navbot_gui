import { $, button } from './dom';
import { setApiBase } from './api';

export interface Robot {
  id: number;
  name: string;
  url: string;
  auth: boolean;
  meta?: Record<string, unknown>;
}

export interface ProbeResult {
  ok: boolean;
  ms: number;
  status?: number;
  error?: string;
  authRequired?: boolean;
}

const ACTIVE_KEY = 'navui.activeRobotId.v3';
const PROBE_TIMEOUT_MS = 3000;

let robots: Robot[] = [];
let active: Robot | null = null;
let open = false;
let editingId: number | null = null;

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    /* storage unavailable */
  }
}

function cleanOldStorage(): void {
  try {
    for (const key of [
      'navui.robots.v1', 'navui.activeRobot.v1',
      'navui.robots.v2', 'navui.activeRobot.v2',
    ]) localStorage.removeItem(key);
  } catch (error) {
    /* ignore */
  }
}

function parseRobotList(value: unknown): Robot[] {
  const rawList = value && typeof value === 'object' &&
    Array.isArray((value as { robots?: unknown[] }).robots)
    ? (value as { robots: unknown[] }).robots
    : [];
  const out: Robot[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as {
      id?: unknown; name?: unknown; url?: unknown;
      auth?: unknown; meta?: unknown;
    };
    if (typeof raw.id !== 'number' || typeof raw.name !== 'string' ||
        typeof raw.url !== 'string') continue;
    const robot: Robot = {
      id: raw.id,
      name: raw.name,
      url: raw.url,
      auth: Boolean(raw.auth),
    };
    if (raw.meta && typeof raw.meta === 'object') {
      robot.meta = raw.meta as Record<string, unknown>;
    }
    out.push(robot);
  }
  return out;
}

async function requestJson(path: string, init?: RequestInit): Promise<any> {
  const response = await fetch(path, {
    cache: 'no-store',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init && init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.detail || ('HTTP ' + response.status)) as
      Error & { authRequired?: boolean };
    error.authRequired = Boolean(data.auth_required);
    throw error;
  }
  return data;
}

async function fetchRobots(): Promise<Robot[]> {
  const data = await requestJson('/api/v1/robots');
  return parseRobotList(data);
}

function applyActive(robot: Robot): void {
  active = robot;
  storageSet(ACTIVE_KEY, String(robot.id));
  setApiBase('/api/v1/robots/' + robot.id + '/proxy', '');
  updateHeader();
}

function updateHeader(): void {
  $('robot-name').textContent = active ? active.name : 'no robot';
  document.title = 'navbot · ' + (active ? active.name : 'no robot');
}

export function getActiveRobot(): Robot | null {
  return active;
}

export async function probeRobot(robot: Robot): Promise<ProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  const started = performance.now();
  try {
    const response = await fetch(
      '/api/v1/robots/' + robot.id + '/proxy/api/v1/status',
      { cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } },
    );
    if (!response.ok) {
      const authRequired = response.status === 401 || response.status === 403;
      return {
        ok: false,
        ms: performance.now() - started,
        status: response.status,
        authRequired,
        error: authRequired ? 'authentication required' : 'HTTP ' + response.status,
      };
    }
    await response.json().catch(() => ({}));
    return { ok: true, ms: performance.now() - started, status: response.status };
  } catch (error) {
    let message = (error && error.message) || 'unreachable';
    if (error && error.name === 'AbortError') message = 'timeout';
    return { ok: false, ms: performance.now() - started, error: message };
  } finally {
    clearTimeout(timer);
  }
}

function showAuthBlock(show: boolean): void {
  const block = $('robot-auth');
  block.hidden = !show;
  if (show) {
    const user = $<HTMLInputElement>('robot-new-user');
    if (!user.value && !$<HTMLInputElement>('robot-new-token').value) user.focus();
  }
}

function setSubmitLabel(label: string): void {
  $('robot-add-btn').textContent = label;
}

function prefillForm(robot: Robot): void {
  $<HTMLInputElement>('robot-new-name').value = robot.name;
  $<HTMLInputElement>('robot-new-url').value = robot.url;
  $<HTMLInputElement>('robot-new-user').value = '';
  $<HTMLInputElement>('robot-new-pass').value = '';
  $<HTMLInputElement>('robot-new-token').value = '';
  setSubmitLabel('Save');
}

function showMsg(text: string, bad = false): void {
  const msg = $('robot-msg');
  msg.textContent = text;
  msg.className = 'drawer-msg' + (bad ? ' bad' : '');
}

function activateRobot(robot: Robot): void {
  applyActive(robot);
  window.location.reload();
}

async function chooseRobot(robot: Robot): Promise<void> {
  if (active && robot.id === active.id) {
    closeRobotDialog();
    return;
  }
  showMsg('Connecting to ' + robot.url + '…');
  const result = await probeRobot(robot);
  if (result.ok) {
    activateRobot(robot);
    return;
  }
  editingId = robot.id;
  prefillForm(robot);
  showAuthBlock(Boolean(result.authRequired || robot.auth));
  if (result.authRequired) {
    showMsg(robot.name + ' requires authentication — enter credentials below, then Save.', true);
  } else {
    showMsg('Could not reach ' + robot.url + ': ' + (result.error || 'unreachable') +
      ' — update the address/credentials below if they changed.', true);
  }
}

async function removeRobot(robot: Robot): Promise<void> {
  if (robots.length <= 1) return;
  try {
    await requestJson('/api/v1/robots/' + robot.id, { method: 'DELETE' });
  } catch (error) {
    showMsg('Could not remove robot: ' + error.message, true);
    return;
  }
  robots = robots.filter((item) => item.id !== robot.id);
  if (active && active.id === robot.id) {
    const next = robots[0] || null;
    if (next) applyActive(next); else {
      active = null;
      storageSet(ACTIVE_KEY, '');
      setApiBase('', '');
      updateHeader();
    }
    window.location.reload();
    return;
  }
  renderRobotList();
}

function renderRobotList(): void {
  const list = $('robot-list');
  list.replaceChildren();
  if (!robots.length) {
    const empty = document.createElement('p');
    empty.className = 'robot-empty';
    empty.textContent = 'No robots yet. Add one below.';
    list.append(empty);
    return;
  }
  for (const robot of robots) {
    const current = Boolean(active && robot.id === active.id);
    const row = document.createElement('div');
    row.className = 'map-row robot-row' + (current ? ' active' : '');

    const head = document.createElement('div');
    head.className = 'map-row-head';
    const name = document.createElement('span');
    name.className = 'map-row-name';
    name.textContent = robot.name;
    const status = document.createElement('span');
    status.className = 'badge';
    status.textContent = 'checking';
    head.append(name, status);

    const meta = document.createElement('div');
    meta.className = 'map-row-meta';
    meta.textContent = robot.url + (robot.auth ? ' · auth' : '');

    const actions = document.createElement('div');
    actions.className = 'map-row-actions';
    actions.append(button(
      current ? 'Connected' : 'Connect',
      current ? 'primary' : null,
      () => chooseRobot(robot),
      current));
    actions.append(button(
      'Remove', 'danger',
      () => removeRobot(robot),
      robots.length <= 1));

    row.append(head, meta, actions);
    list.append(row);

    probeRobot(robot).then((result) => {
      if (result.ok) {
        status.textContent = 'online';
        status.className = 'badge active';
      } else if (result.authRequired) {
        status.textContent = 'auth needed';
        status.className = 'badge bad';
      } else {
        status.textContent = 'offline';
        status.className = 'badge bad';
      }
    });
  }
}

async function connectNewRobot(): Promise<void> {
  const nameInput = $<HTMLInputElement>('robot-new-name');
  const urlInput = $<HTMLInputElement>('robot-new-url');
  const userInput = $<HTMLInputElement>('robot-new-user');
  const passInput = $<HTMLInputElement>('robot-new-pass');
  const tokenInput = $<HTMLInputElement>('robot-new-token');
  const addBtn = $<HTMLButtonElement>('robot-add-btn');
  showMsg('');

  const url = urlInput.value.trim();
  if (!url) {
    showMsg('Enter a robot address', true);
    return;
  }
  const payload = {
    name: nameInput.value.trim(),
    url,
    username: userInput.value,
    password: passInput.value,
    token: tokenInput.value.trim(),
  };
  const isEdit = editingId !== null;
  const path = isEdit ? '/api/v1/robots/' + editingId : '/api/v1/robots';
  const method = isEdit ? 'PUT' : 'POST';

  addBtn.disabled = true;
  showMsg((isEdit ? 'Saving ' : 'Connecting to ') + url + '…');
  try {
    const data = await requestJson(path, { method, body: JSON.stringify(payload) });
    const robot = parseRobotList({ robots: [data.robot] })[0];
    if (!robot) throw new Error('Gateway returned an invalid robot');
    const index = robots.findIndex((item) => item.id === robot.id);
    if (index >= 0) robots[index] = robot; else robots.push(robot);
    editingId = null;
    applyActive(robot);
    showMsg('Connected.');
    window.location.reload();
  } catch (error) {
    showAuthBlock(Boolean(error.authRequired || isEdit));
    if (error.authRequired) {
      showMsg(isEdit ? 'Authentication failed — check credentials.' :
        url + ' requires authentication — enter username/password or token.', true);
    } else {
      showMsg(error.message || 'Could not connect', true);
    }
    addBtn.disabled = false;
  }
}

function resetForm(): void {
  $<HTMLInputElement>('robot-new-name').value = '';
  $<HTMLInputElement>('robot-new-url').value = '';
  $<HTMLInputElement>('robot-new-user').value = '';
  $<HTMLInputElement>('robot-new-pass').value = '';
  $<HTMLInputElement>('robot-new-token').value = '';
  $<HTMLButtonElement>('robot-add-btn').disabled = false;
  editingId = null;
  setSubmitLabel('Connect');
  showAuthBlock(false);
}

export async function openRobotDialog(): Promise<void> {
  open = true;
  $('robot-backdrop').hidden = false;
  $('robot-dialog').hidden = false;
  resetForm();
  showMsg('');
  renderRobotList();
  try {
    robots = await fetchRobots();
    renderRobotList();
  } catch (error) {
    /* keep previous list */
  }
}

export function closeRobotDialog(): void {
  open = false;
  $('robot-backdrop').hidden = true;
  $('robot-dialog').hidden = true;
}

export async function initRobots(): Promise<void> {
  cleanOldStorage();
  try {
    robots = await fetchRobots();
  } catch (error) {
    robots = [];
  }
  const savedActive = storageGet(ACTIVE_KEY) || '';
  active = robots.find((robot) => String(robot.id) === savedActive) || robots[0] || null;
  if (active) applyActive(active); else {
    setApiBase('', '');
    updateHeader();
  }

  $('robot-switch').addEventListener('click', openRobotDialog);
  $('robot-close').addEventListener('click', closeRobotDialog);
  $('robot-backdrop').addEventListener('click', closeRobotDialog);
  $('robot-form').addEventListener('submit', (event) => {
    event.preventDefault();
    connectNewRobot();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && open) closeRobotDialog();
  });
}
