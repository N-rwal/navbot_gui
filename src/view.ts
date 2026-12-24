import type { ActiveMap, MapView, StatusResponse } from './types';
import { state, activeMapName, missionActiveNow } from './state';
import { $, text, pill, fmt, yaw, setHidden, setHint, type UiElement } from './dom';
import { previewUrl, liveMapUrl, hasApiAuth, fetchBlobUrl } from './api';

export function screenFromMapPoint(x, y) {
  const view = state.mapView;
  if (!view) return null;
  const dx = x - view.cx;
  const dy = y - view.cy;
  const c = Math.cos(-view.yaw);
  const s = Math.sin(-view.yaw);
  const lx = c * dx - s * dy;
  const ly = s * dx + c * dy;
  return {
    left: view.stageW / 2 + lx * view.scale,
    top: view.stageH / 2 - ly * view.scale,
  };
}

export function mapPointFromScreen(clientX, clientY) {
  const view = state.mapView;
  const stage = $('map-stage');
  if (!view || stage.hidden) return null;
  const rect = stage.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  const lx = (sx - view.stageW / 2) / view.scale;
  const ly = -(sy - view.stageH / 2) / view.scale;
  const c = Math.cos(view.yaw);
  const s = Math.sin(view.yaw);
  return {
    x: view.cx + c * lx - s * ly,
    y: view.cy + s * lx + c * ly,
  };
}

export function insideMap(x, y, map) {
  if (!map || !map.origin) return false;
  const origin = map.origin;
  const oyaw = Number(origin[2]) || 0;
  const dx = x - Number(origin[0]);
  const dy = y - Number(origin[1]);
  const c = Math.cos(-oyaw);
  const s = Math.sin(-oyaw);
  const lx = c * dx - s * dy;
  const ly = s * dx + c * dy;
  const eps = 1e-6;
  return lx >= -eps && ly >= -eps &&
    lx <= Number(map.width) * Number(map.resolution) + eps &&
    ly <= Number(map.height) * Number(map.resolution) + eps;
}

export function setConnection(kind, label) {
  $('conn-dot').className = 'dot' + (kind ? ' ' + kind : '');
  pill('online-pill', label, kind);
}

export function layoutMapStage() {
  const stage = $('map-stage');
  const img = $('map-img');
  const map = state.map;
  if (!map || !map.width || !map.height || !map.resolution) return;
  const wrap = stage.parentElement;
  const available = Math.max(120, ((wrap && wrap.clientWidth) || 320) - 2);
  const maxHeight = Math.max(160, Math.min(window.innerHeight * 0.52, 540));
  const resolution = Number(map.resolution);
  const widthM = Number(map.width) * resolution;
  const heightM = Number(map.height) * resolution;
  if (!(widthM > 0 && heightM > 0)) {
    state.mapView = null;
    return;
  }
  const origin = map.origin || [0, 0, 0];
  const oyaw = Number(origin[2]) || 0;
  const scale = Math.min(available / widthM, maxHeight / heightM);
  const stageW = widthM * scale;
  const stageH = heightM * scale;
  stage.style.width = stageW + 'px';
  stage.style.height = stageH + 'px';
  img.style.position = 'absolute';
  img.style.left = '0';
  img.style.top = '0';
  img.style.width = stageW + 'px';
  img.style.height = stageH + 'px';
  img.style.transform = 'none';
  const cos = Math.cos(oyaw);
  const sin = Math.sin(oyaw);
  const cx = Number(origin[0]) + cos * (widthM / 2) - sin * (heightM / 2);
  const cy = Number(origin[1]) + sin * (widthM / 2) + cos * (heightM / 2);
  state.mapView = { scale, stageW, stageH, cx, cy, yaw: oyaw };
  placeMarkers();
}

export function missionOverlayData() {
  if (state.missionEdit) {
    return {
      waypoints: state.missionEdit.waypoints,
      activeIndex: -1,
      active: false,
    };
  }
  const activeMap = activeMapName();
  const mission = state.mission;
  if (mission && mission.active && mission.name) {
    const entry = state.missions.find((item) => item.name === mission.name);
    if (entry && entry.map === activeMap) {
      const index = mission.state === 'paused'
        ? -1 : (Number(mission.index) || 0);
      return {
        waypoints: entry.waypoints || [],
        activeIndex: index,
        active: true,
      };
    }
  }
  if (state.missionSelected) {
    const entry = state.missions.find(
      (item) => item.name === state.missionSelected);
    if (entry && entry.map === activeMap) {
      return {
        waypoints: entry.waypoints || [],
        activeIndex: -1,
        active: false,
      };
    }
  }
  return null;
}

