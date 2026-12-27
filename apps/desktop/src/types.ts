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
  default_save_dir: string | null;
  filename_prefix: string;
  auto_copy_after_snip: boolean;
  export_scale: ExportScale;
  countdown_seconds: number;
  show_cursor: boolean;
  highlight_clicks: boolean;
  selected_mic_device_id: string | null;
  save_separate_audio: boolean;
  separate_audio_format: SeparateAudioFormat;
  encoder_preference: EncoderPreference;
}

export interface EncoderCapability {
  kind: string;
  display_name: string;
  codec: string;
  hardware_accelerated: boolean;
  zero_copy: boolean;
  available: boolean;
}

export interface CaptureMeta {
  width: number;
  height: number;
  scale_factor: number;
  display_id: number;
}

export interface BootstrapState {
  permissions: PermissionStatus;
  displays: DisplayInfo[];
  settings: AppSettings;
  encoders: EncoderCapability[];
  hotkey_warning: string | null;
  active_capture: CaptureMeta | null;
}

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
