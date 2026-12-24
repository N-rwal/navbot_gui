import { $, button } from './dom';
import { state } from './state';
import { getActiveRobot } from './robots';
import {
  getCameras,
  getSelectedCameraId,
  loadCameras,
  reloadCameraFrame,
  selectCamera,
} from './camera';

let editingId: number | null = null;
let busy = false;

function showMsg(text: string, bad = false): void {
  const msg = $('cameras-msg');
  msg.textContent = text;
  msg.className = 'drawer-msg' + (bad ? ' bad' : '');
}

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
  if (!response.ok) throw new Error(data.detail || ('HTTP ' + response.status));
  return data;
}

function setEditing(camera: { id: number; name: string } | null): void {
  editingId = camera ? camera.id : null;
  const nameInput = $<HTMLInputElement>('camera-new-name');
  const urlInput = $<HTMLInputElement>('camera-new-url');
  const save = $('camera-save-btn');
  const cancel = $<HTMLButtonElement>('camera-cancel-edit');
  if (camera) {
    nameInput.value = camera.name;
    urlInput.value = '';
    urlInput.placeholder = 'leave blank to keep current URL';
    save.textContent = 'Save';
    cancel.hidden = false;
    nameInput.focus();
  } else {
    nameInput.value = '';
    urlInput.value = '';
    urlInput.placeholder = 'rtsp://user:pass@host:554/stream=0';
    save.textContent = 'Add camera';
    cancel.hidden = true;
  }
}

function updateNote(): void {
  const robot = getActiveRobot();
  $('cameras-note').textContent = robot
    ? 'Cameras for ' + robot.name + '. The stream URL stays on the gateway; go2rtc is configured on demand.'
    : 'Select a robot to manage its cameras.';
}

function renderCameraList(): void {
  const list = $('camera-list');
  list.replaceChildren();
  const cameras = getCameras();
  const selected = getSelectedCameraId();
  if (!cameras.length) {
    const empty = document.createElement('p');
    empty.className = 'robot-empty';
    empty.textContent = getActiveRobot()
      ? 'No cameras for this robot yet — add one above.'
      : 'No active robot.';
    list.append(empty);
    return;
  }
  for (const camera of cameras) {
    const isSelected = selected === camera.id;
    const row = document.createElement('div');
    row.className = 'map-row' + (isSelected ? ' active' : '');

    const head = document.createElement('div');
    head.className = 'map-row-head';
    const name = document.createElement('span');
    name.className = 'map-row-name';
    name.textContent = camera.name;
    const badge = document.createElement('span');
    if (camera.stream_ready === false) {
      badge.className = 'badge bad';
      badge.textContent = 'stream offline';
    } else if (isSelected && state.cameraOpen) {
      badge.className = 'badge running';
      badge.textContent = 'playing';
    } else if (isSelected) {
      badge.className = 'badge active';
      badge.textContent = 'selected';
    } else {
      badge.className = 'badge';
      badge.textContent = 'ready';
    }
    head.append(name, badge);

    const meta = document.createElement('div');
    meta.className = 'map-row-meta';
    meta.textContent = camera.stream + ' · ' +
      (camera.stream_ready === false ? 'go2rtc unavailable' : 'go2rtc ready');

    const actions = document.createElement('div');
    actions.className = 'map-row-actions';
    actions.append(button(
      isSelected && state.cameraOpen ? 'Watching' : (isSelected ? 'Show' : 'Watch'),
      'primary',
      () => {
        selectCamera(camera.id, true);
        renderCameraList();
        showMsg('Watching ' + camera.name + '.');
      },
      busy || (isSelected && state.cameraOpen)));
    actions.append(button('Edit', null, () => {
      setEditing(camera);
      showMsg('Editing ' + camera.name + '.');
    }, busy));
    actions.append(button('Delete', 'danger', () => deleteCamera(camera), busy));

    row.append(head, meta, actions);
    list.append(row);
  }
}

async function refreshDrawer(): Promise<void> {
  updateNote();
  await loadCameras();
  renderCameraList();
}

async function saveCamera(): Promise<void> {
  if (busy) return;
  const robot = getActiveRobot();
  if (!robot) {
    showMsg('Select a robot first.', true);
    return;
  }
  const name = $<HTMLInputElement>('camera-new-name').value.trim();
  const url = $<HTMLInputElement>('camera-new-url').value.trim();
  if (!name) {
    showMsg('Enter a camera name.', true);
    return;
  }
  if (editingId === null && !url) {
    showMsg('Enter a stream URL.', true);
    return;
  }
  const isEdit = editingId !== null;
  const path = '/api/v1/robots/' + robot.id + '/cameras' +
    (isEdit ? '/' + editingId : '');
  const save = $<HTMLButtonElement>('camera-save-btn');
  busy = true;
  save.disabled = true;
  showMsg(isEdit ? 'Saving camera…' : 'Adding camera…');
  let text = '';
  let bad = false;
  try {
    await gatewayJson(path, {
      method: isEdit ? 'PUT' : 'POST',
      body: JSON.stringify({ name, url }),
    });
    text = isEdit ? 'Camera saved.' : 'Camera added.';
    const reload = isEdit && editingId === getSelectedCameraId();
    setEditing(null);
    await refreshDrawer();
    if (reload) reloadCameraFrame();
  } catch (error) {
    text = 'Could not save camera: ' + error.message;
    bad = true;
  } finally {
    busy = false;
    save.disabled = false;
  }
  showMsg(text, bad);
}

async function deleteCamera(camera: { id: number; name: string }): Promise<void> {
  if (busy) return;
  const robot = getActiveRobot();
  if (!robot) return;
  if (!window.confirm('Delete camera "' + camera.name + '" from ' + robot.name + '?')) {
    return;
  }
  busy = true;
  renderCameraList();
  let text = 'Camera deleted.';
  let bad = false;
  try {
    await gatewayJson(
      '/api/v1/robots/' + robot.id + '/cameras/' + camera.id,
      { method: 'DELETE' },
    );
    if (editingId === camera.id) setEditing(null);
    await refreshDrawer();
  } catch (error) {
    text = 'Could not delete camera: ' + error.message;
    bad = true;
  } finally {
    busy = false;
  }
  renderCameraList();
  showMsg(text, bad);
}

export async function openCamerasDrawer(): Promise<void> {
  state.camerasOpen = true;
  $('cameras-drawer').classList.add('open');
  $('cameras-drawer').setAttribute('aria-hidden', 'false');
  $('drawer-backdrop').hidden = false;
  setEditing(null);
  showMsg('');
  updateNote();
  renderCameraList();
  await refreshDrawer();
}

export function closeCamerasDrawer(): void {
  state.camerasOpen = false;
  $('cameras-drawer').classList.remove('open');
  $('cameras-drawer').setAttribute('aria-hidden', 'true');
  if (!state.mapsOpen && !state.missionsOpen && !state.systemOpen &&
      !state.libraryOpen) {
    $('drawer-backdrop').hidden = true;
  }
}

export function initCameras(): void {
  $('cameras-close').addEventListener('click', closeCamerasDrawer);
  $('camera-cancel-edit').addEventListener('click', () => {
    setEditing(null);
    showMsg('');
  });
  $('camera-form').addEventListener('submit', (event) => {
    event.preventDefault();
    saveCamera();
  });
}
