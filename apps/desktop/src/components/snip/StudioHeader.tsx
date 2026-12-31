import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Lock, RefreshCw } from "lucide-react";

import type { BootstrapState } from "../../types";
import type { SettingsTab } from "../AppSidebar";
import { SETTINGS_TAB_META } from "../SettingsView";
import { VIEW_META, type WorkspaceView } from "./constants";

export interface StudioHeaderProps {
  activeView: WorkspaceView;
  settingsTab: SettingsTab;
  bootstrap: BootstrapState | null;
  onRefreshBootstrap: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
}

export function StudioHeader({
  activeView,
  settingsTab,
  bootstrap,
  onRefreshBootstrap,
  onOpenSettings,
}: StudioHeaderProps) {
  const needsScreenPermission = bootstrap && !bootstrap.permissions.screen_recording;

  return (
    <>
      <header className="topbar">
        <div className="topbar-copy">
          <span className="topbar-kicker">
            {activeView === "settings"
              ? "APPLICATION SETTINGS"
              : VIEW_META[activeView].kicker}
          </span>
          <div className="topbar-title-line">
            <h1>
              {activeView === "settings"
                ? SETTINGS_TAB_META[settingsTab].label
                : VIEW_META[activeView].label}
            </h1>
            <span className="topbar-subtitle">
              {activeView === "settings"
                ? SETTINGS_TAB_META[settingsTab].subtitle
                : VIEW_META[activeView].subtitle}
            </span>
          </div>
        </div>
        <div className="topbar-tools">
          <span className="trust-pill">
            <Lock className="h-3 w-3" />
            Local only
          </span>
          {bootstrap && <span className="version-pill">v{bootstrap.app_version}</span>}
        </div>
      </header>

      {needsScreenPermission && bootstrap && (
        <div className="lsr-banner">
          <div className="lsr-banner-copy">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>Screen Recording permission required:</strong> {bootstrap.permissions.note}
            </span>
          </div>
          <div className="lsr-banner-actions">
            <button
              type="button"
              onClick={() => void invoke("open_permission_settings", { kind: "screen" })}
              className="lsr-banner-btn"
            >
              Open System Settings
            </button>
            <button
              type="button"
              onClick={onRefreshBootstrap}
              className="lsr-banner-btn"
            >
              <RefreshCw className="h-3 w-3" />
              Re-check
            </button>
          </div>
        </div>
      )}

      {bootstrap?.hotkey_warning && (
        <div className="lsr-banner is-rose">
          <div className="lsr-banner-copy">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{bootstrap.hotkey_warning}</span>
          </div>
          <button
            type="button"
            onClick={() => onOpenSettings("shortcuts")}
            className="lsr-banner-link"
          >
            Remap in Settings
          </button>
        </div>
      )}
    </>
  );
}
