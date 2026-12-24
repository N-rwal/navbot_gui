import type { AppState, StatusResponse } from './types';

export const POLL_MS = 500;
export const MAP_REFRESH_MS = 30000;

export const state: AppState = {
  activeMap: null,
  maps: [],
  mapsAt: 0,
  map: null,
  mapView: null,
  pose: null,
  goal: null,
  mission: null,
  lastStatus: null,
  placing: false,
  target: null,
  drag: null,
  sending: false,
  hintUntil: 0,
  mapsOpen: false,
  missionsOpen: false,
  missions: [],
  missionsAt: 0,
  missionListSig: '',
  missionSelected: null,
  missionEdit: null,
  missionActionBusy: false,
  missionMsgUntil: 0,
  mappingName: null,
  mapActionBusy: false,
  mapListSig: '',
  mapLoadKey: '',
  drawerMsgUntil: 0,
  poseMode: false,
  poseTarget: null,
  cameraOpen: false,
  camerasOpen: false,
  systemOpen: false,
  systemInfo: null,
  systemBusy: false,
  libraryOpen: false,
  liveMapAt: 0,
  lastMode: null,
};

let tickImpl: (() => void) | null = null;

export function setTick(fn: () => void): void {
  tickImpl = fn;
}

export function requestTick(): void {
  if (tickImpl) tickImpl();
}

export function activeMapName(): string | null {
  return state.map && state.map.name ? state.map.name : null;
}

export function missionActiveNow(status: StatusResponse | null | undefined): boolean {
  return Boolean(status && status.mission && status.mission.active);
}
