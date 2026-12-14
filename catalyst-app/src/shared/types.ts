// Shared types between main and renderer processes.

import type { UnitSystem } from './units.js'
import type { LapFilter } from './coachingScope.js'
import type { ComparisonRequest, DriverAccount } from './comparison.js'
import type { ConditionOverride, ProgressFilters, ProgressResponse, ReviewCoachResult, ReviewStatus, SessionReviewResponse } from './review.js'
import type { SessionCarData, SessionVideo, VideoImportResult } from './pdr.js'
import type { CatalystPlan, CatalystPlanEntry } from './catalystVideo.js'
import type { CarModel, GeoBox, ReplayDriverLap, ReplayDriverLapRef, ReplayLap, ReplayLapInfo, ReplayLapRef, ReplayScene, TerrainInfo, TrackModel } from './replay.js'
import type { ReplayCoaching } from './replayCoaching.js'

export type DownloadSource = 'checking' | 'cache' | 'network'
/** Browser downloads report decoded file bytes. The length may be unknown for compressed responses. */
export type DownloadProgress = (received: number, length?: number, source?: DownloadSource) => void

export interface VideoImportOptions {
  // Attach to this session only; otherwise the best match is found.
  sessionGuid?: string | null
  // A Garmin Catalyst video: its DRIVER/Track/Car/YYYYMMDD/HHMMSS/file path
  // on the device. It is matched by that folder instead of PDR telemetry.
  catalystPath?: string | null
  onProgress?: (sentBytes: number, totalBytes: number, phase: 'uploading' | 'matching') => void
  signal?: AbortSignal
}

export interface SessionSummary {
  sessionGuid: string
  sessionStart?: string
  trackName?: string
  trackConfigurationName?: string
  trackConfigurationId?: number
  trackCartographyId?: number
  meanLineGuid?: string
  bestLap?: string
  bestLapNormal?: string
}

export interface AuthState {
  hasCatalystToken: boolean
  tokenExpiresAt: number | null
  hasGarthTokens: boolean
  tokenValid: boolean
  tokenDaysRemaining: number | null
}

export interface SyncStats {
  sessionCount: number       // rows in the `sessions` table (the source of truth)
  lapCount: number
  sampleCount: number
  trackCount: number         // distinct track configurations actually driven
  totalSizeBytes: number     // on-disk DB file size
  lastSyncEpoch: number | null
  lastSyncAgoHuman: string
}

export interface DbSessionRow {
  session_guid: string
  details_loaded: boolean
  session_start: string | null
  track_name: string | null
  track_configuration_name: string | null
  best_lap_ms: number | null
  temperature_c?: number | null
  // Layout identity (mean line) and this car's best Garmin lap on it, so the
  // list can flag PB sessions and warn about mixed selections.
  layout_key?: string | null
  layout_best_ms?: number | null
  // Garmin's course ID. Unlike the mean line it is shared by every driver,
  // so it matches another driver's sessions to yours.
  track_configuration_id?: number | null
  // PDR videos attached to the session.
  video_count?: number
  lap_count: number
  sample_count: number
  weather_description: string | null
  account: string | null
  vehicle_guid: string | null
  vehicle_make: string | null
  vehicle_model: string | null
  vehicle_year: number | null
  vehicle_type: string | null
}

// Distinct vehicles seen across the DB — used for the Sessions filter chips
// and the Garage mapping editor.
export interface VehicleSummary {
  vehicleGuid: string
  make: string | null
  model: string | null
  year: number | null
  sessionCount: number
  // Resolved profile (Lotus / Vette / …) — null if no match.
  profile: string | null
  // Whether the resolution came from an explicit user override (true) or a
  // fuzzy make-name fallback (false).
  explicit: boolean
}

export interface SignInResult {
  token: string
  expiresAt: number  // epoch seconds
}

