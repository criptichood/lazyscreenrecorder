export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: number;
  name: string;
  is_primary: boolean;
  logical_bounds: Rect;
  physical_width: number;
  physical_height: number;
  scale_factor: number;
}

export interface WindowInfo {
  id: number;
  title: string;
  owner_name: string;
  bounds: Rect;
  local_bounds: Rect;
  display_id: number;
}

export interface PermissionStatus {
  screen_recording: boolean;
  microphone: boolean;
  platform: string;
  note: string | null;
}

export type EncoderPreference = "auto" | "prefer_hardware" | "software_only";
export type SeparateAudioFormat = "m4a" | "wav";
export type ExportScale = "native2x" | "standard1x";

export interface AppSettings {
  schema_version: number;
  snip_hotkey: string;
  record_hotkey: string;
  quick_menu_hotkey: string;
  default_save_dir: string | null;
  filename_prefix: string;
  auto_copy_after_snip: boolean;
  export_scale: ExportScale;
  export_format: ImageExportFormat;
  export_quality: number;
  countdown_seconds: number;
  show_cursor: boolean;
  highlight_clicks: boolean;
  hide_main_window_on_record: boolean;
  selected_display_id: number | null;
  selected_mic_device_id: string | null;
  save_separate_audio: boolean;
  separate_audio_format: SeparateAudioFormat;
  encoder_preference: EncoderPreference;
  theme: ThemePreference;
  accent: AccentColor;
}

export type ThemePreference = "system" | "dark" | "light";
export type AccentColor =
  | "rose"
  | "violet"
  | "blue"
  | "cyan"
  | "emerald"
  | "amber"
  | "orange";

export interface EncoderCapability {
  kind: string;
  display_name: string;
  codec: string;
  hardware_accelerated: boolean;
  zero_copy: boolean;
  available: boolean;
}

export interface CaptureMeta {
  id: string;
  label: string;
  width: number;
  height: number;
  scale_factor: number;
  display_id: number;
  source_path?: string | null;
}

export interface CaptureLibraryState {
  active_capture: CaptureMeta | null;
  recent_captures: CaptureMeta[];
}

export interface BootstrapState {
  app_version: string;
  permissions: PermissionStatus;
  displays: DisplayInfo[];
  settings: AppSettings;
  encoders: EncoderCapability[];
  hotkey_warning: string | null;
  active_capture: CaptureMeta | null;
  recent_captures: CaptureMeta[];
}

export type ImageExportFormat = "png" | "webp" | "jpg";
export type VideoCompressionTier = "compact" | "balanced" | "high";

export type ToolId =
  | "select"
  | "arrow"
  | "rect"
  | "ellipse"
  | "pen"
  | "highlighter"
  | "text"
  | "step_badge"
  | "redact"
  | "pixelate"
  | "blur"
  | "crop";

export interface Point {
  x: number;
  y: number;
}

export interface BaseAnnotation {
  id: string;
  color: string;
  strokeWidth: number;
}

export type Annotation =
  | (BaseAnnotation & { kind: "arrow"; from: Point; to: Point })
  | (BaseAnnotation & { kind: "rect"; rect: Rect; filled?: boolean })
  | (BaseAnnotation & { kind: "ellipse"; rect: Rect })
  | (BaseAnnotation & { kind: "pen"; points: Point[] })
  | (BaseAnnotation & { kind: "highlighter"; points: Point[] })
  | (BaseAnnotation & { kind: "text"; at: Point; text: string; fontSize: number })
  | (BaseAnnotation & { kind: "step_badge"; at: Point; step: number; radius: number })
  | (BaseAnnotation & { kind: "redact"; rect: Rect })
  | (BaseAnnotation & { kind: "pixelate"; rect: Rect; blockSize: number })
  | (BaseAnnotation & { kind: "blur"; rect: Rect; radius: number });

export interface AnnotationDoc {
  schemaVersion: 1;
  annotations: Annotation[];
  cropRect: Rect | null;
}

export interface AnnotationHistoryState {
  past: AnnotationDoc[];
  present: AnnotationDoc;
  future: AnnotationDoc[];
  selectedId: string | null;
}

export type FramingMode = "desktop16x9" | "portrait9x16" | "custom_region" | "dual_mode";

