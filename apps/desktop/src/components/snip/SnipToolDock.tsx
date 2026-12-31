import { Fragment } from "react";

import type { ToolId } from "../../types";
import { TOOLS } from "./constants";

export interface SnipToolDockProps {
  activeTool: ToolId;
  onSelectTool: (id: ToolId) => void;
}

export function SnipToolDock({ activeTool, onSelectTool }: SnipToolDockProps) {
  return (
    <div
      className="snip-dock lsr-snip-dock glass-float"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {TOOLS.map(({ id, label, icon: Icon }, index) => {
        const active = activeTool === id;
        const shortLabel = label.split(" (")[0];
        return (
          <Fragment key={id}>
            {(index === 8 || index === 11) && <span className="tool-divider" />}
            <button
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={active}
              data-tooltip={shortLabel}
              onClick={() => onSelectTool(id)}
              className={`tool-button ${active ? "is-active" : ""}`}
            >
              <Icon className="h-4 w-4" />
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