// Credential sign-in returns either a final token OR a pending MFA challenge.
// In the MFA case, the renderer prompts the user for a code and follows up
// with signInMfa(sessionId, code).
export type SignInCredsResult =
  | { needsMfa: false; token: string; expiresAt: number }
  | { needsMfa: true; sessionId: string }

export interface LogLine {
  ts: number
  line: string
}

export type WorkerKind = 'sync' | 'load' | 'brief' | 'coach'

export interface SyncOptions {
  token?: string
  accountLabel?: string
  mode?: 'recent' | 'all'
}

// Structured progress for the status bar. `current/total` drive the bar; the
// other fields populate the human-readable label. Emitted alongside `log`
// events so existing log consumers keep working unchanged.
export interface WorkerProgress {
  current: number          // 1-based session index (or 0 before sync starts)
  total: number            // total sessions to fetch (0 if not yet known)
  label: string            // short summary, e.g. "Virginia · Sat AM"
  fileName?: string        // last file written (weather.json, performance.pb…)
}

export interface WorkerEvent {
  kind: WorkerKind
  type: 'log' | 'done' | 'error' | 'progress' | 'catalog'
  payload?: string
  progress?: WorkerProgress
}

export interface CarProfile {
  name: string
  dir: string
  carMdPath: string
}

// Driver totals for the Account page, derived from the loaded telemetry DB.
export interface AccountStats {
  allTime: { laps: number; tracks: number; sessions: number; hours: number }
  year: number
  thisYear: { laps: number; hours: number }
}

// ─── AI Coach ──────────────────────────────────────────────────────────────

export type CoachAnnotationType = 'corner_tip' | 'segment_tip' | 'speed_annotation' | 'line_deviation'

export interface CoachAnnotation {
  type: CoachAnnotationType
  ref: string                       // 'T1'–'TN' for corners, 'S1'–'SN' for segments
  body: string
  actual_apex_dist_m?: number       // corner_tip: where driver apexed (m along track)
  recommended_apex_dist_m?: number  // corner_tip: where AI says apex should be
  // Speeds in mph — the coach reads mph and answers in mph (no conversion).
  actual_entry_mph?: number
  actual_vmin_mph?: number
  target_vmin_mph?: number
  actual_vmin_dist_m?: number
  actual_apex_mph?: number
  actual_exit_mph?: number
  target_apex_mph?: number
  // Legacy m/s fields from coaching sessions generated before the mph migration.
  // Kept optional so old stored results still typecheck and can be back-converted.
  actual_entry_mps?: number
  actual_apex_mps?: number
  actual_exit_mps?: number
  target_apex_mps?: number
  deviation_desc?: string
  severity?: 1 | 2 | 3             // 1=minor/cyan  2=moderate/amber  3=critical/signal
}

export interface CoachLineWaypoint {
  dist_m: number
  delta: number   // shift from driver's best-lap lateral_pos: positive = toward right edge, negative = toward left edge
  note?: string
}

// A single car-setup / configuration recommendation derived from the telemetry.
// The list may legitimately be empty — only data-grounded suggestions belong here.
export interface CoachSetupRec {
  area: string        // e.g. 'Tire pressure', 'Alignment', 'Suspension', 'Ride height', 'Brakes', 'Aero', 'Differential'
  change: string      // the concrete adjustment, written to the driver
  rationale: string   // why — cites the corners/segments/laps that motivate it
  confidence?: 1 | 2 | 3  // 1 = speculative · 2 = likely · 3 = strong evidence
  evidence?: string[] // resolved evidence text (version 2 reports)
}