export type QualityPresetId =
  | "you_tube4k"
  | "you_tube1440p"
  | "you_tube1080p"
  | "compact720p"
  | "mobile1080p"
  | "mobile720p";

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  width: number;
  height: number;
  is_portrait: boolean;
  bitrate_30fps_mbps: number;
  bitrate_60fps_mbps: number;
  selectable: boolean;
  warning: string | null;
}

export interface AudioInputDevice {
  id: string;
  name: string;
  manufacturer: string;
  is_default: boolean;
}

export interface RecordingConfig {
  display_id: number;
  framing_mode: FramingMode;
  crop_rect: Rect | null;
  preset_id: QualityPresetId;
  output_width: number;
  output_height: number;
  fps: number;
  bitrate_mbps: number;
  capture_mic: boolean;
  mic_device_id: string | null;
  mic_gain: number;
  voice_limiter: boolean;
  capture_system_audio: boolean;
  show_cursor: boolean;
  encoder_preference: EncoderPreference;
  save_separate_audio: boolean;
  separate_audio_format: SeparateAudioFormat;
  mouse_follow: boolean;
}

export interface RecordingTelemetry {
  phase: "idle" | "recording" | "paused" | "finalizing";
  elapsed_ms: number;
  mic_level: number;
  system_level: number;
  mic_muted: boolean;
  mouse_follow: boolean;
  mouse_follow_paused: boolean;
  dropped_frames: number;
  active_encoder: string;
  staging_video_path: string | null;
}

export interface MicMonitorSample {
  level: number;
  db: number;
}

export interface CompletedRecording {
  video_path: string;
  separate_audio_path: string | null;
  duration_ms: number;
  width: number;
  height: number;
  fps: number;
  size_bytes: number;
  active_encoder: string;
  is_dual_mode: boolean;
  follow_mouse: boolean;
}

export interface DualExportResult {
  desktop_path: string;
  mobile_path: string;
  audio_path: string | null;
  desktop_bytes: number;
  mobile_bytes: number;
  elapsed_ms: number;
}

export interface OrphanedRecording {
  path: string;
  filename: string;
  size_bytes: number;
  modified_epoch_secs: number;
  has_motion?: boolean;
}

export type RecordingOrigin =
  | { kind: "user" }
  | { kind: "agent"; token_id: string; session_id: string };

export interface ServiceStatus {
  app_version: string;
  backend: string;
  permissions: PermissionStatus;
  recording_active: boolean;
  recording_phase: RecordedPhase | null;
  recording_origin: RecordingOrigin | null;
}

export type RecordedPhase = "idle" | "recording" | "paused" | "finalizing";

export interface McpTokenScopes {
  metadata: boolean;
  screenshot: boolean;
  record_screen: boolean;
  record_audio: boolean;
  manage_recordings: boolean;
}

export interface McpApprovedClient {
  bridge_path: string;
  bridge_identifier: string;
  bridge_requirement: string;
  parent_name: string | null;
  parent_identifier: string | null;
  approved_at: number;
}

export interface McpTokenMetadata {
  id: string;
  label: string;
  scopes: McpTokenScopes;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  session_only: boolean;
  approved_client: McpApprovedClient | null;
}

export interface McpStateSnapshot {
  enabled: boolean;
  tokens: McpTokenMetadata[];
}

export interface McpCreateTokenParams {
  label: string;
  scopes: McpTokenScopes;
  persistent: boolean;
  ttl_seconds: number | null;
}

export interface McpCreatedToken {
  token: string;
  metadata: McpTokenMetadata;
}

export interface McpServerStatus {
  running: boolean;
  socket_path: string | null;
  active_sessions: number;
  pending_approvals: number;
  connected_labels: string[];
}

export interface McpPeerIdentity {
  uid: number;
  pid: number;
  bridge_path: string;
  bridge_identifier: string | null;
  bridge_requirement: string | null;
  parent_name: string | null;
  parent_identifier: string | null;
}

export interface McpPendingApproval {
  id: number;
  token_id: string;
  token_label: string;
  peer: McpPeerIdentity;
  requested_at: number;
}

export interface McpAuditEntry {
  timestamp: number;
  token_label: string | null;
  action: string;
  target: string | null;
  outcome: string;
}

export interface McpSetupInfo {
  bridge_path: string;
  socket_path: string;
  app_version: string;
}
