import type { StatusResponse, SystemInfo } from './types';
import { state } from './state';
import { $ } from './dom';
import { getJSON, sendJSON } from './api';

function formatUptime(value: unknown): string {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return days + 'd ' + hours + 'h ' + minutes + 'm';
  if (hours > 0) return hours + 'h ' + minutes + 'm';
  return minutes + 'm ' + (total % 60) + 's';
}

export function renderSystemDrawer(status?: StatusResponse | null): void {
  const info: SystemInfo = state.systemInfo || {};
  const current = status || state.lastStatus || {};
  $('system-host').textContent = info.hostname || '—';
  $('system-uptime').textContent = formatUptime(info.uptime_s);
  $('system-kernel').textContent = info.kernel || '—';
  $('system-agent').textContent = info.agent_version ||
    current.agent_version || '—';
  $('system-mode').textContent = current.mode || 'unknown';
  $('system-nav2').textContent = current.nav2_active === true ? 'active'
    : current.nav2_active === false ? 'inactive' : 'unknown';
  $('system-localized').textContent = current.localized ? 'yes' : 'no';
  $('system-shutdown-btn').disabled = state.systemBusy;
}

export async function refreshSystemInfo(): Promise<void> {
  try {
    const { data } = await getJSON<SystemInfo>('/api/v1/system/info');
    state.systemInfo = data;
    renderSystemDrawer(state.lastStatus);
  } catch (error) {
    $('system-msg').textContent = 'Host info unavailable: ' + error.message;
    $('system-msg').className = 'drawer-msg bad';
  }
}

export function openSystemDrawer(): void {
  state.systemOpen = true;
  $('system-drawer').classList.add('open');
  $('system-drawer').setAttribute('aria-hidden', 'false');
  $('drawer-backdrop').hidden = false;
  renderSystemDrawer(state.lastStatus);
  refreshSystemInfo();
}

export function closeSystemDrawer(): void {
  state.systemOpen = false;
  $('system-drawer').classList.remove('open');
  $('system-drawer').setAttribute('aria-hidden', 'true');
  if (!state.mapsOpen && !state.missionsOpen && !state.libraryOpen && !state.camerasOpen) {
    $('drawer-backdrop').hidden = true;
  }
}

export async function shutdownHost(): Promise<void> {
  if (state.systemBusy) return;
  const host = (state.systemInfo && state.systemInfo.hostname) || 'the computer';
  if (!window.confirm(
    'Power off ' + host + '? The robot stack and UI will stop.')) {
    return;
  }
  const msg = $('system-msg');
  state.systemBusy = true;
  renderSystemDrawer(state.lastStatus);
  msg.textContent = 'Requesting power off…';
  msg.className = 'drawer-msg';
  try {
    await sendJSON('/api/v1/system/shutdown', {}, 15000);
    msg.textContent = 'Shutdown requested — the computer is powering off.';
    msg.className = 'drawer-msg warn';
    $('system-shutdown-btn').disabled = true;
  } catch (error) {
    msg.textContent = 'Shutdown failed: ' + error.message;
    msg.className = 'drawer-msg bad';
    state.systemBusy = false;
    $('system-shutdown-btn').disabled = false;
  }
}

export function initSystem(): void {
  $('system-close').addEventListener('click', closeSystemDrawer);
  $('system-shutdown-btn').addEventListener('click', shutdownHost);
}