export function renderMissionOverlay(view) {
  const svg = $('mission-lines');
  const layer = $('mission-markers');
  const data = missionOverlayData();
  layer.replaceChildren();
  svg.replaceChildren();
  if (!view || !data || !data.waypoints || !data.waypoints.length) {
    svg.setAttribute('hidden', '');
    return;
  }
  const points = data.waypoints.map(
    (wp) => screenFromMapPoint(Number(wp.x), Number(wp.y)));
  if (!view) {
    svg.setAttribute('hidden', '');
    return;
  }
  svg.removeAttribute('hidden');
  svg.setAttribute('width', String(view.stageW));
  svg.setAttribute('height', String(view.stageH));
  svg.setAttribute('viewBox', '0 0 ' + view.stageW + ' ' + view.stageH);
  const valid = points
    .map((point, index) => ({ point, index }))
    .filter((item) => item.point);
  if (valid.length >= 2) {
    const polyline = document.createElementNS(
      'http://www.w3.org/2000/svg', 'polyline');
    polyline.setAttribute('class', 'mission-path');
    polyline.setAttribute(
      'points',
      valid.map((item) =>
        item.point!.left.toFixed(1) + ',' + item.point!.top.toFixed(1)
      ).join(' '));
    svg.append(polyline);
  }
  data.waypoints.forEach((wp, index) => {
    const point = points[index];
    if (!point) return;
    const marker = document.createElement('div');
    marker.className = 'mission-marker' +
      (index === data.activeIndex ? ' active' : '');
    marker.style.left = point.left + 'px';
    marker.style.top = point.top + 'px';
    const heading = document.createElement('span');
    heading.className = 'mission-heading';
    heading.style.transform = 'translate(0, -50%) rotate(' +
      (-((Number(wp.yaw) || 0) - (view.yaw || 0)) * 180 / Math.PI)
        .toFixed(1) + 'deg)';
    const number = document.createElement('span');
    number.className = 'mission-num';
    number.textContent = String(index + 1);
    marker.append(heading, number);
    layer.append(marker);
  });
}


export function placeMarkers() {
  const robot = $('robot-marker');
  const target = $('target-marker');
  const heading = $('target-heading');
  const poseMarker = $('pose-marker');
  const poseHeading = $('pose-heading');
  const map = state.map;
  const pose = state.pose;
  const targetPose = state.target;
  const poseTarget = state.poseTarget;

  const view = state.mapView;
  const robotPoint = map && pose && pose.position
    ? screenFromMapPoint(pose.position.x, pose.position.y) : null;
  if (robotPoint && view && pose) {
    setHidden(robot, false);
    robot.style.left = robotPoint.left + 'px';
    robot.style.top = robotPoint.top + 'px';
    robot.style.transform = 'translate(-50%, -50%) rotate(' +
      (-((Number(pose.yaw) || 0) - (view.yaw || 0)) * 180 / Math.PI).toFixed(1) + 'deg)';
  } else {
    setHidden(robot, true);
  }

  const targetPoint = map && targetPose && view
    ? screenFromMapPoint(targetPose.x, targetPose.y) : null;
  if (targetPoint && view) {
    setHidden(target, false);
    target.style.left = targetPoint.left + 'px';
    target.style.top = targetPoint.top + 'px';
    heading.style.transform = 'translate(0, -50%) rotate(' +
      (-((Number(targetPose?.yaw) || 0) - (view.yaw || 0)) * 180 / Math.PI).toFixed(1) + 'deg)';
  } else {
    setHidden(target, true);
  }

  const posePoint = map && poseTarget && view
    ? screenFromMapPoint(poseTarget.x, poseTarget.y) : null;
  if (posePoint && view) {
    setHidden(poseMarker, false);
    poseMarker.style.left = posePoint.left + 'px';
    poseMarker.style.top = posePoint.top + 'px';
    poseHeading.style.transform = 'translate(0, -50%) rotate(' +
      (-((Number(poseTarget?.yaw) || 0) - (view.yaw || 0)) * 180 / Math.PI).toFixed(1) + 'deg)';
  } else {
    setHidden(poseMarker, true);
  }
  renderMissionOverlay(view);
}

