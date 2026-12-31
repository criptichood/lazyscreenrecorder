import type React from "react";
import { Check, Crop, FolderOpen, Image as ImageIcon, Maximize2, Scissors } from "lucide-react";

import { formatHotkeyLabel } from "../../hotkey";
import { computeStageLayout } from "../../renderExport";
import type { CaptureMeta, Point, Rect, ToolId } from "../../types";
import { RecentSnipsShelf } from "./RecentSnipsShelf";
import { SnipContextBar } from "./SnipContextBar";
import { SnipToolDock } from "./SnipToolDock";
import { SnipZoomPill } from "./SnipZoomPill";
import { IS_MAC } from "./constants";

export interface SnipStageProps {
  active: boolean;
  sourceImage: HTMLImageElement | null;
  captureMeta: CaptureMeta | null;
  recentCaptures: CaptureMeta[];
  exportFormat: string;
  snipHotkey: string;
  activeTool: ToolId;
  activeToolLabel: string;
  editingSelected: boolean;
  showContextualBar: boolean;
  showColorPicker: boolean;
  showStrokePicker: boolean;
  displayedColor: string;
  displayedStroke: number;
  cropEditable: Rect | null;
  appliedCropRect: Rect | null;
  stageRef: React.MutableRefObject<HTMLDivElement | null>;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  textInputRef: React.MutableRefObject<HTMLInputElement | null>;
  stageSize: { width: number; height: number };
  zoom: number;
  pan: Point;
  isPanning: boolean;
  spacePressed: boolean;
  effectiveCursor: string;
  textInput: { at: Point; value: string } | null;
  onSetTextInput: React.Dispatch<React.SetStateAction<{ at: Point; value: string } | null>>;
  onCommitTextInput: () => void;
  onStagePointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onStagePointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onStagePointerUp: () => void;
  onCanvasPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onCanvasPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onCanvasPointerUp: () => void;
  onContextMenu: (menu: { x: number; y: number; target: CaptureMeta }) => void;
  onFitToStage: (w: number, h: number) => void;
  onZoomChange: (nextZoom: number) => void;
  onActualSize: () => void;
  onOpenImage: () => void;
  onStartRegionSnip: () => void;
  onSelectTool: (id: ToolId) => void;
  onColorPick: (hex: string) => void;
  onStrokeChange: (nextWidth: number) => void;
  onDeleteSelected: () => void;
  onCancelCrop: () => void;
  onCommitCrop: () => void;
  onResetCrop: () => void;
  onSelectCapture: (meta: CaptureMeta) => void;
  onDeleteCapture: (meta: CaptureMeta) => void;
}