// A measurable focus item. The app computes every number from telemetry; the
// model chooses the complex, phase, metric and target basis. Canonical units:
// ms for time, m/s for speed, m for distance, g for deceleration.
export type FocusUnit = 'ms' | 'mps' | 'm' | 'g'
export interface FocusItem {
  id: string
  complexId: string
  complexName: string
  complexStartM: number
  complexEndM: number
  ref: string                 // first corner (T11) or segment (S3) for the map
  phase: string
  change: string
  why: string
  cue: string
  metric: string              // e.g. 'C6.exit200'
  metricLabel: string
  better: 'lower' | 'higher'
  unit: FocusUnit
  baseline: number            // median on representative laps when set
  best: number                // the driver's best execution
  target: number
  display: { baseline: string; best: string; target: string }
  referenceLap: string        // label of the lap that shows how
  confidence: 'low' | 'medium' | 'high'
  evidence: string[]          // evidence IDs
}

export type FocusVerdict = 'met' | 'improved' | 'no_change' | 'worse' | 'not_measured'
export interface FocusCheck {
  focusId: string
  reportId: string
  reportCreatedAt: string
  complexName: string
  ref: string
  metricLabel: string
  cue: string
  verdict: FocusVerdict
  current: number | null
  laps: number
  display: { baseline: string; target: string; current: string }
  sessions: string[]          // session labels the check used
}

// The focus that applied to a session (or the latest focus for a layout),
// with measured checks from sessions driven after it was set.
export interface FocusStatus {
  reportId: string
  reportTitle: string
  createdAt: string
  items: FocusItem[]
  checks: FocusCheck[]
}

// One Overview card per car and layout.
export interface DashboardLayout {
  key: string
  trackLabel: string
  vehicleLabel: string
  sessionCount: number
  lastSession: { guid: string; label: string; bestMs: number | null } | null
  pb: { ms: number; label: string; guid: string } | null
  lastVsPbMs: number | null
  garminOptimalMs: number | null
  focus: FocusStatus | null
}

// Driver notes and setup for one session; included in coaching prompts.
export interface SessionNotes {
  tires: string
  pressures: string
  setup: string
  notes: string
}

// A Garage document and whether the AI coach reads it.
export interface AiContextFile { name: string; included: boolean; defaultIncluded: boolean; bytes: number }

// A corner complex (braking zone to braking zone) on a track layout.
// `custom` marks a name the driver typed; other names come from the corners
// inside the complex and follow them when corners are renamed.
export interface TrackComplexPayload { id: string; name: string; startM: number; endM: number; corners: string[]; custom?: boolean }
export interface TrackComplexesResponse { complexes: TrackComplexPayload[]; source: 'track' | 'derived' | 'segments'; saved: boolean }

// Where a coaching report applies, so its focus can be checked later.
export interface CoachingContext {
  vehicleGuid: string | null
  account: string | null
  meanLineGuid: string | null
  configurationId: number | null
  trackLabel: string
  lapFilter: LapFilter
  latestSessionStart: string | null
  units: UnitSystem
  // Other drivers the report compared against, so reopening it restores them.
  comparisons?: ComparisonRequest[]
}

export interface CoachingResult {
  headline: string
  consistency_loss_ms: number
  strengths?: string[]
  // Present on reports generated from the evidence packet (version 2).
  version?: 2
  focus?: FocusItem[]
  previous_focus_review?: Array<{ focusId: string; verdict: string; comment: string; measured?: FocusCheck }>
  evidence?: Record<string, string>
  context?: CoachingContext
  ideal_lap_ms?: number | null
  tips: Array<{
    section: string
    ref?: string
    body: string
    annotations: CoachAnnotation[]
    priority?: 1 | 2 | 3
    estimated_gain_ms?: number
    confidence?: 1 | 2 | 3
    evidence?: string[]
    cue?: string
    success_metric?: string
  }>
  drills: string[]
  next_session_plan?: Array<{ run: string; focus: string; success_metric: string }>
  data_quality_notes?: string[]
  annotations: CoachAnnotation[]   // flat list of all annotations across all tips
  coach_line?: CoachLineWaypoint[] // optional sparse AI-recommended line waypoints
  setup?: CoachSetupRec[]          // optional car-setup recommendations (may be empty)
}

