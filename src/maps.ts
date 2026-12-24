import type { StatusResponse } from './types';
import { state, missionActiveNow, MAP_REFRESH_MS } from './state';
import { $, fmt, button } from './dom';
import { getJSON, sendJSON } from './api';

export function setDrawerMsg(message, kind, ttl) {
const el = $('maps-msg');
el.textContent = message;
el.className = 'drawer-msg' + (kind ? ' ' + kind : '');
state.drawerMsgUntil = Date.now() + (ttl || 0);
}

export function openDrawer() {
state.mapsOpen = true;
$('maps-drawer').classList.add('open');
$('maps-drawer').setAttribute('aria-hidden', 'false');
$('drawer-backdrop').hidden = false;
renderMapList(state.lastStatus, true);
renderMapDrawer(state.lastStatus);
refreshMaps(true);
refreshMappingStatus();
}

export function closeDrawer() {
state.mapsOpen = false;
$('maps-drawer').classList.remove('open');
$('maps-drawer').setAttribute('aria-hidden', 'true');
if (!state.missionsOpen && !state.systemOpen && !state.libraryOpen && !state.camerasOpen) $('drawer-backdrop').hidden = true;
}


export async function refreshMappingStatus() {
if (!state.mapsOpen) return;
try {
  const { data } = await getJSON('/api/v1/mapping');
  const session = data.session;
  if (session && session.name) state.mappingName = session.name;
  renderMapDrawer(state.lastStatus);
} catch (error) {
  /* helper unavailable; status.mode still tells us if mapping is running */
}
}

export function renderMappingPanel(status) {
const mapping = Boolean(status && status.mode === 'mapping');
const show = mapping || Boolean(state.mappingName);
const panel = $('mapping-panel');
panel.hidden = !show;
if (!show) return;
$('mapping-name').textContent = state.mappingName || 'active session';
$('mapping-stop').disabled = state.mapActionBusy;
}

export function renderMapList(status: any, force: any = false) {
const list = $('map-list');
const mapping = Boolean(
  (status && status.mode === 'mapping') || state.mappingName);
const navReady = Boolean(
  status && status.mode === 'navigation' && status.nav2_active === true);
const goalActive = Boolean(status && status.goal && status.goal.active);
const missionBusy = Boolean(
  missionActiveNow(status) || state.missionEdit);
const active = status && status.map ? status.map.name : null;
const signature = JSON.stringify({
  maps: state.maps.map((item) => [
    item.name, item.expandable, item.width, item.height, item.resolution,
  ]),
  active,
  mode: status && status.mode,
  busy: state.mapActionBusy,
  mappingName: state.mappingName,
  navReady,
  goalActive,
  missionBusy,
});
if (!force && signature === state.mapListSig) return;
state.mapListSig = signature;
list.replaceChildren();

if (!state.maps.length) {
  const empty = document.createElement('p');
  empty.className = 'muted';
  empty.textContent = 'No maps found.';
  list.append(empty);
  return;
}

for (const map of state.maps) {
  const row = document.createElement('div');
  row.className = 'map-row' + (map.name === active ? ' active' : '');
  const head = document.createElement('div');
  head.className = 'map-row-head';
  const name = document.createElement('span');
  name.className = 'map-row-name';
  name.textContent = map.name;
  head.append(name);
  if (map.name === active) {
    const badge = document.createElement('span');
    badge.className = 'badge active';
    badge.textContent = 'loaded';
    head.append(badge);
  }

  const meta = document.createElement('div');
  meta.className = 'map-row-meta';
  meta.textContent = [
    (map.width || '?') + '×' + (map.height || '?'),
    fmt(map.resolution, 3) + ' m/px',
    map.expandable ? 'RTAB-Map DB' : 'no DB',
  ].join(' · ');

  const actions = document.createElement('div');
  actions.className = 'map-row-actions';
  const loaded = map.name === active;
  actions.append(button(
    loaded ? 'Loaded' : 'Select', null,
    () => selectMap(map.name),
    state.mapActionBusy || mapping || !navReady || goalActive ||
    missionBusy || loaded));
  if (map.expandable) {
    actions.append(button(
      'Expand', null,
      () => expandMap(map.name),
      state.mapActionBusy || mapping || !navReady || goalActive ||
      missionBusy));
  }
  if (map.name !== 'navbot_map') {
    const remove = button(
      'Delete', 'danger',
      () => deleteMap(map.name),
      state.mapActionBusy || mapping || !navReady || goalActive ||
      missionBusy || loaded);
    if (loaded) remove.title = 'Unload the active map before deleting it';
    actions.append(remove);
  }

  row.append(head, meta, actions);
  list.append(row);
}
}

