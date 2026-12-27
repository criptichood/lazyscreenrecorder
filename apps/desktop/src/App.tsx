import { AnnotationStudio } from "./components/AnnotationStudio";
import { CountdownView } from "./components/CountdownView";
import { OverlayView } from "./components/OverlayView";
import { PlayerWindow } from "./components/PlayerWindow";
import { PortraitGuideView } from "./components/PortraitGuideView";
import { QuickMenuView } from "./components/QuickMenuView";
import { RecordingPillView } from "./components/RecordingPillView";
import { RegionPickerView } from "./components/RegionPickerView";

export function App() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode");

  if (mode === "overlay") {
    const displayId = Number(params.get("displayId") ?? "0");
    const scaleFactor = Number(params.get("scale") ?? "1");
    return <OverlayView displayId={displayId} scaleFactor={scaleFactor} />;
  }

  if (mode === "pill") {
    return <RecordingPillView />;
  }

  if (mode === "guide") {
    const label = params.get("label") ?? undefined;
    return <PortraitGuideView initialLabel={label} />;
  }

  if (mode === "countdown") {
    const val = Number(params.get("value") ?? "3");
    return <CountdownView initialValue={val} />;
  }

  if (mode === "player") {
    return <PlayerWindow />;
  }

  if (mode === "quick-menu") {
    return <QuickMenuView />;
  }

  if (mode === "region-picker") {
    const displayId = Number(params.get("displayId") ?? "0");
    const scaleFactor = Number(params.get("scale") ?? "1");
    const framing = params.get("framing") ?? "custom_region";
    const autoStart = params.get("autoStart") === "1";
    const offsetRatio = Number(params.get("offset") ?? "0");
    return (
      <RegionPickerView
        displayId={displayId}
        scaleFactor={scaleFactor}
        framingMode={framing}
        autoStart={autoStart}
        initialOffsetRatio={offsetRatio}
      />
    );
  }

  return <AnnotationStudio />;
}
