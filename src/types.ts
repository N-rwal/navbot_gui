export interface Vec3 {
  x: number;
  y: number;
  z?: number;
}

export interface Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface PoseInfo {
  frame_id?: string | null;
  stamp?: number | null;
  position?: Vec3 | null;
  orientation?: Quaternion | null;
  yaw?: number | null;
  covariance?: number[] | null;
  age_s?: number | null;
  localized?: boolean;
  source?: string;
}

export interface ActiveMap {
  name?: string | null;
  frame_id?: string | null;
  width?: number | null;
  height?: number | null;
  resolution?: number | null;
  origin?: number[] | null;
  load_time?: number | null;
  age_s?: number | null;
}

export interface MapInfo {
  name: string;
  yaml: string;
  image?: string | null;
  resolution?: number | null;
  width?: number | null;
  height?: number | null;
  origin?: number[] | null;
  negate?: boolean;
  mtime?: number | null;
  preview_url?: string | null;
  preview_available?: boolean;
  db?: string | null;
  expandable?: boolean;
}

export interface MapLoadInfo {
  state?: string;
  active?: boolean;
  name?: string | null;
  error?: string | null;
  age_s?: number | null;
}

export interface GoalInfo {
  state?: string;
  active?: boolean;
  goal_id?: string | null;
  x?: number | null;
  y?: number | null;
  yaw?: number | null;
  frame?: string;
  distance_remaining?: number | null;
  result_status?: number | null;
  error?: string | null;
  age_s?: number | null;
}

export interface MissionInfo {
  state?: string;
  active?: boolean;
  name?: string | null;
  map?: string | null;
  index?: number;
  total?: number;
  loop?: boolean;
  distance_remaining?: number | null;
  error?: string | null;
  age_s?: number | null;
}

export interface MissionWaypoint {
  x: number;
  y: number;
  yaw?: number;
}

export interface EditWaypoint {
  x: number;
  y: number;
  yaw: number;
}

export interface MissionRecord {
  name: string;
  map: string;
  waypoints: MissionWaypoint[];
  waypoint_count?: number;
  mtime?: number | null;
}

export interface SystemInfo {
  hostname?: string;
  uptime_s?: number | null;
  kernel?: string | null;
  time?: number | null;
  agent_version?: string | null;
}

export interface StatusResponse {
  mode?: string;
  ros_ok?: boolean;
  nav2_active?: boolean | null;
  localized?: boolean;
  auth_enabled?: boolean;
  agent_version?: string;
  uptime_s?: number;
  pose?: PoseInfo | null;
  map?: ActiveMap | null;
  topics?: Record<string, unknown>;
  goal?: GoalInfo | null;
  mission?: MissionInfo | null;
  map_load?: MapLoadInfo | null;
  map_publishers?: string[];
  tf?: Record<string, unknown> | null;
}

export interface TargetPose {
  x: number;
  y: number;
  yaw: number;
}

export interface MissionEdit {
  name: string;
  map: string;
  waypoints: EditWaypoint[];
  dirty: boolean;
}

export interface CameraInfo {
  id: number;
  robot_id: number;
  name: string;
  stream: string;
  stream_ready?: boolean;
  created_at: number;
  updated_at: number;
}

export interface MapView {
  scale: number;
  stageW: number;
  stageH: number;
  cx: number;
  cy: number;
  yaw: number;
  zoom: number;
  panX: number;
  panY: number;
  fitScale: number;
  widthM: number;
  heightM: number;
  wrapW: number;
  wrapH: number;
  key: string;
}

export type DragMode =
  | 'pan'
  | 'pose'
  | 'yaw'
  | 'place'
  | 'mission-move'
  | 'mission-rotate'
  | 'mission-add';

export interface DragState {
  mode: DragMode;
  pointerId: number;
  startX: number;
  startY: number;
  rect: DOMRect;
  moved: boolean;
  wpIndex?: number;
  offsetX?: number;
  offsetY?: number;
  startPanX?: number;
  startPanY?: number;
}

export interface AppState {
  activeMap: string | null;
  maps: MapInfo[];
  mapsAt: number;
  map: ActiveMap | null;
  mapView: MapView | null;
  pose: PoseInfo | null;
  goal: GoalInfo | null;
  mission: MissionInfo | null;
  lastStatus: StatusResponse | null;
  placing: boolean;
  target: TargetPose | null;
  drag: DragState | null;
  sending: boolean;
  hintUntil: number;
  mapsOpen: boolean;
  missionsOpen: boolean;
  missions: MissionRecord[];
  missionsAt: number;
  missionListSig: string;
  missionSelected: string | null;
  missionEdit: MissionEdit | null;
  missionActionBusy: boolean;
  missionMsgUntil: number;
  mappingName: string | null;
  mapActionBusy: boolean;
  mapListSig: string;
  mapLoadKey: string;
  drawerMsgUntil: number;
  poseMode: boolean;
  poseTarget: TargetPose | null;
  cameraOpen: boolean;
  camerasOpen: boolean;
  systemOpen: boolean;
  systemInfo: SystemInfo | null;
  systemBusy: boolean;
  libraryOpen: boolean;
  liveMapAt: number;
  lastMode: string | null;
}
