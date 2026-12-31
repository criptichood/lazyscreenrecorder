import type React from "react";
import { Check, Trash2 } from "lucide-react";

import type { Rect, ToolId } from "../../types";
import { COLOR_SWATCHES } from "./constants";

export interface SnipContextBarProps {
  activeTool: ToolId;
  activeToolLabel: string;
  editingSelected: boolean;
  showColorPicker: boolean;
  showStrokePicker: boolean;
  displayedColor: string;
  displayedStroke: number;
  cropEditable: Rect | null;
  appliedCropRect: Rect | null;
  onColorPick: (hex: string) => void;
  onStrokeChange: (nextWidth: number) => void;
  onDeleteSelected: () => void;
  onCancelCrop: () => void;
  onCommitCrop: () => void;
  onResetCrop: () => void;
}

export function SnipContextBar({
  activeTool,
  activeToolLabel,
  editingSelected,
  showColorPicker,
  showStrokePicker,
  displayedColor,
  displayedStroke,
  cropEditable,
  appliedCropRect,
  onColorPick,
  onStrokeChange,
  onDeleteSelected,
  onCancelCrop,
  onCommitCrop,
  onResetCrop,
}: SnipContextBarProps) {
  return (
    <div
      className="snip-context lsr-snip-context glass-float"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className={`lsr-context-label ${editingSelected ? "is-editing" : ""}`}>
        {editingSelected ? `Editing ${activeToolLabel}` : activeToolLabel}
      </span>

      {showColorPicker && (
        <div className="swatch-row">
          {COLOR_SWATCHES.map((hex) => (
            <button
              key={hex}
              type="button"
              aria-label={`Color ${hex}`}
              onClick={() => onColorPick(hex)}
              style={{ "--swatch": hex } as React.CSSProperties}
              className={`swatch ${displayedColor === hex ? "is-active" : ""}`}
            />
          ))}
        </div>
      )}

      {showStrokePicker && (
        <>
          <span className="context-divider" />
          <label className="lsr-context-range">
            <span>Size</span>
            <input
              type="range"
              min={2}
              max={14}
              value={displayedStroke}
              onChange={(e) => onStrokeChange(Number(e.target.value))}
            />
            <span className="font-mono w-7 text-right">{displayedStroke}px</span>
          </label>
        </>
      )}

      {editingSelected && (
        <button
          type="button"
          onClick={onDeleteSelected}
          className="lsr-context-btn is-danger"
        >
          <Trash2 className="h-3 w-3" />
          Delete
        </button>
      )}

      {activeTool === "crop" && !cropEditable && (
        <span className="lsr-context-hint">
          Drag on the image to select the area to keep
        </span>
      )}

      {activeTool === "crop" && cropEditable && (
        <>
          <span className="lsr-context-hint font-mono">
            {cropEditable.width}×{cropEditable.height}
          </span>
          <span className="lsr-context-hint hidden lg:inline">
            Drag corners to resize · drag inside to move
          </span>
          <button
            type="button"
            onClick={onCancelCrop}
            className="lsr-context-btn"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={cropEditable.width < 10 || cropEditable.height < 10}
            onClick={onCommitCrop}
            className="lsr-context-btn is-primary"
          >
            <Check className="h-3 w-3" />
            Apply crop
          </button>
        </>
      )}

      {appliedCropRect && activeTool !== "crop" && (
        <>
          <span className="context-divider" />
          <span className="lsr-context-hint font-mono">
            Crop {appliedCropRect.width}×{appliedCropRect.height}
          </span>
          <button
            type="button"
            onClick={onResetCrop}
            className="lsr-context-btn"
          >
            Reset
          </button>
        </>
      )}
    </div>
  );
}
