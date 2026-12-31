import type React from "react";
import {
  ArrowUpRight,
  Circle,
  Crop,
  Droplets,
  Grid2x2,
  Hash,
  Highlighter,
  MousePointer2,
  Pencil,
  ShieldAlert,
  Square,
  Type,
} from "lucide-react";

import type { ResizeHandleId } from "../../annotationReducer";
import { lsrframeUrl } from "../../platform";
import type { ImageExportFormat, ToolId } from "../../types";
import type { PrimaryView } from "../AppSidebar";

export type WorkspaceView = PrimaryView | "settings";

export const VIEW_META: Record<WorkspaceView, { kicker: string; label: string; subtitle: string }> = {
  home: {
    kicker: "STUDIO OVERVIEW",
    label: "Home",
    subtitle: "Everything local, ready to capture",
  },
  snip: {
    kicker: "ANNOTATION STUDIO",
    label: "Snip",
    subtitle: "Capture, mark up, and export with precision",
  },
  record: {
    kicker: "RECORDING CONSOLE",
    label: "Record",
    subtitle: "Frame the screen and monitor every detail",
  },
  library: {
    kicker: "CLIP LIBRARY",
    label: "Library",
    subtitle: "Review, save, and export recordings",
  },
  settings: {
    kicker: "APPLICATION SETTINGS",
    label: "Settings",
    subtitle: "Preferences, shortcuts, MCP, and appearance",
  },
};

export const IS_MAC = navigator.userAgent.includes("Mac");
export const MAX_RECENT_CAPTURES = 30;

export const PENCIL_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"><path d="M2 22l1.2-4.8L16.8 3.6a2 2 0 0 1 2.8 0l.8.8a2 2 0 0 1 0 2.8L6.8 20.8 2 22z" fill="#ffffff" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/><path d="M15.4 5.2l3.4 3.4" fill="none" stroke="#111318" stroke-width="1.4"/></svg>`,
)}") 2 18, crosshair`;

export const BRUSH_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"><path d="M20.6 3.4a2 2 0 0 0-2.8 0L9.6 11.6l2.8 2.8 8.2-8.2a2 2 0 0 0 0-2.8z" fill="#ffffff" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 20c.2-4.4 1.8-7.2 4.4-7.6 2.2-.3 3.6 1.2 3.8 3 0 1.4-.8 2.4-2 3-1.8.8-3.8 1.4-6.2 1.6z" fill="#fde047" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
)}") 3 17, crosshair`;

export const COLOR_SWATCHES = [
  "#e11d48", // rose
  "#f59e0b", // amber
  "#10b981", // emerald
  "#3b82f6", // blue
  "#a855f7", // purple
  "#ffffff", // white
  "#0f172a", // slate-900 (ideal for solid redaction)
];

export const TOOLS: { id: ToolId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "select", label: "Select / Move / Pan (V)", icon: MousePointer2 },
  { id: "arrow", label: "Arrow", icon: ArrowUpRight },
  { id: "rect", label: "Rectangle", icon: Square },
  { id: "ellipse", label: "Ellipse", icon: Circle },
  { id: "pen", label: "Freehand Pen", icon: Pencil },
  { id: "highlighter", label: "Highlighter", icon: Highlighter },
  { id: "text", label: "Text Callout", icon: Type },
  { id: "step_badge", label: "Step Badge (1, 2, 3)", icon: Hash },
  { id: "redact", label: "Redact (Solid - Default for Secrets)", icon: ShieldAlert },
  { id: "pixelate", label: "Pixelate", icon: Grid2x2 },
  { id: "blur", label: "Blur", icon: Droplets },
  { id: "crop", label: "Crop", icon: Crop },
];

export const COLORABLE_TOOLS = new Set<ToolId>([
  "arrow",
  "rect",
  "ellipse",
  "pen",
  "highlighter",
  "text",
  "step_badge",
  "redact",
]);

export const STROKABLE_TOOLS = new Set<ToolId>([
  "arrow",
  "rect",
  "ellipse",
  "pen",
  "highlighter",
  "text",
  "step_badge",
]);

export const AUTO_SELECT_AFTER_DRAW = new Set<ToolId>([
  "arrow",
  "rect",
  "ellipse",
  "redact",
  "pixelate",
  "blur",
  "text",
]);

export function formatInvokeError(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function handleCursor(handle: ResizeHandleId): string {
  if (handle === "nw" || handle === "se") return "nwse-resize";
  if (handle === "ne" || handle === "sw") return "nesw-resize";
  return "grab";
}

export function captureUrlForId(id: string): string {
  return lsrframeUrl(`/capture/${id}`);
}

export function exportFormatFromPath(path: string): ImageExportFormat {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  if (ext === "webp") return "webp";
  return "png";
}

export function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}
