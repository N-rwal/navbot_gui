import './style.css';
import type { StatusResponse } from './types';
import { state, setTick, POLL_MS } from './state';
import { $, text, strong, pill, fmt, yaw, setHint } from './dom';
import { getJSON } from './api';
import { setConnection, layoutMapStage, renderMap, updateControls, renderHint, placeMarkers } from './view';
import { openDrawer, closeDrawer, createMap, stopMapping, refreshMaps, renderMapDrawer } from './maps';
import { openMissionsDrawer, closeMissionsDrawer, createMission, undoMissionWaypoint, clearMissionWaypoints, saveMissionEdit, discardMissionEdit, missionControl, refreshMissions, renderMissionDrawer } from './missions';
import { togglePlacing, togglePose, clearTarget, cancelGoal } from './goal';
import { initEditor } from './editor';
import { initCamera, loadCameras } from './camera';
import { openCamerasDrawer, closeCamerasDrawer, initCameras } from './cameras';
import { openSystemDrawer, closeSystemDrawer, renderSystemDrawer, initSystem } from './system';
import { openLibraryDrawer, closeLibraryDrawer, initLibrary } from './library';
import { initRobots } from './robots';

let inFlight = false;

export function render(status, latency) {
  state.lastStatus = status;
  const previousGoal = state.goal;
  state.map = status.map || null;
  state.pose = status.pose || null;
  state.goal = status.goal || null;
  state.mission = status.mission || null;
  const activeMissionName = state.mission && state.mission.active ? state.mission.name : null;
  if (activeMissionName &&
      !state.missions.some((item) => item.name === activeMissionName)) {
    refreshMissions(true);
  }
  if (state.lastMode !== status.mode) {
    state.lastMode = status.mode;
    state.hintUntil = 0;
  }

  const ok = Boolean(status.localized);
  setConnection(ok ? 'ok' : 'warn', 'online');
  pill('mode-pill', status.mode || 'unknown',
    status.mode === 'navigation' ? 'ok'
      : status.mode === 'mapping' ? 'warn' : '');

  const pose = status.pose;
  text('pose-x', pose ? fmt(pose.position && pose.position.x, 2) : '—');
  text('pose-y', pose ? fmt(pose.position && pose.position.y, 2) : '—');
  text('pose-yaw', pose ? yaw(pose.yaw) : '—');

  strong('localized', status.localized ? 'yes' : 'no',
    status.localized ? 'ok' : 'warn');
  strong('nav2', status.nav2_active === true ? 'active'
    : status.nav2_active === false ? 'inactive' : 'unknown',
    status.nav2_active === true ? 'ok' : 'warn');

  const goal = status.goal || { state: 'idle' };
  strong('goal-state', goal.state || 'idle',
    goal.active ? 'warn'
      : goal.state === 'succeeded' ? 'ok'
        : (goal.state === 'aborted' || goal.state === 'failed' ||
           goal.state === 'rejected') ? 'bad' : '');
  text('goal-distance',
    goal.distance_remaining !== null && goal.distance_remaining !== undefined
      ? fmt(goal.distance_remaining, 2) + ' m' : '—');

  const mission = status.mission || { state: 'idle' };
  const missionText = mission.active
    ? (mission.name || 'mission') + ' ' +
      Math.min((Number(mission.index) || 0) + 1, Number(mission.total) || 0) +
      '/' + (Number(mission.total) || 0) + ' ' + (mission.state || '')
    : (mission.state || 'idle');
  strong('mission-state', missionText,
    mission.active ? 'warn'
      : mission.state === 'succeeded' ? 'ok'
        : (mission.state === 'failed' || mission.state === 'rejected')
          ? 'bad' : '');

  if (goal.active && !state.target && goal.x !== null && goal.x !== undefined) {
    state.target = { x: goal.x, y: goal.y, yaw: goal.yaw || 0 };
  }
  if (previousGoal && previousGoal.active && !goal.active &&
      goal.state === 'canceled') {
    state.target = null;
    state.drag = null;
  }

  renderMap(status.map);
  updateControls(status);
  renderHint(status);
  placeMarkers();
  renderMapDrawer(status);
  renderMissionDrawer(false);
  renderSystemDrawer(status);

  text('updated', 'updated ' + new Date().toLocaleTimeString());
  document.body.classList.remove('stale');
}

