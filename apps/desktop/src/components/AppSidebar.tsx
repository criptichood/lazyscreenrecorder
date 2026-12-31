import type { ComponentType } from "react";
import {
  Home,
  Keyboard,
  Library,
  Palette,
  Plug,
  Scissors,
  Settings,
  ShieldCheck,
  Sliders,
  Video,
} from "lucide-react";

export type PrimaryView = "home" | "snip" | "record" | "library";
export type SettingsTab = "general" | "shortcuts" | "mcp" | "appearance";

interface AppSidebarProps {
  mode: "workspace" | "settings";
  activeView: PrimaryView | "settings";
  activeSettingsTab: SettingsTab;
  mcpRail: {
    enabled: boolean;
    pending: boolean;
    live: boolean;
  };
  onSelectView: (view: PrimaryView) => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onSelectSettingsTab: (tab: SettingsTab) => void;
  onHome: () => void;
}

const WORKSPACE_ITEMS: Array<{
  id: PrimaryView;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { id: "home", label: "Home", icon: Home },
  { id: "snip", label: "Snip", icon: Scissors },
  { id: "record", label: "Record", icon: Video },
  { id: "library", label: "Library", icon: Library },
];

const SETTINGS_ITEMS: Array<{
  id: SettingsTab;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { id: "general", label: "General", icon: Sliders },
  { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
  { id: "mcp", label: "MCP", icon: Plug },
  { id: "appearance", label: "Appearance", icon: Palette },
];

export function AppSidebar({
  mode,
  activeView,
  activeSettingsTab,
  mcpRail,
  onSelectView,
  onOpenSettings,
  onSelectSettingsTab,
  onHome,
}: AppSidebarProps) {
  const isSettings = mode === "settings";

  return (
    <aside
      className={`nav-rail glass-panel ${isSettings ? "is-settings" : "is-workspace"}`}
      aria-label={isSettings ? "Settings navigation" : "Primary navigation"}
    >
      <button
        className="brand-mark"
        type="button"
        onClick={onHome}
        aria-label="LazyScreenRecorder home"
      >
        <span className="brand-lens" />
      </button>

      {isSettings ? (
        <nav className="nav-items" aria-label="Settings sections">
          {SETTINGS_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeSettingsTab === id;
            return (
              <button
                key={id}
                type="button"
                className={`nav-item ${active ? "is-active" : ""}`}
                aria-current={active ? "page" : undefined}
                title={label}
                onClick={() => onSelectSettingsTab(id)}
              >
                <Icon className="nav-icon h-4 w-4" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>
      ) : (
        <nav className="nav-items">
          {WORKSPACE_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeView === id;
            return (
              <button
                key={id}
                type="button"
                className={`nav-item ${active ? "is-active" : ""}`}
                aria-current={active ? "page" : undefined}
                title={label}
                onClick={() => onSelectView(id)}
              >
                <Icon className="nav-icon h-4 w-4" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>
      )}

      <div className="rail-footer">
        {isSettings ? (
          <button
            className="rail-chip"
            type="button"
            onClick={onHome}
            title="Back to Home"
            aria-label="Back to Home"
          >
            <Home className="h-3.5 w-3.5" />
            <span>Home</span>
          </button>
        ) : (
          <>
            <button
              className={`rail-chip lsr-rail-mcp ${
                mcpRail.live ? "is-live" : mcpRail.pending ? "is-pending" : ""
              }`}
              type="button"
              onClick={() => onOpenSettings("mcp")}
              title={
                mcpRail.live
                  ? "Local MCP active"
                  : mcpRail.pending
                    ? "Local MCP approval pending"
                    : mcpRail.enabled
                      ? "Local MCP enabled"
                      : "Local MCP off"
              }
            >
              <span className="rail-chip-dot" />
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>MCP</span>
            </button>
            <button
              className="rail-button"
              type="button"
              onClick={() => onOpenSettings("general")}
              aria-label="Open Settings"
              title="Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
