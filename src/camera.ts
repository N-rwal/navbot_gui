import { $ } from './dom';
import { state } from './state';
import { layoutMapStage } from './view';

const STORAGE_KEY = 'navui.camera.visible';
const CAMERA_SRC = '/cam/stream.html?src=camera&mode=mse';

function readCameraPref(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on';
  } catch (error) {
    return true;
  }
}

export function applyCamera(open: boolean, persist: boolean): void {
  state.cameraOpen = open;
  const card = $('video-card');
  const mapcard = $('mapcard');
  const frame = $<HTMLIFrameElement>('camera-frame');
  const toggle = $('video-toggle-btn');
  card.hidden = !open;
  mapcard.classList.toggle('with-video', open);
  toggle.textContent = open ? 'Hide camera' : 'Show camera';
  if (open) {
    if (frame.getAttribute('src') !== CAMERA_SRC) {
      frame.setAttribute('src', CAMERA_SRC);
    }
  } else if (frame.getAttribute('src') !== 'about:blank') {
    frame.setAttribute('src', 'about:blank');
  }
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, open ? 'on' : 'off');
    } catch (error) {
      /* storage unavailable */
    }
  }
  requestAnimationFrame(() => layoutMapStage());
}

export function initCamera(): void {
  state.cameraOpen = readCameraPref();
  $('video-toggle-btn').addEventListener('click', () => {
    applyCamera(!state.cameraOpen, true);
  });
  applyCamera(state.cameraOpen, false);
}