export function renderError() {
  setConnection('bad', 'offline');
  text('updated', 'API unreachable — retrying');
  document.body.classList.add('stale');
  setHint('API unreachable — retrying', 'bad', 2000);
}


export async function tick() {
  if (inFlight) return;
  inFlight = true;
  try {
    const { data, ms } = await getJSON('/api/v1/status');
    render(data, ms);
    refreshMaps(false);
    refreshMissions(false);
  } catch (error) {
    renderError();
  } finally {
    inFlight = false;
    setTimeout(tick, POLL_MS);
  }
}

// event wiring
initEditor();
initCamera();
initCameras();
initSystem();
initLibrary();
$('pose-btn').addEventListener('click', togglePose);
$('place-btn').addEventListener('click', togglePlacing);
$('clear-btn').addEventListener('click', clearTarget);
$('cancel-btn').addEventListener('click', cancelGoal);
$('maps-tab').addEventListener('click', () => {
  if (state.missionsOpen) closeMissionsDrawer();
  if (state.systemOpen) closeSystemDrawer();
  if (state.libraryOpen) closeLibraryDrawer();
  if (state.camerasOpen) closeCamerasDrawer();
  openDrawer();
});
$('maps-close').addEventListener('click', closeDrawer);
$('missions-tab').addEventListener('click', () => {
  if (state.mapsOpen) closeDrawer();
  if (state.systemOpen) closeSystemDrawer();
  if (state.libraryOpen) closeLibraryDrawer();
  if (state.camerasOpen) closeCamerasDrawer();
  openMissionsDrawer();
});
$('system-tab').addEventListener('click', () => {
  if (state.mapsOpen) closeDrawer();
  if (state.missionsOpen) closeMissionsDrawer();
  if (state.libraryOpen) closeLibraryDrawer();
  if (state.camerasOpen) closeCamerasDrawer();
  openSystemDrawer();
});
$('library-tab').addEventListener('click', () => {
  if (state.mapsOpen) closeDrawer();
  if (state.missionsOpen) closeMissionsDrawer();
  if (state.systemOpen) closeSystemDrawer();
  if (state.camerasOpen) closeCamerasDrawer();
  openLibraryDrawer();
});
$('cameras-tab').addEventListener('click', () => {
  if (state.mapsOpen) closeDrawer();
  if (state.missionsOpen) closeMissionsDrawer();
  if (state.systemOpen) closeSystemDrawer();
  if (state.libraryOpen) closeLibraryDrawer();
  openCamerasDrawer();
});
$('missions-close').addEventListener('click', closeMissionsDrawer);
$('drawer-backdrop').addEventListener('click', () => {
  closeDrawer();
  closeMissionsDrawer();
  closeSystemDrawer();
  closeLibraryDrawer();
  closeCamerasDrawer();
});
$('new-map-btn').addEventListener('click', createMap);
$('new-map-name').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') createMap();
});
$('new-mission-btn').addEventListener('click', createMission);
$('new-mission-name').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') createMission();
});
$('mapping-stop').addEventListener('click', stopMapping);
$('mission-undo-btn').addEventListener('click', undoMissionWaypoint);
$('mission-clear-btn').addEventListener('click', clearMissionWaypoints);
$('mission-save-btn').addEventListener('click', saveMissionEdit);
$('mission-discard-btn').addEventListener('click', discardMissionEdit);
$('mission-pause-btn').addEventListener('click', () => missionControl('pause'));
$('mission-resume-btn').addEventListener('click', () => missionControl('resume'));
$('mission-cancel-btn').addEventListener('click', () => missionControl('cancel'));
$('loop-mission-btn').addEventListener('click', () => missionControl('loop'));
$('cancel-mission-btn').addEventListener('click', () => missionControl('cancel'));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (state.mapsOpen) closeDrawer();
    if (state.missionsOpen) closeMissionsDrawer();
    if (state.systemOpen) closeSystemDrawer();
    if (state.libraryOpen) closeLibraryDrawer();
    if (state.camerasOpen) closeCamerasDrawer();
  }
});
window.addEventListener('resize', () => layoutMapStage());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tick();
});

setTick(tick);
initRobots().finally(() => {
  loadCameras();
  refreshMaps(true);
  refreshMissions(true).finally(tick);
});
