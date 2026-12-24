import type { CameraInfo } from './types';
import { $ } from './dom';
import { state } from './state';
import { layoutMapStage } from './view';
import { getActiveRobot } from './robots';

const STORAGE_KEY = 'navui.camera.visible';
const SELECTED_PREFIX = 'navui.camera.selected.';

let cameras: CameraInfo[] = [];
let selectedId: number | null = null;
let desiredOpen = readCameraPref();

function readCameraPref(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on';
  } catch (error) {
    return true;
  }
}

function writeCameraPref(open: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, open ? 'on' : 'off');
  } catch (error) {
    /* storage unavailable */
  }
}

function selectedStorageKey(robotId: number): string {
  return SELECTED_PREFIX + robotId;
}

function selectedCamera(): CameraInfo | null {
  if (selectedId === null) return null;
  return cameras.find((camera) => camera.id === selectedId) || null;
}

function cameraFrameSrc(camera: CameraInfo): string {
  return '/cam/stream.html?src=' + encodeURIComponent(camera.stream) +
    '&mode=mse';
}

function updateCameraHeader(camera: CameraInfo | null): void {
  $('camera-name').textContent = camera ? camera.name : '';
}

export function applyCamera(open: boolean, persist: boolean): void {
  const camera = selectedCamera();
  const shouldOpen = Boolean(open && camera);
  state.cameraOpen = shouldOpen;
  const card = $('video-card');
  const mapcard = $('mapcard');
  const frame = $<HTMLIFrameElement>('camera-frame');
  const toggle = $<HTMLButtonElement>('video-toggle-btn');
  card.hidden = !shouldOpen;
  mapcard.classList.toggle('with-video', shouldOpen);
  document.body.classList.toggle('camera-open', shouldOpen);
  toggle.disabled = !camera;
  toggle.textContent = !camera
    ? 'No camera'
    : (shouldOpen ? 'Hide camera' : 'Show camera');
  if (shouldOpen && camera) {
    const src = cameraFrameSrc(camera);
    if (frame.getAttribute('src') !== src) {
      frame.setAttribute('src', src);
    }
  } else if (frame.getAttribute('src') !== 'about:blank') {
    frame.setAttribute('src', 'about:blank');
  }
  updateCameraHeader(camera);
  if (persist) {
    desiredOpen = shouldOpen;
    writeCameraPref(shouldOpen);
  }
  requestAnimationFrame(() => layoutMapStage());
}

export async function loadCameras(): Promise<CameraInfo[]> {
  const robot = getActiveRobot();
  if (!robot) {
    cameras = [];
    selectedId = null;
    applyCamera(false, false);
    return cameras;
  }
  try {
    const response = await fetch('/api/v1/robots/' + robot.id + '/cameras', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || ('HTTP ' + response.status));
    cameras = Array.isArray(data.cameras) ? data.cameras : [];
  } catch (error) {
    cameras = [];
  }
  let saved = NaN;
  try {
    saved = Number(localStorage.getItem(selectedStorageKey(robot.id)) || '');
  } catch (error) {
    saved = NaN;
  }
  selectedId = cameras.find((camera) => camera.id === saved)?.id ??
    (cameras[0]?.id ?? null);
  applyCamera(desiredOpen, false);
  return cameras;
}

export function getCameras(): CameraInfo[] {
  return cameras;
}

export function getSelectedCameraId(): number | null {
  return selectedId;
}

export function selectCamera(cameraId: number, open = true): void {
  const camera = cameras.find((item) => item.id === cameraId);
  if (!camera) return;
  selectedId = camera.id;
  const robot = getActiveRobot();
  if (robot) {
    try {
      localStorage.setItem(selectedStorageKey(robot.id), String(camera.id));
    } catch (error) {
      /* storage unavailable */
    }
  }
  applyCamera(open, true);
}

export function reloadCameraFrame(): void {
  const camera = selectedCamera();
  const frame = $<HTMLIFrameElement>('camera-frame');
  if (!state.cameraOpen || !camera) return;
  frame.setAttribute('src', 'about:blank');
  window.setTimeout(() => {
    if (state.cameraOpen && selectedId === camera.id) {
      frame.setAttribute('src', cameraFrameSrc(camera));
    }
  }, 50);
}

export function initCamera(): void {
  state.cameraOpen = false;
  $('video-toggle-btn').addEventListener('click', () => {
    applyCamera(!state.cameraOpen, true);
  });
  applyCamera(false, false);
}
