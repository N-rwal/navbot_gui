import type { TargetPose } from './types';
import { state, requestTick } from './state';
import { $, setHint } from './dom';
import { sendJSON } from './api';
import { updateGoalBar, placeMarkers, updateControls } from './view';

export function togglePlacing() {
  if ($('place-btn').disabled) return;
  state.placing = !state.placing;
  if (state.placing) {
    state.poseMode = false;
    state.poseTarget = null;
  }
  if (!state.placing) {
    setHint('Placement cancelled.', '', 1500);
  } else {
    setHint('Click and drag on the map; release to send.', '', 3000);
  }
  updateControls(state.lastStatus || {});
}

export function togglePose() {
  if ($('pose-btn').disabled) return;
  state.poseMode = !state.poseMode;
  if (state.poseMode) {
    state.placing = false;
    state.target = null;
    state.drag = null;
    state.poseTarget = null;
    updateGoalBar();
    setHint('Click and drag to place the robot pose; release to apply.',
      '', 3000);
  } else {
    state.poseTarget = null;
    setHint('Pose placement cancelled.', '', 1500);
  }
  updateControls(state.lastStatus || {});
  placeMarkers();
}

export async function applyInitialPose(point) {
  setHint('Applying initial pose…', '', 3000);
  try {
    await sendJSON('/api/v1/initialpose', {
      x: point.x,
      y: point.y,
      yaw: Number(point.yaw) || 0,
    }, 10000);
    state.poseTarget = null;
    setHint('Initial pose sent.', '', 4000);
  } catch (error) {
    setHint('Pose failed: ' + error.message, 'bad', 8000);
  } finally {
    placeMarkers();
    updateControls(state.lastStatus || {});
    requestTick();
  }
}

export async function sendGoal() {
  if (!state.target || state.sending) return;
  state.sending = true;
  updateControls(state.lastStatus || {});
  setHint('Sending goal…', '', 3000);
  try {
    await sendJSON('/api/v1/goal', {
      x: state.target.x,
      y: state.target.y,
      yaw: Number(state.target.yaw) || 0,
      frame: 'map',
    });
    setHint('Goal sent; waiting for nav2…', '', 3000);
  } catch (error) {
    setHint('Goal failed: ' + error.message, 'bad', 7000);
  } finally {
    state.sending = false;
    updateControls(state.lastStatus || {});
    requestTick();
  }
}

export async function cancelGoal() {
  setHint('Canceling…', '', 3000);
  try {
    await sendJSON('/api/v1/cancel');
    state.target = null;
    state.drag = null;
    updateGoalBar();
    setHint('Cancel requested.', '', 3000);
  } catch (error) {
    setHint('Cancel failed: ' + error.message, 'bad', 7000);
  } finally {
    placeMarkers();
    requestTick();
  }
}

export function clearTarget() {
  state.target = null;
  state.drag = null;
  state.placing = false;
  updateGoalBar();
  placeMarkers();
  updateControls(state.lastStatus || {});
  setHint('Waypoint cleared.', '', 1500);
}
