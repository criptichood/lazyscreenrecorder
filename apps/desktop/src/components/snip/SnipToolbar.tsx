import {
  Copy,
  Download,
  FolderOpen,
  Monitor,
  Redo2,
  Save,
  Scissors,
  Trash2,
  Undo2,
} from "lucide-react";

import { modShortcutLabel } from "../../platform";

export interface SnipToolbarProps {
  hasImage: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canClear: boolean;
  hasSourcePath: boolean;
  savingImage: boolean;
  onStartRegionSnip: () => void;
  onFullscreenSnip: () => void;
  onOpenImage: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onDelete: () => void;
  onSaveAs: () => void;
  onSave: () => void;
  onCopy: () => void;
}

export function SnipToolbar({
  hasImage,
  canUndo,
  canRedo,
  canClear,
  hasSourcePath,
  savingImage,
  onStartRegionSnip,
  onFullscreenSnip,
  onOpenImage,
  onUndo,
  onRedo,
  onClear,
  onDelete,
  onSaveAs,
  onSave,
  onCopy,
}: SnipToolbarProps) {
  return (
    <div className="snip-toolbar glass-panel">
      <div className="toolbar-group">
        <button
          type="button"
          onClick={onStartRegionSnip}
          title="Select a region of the screen to capture"
          className="button button-primary"
        >
          <Scissors className="h-3.5 w-3.5" />
          New snip
        </button>
        <button
          type="button"
          onClick={onFullscreenSnip}
          title="Immediately capture the entire primary display"
          className="button button-glass"
        >
          <Monitor className="h-3.5 w-3.5" />
          Full screen
        </button>
        <button
          type="button"
          onClick={onOpenImage}
          title="Open an image file from disk"
          className="button button-glass"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          Open image
        </button>
      </div>

      <div className="toolbar-group">
        <button
          type="button"
          title={`Undo (${modShortcutLabel("Z")})`}
          aria-label="Undo"
          disabled={!canUndo}
          onClick={onUndo}
          className="icon-button"
        >
          <Undo2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title={`Redo (${modShortcutLabel("Shift+Z")})`}
          aria-label="Redo"
          disabled={!canRedo}
          onClick={onRedo}
          className="icon-button"
        >
          <Redo2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Clear annotations"
          aria-label="Clear annotations"
          disabled={!canClear}
          onClick={onClear}
          className="icon-button"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>

        {hasImage && (
          <>
            <span className="toolbar-divider" />
            <button
              type="button"
              onClick={onDelete}
              title="Delete this image"
              className="button button-glass is-danger button-small"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
            <button
              type="button"
              onClick={onSaveAs}
              title="Save as a new image file"
              className="button button-glass button-small"
            >
              <Download className="h-3.5 w-3.5" />
              Save as
            </button>
            <button
              type="button"
              disabled={savingImage}
              onClick={onSave}
              title={
                hasSourcePath
                  ? "Save changes back to the original file"
                  : "Save this image to disk"
              }
              className="button button-glass button-small"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
            <button
              type="button"
              onClick={onCopy}
              className="button button-primary button-small"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy
            </button>
          </>
        )}
      </div>
    </div>
  );
}
