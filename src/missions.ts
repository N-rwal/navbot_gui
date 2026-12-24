import type { MissionRecord, StatusResponse } from './types';
import { state, activeMapName, missionActiveNow, requestTick, MAP_REFRESH_MS } from './state';
import { $, setHint, button } from './dom';
import { getJSON, sendJSON, missionUrl } from './api';
import { updateControls, placeMarkers, renderMissionOverlay } from './view';

export function setMissionsMsg(message, kind, ttl) {
  const el = $('missions-msg');
  el.textContent = message;
  el.className = 'drawer-msg' + (kind ? ' ' + kind : '');
  state.missionMsgUntil = Date.now() + (ttl || 0);
}

export function openMissionsDrawer() {
  state.missionsOpen = true;
  $('missions-drawer').classList.add('open');
  $('missions-drawer').setAttribute('aria-hidden', 'false');
  $('drawer-backdrop').hidden = false;
  renderMissionDrawer(true);
  refreshMissions(true);
}

export function closeMissionsDrawer() {
  state.missionsOpen = false;
  $('missions-drawer').classList.remove('open');
  $('missions-drawer').setAttribute('aria-hidden', 'true');
  if (!state.mapsOpen && !state.systemOpen && !state.libraryOpen && !state.camerasOpen) $('drawer-backdrop').hidden = true;
}


export async function refreshMissions(force) {
  if (!force && Date.now() - state.missionsAt < MAP_REFRESH_MS) return;
  try {
    const { data } = await getJSON('/api/v1/missions');
    state.missions = Array.isArray(data.missions) ? data.missions : [];
    state.missionsAt = Date.now();
    if (state.missionsOpen) renderMissionList(true);
    renderMissionOverlay(state.mapView);
  } catch (error) {
    /* keep the previous list */
  }
}

export function missionCanEdit(mission) {
  const status = state.lastStatus;
  const activeMap = activeMapName();
  return Boolean(
    mission && status && status.mode === 'navigation' &&
    !state.mappingName && activeMap === mission.map &&
    !state.missionActionBusy && !state.missionEdit &&
    !missionActiveNow(status) &&
    !(status.goal && status.goal.active));
}

export function missionCanRun(mission) {
  const status = state.lastStatus;
  const activeMap = activeMapName();
  return Boolean(
    mission && status && status.mode === 'navigation' &&
    status.nav2_active === true && status.localized &&
    !state.mappingName && activeMap === mission.map &&
    !state.missionActionBusy && !state.missionEdit &&
    !missionActiveNow(status) && !(status.goal && status.goal.active));
}

export function renderMissionList(force) {
  const list = $('mission-list');
  const status = state.lastStatus;
  const mission = (status && status.mission) || {};
  const signature = JSON.stringify({
    missions: state.missions.map((item) => [
      item.name, item.map, item.waypoint_count ?? (item.waypoints || []).length,
      item.mtime,
    ]),
    selected: state.missionSelected,
    editing: state.missionEdit && state.missionEdit.name,
    busy: state.missionActionBusy,
    active: mission.active,
    activeName: mission.name,
    activeState: mission.state,
    activeMap: activeMapName(),
    mode: status && status.mode,
    nav2: status && status.nav2_active,
    localized: status && status.localized,
    goalActive: Boolean(status && status.goal && status.goal.active),
  });
  if (!force && signature === state.missionListSig) return;
  state.missionListSig = signature;
  list.replaceChildren();
  if (!state.missions.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No missions found for the saved maps.';
    list.append(empty);
    return;
  }
  for (const item of state.missions) {
    const row = document.createElement('div');
    const selected = state.missionSelected === item.name;
    const active = Boolean(
      mission.active && mission.name === item.name);
    const editing = Boolean(
      state.missionEdit && state.missionEdit.name === item.name);
    row.className = 'map-row mission-row' +
      (selected ? ' selected' : '') + (active ? ' active' : '');

    const head = document.createElement('div');
    head.className = 'map-row-head';
    const name = document.createElement('span');
    name.className = 'map-row-name';
    name.textContent = item.name;
    head.append(name);
    if (active) {
      const badge = document.createElement('span');
      badge.className = 'badge running';
      badge.textContent = mission.state || 'running';
      head.append(badge);
    } else if (selected) {
      const badge = document.createElement('span');
      badge.className = 'badge selected';
      badge.textContent = 'selected';
      head.append(badge);
    } else if (editing) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'editing';
      head.append(badge);
    }

    const meta = document.createElement('div');
    meta.className = 'map-row-meta';
    const count = item.waypoint_count ?? (item.waypoints || []).length;
    meta.textContent = item.map + ' · ' + count +
      ' waypoint' + (count === 1 ? '' : 's');

    const actions = document.createElement('div');
    actions.className = 'map-row-actions';
    actions.append(button(
      selected ? 'Selected' : 'Select', null,
      () => selectMission(item.name),
      state.missionActionBusy || Boolean(state.missionEdit)));
    actions.append(button(
      'Edit', null,
      () => editMission(item),
      !missionCanEdit(item)));
    actions.append(button(
      'Execute', 'primary',
      () => executeMission(item.name),
      !missionCanRun(item)));
    actions.append(button(
      'Delete', 'danger',
      () => deleteMission(item.name),
      state.missionActionBusy || active || editing));
    row.append(head, meta, actions);
    list.append(row);
  }
}