export function SnipStage({
  active,
  sourceImage,
  captureMeta,
  recentCaptures,
  exportFormat,
  snipHotkey,
  activeTool,
  activeToolLabel,
  editingSelected,
  showContextualBar,
  showColorPicker,
  showStrokePicker,
  displayedColor,
  displayedStroke,
  cropEditable,
  appliedCropRect,
  stageRef,
  canvasRef,
  textInputRef,
  stageSize,
  zoom,
  pan,
  isPanning,
  spacePressed,
  effectiveCursor,
  textInput,
  onSetTextInput,
  onCommitTextInput,
  onStagePointerDown,
  onStagePointerMove,
  onStagePointerUp,
  onCanvasPointerDown,
  onCanvasPointerMove,
  onCanvasPointerUp,
  onContextMenu,
  onFitToStage,
  onZoomChange,
  onActualSize,
  onOpenImage,
  onStartRegionSnip,
  onSelectTool,
  onColorPick,
  onStrokeChange,
  onDeleteSelected,
  onCancelCrop,
  onCommitCrop,
  onResetCrop,
  onSelectCapture,
  onDeleteCapture,
}: SnipStageProps) {
  return (
    <main
      ref={stageRef}
      onPointerDown={onStagePointerDown}
      onPointerMove={onStagePointerMove}
      onPointerUp={onStagePointerUp}
      onContextMenu={(e) => {
        if (!sourceImage || !captureMeta) return;
        e.preventDefault();
        onContextMenu({ x: e.clientX, y: e.clientY, target: captureMeta });
      }}
      style={{
        cursor: sourceImage
          ? isPanning
            ? "grabbing"
            : spacePressed || activeTool === "select"
              ? "grab"
              : "default"
          : "default",
      }}
      className="snip-stage glass-panel lsr-snip-stage"
    >
      <span className="stage-ambient stage-ambient-rose" aria-hidden="true" />
      <span className="stage-ambient stage-ambient-violet" aria-hidden="true" />

      <div className="stage-topbar" onPointerDown={(e) => e.stopPropagation()}>
        <div className="document-chip glass-chip">
          <span className="document-icon">
            <ImageIcon className="h-4 w-4" />
          </span>
          <span className="document-copy">
            <strong>{sourceImage ? captureMeta?.label ?? "Untitled snip" : "No image open"}</strong>
            <small>
              {sourceImage
                ? `${sourceImage.naturalWidth}×${sourceImage.naturalHeight} · ${
                    captureMeta?.scale_factor ?? 1
                  }×`
                : "Snip, open, or drop an image"}
            </small>
          </span>
          {sourceImage && <span className="pill-tiny">{exportFormat.toUpperCase()}</span>}
        </div>
        <div className="stage-top-actions">
          <button
            type="button"
            className="icon-button"
            title="Fit to stage"
            aria-label="Fit to stage"
            disabled={!sourceImage}
            onClick={() =>
              sourceImage && onFitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)
            }
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="icon-button"
            title="Open image"
            aria-label="Open image"
            onClick={onOpenImage}
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {sourceImage ? (
        <>
          <canvas
            ref={canvasRef}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={onCanvasPointerUp}
            style={{ cursor: effectiveCursor }}
            className="absolute inset-0 z-[1] h-full w-full"
          />

          {textInput &&
            (() => {
              const layout = computeStageLayout(
                stageSize.width,
                stageSize.height,
                sourceImage.naturalWidth,
                sourceImage.naturalHeight,
                zoom,
                pan,
                window.devicePixelRatio || 1,
              );
              const currentText = textInput;
              return (
                <input
                  ref={textInputRef}
                  type="text"
                  autoFocus
                  placeholder="Type callout, Enter to place…"
                  value={currentText.value}
                  onChange={(e) => onSetTextInput({ ...currentText, value: e.target.value })}
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                    if (e.key === "Escape") onSetTextInput(null);
                  }}
                  onBlur={onCommitTextInput}
                  style={{
                    left: layout.originX + currentText.at.x * zoom,
                    top: layout.originY + currentText.at.y * zoom,
                  }}
                  className="lsr-snip-text-input"
                />
              );
            })()}

          {activeTool === "crop" && (
            <div className="lsr-snip-crop-float" onPointerDown={(e) => e.stopPropagation()}>
              <Crop className="h-3.5 w-3.5" />
              {cropEditable ? (
                <>
                  <span className="font-mono">
                    {cropEditable.width} × {cropEditable.height}
                  </span>
                  <span className="hidden text-slate-400 sm:inline">
                    Drag corners to resize, drag inside to move
                  </span>
                  <button type="button" onClick={onCancelCrop} className="lsr-context-btn">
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
              ) : (
                <span>Drag on the image to select a crop area · Enter to apply</span>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="lsr-snip-canvas-holder">
          <div className="lsr-snip-empty" onPointerDown={(e) => e.stopPropagation()}>
            <span className="lsr-snip-empty-icon">
              <Scissors className="h-5 w-5" />
            </span>
            <div>
              <h2>Ready for your next snip</h2>
              <p className="mt-1.5">
                Press <kbd>{formatHotkeyLabel(snipHotkey, IS_MAC)}</kbd> anywhere, click{" "}
                <strong>New snip</strong>, or open an existing image to start annotating.
              </p>
            </div>
            <div className="lsr-snip-empty-actions">
              <button type="button" onClick={onStartRegionSnip} className="button button-primary">
                Snip region
              </button>
              <button type="button" onClick={onOpenImage} className="button button-glass">
                Open image
              </button>
            </div>
          </div>
        </div>
      )}

      {showContextualBar && (
        <SnipContextBar
          activeTool={activeTool}
          activeToolLabel={activeToolLabel}
          editingSelected={editingSelected}
          showColorPicker={showColorPicker}
          showStrokePicker={showStrokePicker}
          displayedColor={displayedColor}
          displayedStroke={displayedStroke}
          cropEditable={cropEditable}
          appliedCropRect={appliedCropRect}
          onColorPick={onColorPick}
          onStrokeChange={onStrokeChange}
          onDeleteSelected={onDeleteSelected}
          onCancelCrop={onCancelCrop}
          onCommitCrop={onCommitCrop}
          onResetCrop={onResetCrop}
        />
      )}

      <SnipToolDock activeTool={activeTool} onSelectTool={onSelectTool} />

      <RecentSnipsShelf
        active={active}
        recentCaptures={recentCaptures}
        activeCaptureId={captureMeta?.id ?? null}
        onSelectCapture={onSelectCapture}
        onDeleteCapture={onDeleteCapture}
        onContextMenu={onContextMenu}
      />

      {sourceImage && (
        <SnipZoomPill
          zoom={zoom}
          onZoomChange={onZoomChange}
          onFit={() => onFitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)}
          onActualSize={onActualSize}
        />
      )}
    </main>
  );
}
