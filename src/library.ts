import { $, button } from './dom';
import { getJSON } from './api';
import { state } from './state';
import { getActiveRobot } from './robots';
import { refreshMissions } from './missions';

interface LibraryMission {
  name: string;
  map: string;
  waypoint_count: number;
  hash: string;
  source_robot_id: number | null;
  source_robot_name: string | null;
  created_at: number;
  updated_at: number;
}

interface RobotMission {
  name: string;
  map: string;
}

interface RobotMap {
  name: string;
}

let library: LibraryMission[] = [];
let robotMissions = new Map<string, RobotMission>();
let robotMaps = new Set<string>();
let robotOnline = false;
let activeRobotId: number | null = null;
let activeRobotName = '';
let busy = false;

async function gatewayJson(path: string, init?: RequestInit): Promise<any> {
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
    throw new Error(data.detail || ('HTTP ' + response.status));
  }
  return data;
}

function showMsg(text: string, bad = false): void {
  const msg = $('library-msg');
  msg.textContent = text;
  msg.className = 'drawer-msg' + (bad ? ' bad' : '');
}

function fmtTime(sec: number): string {
  const date = new Date(Number(sec) * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function updatePullButton(): void {
  const pull = $<HTMLButtonElement>('library-pull-btn');
  if (activeRobotId === null) {
    pull.textContent = 'Pull from robot';
    pull.disabled = true;
    return;
  }
  pull.textContent = 'Pull from ' + activeRobotName;
  pull.disabled = busy || !robotOnline;
}

function renderLibraryList(): void {
  const list = $('library-list');
  list.replaceChildren();
  if (!library.length) {
    const empty = document.createElement('p');
    empty.className = 'robot-empty';
    empty.textContent = activeRobotId === null
      ? 'Library is empty. Select a robot, then pull its missions.'
      : 'Library is empty — pull missions from the active robot.';
    list.append(empty);
    return;
  }
  for (const mission of library) {
    const onRobot = robotMissions.has(mission.name);
    const mapAvailable = robotMaps.has(mission.map);
    const row = document.createElement('div');
    row.className = 'map-row';

    const head = document.createElement('div');
    head.className = 'map-row-head';
    const name = document.createElement('span');
    name.className = 'map-row-name';
    name.textContent = mission.name;
    const badge = document.createElement('span');
    if (activeRobotId === null) {
      badge.className = 'badge';
      badge.textContent = 'library';
    } else if (!robotOnline) {
      badge.className = 'badge bad';
      badge.textContent = 'robot offline';
    } else if (onRobot) {
      badge.className = 'badge active';
      badge.textContent = 'on robot';
    } else if (!mapAvailable) {
      badge.className = 'badge bad';
      badge.textContent = 'needs map';
    } else {
      badge.className = 'badge';
      badge.textContent = 'not on robot';
    }
    head.append(name, badge);

    const meta = document.createElement('div');
    meta.className = 'map-row-meta';
    meta.textContent = mission.map + ' · ' + mission.waypoint_count + ' waypoints' +
      (mission.source_robot_name ? ' · from ' + mission.source_robot_name : '') +
      ' · ' + fmtTime(mission.updated_at);

    const actions = document.createElement('div');
    actions.className = 'map-row-actions';
    const push = button('Push', 'primary', () => pushMission(mission),
      busy || activeRobotId === null || !robotOnline || !mapAvailable);
    if (activeRobotId !== null && robotOnline && !mapAvailable) {
      push.title = 'Map is missing on the active robot';
    }
    actions.append(push);
    actions.append(button('Remove', 'danger', () => removeMission(mission), busy));

    row.append(head, meta, actions);
    list.append(row);
  }
}

async function refreshLibrary(): Promise<void> {
  const robot = getActiveRobot();
  activeRobotId = robot ? robot.id : null;
  activeRobotName = robot ? robot.name : '';
  robotOnline = false;
  robotMissions = new Map();
  robotMaps = new Set();
  const errors: string[] = [];

  try {
    const data = await gatewayJson('/api/v1/library/missions');
    library = Array.isArray(data.missions) ? data.missions : [];
  } catch (error) {
    library = [];
    errors.push('Library unavailable: ' + error.message);
  }

  if (robot) {
    try {
      const [missionsResp, mapsResp] = await Promise.all([
        getJSON<{ missions: RobotMission[] }>('/api/v1/missions'),
        getJSON<{ maps: RobotMap[] }>('/api/v1/maps'),
      ]);
      robotMissions = new Map(
        (missionsResp.data.missions || []).map((item) => [item.name, item]));
      robotMaps = new Set(
        (mapsResp.data.maps || []).map((item) => item.name));
      robotOnline = true;
    } catch (error) {
      errors.push('Active robot unavailable: ' + error.message);
    }
  }

  updatePullButton();
  renderLibraryList();
  if (errors.length) showMsg(errors.join(' · '), true);
}

async function pullFromRobot(): Promise<void> {
  if (busy) return;
  const robot = getActiveRobot();
  if (!robot) {
    showMsg('Select a robot first', true);
    return;
  }
  busy = true;
  updatePullButton();
  renderLibraryList();
  showMsg('Pulling missions from ' + robot.name + '…');
  let text = '';
  let bad = false;
  try {
    const data = await gatewayJson('/api/v1/library/missions/pull/' + robot.id, {
      method: 'POST',
    });
    text = 'Pulled from ' + robot.name + ': ' + data.added + ' added, ' +
      data.updated + ' updated, ' + data.unchanged + ' unchanged.';
  } catch (error) {
    text = 'Pull failed: ' + error.message;
    bad = true;
  } finally {
    busy = false;
  }
  await refreshLibrary();
  showMsg(text, bad);
}

async function pushMission(mission: LibraryMission): Promise<void> {
  if (busy) return;
  const robot = getActiveRobot();
  if (!robot) {
    showMsg('Select a robot first', true);
    return;
  }
  busy = true;
  updatePullButton();
  renderLibraryList();
  showMsg('Pushing ' + mission.name + ' to ' + robot.name + '…');
  let text = '';
  let bad = false;
  try {
    await gatewayJson(
      '/api/v1/library/missions/' + encodeURIComponent(mission.name) +
      '/push/' + robot.id,
      { method: 'POST' },
    );
    text = 'Pushed ' + mission.name + ' to ' + robot.name + '.';
    await refreshMissions(true).catch(() => {});
  } catch (error) {
    text = 'Push failed: ' + error.message;
    bad = true;
  } finally {
    busy = false;
  }
  await refreshLibrary();
  showMsg(text, bad);
}

async function removeMission(mission: LibraryMission): Promise<void> {
  if (busy) return;
  if (!window.confirm('Remove mission "' + mission.name + '" from the central library?')) {
    return;
  }
  busy = true;
  updatePullButton();
  renderLibraryList();
  let text = 'Removed ' + mission.name + ' from the library.';
  let bad = false;
  try {
    await gatewayJson(
      '/api/v1/library/missions/' + encodeURIComponent(mission.name),
      { method: 'DELETE' },
    );
  } catch (error) {
    text = 'Remove failed: ' + error.message;
    bad = true;
  } finally {
    busy = false;
  }
  await refreshLibrary();
  showMsg(text, bad);
}

export async function openLibraryDrawer(): Promise<void> {
  state.libraryOpen = true;
  $('library-drawer').classList.add('open');
  $('library-drawer').setAttribute('aria-hidden', 'false');
  $('drawer-backdrop').hidden = false;
  showMsg('');
  updatePullButton();
  renderLibraryList();
  await refreshLibrary();
}

export function closeLibraryDrawer(): void {
  state.libraryOpen = false;
  $('library-drawer').classList.remove('open');
  $('library-drawer').setAttribute('aria-hidden', 'true');
  if (!state.mapsOpen && !state.missionsOpen && !state.systemOpen) {
    $('drawer-backdrop').hidden = true;
  }
}

export function initLibrary(): void {
  $('library-close').addEventListener('click', closeLibraryDrawer);
  $('library-pull-btn').addEventListener('click', () => { pullFromRobot(); });
}
