import { AnnotationStudio } from "./components/AnnotationStudio";
import { OverlayView } from "./components/OverlayView";
import { PortraitGuideView } from "./components/PortraitGuideView";
import { RecordingPillView } from "./components/RecordingPillView";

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
    return <PortraitGuideView />;
  }

  return <AnnotationStudio />;
}
