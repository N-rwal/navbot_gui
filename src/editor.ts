import type { DragMode } from './types';
import { state, missionActiveNow } from './state';
import { $, setHint } from './dom';
import { mapPointFromScreen, screenFromMapPoint, insideMap, updateControls, placeMarkers, updateGoalBar, canSend, setMapPan, zoomMapAt } from './view';
import { applyInitialPose, sendGoal } from './goal';

export function stageRect() {
  const stage = $('map-stage');
  return stage.getBoundingClientRect();
}

export function targetScreen() {
  const point = state.target
    ? screenFromMapPoint(state.target.x, state.target.y) : null;
  const stage = $('map-stage');
  if (!point || !stage) return null;
  const rect = stage.getBoundingClientRect();
  return { x: rect.left + point.left, y: rect.top + point.top };
}

export function onPointerDown(event) {
  if (!state.map || $('map-stage').hidden) return;
  const mouse = event.pointerType === 'mouse';
  if (mouse && event.button !== 0 && event.button !== 1) return;
  const rect = stageRect();
  if (!rect.width || !rect.height) return;
  const world = mapPointFromScreen(event.clientX, event.clientY);
  if (!world || !insideMap(world.x, world.y, state.map)) return;

  if (state.missionEdit && !missionActiveNow(state.lastStatus)) {
    const edit = state.missionEdit;
    let nearest = -1;
    let nearestDist = 22;
    edit.waypoints.forEach((wp, index) => {
      const point = screenFromMapPoint(Number(wp.x), Number(wp.y));
      if (!point) return;
      const dist = Math.hypot(
        event.clientX - (rect.left + point.left),
        event.clientY - (rect.top + point.top));
      if (dist <= nearestDist) {
        nearest = index;
        nearestDist = dist;
      }
    });
    let mode;
    let wpIndex = nearest;
    let offsetX = 0;
    let offsetY = 0;
    if (mouse && event.button === 1) {
      if (nearest < 0) return;
      mode = 'mission-rotate';
    } else if (nearest >= 0) {
      mode = 'mission-move';
      offsetX = Number(edit.waypoints[nearest].x) - world.x;
      offsetY = Number(edit.waypoints[nearest].y) - world.y;
    } else {
      const pose = state.pose;
      const initial = pose ? Number(pose.yaw) || 0 : 0;
      edit.waypoints.push({ x: world.x, y: world.y, yaw: initial });
      edit.dirty = true;
      wpIndex = edit.waypoints.length - 1;
      mode = 'mission-move';
    }
    state.drag = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect,
      moved: false,
      wpIndex,
      offsetX,
      offsetY,
    };
    const stage = $('map-stage');
    try { stage.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
    stage.classList.add('dragging');
    updateControls(state.lastStatus || {});
    placeMarkers();
    event.preventDefault();
    return;
  }

  if (mouse && event.button !== 0) return;
  const blocked = state.sending ||
    Boolean(state.goal && state.goal.active) ||
    missionActiveNow(state.lastStatus);

  let mode: DragMode | null = null;
  if (!blocked && state.poseMode) {
    mode = 'pose';
  } else if (!blocked && state.target) {
    const tp = targetScreen();
    if (tp && Math.hypot(event.clientX - tp.x, event.clientY - tp.y) <= 24) {
      mode = 'yaw';
    }
  }
  if (!mode && !blocked && state.placing) {
    mode = 'place';
  }
  if (!mode) {
    const view = state.mapView;
    if (!view) return;
    state.drag = {
      mode: 'pan',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect,
      moved: false,
      startPanX: view.panX,
      startPanY: view.panY,
    };
    try { $('map-stage').setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
    $('map-stage').classList.add('dragging');
    event.preventDefault();
    return;
  }

  if (mode === 'pose') {
    const pose = state.pose;
    state.poseTarget = {
      x: world.x,
      y: world.y,
      yaw: pose ? Number(pose.yaw) || 0 : 0,
    };
  } else if (mode === 'place') {
    const pose = state.pose;
    const initial = pose ? Number(pose.yaw) || 0 : 0;
    state.target = { x: world.x, y: world.y, yaw: initial };
  } else {
    state.placing = false;
  }

  state.drag = {
    mode,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    rect,
    moved: false,
  };
  const stage = $('map-stage');
  try { stage.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
  stage.classList.add('dragging');
  updateControls(state.lastStatus || {});
  placeMarkers();
  event.preventDefault();
}

export function onPointerMove(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  if (!state.map) return;
  if (state.drag.mode === 'pan') {
    const dx = event.clientX - state.drag.startX;
    const dy = event.clientY - state.drag.startY;
    if (Math.hypot(dx, dy) > 3) state.drag.moved = true;
    setMapPan(
      (state.drag.startPanX || 0) + dx,
      (state.drag.startPanY || 0) + dy,
    );
    event.preventDefault();
    return;
  }
  const world = mapPointFromScreen(event.clientX, event.clientY);
  if (!world) return;
  const moved = Math.hypot(
    event.clientX - state.drag.startX,
    event.clientY - state.drag.startY
  );
  if (moved <= 3) {
    event.preventDefault();
    return;
  }
  state.drag.moved = true;
  if (state.missionEdit && (
      state.drag.mode === 'mission-move' ||
      state.drag.mode === 'mission-rotate' ||
      state.drag.mode === 'mission-add')) {
    const wpIndex = state.drag.wpIndex;
    const wp = wpIndex === undefined ? undefined : state.missionEdit.waypoints[wpIndex];
    if (wp) {
      if (state.drag.mode === 'mission-move') {
        const x = world.x + (state.drag.offsetX || 0);
        const y = world.y + (state.drag.offsetY || 0);
        if (insideMap(x, y, state.map)) {
          wp.x = x;
          wp.y = y;
          state.missionEdit.dirty = true;
        }
      } else {
        wp.yaw = Math.atan2(world.y - wp.y, world.x - wp.x);
        state.missionEdit.dirty = true;
      }
    }
    placeMarkers();
    updateControls(state.lastStatus || {});
    event.preventDefault();
    return;
  }
  if (state.drag.mode === 'pose' && state.poseTarget) {
    state.poseTarget.yaw = Math.atan2(
      world.y - state.poseTarget.y, world.x - state.poseTarget.x);
  } else if (state.target) {
    state.target.yaw = Math.atan2(
      world.y - state.target.y, world.x - state.target.x);
    updateGoalBar();
  }
  placeMarkers();
  event.preventDefault();
}

export function finishDrag(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  const stage = $('map-stage');
  const mode = state.drag.mode;
  const wasPlacing = mode === 'place';
  const moved = state.drag.moved;
  try { stage.releasePointerCapture(event.pointerId); } catch (error) { /* ignore */ }
  state.drag = null;
  stage.classList.remove('dragging');

  if (mode === 'pan') {
    event.preventDefault();
    return;
  }

  if (mode === 'mission-move' || mode === 'mission-rotate' ||
      mode === 'mission-add') {
    if (state.missionEdit) state.missionEdit.dirty = true;
    updateControls(state.lastStatus || {});
    placeMarkers();
    event.preventDefault();
    return;
  }

  if (mode === 'pose') {
    state.poseMode = false;
    updateControls(state.lastStatus || {});
    placeMarkers();
    if (state.poseTarget) applyInitialPose(state.poseTarget);
    event.preventDefault();
    return;
  }

  if (wasPlacing) state.placing = false;
  const shouldSend = (wasPlacing || moved) && state.target &&
    !state.sending && !(state.goal && state.goal.active) && canSend();
  if (!shouldSend && (wasPlacing || moved)) {
    setHint('Waypoint set, but it cannot be sent right now.', 'warn', 3500);
  }

  updateControls(state.lastStatus || {});
  placeMarkers();
  if (shouldSend) sendGoal();
  event.preventDefault();
}


export function initEditor(): void {
  const stage = $('map-stage');
  stage.addEventListener('pointerdown', onPointerDown as EventListener);
  stage.addEventListener('pointermove', onPointerMove as EventListener);
  stage.addEventListener('pointerup', finishDrag as EventListener);
  stage.addEventListener('pointercancel', finishDrag as EventListener);
  stage.addEventListener('mousedown', (event) => {
    if (event.button === 1) event.preventDefault();
  });
  stage.addEventListener('auxclick', (event) => {
    if (event.button === 1) event.preventDefault();
  });
  const wrap = $('mapwrap');
  wrap.addEventListener('wheel', (event) => {
    if (!state.map || stage.hidden) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0015);
    zoomMapAt(event.clientX, event.clientY, factor);
  }, { passive: false });
}