export interface CoachingSession {
  id: string
  created_at: string
  session_guids: string[]
  profile_name: string
  model_used: string
  title: string
  prompt: string
  raw_response: string
  parsed_result: CoachingResult | null
  review_context?: { sessionGuid: string; revision: string; units: UnitSystem; provider?: AiProvider; evidence?: Record<string, string>; error?: string } | null
  review_result?: ReviewCoachResult | null
}

export interface CoachOptions {
  profile: string
  scope: 'overview' | 'corner' | 'compare' | 'session-review'
  sessionGuids: string[]
  lapFilter?: LapFilter
  reviewRevision?: string
  // Other drivers' sessions to compare against (Analysis coaching only).
  comparisons?: ComparisonRequest[]
}

export type AiProvider = 'anthropic' | 'openai'

export interface AiSettings {
  provider?: AiProvider
  // Write-only: omitted preserves the saved key; empty string removes it.
  anthropicApiKey?: string
  openAiApiKey?: string
  hasAnthropicApiKey?: boolean
  hasOpenAiApiKey?: boolean
  keysShared?: boolean
  model?: string
}

export interface BriefOptions {
  profile: string
  scope: 'overview' | 'corner' | 'compare'
  mode: 'last' | 'selected' | 'all'
  lastN?: number
  sessionGuids?: string[]
  csv?: boolean
  includeGuides?: boolean
}

export interface BriefFile {
  name: string
  path: string
  sizeKb: number
  mtime: number
}

export interface LapRow {
  session_guid: string
  lap_index: number
  lap_type: string | null
  duration_ms: number | null
  max_speed: number | null
  max_lat_g: number | null
  max_long_accel: number | null
  min_long_accel: number | null
}

// Analysis page — chart-ready data shape.
// (Keeping it as `unknown` here so the renderer can import the rich types
// directly from src/garmin/analysisData.ts without main↔renderer drift.)
export type AnalysisDataPayload = unknown

// Tracks editor types — kept loose for the same reason as AnalysisDataPayload;
// the page imports concrete shapes from garmin/trackGeometry and trackStore.
export type TrackGeometryDetailed = unknown
export type TrackCornerPayload = unknown
export interface TrackListEntry {
  trackName: string
  configName: string
  meanLineGuid: string | null
  sessionCount: number
  saved: boolean              // the workspace database holds a layout for this mean line
  cornerCount: number
  meanLineExists: boolean
}
export interface TrackDetail {
  geometry: TrackGeometryDetailed
  saved: boolean
  corners: TrackCornerPayload[]
}

// Bridge exposed on window via preload.
export interface CatalystBridge {
  getSessionReview(guid: string): Promise<SessionReviewResponse>
  ensureSessionReview(guid: string, retry?: boolean): Promise<void>
  getProgress(filters?: ProgressFilters): Promise<ProgressResponse>
  updateReviewConditions(guid: string, value: ConditionOverride): Promise<void>
  setReviewLapExcluded(guid: string, index: number, excluded: boolean, reason?: string): Promise<void>
  onReviewStatus(cb: (event: ReviewStatus) => void): () => void
  // Auth + state
  getAuthState(): Promise<AuthState>
  getSyncStats(): Promise<SyncStats>
  getAccountEmail(): Promise<string | null>
  saveCredentials(email: string, password: string): Promise<void>
  clearTokens(): Promise<void>
  signInWithCreds(email: string, password: string): Promise<SignInCredsResult>
  signInMfa(sessionId: string, code: string): Promise<SignInResult>
  cancelMfa(sessionId: string): Promise<void>

  // Profiles
  listProfiles(): Promise<CarProfile[]>
  getActiveProfile(): Promise<string | null>
  setActiveProfile(name: string): Promise<void>
  readCarMd(name: string): Promise<string>
  writeCarMd(profileName: string, fileName: string, content: string): Promise<void>
  listProfileFiles(name: string): Promise<{ name: string; path: string }[]>
  readProfileFile(path: string): Promise<string>

