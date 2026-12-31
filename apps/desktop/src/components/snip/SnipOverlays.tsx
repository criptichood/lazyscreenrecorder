import { Copy, Download, FolderOpen, Save, Trash2, X } from "lucide-react";

import type { CaptureMeta } from "../../types";
import { exportFormatFromPath } from "./constants";

export interface SnipOverlaysProps {
  isDragOver: boolean;
  contextMenu: { x: number; y: number; target: CaptureMeta } | null;
  activeCaptureId: string | null;
  hasSourceImage: boolean;
  toast: string | null;
  savePrompt: { path: string } | null;
  savingImage: boolean;
  onCloseContextMenu: () => void;
  onSelectCapture: (meta: CaptureMeta) => void;
  onCopy: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onDeleteCapture: (meta: CaptureMeta) => void;
  onCloseSavePrompt: () => void;
  onReplaceOriginal: (path: string) => void;
}

export function SnipOverlays({
  isDragOver,
  contextMenu,
  activeCaptureId,
  hasSourceImage,
  toast,
  savePrompt,
  savingImage,
  onCloseContextMenu,
  onSelectCapture,
  onCopy,
  onSave,
  onSaveAs,
  onDeleteCapture,
  onCloseSavePrompt,
  onReplaceOriginal,
}: SnipOverlaysProps) {
  return (
    <>
      {isDragOver && (
        <div className="lsr-drop-overlay">
          <div className="lsr-drop-card">
            <strong>Drop image into Snip</strong>
            <span>Supports PNG, JPG, and WebP</span>
          </div>
        </div>
      )}

      {contextMenu && (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 210)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 180)),
          }}
          className="lsr-context-menu"
        >
          {contextMenu.target.id !== activeCaptureId && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextMenu.target;
                onCloseContextMenu();
                onSelectCapture(target);
              }}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Open image
            </button>
          )}
          {contextMenu.target.id === activeCaptureId && hasSourceImage && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onCloseContextMenu();
                  onCopy();
                }}
              >
                <Copy className="h-3.5 w-3.5" />
                Copy image
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onCloseContextMenu();
                  onSave();
                }}
              >
                <Save className="h-3.5 w-3.5" />
                Save
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onCloseContextMenu();
                  onSaveAs();
                }}
              >
                <Download className="h-3.5 w-3.5" />
                Save as…
              </button>
              <div className="lsr-menu-sep" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            onClick={() => {
              const target = contextMenu.target;
              onCloseContextMenu();
              onDeleteCapture(target);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete image
          </button>
        </div>
      )}

      <div role="status" className={`lsr-toast ${toast ? "is-visible" : ""}`}>
        {toast}
      </div>

      {savePrompt && (
        <div
          className="lsr-modal-backdrop"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget && !savingImage) onCloseSavePrompt();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-original-title"
            className="lsr-modal lsr-save-dialog"
          >
            <div className="lsr-modal-header">
              <div className="lsr-modal-heading">
                <span className="lsr-modal-icon">
                  <Save className="h-4 w-4" />
                </span>
                <div>
                  <h2 id="save-original-title">Update original image?</h2>
                  <p className="truncate font-mono" title={savePrompt.path}>
                    {savePrompt.path}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="lsr-icon-close"
                aria-label="Close"
                disabled={savingImage}
                onClick={onCloseSavePrompt}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="lsr-modal-body">
              <p>
                <strong>Replace original</strong> overwrites this file with your edited image in
                its current format ({exportFormatFromPath(savePrompt.path).toUpperCase()}). This
                cannot be undone.
              </p>
              <p>
                <strong>Save as new copy</strong> keeps the original untouched and asks where to
                save a copy.
              </p>
            </div>
            <div className="lsr-modal-footer">
              <button
                type="button"
                disabled={savingImage}
                onClick={onCloseSavePrompt}
                className="button button-glass button-small"
              >
                Cancel
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingImage}
                  onClick={() => {
                    onCloseSavePrompt();
                    onSaveAs();
                  }}
                  className="button button-glass button-small"
                >
                  Save as new copy
                </button>
                <button
                  type="button"
                  disabled={savingImage}
                  onClick={() => onReplaceOriginal(savePrompt.path)}
                  className="button button-primary button-small"
                >
                  {savingImage ? "Updating…" : "Replace original"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
