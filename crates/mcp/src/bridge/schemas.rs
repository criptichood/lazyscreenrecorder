use serde_json::{json, Value};

use crate::protocol::{
    TokenScopes, ToolName, MAX_MIC_DEVICE_ID_CHARS, MAX_RECORDING_DURATION_SECONDS,
    MAX_REGION_DIMENSION, MAX_SCREENSHOT_ZOOM,
};

fn empty_object_schema() -> Value {
    json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    })
}

fn target_schema() -> Value {
    json!({
        "description": "Capture target: display, window, or region.",
        "oneOf": [
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["display"]},
                    "display_id": {"type": "integer", "minimum": 0}
                },
                "required": ["kind", "display_id"],
                "additionalProperties": false
            },
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["window"]},
                    "window_id": {"type": "integer", "minimum": 0}
                },
                "required": ["kind", "window_id"],
                "additionalProperties": false
            },
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["region"]},
                    "display_id": {"type": "integer", "minimum": 0},
                    "rect": {
                        "type": "object",
                        "properties": {
                            "x": {"type": "integer"},
                            "y": {"type": "integer"},
                            "width": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION},
                            "height": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION}
                        },
                        "required": ["x", "y", "width", "height"],
                        "additionalProperties": false
                    }
                },
                "required": ["kind", "display_id", "rect"],
                "additionalProperties": false
            }
        ]
    })
}

fn screenshot_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": target_schema(),
            "hide_self": {
                "type": "boolean",
                "default": false,
                "description": "Hide LazyScreenRecorder windows while capturing."
            },
            "crop": {
                "type": "object",
                "description": "Optional region relative to the captured target in logical pixels. Use it to capture only a sidebar, header, footer, or error area.",
                "properties": {
                    "x": {"type": "integer", "minimum": 0},
                    "y": {"type": "integer", "minimum": 0},
                    "width": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION},
                    "height": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION}
                },
                "required": ["x", "y", "width", "height"],
                "additionalProperties": false
            },
            "zoom": {
                "type": "number",
                "minimum": 1.0,
                "maximum": MAX_SCREENSHOT_ZOOM,
                "default": 1.0,
                "description": "Optional upscale factor applied after capture and optional crop for closer inspection."
            }
        },
        "required": ["target"],
        "additionalProperties": false
    })
}

fn start_recording_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": target_schema(),
            "framing": {
                "type": "string",
                "enum": ["desktop16x9", "portrait9x16", "custom_region", "dual_mode"],
                "default": "desktop16x9"
            },
            "capture_mic": {"type": "boolean", "default": false},
            "capture_system_audio": {"type": "boolean", "default": false},
            "show_cursor": {"type": "boolean", "default": true},
            "countdown_seconds": {"type": "integer", "minimum": 0, "maximum": 10, "default": 0},
            "max_duration_seconds": {
                "type": "integer",
                "minimum": 1,
                "maximum": MAX_RECORDING_DURATION_SECONDS,
                "default": 300
            },
            "mic_device_id": {
                "type": ["string", "null"],
                "maxLength": MAX_MIC_DEVICE_ID_CHARS
            }
        },
        "required": ["target"],
        "additionalProperties": false
    })
}

struct ToolSpec {
    tool: ToolName,
    description: &'static str,
    input_schema: Value,
}

fn all_tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            tool: ToolName::GetStatus,
            description: "Get LazyScreenRecorder status, permissions, and current recording owner/state. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListDisplays,
            description: "List displays with IDs, logical bounds, physical resolution, and scale. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListWindows,
            description: "List on-screen windows with ID, title, owner name, bounds, and display ID. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListAudioInputs,
            description: "List available microphone input devices. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::TakeScreenshot,
            description: "Capture a display, window, or region as a staged PNG. Window capture uses native ScreenCaptureKit and rejects protected content. Optional crop captures a section relative to the target, and optional zoom upscales it for close inspection. Requires screenshot scope.",
            input_schema: screenshot_schema(),
        },
        ToolSpec {
            tool: ToolName::StartRecording,
            description: "Start a screen recording of a display, window, or region with framing options and a bounded duration. Audio capture additionally requires record_audio scope. Fails if another recording is active. Requires record_screen scope.",
            input_schema: start_recording_schema(),
        },
        ToolSpec {
            tool: ToolName::GetRecordingState,
            description: "Get active recording owner (user or agent), phase, and telemetry summary. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::StopRecording,
            description: "Stop the agent-owned recording started by this session and return its staged video path. Requires manage_recordings scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::CancelRecording,
            description: "Stop and delete the agent-owned recording started by this session. Requires manage_recordings scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListStagedRecordings,
            description: "List recoverable staged recordings in LazyScreenRecorder staging. Requires manage_recordings scope.",
            input_schema: empty_object_schema(),
        },
    ]
}

pub(super) fn visible_tools(scopes: TokenScopes) -> Vec<Value> {
    all_tool_specs()
        .into_iter()
        .filter(|spec| scopes.allows(spec.tool.required_scope()))
        .map(|spec| {
            json!({
                "name": spec.tool.as_str(),
                "description": spec.description,
                "inputSchema": spec.input_schema,
            })
        })
        .collect()
}

pub(super) fn parse_tool_name(name: &str) -> Option<ToolName> {
    ToolName::ALL.into_iter().find(|tool| tool.as_str() == name)
}