export function renderMap(map) {
  const img = $('map-img');
  const stage = $('map-stage');
  const empty = $('map-empty');
  const mapping = Boolean(
    state.lastStatus && state.lastStatus.mode === 'mapping');
  if (mapping) {
    state.activeMap = null;
    state.target = null;
    state.drag = null;
    state.poseTarget = null;
    state.poseMode = false;
    $('goalbar').hidden = true;
    text('map-name', '/live');
    if (!map) {
      img.hidden = true;
      stage.hidden = true;
      empty.hidden = false;
      empty.textContent = 'waiting for live map…';
      placeMarkers();
      return;
    }
    const now = Date.now();
    if (img.dataset.map !== 'live') {
      img.dataset.map = 'live';
      img.hidden = true;
      stage.hidden = true;
      empty.hidden = false;
      empty.textContent = 'loading live map…';
      img.onload = () => {
        img.hidden = false;
        stage.hidden = false;
        empty.hidden = true;
        layoutMapStage();
      };
      img.onerror = () => {
        empty.hidden = false;
        empty.textContent = 'live map unavailable';
      };
      loadMapImage(img, liveMapUrl());
      state.liveMapAt = now;
    } else if (now - state.liveMapAt > 1000) {
      state.liveMapAt = now;
      loadMapImage(img, liveMapUrl());
    }
    placeMarkers();
    return;
  }
  if (!map) {
    state.activeMap = null;
    state.target = null;
    state.drag = null;
    state.poseTarget = null;
    state.poseMode = false;
    delete img.dataset.map;
    img.hidden = true;
    stage.hidden = true;
    empty.hidden = false;
    empty.textContent = 'no map';
    text('map-name', '');
    $('goalbar').hidden = true;
    placeMarkers();
    return;
  }

  text('map-name', map.name ? '/' + map.name : '');
  const name = map.name || (state.maps[0] && state.maps[0].name) || null;
  if (name && name !== state.activeMap) {
    state.activeMap = name;
    state.target = null;
    state.drag = null;
    state.poseTarget = null;
    state.poseMode = false;
    $('goalbar').hidden = true;
  }
  if (!name) {
    img.hidden = true;
    stage.hidden = true;
    empty.hidden = false;
    empty.textContent = 'map name unknown';
    placeMarkers();
    return;
  }
  if (img.dataset.map !== name) {
    img.dataset.map = name;
    img.hidden = true;
    stage.hidden = true;
    empty.hidden = false;
    empty.textContent = 'loading preview…';
    img.onload = () => {
      if (img.dataset.map !== name) return;
      img.hidden = false;
      stage.hidden = false;
      empty.hidden = true;
      layoutMapStage();
    };
    img.onerror = () => {
      img.hidden = true;
      stage.hidden = true;
      empty.hidden = false;
      empty.textContent = 'preview unavailable';
    };
    loadMapImage(img, previewUrl(name));
  } else if (!stage.hidden) {
    placeMarkers();
  }
}

let mapBlobUrl: string | null = null;
let mapLoadSeq = 0;

function loadMapImage(img: UiElement, url: string): void {
  if (!hasApiAuth()) {
    if (mapBlobUrl) {
      URL.revokeObjectURL(mapBlobUrl);
      mapBlobUrl = null;
    }
    img.src = url;
    return;
  }
  const seq = ++mapLoadSeq;
  fetchBlobUrl(url).then((blobUrl) => {
    if (seq !== mapLoadSeq) {
      URL.revokeObjectURL(blobUrl);
      return;
    }
    const old = mapBlobUrl;
    mapBlobUrl = blobUrl;
    img.src = blobUrl;
    if (old) URL.revokeObjectURL(old);
  }).catch(() => {
    if (seq === mapLoadSeq) img.dispatchEvent(new Event('error'));
  });
}

export function updateGoalBar() {
  const bar = $('goalbar');
  const goal = state.goal || {};
  const active = Boolean(goal.active);
  let point = state.target;
  if (!point && active && goal.x !== null && goal.x !== undefined) {
    point = { x: Number(goal.x), y: Number(goal.y) || 0, yaw: Number(goal.yaw) || 0 };
  }
  if (!point) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  $('goal-coords').textContent =
    'x ' + fmt(point.x, 2) + '  y ' + fmt(point.y, 2) + ' m';
  $('goal-heading').textContent = 'yaw ' + yaw(point.yaw);
}

export function canSend() {
  const status = state.lastStatus;
  if (state.mappingName || state.missionEdit) return false;
  if (missionActiveNow(status)) return false;
  return Boolean(
    status && status.mode === 'navigation' && status.nav2_active === true &&
    status.localized && state.map
  );
}

