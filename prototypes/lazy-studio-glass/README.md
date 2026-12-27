# Lazy ScreenRecorder Glass Studio Prototype

Standalone vanilla HTML, CSS, and JavaScript prototype for exploring a premium macOS design direction before touching the production React and Tauri UI.

## Run it

From this folder:

```bash
python3 -m http.server 8770
```

Open `http://127.0.0.1:8770/` in a browser. The prototype has no build step and uses no external libraries.

## Direction

The concept is a dark glass studio, not a dashboard of generic cards.

- Near black canvas with soft rose, violet, and blue stage lighting.
- One floating glass navigation rail with icon and label buttons.
- Glass cards with hairline borders, inner highlights, and restrained shadows.
- A single rose accent for primary actions and active state.
- Compact system typography with tight display tracking and mono metadata.
- One clear focal surface per view instead of many competing panels.
- No nested sidebars.

References used for direction: Screen Studio's dark violet stage lighting and floating window layout, Linear's disciplined glass materials, Raycast's compact macOS control surfaces, and CleanShot X's focused capture tools.

## Page decisions

### Home

- Hero card with a clear promise and four capture actions.
- Review queue beside the hero with one featured recording and quick rows.
- Recent snips and saved recordings live in a single lower shelf.
- MCP status is a quiet rail chip instead of a large dashboard card.

### Snip

- The annotation tools moved from a left sidebar to a floating glass dock at the bottom.
- Tool order: Select, Arrow, Rectangle, Ellipse, Pen, Highlighter, Text, Step badge, Redact, Pixelate, Blur, Crop.
- Contextual color and stroke controls float above the dock.
- Recent captures become a compact glass shelf in the bottom left.
- Zoom controls stay in the bottom right and the image floats on an ambient stage.

### Record

- Recording setup is a two-part production console.
- The large stage on the left shows the framing preview and a floating control bar with mic meter, record button, and quick toggles.
- Framing modes, source, audio, and output quality live in compact glass inspector cards on the right.
- Portrait and Dual framing modes change the stage preview state in the prototype.

### Library

- The clip browser is a glass drawer inside the library canvas, not a permanent second sidebar.
- The drawer collapses with the header button and reopens from a thin floating Clips tab on the left edge.
- Tabs, search, and clip selection are interactive.
- Dual recordings show desktop and mobile previews side by side.
- Saved clips switch to a single preview and hide staged-only export actions.

## Prototype interactions

- Sidebar switches between Home, Snip, Record, and Library.
- Home review buttons open the matching clip in Library.
- Snip tools, color swatches, and stroke width respond to clicks.
- Record framing modes, toggles, quality options, and the record button respond to clicks.
- Library tabs, search, clip selection, and drawer collapse and reopen work.
- Buttons without real backend actions show a small neutral toast.

## Production note

This folder is intentionally separate from `apps/desktop`. Once a direction is approved, port the selected layout and material system into the existing React components while preserving real Tauri commands, recording state, MCP controls, tray behavior, and shortcuts.