export function renderMapDrawer(status) {
renderMappingPanel(status);
if (!state.mapsOpen) return;
renderMapList(status);
const mapping = Boolean(
  (status && status.mode === 'mapping') || state.mappingName);
const goalActive = Boolean(status && status.goal && status.goal.active);
const disabled = state.mapActionBusy || mapping || goalActive ||
  missionActiveNow(status) || Boolean(state.missionEdit);
$('new-map-name').disabled = disabled;
$('new-map-btn').disabled = disabled;

const load = (status && status.map_load) || {};
const key = [load.state, load.name, load.error].join('|');
if (key !== state.mapLoadKey) {
  state.mapLoadKey = key;
  if (load.state === 'queued' || load.state === 'loading') {
    setDrawerMsg('Loading ' + (load.name || 'map') + '…', '', 0);
  } else if (load.state === 'succeeded') {
    setDrawerMsg(
      'Map loaded. Use Set pose if the robot is misplaced.', '', 7000);
    refreshMaps(true);
  } else if (load.state === 'failed' || load.state === 'rejected') {
    setDrawerMsg(
      'Map load failed: ' + (load.error || 'unknown'), 'bad', 9000);
  }
}
}

export async function selectMap(name) {
if (state.mapActionBusy) return;
state.mapActionBusy = true;
setDrawerMsg('Loading ' + name + '…', '', 0);
renderMapDrawer(state.lastStatus);
try {
  const path = '/api/v1/maps/' +
    name.split('/').map(encodeURIComponent).join('/') + '/load';
  await sendJSON(path, undefined, 15000);
  setDrawerMsg('Map load requested; waiting for map_server…', '', 0);
} catch (error) {
  setDrawerMsg('Map load failed: ' + error.message, 'bad', 9000);
} finally {
  state.mapActionBusy = false;
  renderMapDrawer(state.lastStatus);
}
}

export async function deleteMap(name) {
if (state.mapActionBusy) return;
if (!window.confirm(
  'Delete ' + name + '? This removes its YAML, PGM and RTAB-Map DB.')) {
  return;
}
state.mapActionBusy = true;
setDrawerMsg('Deleting ' + name + '…', '', 0);
renderMapDrawer(state.lastStatus);
try {
  const path = '/api/v1/maps/' +
    name.split('/').map(encodeURIComponent).join('/');
  await sendJSON(path, undefined, 15000, 'DELETE');
  setDrawerMsg('Deleted ' + name + '.', '', 7000);
  await refreshMaps(true);
} catch (error) {
  setDrawerMsg('Could not delete map: ' + error.message, 'bad', 9000);
} finally {
  state.mapActionBusy = false;
  renderMapDrawer(state.lastStatus);
}
}

export async function createMap() {
if (state.mapActionBusy) return;
const input = $('new-map-name');
const name = input.value.trim().toLowerCase();
if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) {
  setDrawerMsg(
    'Name must be lowercase letters, digits, "-" or "_".', 'bad', 7000);
  return;
}
state.mapActionBusy = true;
setDrawerMsg('Starting mapping ' + name + '…', '', 0);
renderMapDrawer(state.lastStatus);
try {
  const result = await sendJSON(
    '/api/v1/mapping/start', { name, expand: false }, 180000);
  state.mappingName = result.name || ('maps/' + name);
  input.value = '';
  setDrawerMsg(
    'Mapping started. Drive with teleop; press Stop & save when done.',
    '', 0);
} catch (error) {
  setDrawerMsg('Could not start mapping: ' + error.message, 'bad', 9000);
} finally {
  state.mapActionBusy = false;
  renderMapDrawer(state.lastStatus);
}
}

export async function expandMap(name) {
if (state.mapActionBusy) return;
state.mapActionBusy = true;
setDrawerMsg('Expanding ' + name + '…', '', 0);
renderMapDrawer(state.lastStatus);
try {
  const result = await sendJSON(
    '/api/v1/mapping/start', { name, expand: true }, 180000);
  state.mappingName = result.name || name;
  setDrawerMsg(
    'Mapping started with the saved DB. Drive, then Stop & save.',
    '', 0);
} catch (error) {
  setDrawerMsg('Could not expand map: ' + error.message, 'bad', 9000);
} finally {
  state.mapActionBusy = false;
  renderMapDrawer(state.lastStatus);
}
}

export async function stopMapping() {
if (state.mapActionBusy) return;
state.mapActionBusy = true;
setDrawerMsg('Saving map and restarting navigation…', '', 0);
renderMapDrawer(state.lastStatus);
try {
  const payload = state.mappingName ? { name: state.mappingName } : {};
  const result = await sendJSON(
    '/api/v1/mapping/stop', payload, 180000);
  state.mappingName = null;
  setDrawerMsg(
    'Saved ' + (result.map_name || result.name || 'map') +
    '. Navigation is restarting; use Set pose to re-localize.', '', 0);
  refreshMaps(true);
} catch (error) {
  setDrawerMsg('Stop failed: ' + error.message, 'bad', 9000);
} finally {
  state.mapActionBusy = false;
  renderMapDrawer(state.lastStatus);
}
}


export async function refreshMaps(force) {
  if (!force && Date.now() - state.mapsAt < MAP_REFRESH_MS) return;
  try {
    const { data } = await getJSON('/api/v1/maps');
    state.maps = Array.isArray(data.maps) ? data.maps : [];
    state.mapsAt = Date.now();
    if (state.mapsOpen) renderMapList(state.lastStatus, true);
  } catch (error) {
    /* keep the previous list */
  }
}