export function updateControls(status) {
  const goal = (status && status.goal) || {};
  const active = Boolean(goal.active);
  const mission = (status && status.mission) || {};
  const missionActive = Boolean(mission.active);
  const editing = Boolean(state.missionEdit);
  const ready = canSend();
  const poseReady = Boolean(
    !state.mappingName && status && status.mode === 'navigation' &&
    status.nav2_active === true && state.map);

  const place = $('place-btn');
  place.disabled = !state.placing &&
    (!ready || active || missionActive || editing || state.sending ||
     state.poseMode);
  place.textContent = state.placing ? 'Cancel placing' : 'Set waypoint';
  place.className = 'btn' + (state.placing ? ' primary' : '');

  const pose = $('pose-btn');
  pose.disabled = !state.poseMode &&
    (!poseReady || active || missionActive || editing || state.sending);
  pose.textContent = state.poseMode ? 'Cancel pose' : 'Set pose';

  $('map-stage').classList.toggle(
    'placing', state.placing || state.poseMode);
  $('map-stage').classList.toggle('dragging', Boolean(state.drag));
  $('map-stage').classList.toggle('editing', editing);

  $('clear-btn').disabled = !state.target || state.sending || active ||
    missionActive || editing || Boolean(state.drag) || state.poseMode;
  $('cancel-btn').hidden = !active || missionActive;

  const cancelMissionBtn = $('cancel-mission-btn');
  cancelMissionBtn.hidden = !missionActive;
  cancelMissionBtn.disabled = state.missionActionBusy ||
    mission.state === 'canceling';
  const loopMissionBtn = $('loop-mission-btn');
  loopMissionBtn.hidden = !missionActive;
  loopMissionBtn.disabled = state.missionActionBusy ||
    mission.state === 'canceling';
  loopMissionBtn.textContent = mission.loop
    ? 'Loop mission: on' : 'Loop mission: off';
  loopMissionBtn.className = 'btn' + (mission.loop ? ' primary' : '');

  const editbar = $('mission-editbar');
  editbar.hidden = !editing;
  if (editing && state.missionEdit) {
    const edit = state.missionEdit;
    $('mission-edit-label').textContent =
      'Editing ' + edit.name + ' · ' + edit.map + ' · ' +
      edit.waypoints.length + ' waypoints';
    const empty = edit.waypoints.length === 0;
    $('mission-undo-btn').disabled = empty || state.missionActionBusy;
    $('mission-clear-btn').disabled = empty || state.missionActionBusy;
    $('mission-save-btn').disabled = empty || state.missionActionBusy;
    $('mission-discard-btn').disabled = state.missionActionBusy;
  }

  const bar = $('missionbar');
  bar.hidden = !missionActive;
  if (missionActive) {
    $('mission-label').textContent =
      'Mission ' + (mission.name || '') + ' · ' + (mission.state || '') +
      (mission.loop ? ' · loop' : '');
    const total = Number(mission.total) || 0;
    $('mission-progress').textContent = total > 0
      ? Math.min((Number(mission.index) || 0) + 1, total) + '/' + total
      : '';
    $('mission-pause-btn').hidden = mission.state !== 'running';
    $('mission-resume-btn').hidden = mission.state !== 'paused';
    $('mission-cancel-btn').disabled =
      state.missionActionBusy || mission.state === 'canceling';
  }
  updateGoalBar();
  renderMissionOverlay(state.mapView);
}

export function renderHint(status) {
  if (Date.now() < state.hintUntil) return;
  const goal = (status && status.goal) || {};
  if (!status) {
    setHint('API unreachable — retrying', 'bad');
  } else if (status.mode === 'mapping' || state.mappingName) {
    setHint('Mapping live — stop & save when done.', 'warn', 3000);
  } else if (status.mode !== 'navigation') {
    setHint('Navigation mode is required to send goals', 'warn');
  } else if (status.nav2_active !== true) {
    setHint('nav2 is not active', 'warn');
  } else if (state.poseMode) {
    setHint('Click and drag to place the robot pose; release to apply.',
      '', 3000);
  } else if (state.missionEdit) {
    setHint('Editing mission — click to add; left-drag point to move; middle-drag to rotate.',
      '', 3000);
  } else if (!status.localized) {
    setHint('Not localized — use Set pose or wait.', 'warn');
  } else if (status.mission && status.mission.active) {
    setHint('Mission ' + (status.mission.name || '') + ' ' +
      (status.mission.state || '') + ' — cancel to stop the robot', 'warn');
  } else if (goal.active) {
    setHint('Goal active — cancel to stop the robot', 'warn');
  } else if (['aborted', 'rejected', 'failed'].includes(goal.state) && goal.error) {
    setHint(goal.error, 'bad');
  } else if (state.placing) {
    setHint('Click and drag on the map; release to send.', '', 3000);
  } else if (state.target) {
    setHint('Drag the target to adjust heading; release to send.', '', 3000);
  } else {
    setHint('Set a waypoint on the map.', '', 3000);
  }
}

