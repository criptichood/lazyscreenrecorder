import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { subscribeTauriEvent } from "../platform";
import type {
  McpPendingApproval,
  McpServerStatus,
  McpStateSnapshot,
  ServiceStatus,
} from "../types";

export interface McpRailState {
  enabled: boolean;
  pending: boolean;
  live: boolean;
}

export function useMcpRail(): McpRailState {
  const [mcpRail, setMcpRail] = useState<McpRailState>({
    enabled: false,
    pending: false,
    live: false,
  });

  const refreshMcpRail = useCallback(async () => {
    const [state, server, pending, service] = await Promise.all([
      invoke<McpStateSnapshot>("get_mcp_state").catch(() => null),
      invoke<McpServerStatus>("get_mcp_server_status").catch(() => null),
      invoke<McpPendingApproval[]>("get_mcp_pending_approvals").catch(() => []),
      invoke<ServiceStatus>("get_service_status").catch(() => null),
    ]);
    const enabled = state?.enabled ?? false;
    const agentRecording = Boolean(
      service?.recording_active && service.recording_origin?.kind === "agent",
    );
    const pendingApprovals =
      (pending?.length ?? 0) > 0 || (server?.pending_approvals ?? 0) > 0;
    const connected = (server?.connected_labels?.length ?? 0) > 0;
    setMcpRail({
      enabled,
      pending: enabled && pendingApprovals,
      live: agentRecording || (enabled && connected),
    });
  }, []);

  useEffect(() => {
    void refreshMcpRail();
    const interval = window.setInterval(() => void refreshMcpRail(), 3500);
    const unMcp = subscribeTauriEvent("mcp-state-changed", () => void refreshMcpRail());
    const unStarted = subscribeTauriEvent("recording-started", () => void refreshMcpRail());
    const unCompleted = subscribeTauriEvent("recording-completed", () => void refreshMcpRail());
    const unFailed = subscribeTauriEvent("recording-failed", () => void refreshMcpRail());
    return () => {
      window.clearInterval(interval);
      unMcp();
      unStarted();
      unCompleted();
      unFailed();
    };
  }, [refreshMcpRail]);

  return mcpRail;
}