export function renderMissionDrawer(force) {
  const status = state.lastStatus || {};
  const activeMap = activeMapName();
  const note = $('missions-note');
  note.textContent = activeMap
    ? 'New missions are bound to active map ' + activeMap + '.'
    : 'Load a saved map before creating a mission.';
  if (!state.missionsOpen) return;
  renderMissionList(force);
  const editing = Boolean(state.missionEdit);
  const mapping = Boolean(status.mode === 'mapping' || state.mappingName);
  const busy = state.missionActionBusy || editing || mapping ||
    missionActiveNow(status) ||
    Boolean(status.goal && status.goal.active) || !activeMap;
  $('new-mission-name').disabled = busy;
  $('new-mission-btn').disabled = busy;
}

export function selectMission(name) {
  if (state.missionEdit || state.missionActionBusy) return;
  state.missionSelected = name;
  renderMissionDrawer(true);
  placeMarkers();
}

export function editMission(mission) {
  if (!missionCanEdit(mission)) return;
  state.missionEdit = {
    name: mission.name,
    map: mission.map,
    waypoints: (mission.waypoints || []).map((wp) => ({
      x: Number(wp.x),
      y: Number(wp.y),
      yaw: Number(wp.yaw) || 0,
    })),
    dirty: false,
  };
  state.missionSelected = mission.name;
  state.placing = false;
  state.target = null;
  state.poseMode = false;
  state.poseTarget = null;
  state.drag = null;
  closeMissionsDrawer();
  setHint('Editing ' + mission.name +
    ' — click to add; left-drag waypoint to move; middle-drag to rotate.',
    '', 5000);
  updateControls(state.lastStatus || {});
  placeMarkers();
}

export function createMission() {
  if (state.missionActionBusy || state.missionEdit) return;
  const input = $('new-mission-name');
  const name = input.value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) {
    setMissionsMsg(
      'Name must be lowercase letters, digits, "-" or "_".', 'bad', 7000);
    return;
  }
  if (state.missions.some((item) => item.name === name)) {
    setMissionsMsg(
      'Mission already exists; select it and use Edit.', 'bad', 7000);
    return;
  }
  const activeMap = activeMapName();
  const status = state.lastStatus || {};
  if (!activeMap || status.mode !== 'navigation') {
    setMissionsMsg('Load a saved map in navigation mode first.', 'bad', 7000);
    return;
  }
  if (missionActiveNow(status) || (status.goal && status.goal.active)) {
    setMissionsMsg('Cancel the active goal or mission first.', 'bad', 7000);
    return;
  }
  state.missionEdit = {
    name,
    map: activeMap,
    waypoints: [],
    dirty: true,
  };
  state.missionSelected = name;
  state.placing = false;
  state.target = null;
  state.poseMode = false;
  state.poseTarget = null;
  state.drag = null;
  input.value = '';
  closeMissionsDrawer();
  setHint('Editing ' + name +
    ' — click to add; left-drag waypoint to move; middle-drag to rotate.',
    '', 5000);
  updateControls(state.lastStatus || {});
  placeMarkers();
}