  // Sessions / DB
  listSessions(accountLabel?: string | null): Promise<DbSessionRow[]>
  ensureSessions(sessionGuids: string[], opts?: SyncOptions): Promise<void>
  hasDb(): Promise<boolean>
  listVehicles(): Promise<VehicleSummary[]>
  setVehicleProfile(vehicleGuid: string, profileName: string | null): Promise<void>
  resolveProfileForVehicle(
    vehicleGuid: string | null,
    make: string | null,
  ): Promise<{ profile: string | null; explicit: boolean }>
  importContextFile(
    profileName: string,
    sourcePath: string,
    destName: string,
    contentBase64?: string,
  ): Promise<void>
  deleteContextFile(profileName: string, fileName: string): Promise<void>
  ensureProfile(name: string, vehicleGuid?: string): Promise<CarProfile>

  // Briefs
  listBriefs(): Promise<BriefFile[]>
  readBrief(path: string): Promise<string>
  listResults(): Promise<BriefFile[]>
  readResult(path: string): Promise<string>
  generateBrief(opts: BriefOptions): Promise<{ outPath: string }>
  revealInFinder(path: string): Promise<void>

  // Long-running workers
  startSync(opts?: SyncOptions): Promise<void>
  startLoad(): Promise<void>
  onWorker(cb: (evt: WorkerEvent) => void): () => void
  onLog(cb: (msg: { level: string; message: string; ts: number }) => void): () => void
  onSaveRequest(cb: () => void): () => void

  // AI Coach
  runCoach(opts: CoachOptions): Promise<{ sessionId: null }>
  listCoachSessions(): Promise<CoachingSession[]>
  getCoachSession(id: string): Promise<CoachingSession | null>
  deleteCoachSession(id: string): Promise<void>
  getAiSettings(): Promise<AiSettings>
  saveAiSettings(s: AiSettings): Promise<void>

  // Units (Metric vs Imperial)
  getUnits(): Promise<UnitSystem>
  setUnits(system: UnitSystem): Promise<void>

  // Account / driver totals
  getAccountStats(): Promise<AccountStats>

  // Analysis (Plotly data)
  buildAnalysis(sessionGuids: string[], units?: UnitSystem, lapFilter?: LapFilter, comparisons?: ComparisonRequest[]): Promise<AnalysisDataPayload>
  // Other drivers on this Catalyst server, for Analysis comparisons. Empty
  // outside server mode.
  listDrivers(): Promise<DriverAccount[]>
  listDriverSessions(driver: string): Promise<DbSessionRow[]>

  // Focus tracking, dashboard, notes
  getDashboard(): Promise<DashboardLayout[]>
  getSessionFocus(sessionGuid: string): Promise<FocusStatus | null>
  getSessionNotes(sessionGuid: string): Promise<SessionNotes>
  saveSessionNotes(sessionGuid: string, notes: SessionNotes): Promise<void>
  listAiContextFiles(profileName: string): Promise<AiContextFile[]>
  setAiContextFile(profileName: string, fileName: string, included: boolean | null): Promise<void>

  // Tracks editor
  getTrackComplexes(meanLineGuid: string): Promise<TrackComplexesResponse>
  saveTrackComplexes(meanLineGuid: string, complexes: TrackComplexPayload[]): Promise<TrackComplexesResponse>
  regenerateTrackComplexes(meanLineGuid: string): Promise<TrackComplexesResponse>
  listTracks(): Promise<TrackListEntry[]>
  getTrack(meanLineGuid: string): Promise<TrackDetail | null>
  saveTrackCorners(opts: {
    meanLineGuid: string
    corners: TrackCornerPayload[]
  }): Promise<{ cornerCount: number }>

