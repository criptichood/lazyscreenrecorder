import { getAnnotationHandles } from "./annotationReducer";
import type { Annotation, AnnotationDoc, ExportScale, ImageExportFormat, Point, Rect } from "./types";

const baseSnapCache = new WeakMap<HTMLImageElement, HTMLCanvasElement>();
let sharpScratchCanvas: HTMLCanvasElement | null = null;

function getBaseSnap(sourceImage: HTMLImageElement): HTMLCanvasElement {
  const cached = baseSnapCache.get(sourceImage);
  if (
    cached &&
    cached.width === sourceImage.naturalWidth &&
    cached.height === sourceImage.naturalHeight
  ) {
    return cached;
  }
  const snap = document.createElement("canvas");
  snap.width = sourceImage.naturalWidth;
  snap.height = sourceImage.naturalHeight;
  const bctx = snap.getContext("2d");
  if (bctx) {
    bctx.drawImage(sourceImage, 0, 0, snap.width, snap.height);
  }
  baseSnapCache.set(sourceImage, snap);
  return snap;
}

function getSharpScratchCanvas(w: number, h: number): HTMLCanvasElement {
  if (!sharpScratchCanvas) {
    sharpScratchCanvas = document.createElement("canvas");
  }
  if (sharpScratchCanvas.width !== w || sharpScratchCanvas.height !== h) {
    sharpScratchCanvas.width = w;
    sharpScratchCanvas.height = h;
  }
  return sharpScratchCanvas;
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  strokeWidth: number,
  color: string,
) {
  const headLen = Math.max(14, strokeWidth * 4.2);
  const angle = Math.atan2(toY - fromY, toX - fromX);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(fromX, fromY);
  ctx.lineTo(toX - Math.cos(angle) * headLen * 0.55, toY - Math.sin(angle) * headLen * 0.55);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(
    toX - headLen * Math.cos(angle - Math.PI / 6),
    toY - headLen * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    toX - headLen * Math.cos(angle + Math.PI / 6),
    toY - headLen * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawPixelate(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  blockSize: number,
) {
  const w = Math.max(1, Math.round(rw));
  const h = Math.max(1, Math.round(rh));
  const smallW = Math.max(1, Math.round(w / Math.max(4, blockSize)));
  const smallH = Math.max(1, Math.round(h / Math.max(4, blockSize)));

  const tmp = document.createElement("canvas");
  tmp.width = smallW;
  tmp.height = smallH;
  const tctx = tmp.getContext("2d");
  if (!tctx) return;

  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(sourceCanvas, rx, ry, w, h, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, smallW, smallH, rx, ry, w, h);
  ctx.restore();
}

function drawBlur(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  radius: number,
) {
  const w = Math.max(1, Math.round(rw));
  const h = Math.max(1, Math.round(rh));
  const sx = Math.round(rx);
  const sy = Math.round(ry);
  const strength = Math.max(3, radius);
  const smallW = Math.max(1, Math.round(w / strength));
  const smallH = Math.max(1, Math.round(h / strength));

  const small = document.createElement("canvas");
  small.width = smallW;
  small.height = smallH;
  const sctx = small.getContext("2d");
  if (!sctx) return;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(sourceCanvas, sx, sy, w, h, 0, 0, smallW, smallH);

  const midW = Math.max(smallW, Math.round(w / 2.5));
  const midH = Math.max(smallH, Math.round(h / 2.5));
  const mid = document.createElement("canvas");
  mid.width = midW;
  mid.height = midH;
  const mctx = mid.getContext("2d");
  if (!mctx) return;
  mctx.imageSmoothingEnabled = true;
  mctx.imageSmoothingQuality = "high";
  mctx.drawImage(small, 0, 0, smallW, smallH, 0, 0, midW, midH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(sx, sy, w, h);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(mid, 0, 0, midW, midH, sx, sy, w, h);
  ctx.restore();
}

export function drawAnnotationObjects(
  ctx: CanvasRenderingContext2D,
  baseSnap: HTMLCanvasElement,
  annotations: Annotation[],
  selectedId: string | null = null,
  viewportZoom = 1,
) {
  const invZoom = viewportZoom > 0 ? 1 / viewportZoom : 1;

  for (const ann of annotations) {
    switch (ann.kind) {
      case "redact": {
        ctx.save();
        ctx.fillStyle = ann.color || "#0f172a";
        ctx.fillRect(ann.rect.x, ann.rect.y, ann.rect.width, ann.rect.height);
        ctx.restore();
        break;
      }
      case "pixelate": {
        drawPixelate(ctx, baseSnap, ann.rect.x, ann.rect.y, ann.rect.width, ann.rect.height, ann.blockSize);
        break;
      }
      case "blur": {
        drawBlur(ctx, baseSnap, ann.rect.x, ann.rect.y, ann.rect.width, ann.rect.height, ann.radius);
        break;
      }
      case "rect": {
        ctx.save();
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth;
        if (ann.filled) {
          ctx.fillStyle = `${ann.color}28`;
          ctx.fillRect(ann.rect.x, ann.rect.y, ann.rect.width, ann.rect.height);
        }
        ctx.strokeRect(ann.rect.x, ann.rect.y, ann.rect.width, ann.rect.height);
        ctx.restore();
        break;
      }
      case "ellipse": {
        ctx.save();
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth;
        ctx.beginPath();
        ctx.ellipse(
          ann.rect.x + ann.rect.width / 2,
          ann.rect.y + ann.rect.height / 2,
          ann.rect.width / 2,
          ann.rect.height / 2,
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "arrow": {
        drawArrow(ctx, ann.from.x, ann.from.y, ann.to.x, ann.to.y, ann.strokeWidth, ann.color);
        break;
      }
      case "pen":
      case "highlighter": {
        if (ann.points.length < 2) break;
        ctx.save();
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.kind === "highlighter" ? ann.strokeWidth * 4 : ann.strokeWidth;
        ctx.globalAlpha = ann.kind === "highlighter" ? 0.35 : 1;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(ann.points[0].x, ann.points[0].y);
        for (let i = 1; i < ann.points.length; i++) {
          ctx.lineTo(ann.points[i].x, ann.points[i].y);
        }
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "text": {
        ctx.save();
        ctx.font = `600 ${ann.fontSize}px "Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
        const metrics = ctx.measureText(ann.text);
        const padX = 8;
        const padY = 6;
        const boxW = metrics.width + padX * 2;
        const boxH = ann.fontSize + padY * 2;
        ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
        ctx.beginPath();
        ctx.roundRect(ann.at.x - padX, ann.at.y - ann.fontSize - padY / 2, boxW, boxH, 6);
        ctx.fill();
        ctx.fillStyle = ann.color === "#0f172a" ? "#ffffff" : ann.color;
        ctx.fillText(ann.text, ann.at.x, ann.at.y);
        ctx.restore();
        break;
      }
      case "step_badge": {
        ctx.save();
        ctx.fillStyle = ann.color;
        ctx.beginPath();
        ctx.arc(ann.at.x, ann.at.y, ann.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.font = `700 ${Math.round(ann.radius * 1.1)}px "Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(ann.step), ann.at.x, ann.at.y + 1);
        ctx.restore();
        break;
      }
    }

    if (selectedId && ann.id === selectedId) {
      ctx.save();
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2 * invZoom;
      ctx.setLineDash([6 * invZoom, 4 * invZoom]);
      const pad = 4 * invZoom;
      if ("rect" in ann) {
        ctx.strokeRect(ann.rect.x - pad, ann.rect.y - pad, ann.rect.width + pad * 2, ann.rect.height + pad * 2);
      } else if (ann.kind === "step_badge") {
        ctx.beginPath();
        ctx.arc(ann.at.x, ann.at.y, ann.radius + 6 * invZoom, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ann.kind === "arrow") {
        ctx.beginPath();
        ctx.moveTo(ann.from.x, ann.from.y);
        ctx.lineTo(ann.to.x, ann.to.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Draw interactive resize / endpoint handles at constant crisp screen size
      const handles = getAnnotationHandles(ann);
      for (const h of handles) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#0284c7";
        ctx.lineWidth = 2.5 * invZoom;
        ctx.beginPath();
        ctx.arc(h.x, h.y, 6.5 * invZoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

export function drawAnnotationsOnCanvas(
  ctx: CanvasRenderingContext2D,
  sourceImage: HTMLImageElement,
  annotations: Annotation[],
  selectedId: string | null = null,
) {
  const w = sourceImage.naturalWidth;
  const h = sourceImage.naturalHeight;

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(sourceImage, 0, 0, w, h);

  const baseSnap = getBaseSnap(sourceImage);
  drawAnnotationObjects(ctx, baseSnap, annotations, selectedId, 1);
}

export interface StageImageLayout {
  originX: number;
  originY: number;
  drawW: number;
  drawH: number;
}

/**
 * Compute pixel-grid-snapped image placement inside the stage viewport so 1:1 and zoomed
 * renders never suffer from half-pixel subpixel blur or flexbox squishing.
 */
export function computeStageLayout(
  stageW: number,
  stageH: number,
  imgW: number,
  imgH: number,
  zoom: number,
  pan: Point,
  dpr: number,
): StageImageLayout {
  const safeDpr = Math.max(1, dpr);
  const drawW = Math.round(imgW * zoom * safeDpr) / safeDpr;
  const drawH = Math.round(imgH * zoom * safeDpr) / safeDpr;
  const originX = Math.round(((stageW - drawW) / 2 + pan.x) * safeDpr) / safeDpr;
  const originY = Math.round(((stageH - drawH) / 2 + pan.y) * safeDpr) / safeDpr;
  return { originX, originY, drawW, drawH };
}

/**
 * Render the screenshot + vector annotations directly onto a viewport-sized HiDPI canvas.
 * - Downscaling (zoom <= 1): smooth high-quality resampling.
 * - Upscaling (zoom > 1): 2-stage Sharp Bilinear (integer nearest-neighbor pre-scale of the
 *   visible source sub-rect followed by high-quality draw), keeping text crisp at every zoom
 *   level (112%, 150%, 176%, 200%, 400%) without muddy bilinear halos or uneven pixel wobble.
 * - Vector annotations & selection handles render at full native devicePixelRatio sharpness.
 */
export function drawStageViewport(
  ctx: CanvasRenderingContext2D,
  opts: {
    stageW: number;
    stageH: number;
    dpr: number;
    sourceImage: HTMLImageElement;
    zoom: number;
    pan: Point;
    annotations: Annotation[];
    selectedId: string | null;
    activeCrop: Rect | null;
    showCropHandles?: boolean;
  },
): StageImageLayout {
  const { stageW, stageH, dpr, sourceImage, zoom, pan, annotations, selectedId, activeCrop, showCropHandles } = opts;
  const imgW = sourceImage.naturalWidth;
  const imgH = sourceImage.naturalHeight;
  const layout = computeStageLayout(stageW, stageH, imgW, imgH, zoom, pan, dpr);
  const { originX, originY, drawW, drawH } = layout;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, stageW, stageH);

  // Subtle drop shadow behind the screenshot frame
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.42)";
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = "#000000";
  ctx.fillRect(originX, originY, drawW, drawH);
  ctx.restore();

  // Draw the base screenshot with zoom-appropriate filtering
  const effectivePixelScale = zoom * dpr;
  if (zoom <= 1.001) {
    // Release any large upscaling scratch canvas when back at or below 100% zoom
    if (sharpScratchCanvas && (sharpScratchCanvas.width > 0 || sharpScratchCanvas.height > 0)) {
      sharpScratchCanvas.width = 0;
      sharpScratchCanvas.height = 0;
    }
    ctx.save();
    ctx.imageSmoothingEnabled = Math.abs(effectivePixelScale - 1) > 0.001;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(sourceImage, 0, 0, imgW, imgH, originX, originY, drawW, drawH);
    ctx.restore();
  } else {
    // 2-stage Sharp Bilinear on the visible sub-rectangle only (fast & razor-sharp!)
    const visLeft = Math.max(0, originX);
    const visTop = Math.max(0, originY);
    const visRight = Math.min(stageW, originX + drawW);
    const visBottom = Math.min(stageH, originY + drawH);

    if (visRight > visLeft && visBottom > visTop) {
      const sx0 = Math.max(0, Math.floor((visLeft - originX) / zoom) - 1);
      const sy0 = Math.max(0, Math.floor((visTop - originY) / zoom) - 1);
      const sx1 = Math.min(imgW, Math.ceil((visRight - originX) / zoom) + 1);
      const sy1 = Math.min(imgH, Math.ceil((visBottom - originY) / zoom) + 1);
      const sw = sx1 - sx0;
      const sh = sy1 - sy0;

      if (sw > 0 && sh > 0) {
        const k = Math.max(2, Math.min(8, Math.ceil(effectivePixelScale)));
        const scratchW = sw * k;
        const scratchH = sh * k;
        // Guard against extreme canvas allocation on ultra-wide monitors
        if (scratchW <= 8192 && scratchH <= 8192) {
          const scratch = getSharpScratchCanvas(scratchW, scratchH);
          const sctx = scratch.getContext("2d");
          if (sctx) {
            sctx.imageSmoothingEnabled = false;
            sctx.clearRect(0, 0, scratchW, scratchH);
            sctx.drawImage(sourceImage, sx0, sy0, sw, sh, 0, 0, scratchW, scratchH);

            ctx.save();
            ctx.beginPath();
            ctx.rect(originX, originY, drawW, drawH);
            ctx.clip();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(
              scratch,
              0,
              0,
              scratchW,
              scratchH,
              originX + sx0 * zoom,
              originY + sy0 * zoom,
              sw * zoom,
              sh * zoom,
            );
            ctx.restore();
          }
        } else {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(sourceImage, 0, 0, imgW, imgH, originX, originY, drawW, drawH);
          ctx.restore();
        }
      }
    }
  }

  // Draw crisp vector annotations clipped to the screenshot bounds
  const baseSnap = getBaseSnap(sourceImage);
  ctx.save();
  ctx.beginPath();
  ctx.rect(originX, originY, drawW, drawH);
  ctx.clip();
  ctx.translate(originX, originY);
  ctx.scale(zoom, zoom);

  drawAnnotationObjects(ctx, baseSnap, annotations, selectedId, zoom);

  if (activeCrop) {
    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.fillRect(0, 0, imgW, activeCrop.y);
    ctx.fillRect(0, activeCrop.y + activeCrop.height, imgW, imgH - (activeCrop.y + activeCrop.height));
    ctx.fillRect(0, activeCrop.y, activeCrop.x, activeCrop.height);
    ctx.fillRect(
      activeCrop.x + activeCrop.width,
      activeCrop.y,
      imgW - (activeCrop.x + activeCrop.width),
      activeCrop.height,
    );
    ctx.strokeStyle = "#f43f5e";
    ctx.lineWidth = 2.5 / zoom;
    ctx.setLineDash([8 / zoom, 6 / zoom]);
    ctx.strokeRect(activeCrop.x, activeCrop.y, activeCrop.width, activeCrop.height);
    ctx.setLineDash([]);

    if (showCropHandles) {
      const handleRadius = 7 / zoom;
      const corners = [
        { x: activeCrop.x, y: activeCrop.y },
        { x: activeCrop.x + activeCrop.width, y: activeCrop.y },
        { x: activeCrop.x, y: activeCrop.y + activeCrop.height },
        { x: activeCrop.x + activeCrop.width, y: activeCrop.y + activeCrop.height },
      ];
      for (const corner of corners) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#f43f5e";
        ctx.lineWidth = 2.5 / zoom;
        ctx.beginPath();
        ctx.arc(corner.x, corner.y, handleRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.restore();

  // Crisp 1px frame border around the screenshot
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(originX + 0.5, originY + 0.5, Math.max(0, drawW - 1), Math.max(0, drawH - 1));
  ctx.restore();

  return layout;
}

/**
 * Flatten the source image + all annotations + optional crop into sRGB PNG, WebP, or JPEG bytes.
 */
export async function exportFlattenedImageBytes(
  sourceImage: HTMLImageElement,
  doc: AnnotationDoc,
  scaleFactor: number,
  exportScale: ExportScale,
  format: ImageExportFormat = "png",
  quality = 0.85,
): Promise<Uint8Array> {
  const full = document.createElement("canvas");
  full.width = sourceImage.naturalWidth;
  full.height = sourceImage.naturalHeight;
  const fctx = full.getContext("2d", { colorSpace: "srgb" });
  if (!fctx) throw new Error("Canvas 2D context unavailable");

  drawAnnotationsOnCanvas(fctx, sourceImage, doc.annotations, null);

  const crop = doc.cropRect ?? {
    x: 0,
    y: 0,
    width: full.width,
    height: full.height,
  };

  const downscale = exportScale === "standard1x" && scaleFactor > 1.05 ? 1 / scaleFactor : 1;
  const outW = Math.max(1, Math.round(crop.width * downscale));
  const outH = Math.max(1, Math.round(crop.height * downscale));

  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const octx = out.getContext("2d", { colorSpace: "srgb" });
  if (!octx) throw new Error("Output canvas context unavailable");

  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = "high";
  octx.drawImage(full, crop.x, crop.y, crop.width, crop.height, 0, 0, outW, outH);

  const mime =
    format === "webp" ? "image/webp" : format === "jpg" ? "image/jpeg" : "image/png";
  const blob = await new Promise<Blob | null>((resolve) =>
    out.toBlob(
      (b) => {
        if (b) {
          resolve(b);
          return;
        }
        // Fallback to JPEG if WebP encoding is unavailable in the WebView
        out.toBlob(resolve, "image/jpeg", quality);
      },
      mime,
      format === "png" ? undefined : quality,
    ),
  );
  if (!blob) throw new Error("Failed to encode image");
  return new Uint8Array(await blob.arrayBuffer());
}

export async function exportFlattenedPngBytes(
  sourceImage: HTMLImageElement,
  doc: AnnotationDoc,
  scaleFactor: number,
  exportScale: ExportScale,
): Promise<Uint8Array> {
  return exportFlattenedImageBytes(sourceImage, doc, scaleFactor, exportScale, "png", 1);
}