export function undoMissionWaypoint() {
  if (!state.missionEdit) return;
  if (state.missionEdit.waypoints.length) {
    state.missionEdit.waypoints.pop();
    state.missionEdit.dirty = true;
  }
  updateControls(state.lastStatus || {});
  placeMarkers();
}

export function clearMissionWaypoints() {
  if (!state.missionEdit) return;
  state.missionEdit.waypoints = [];
  state.missionEdit.dirty = true;
  updateControls(state.lastStatus || {});
  placeMarkers();
}

export function discardMissionEdit() {
  if (!state.missionEdit) return;
  const name = state.missionEdit.name;
  state.missionEdit = null;
  if (!state.missions.some((item) => item.name === name)) {
    state.missionSelected = null;
  }
  setHint('Mission edit discarded.', '', 2500);
  updateControls(state.lastStatus || {});
  placeMarkers();
  renderMissionDrawer(true);
}

export async function saveMissionEdit() {
  if (!state.missionEdit || state.missionActionBusy) return;
  if (!state.missionEdit.waypoints.length) {
    setHint('Add at least one waypoint before saving.', 'warn', 4000);
    return;
  }
  state.missionActionBusy = true;
  updateControls(state.lastStatus || {});
  try {
    await sendJSON(missionUrl(state.missionEdit.name), {
      map: state.missionEdit.map,
      waypoints: state.missionEdit.waypoints.map((wp) => ({
        x: Number(wp.x),
        y: Number(wp.y),
        yaw: Number(wp.yaw) || 0,
      })),
    }, 15000, 'PUT');
    const name = state.missionEdit.name;
    state.missionEdit = null;
    state.missionSelected = name;
    setHint('Mission ' + name + ' saved.', '', 4000);
    await refreshMissions(true);
  } catch (error) {
    setHint('Could not save mission: ' + error.message, 'bad', 8000);
  } finally {
    state.missionActionBusy = false;
    updateControls(state.lastStatus || {});
    placeMarkers();
    renderMissionDrawer(true);
  }
}

export async function executeMission(name) {
  if (state.missionActionBusy) return;
  state.missionActionBusy = true;
  renderMissionDrawer(true);
  try {
    await sendJSON(missionUrl(name, '/execute'), undefined, 15000);
    state.missionSelected = name;
    closeMissionsDrawer();
    setHint('Mission ' + name + ' started.', '', 4000);
  } catch (error) {
    setMissionsMsg('Could not start mission: ' + error.message, 'bad', 9000);
  } finally {
    state.missionActionBusy = false;
    updateControls(state.lastStatus || {});
    placeMarkers();
    renderMissionDrawer(true);
    requestTick();
  }
}

export async function deleteMission(name) {
  if (state.missionActionBusy) return;
  if (!window.confirm('Delete mission ' + name + '?')) return;
  state.missionActionBusy = true;
  renderMissionDrawer(true);
  try {
    await sendJSON(missionUrl(name), undefined, 15000, 'DELETE');
    if (state.missionSelected === name) state.missionSelected = null;
    setMissionsMsg('Deleted ' + name + '.', '', 6000);
    await refreshMissions(true);
  } catch (error) {
    setMissionsMsg('Could not delete mission: ' + error.message, 'bad', 9000);
  } finally {
    state.missionActionBusy = false;
    renderMissionDrawer(true);
    placeMarkers();
  }
}

export async function missionControl(action) {
  const mission = state.mission;
  if (!mission || !mission.active || !mission.name) return;
  if (state.missionActionBusy) return;
  state.missionActionBusy = true;
  updateControls(state.lastStatus || {});
  try {
    const body = action === 'loop' ? {} : undefined;
    await sendJSON(missionUrl(mission.name, '/' + action), body, 10000);
    setHint('Mission ' + action + ' requested.', '', 3000);
  } catch (error) {
    setHint('Mission ' + action + ' failed: ' + error.message, 'bad', 7000);
  } finally {
    state.missionActionBusy = false;
    updateControls(state.lastStatus || {});
    requestTick();
  }
}