  // PDR videos: uploaded, matched to the session they were recorded in.
  listVideos(): Promise<SessionVideo[]>
  listSessionVideos(sessionGuid: string): Promise<SessionVideo[]>
  importVideo(file: File, opts?: VideoImportOptions): Promise<VideoImportResult>
  // Match again: to a chosen session, or (no session) the best match.
  matchVideo(videoId: string, sessionGuid?: string | null): Promise<VideoImportResult>
  deleteVideo(videoId: string): Promise<boolean>
  // Nudge the sync (session time = video time + offset); null resets it.
  setVideoOffset(videoId: string, offsetS: number | null): Promise<SessionVideo>
  getSessionCarData(sessionGuid: string): Promise<SessionCarData>
  // Where the player loads the video from; a compared driver's video
  // streams from their workspace.
  videoUrl(videoId: string, driver?: string | null): string
  // Garmin Catalyst: the session each RaceData folder belongs to, and which
  // of the listed videos are already imported.
  planCatalystImport(entries: CatalystPlanEntry[]): Promise<CatalystPlan>

  // 3D replay: a session's track and laps, one lap's samples (its distance
  // on the scene's mean line), terrain and the shared car-model library.
  getReplayScene(sessionGuid: string): Promise<ReplayScene>
  getReplayLap(sceneSessionGuid: string, ref: ReplayLapRef): Promise<ReplayLap>
  // Another driver's lap to race against (server drivers, read-only): the
  // valid laps of one of their sessions, and one lap on the scene's mean line.
  listDriverLaps(driver: string, sessionGuid: string): Promise<ReplayLapInfo[]>
  getReplayDriverLap(sceneSessionGuid: string, ref: ReplayDriverLapRef, units?: UnitSystem): Promise<ReplayDriverLap>
  // The session's coaching, placed by distance along its mean line (replayCoaching.ts).
  getReplayCoaching(sessionGuid: string): Promise<ReplayCoaching>
  // Resolves once the terrain is built (the first call downloads from USGS
  // and can take a while); onState reports 'building' while it waits.
  getTerrain(area: GeoBox, onState?: (state: 'building' | 'ready') => void): Promise<TerrainInfo>
  // TerrainInfo.grid: metres, row-major, north row first.
  getTerrainGrid(key: string, onProgress?: DownloadProgress): Promise<Float32Array>
  // The aerial image (JPEG). A Blob, not a URL, so the renderer's CSP allows it.
  getTerrainImage(key: string, onProgress?: DownloadProgress): Promise<Blob>
  // [lat, lon, lat, lon…] → heights from the fine (~1 m) DEM; NaN outside it.
  sampleTerrain(key: string, latLon: Float64Array): Promise<Float32Array>
  listCarModels(): Promise<CarModel[]>
  // The .glb bytes.
  getCarModel(id: string, onProgress?: DownloadProgress): Promise<ArrayBuffer>
  uploadCarModel(
    file: File,
    meta: { name: string; attribution: string | null; matches: string[] },
    onProgress?: (sent: number, total: number) => void,
  ): Promise<CarModel>
  updateCarModel(id: string, patch: Partial<Pick<CarModel, 'name' | 'attribution' | 'matches' | 'fit'>>): Promise<CarModel>
  // Makes a model THE one for a vehicle key ("LOTUS EXIGE"), or none (null:
  // the placeholder): the key joins its matches and leaves every other
  // model's, in one change. Returns the whole library.
  assignCarModel(vehicleKey: string, modelId: string | null): Promise<CarModel[]>
  deleteCarModel(id: string): Promise<void>
  // Track models (3D tracks copied into the shared track-models folder).
  listTrackModels(): Promise<TrackModel[]>
  // One of a model's files (a .glb, its footprint .png).
  getTrackModelFile(id: string, file: string, onProgress?: DownloadProgress): Promise<ArrayBuffer>
}

declare global {
  interface Window {
    catalyst: CatalystBridge
  }
}
