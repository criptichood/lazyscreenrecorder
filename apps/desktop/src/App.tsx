import { AnnotationStudio } from "./components/AnnotationStudio";
import { OverlayView } from "./components/OverlayView";

export function App() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode");

  if (mode === "overlay") {
    const displayId = Number(params.get("displayId") ?? "0");
    const scaleFactor = Number(params.get("scale") ?? "1");
    return <OverlayView displayId={displayId} scaleFactor={scaleFactor} />;
  }

  return <AnnotationStudio />;
}
