import { getAnnotationHandles } from "./annotationReducer";
import type { Annotation, AnnotationDoc, ExportScale } from "./types";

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
  ctx.save();
  ctx.beginPath();
  ctx.rect(rx, ry, rw, rh);
  ctx.clip();
  ctx.filter = `blur(${Math.max(4, radius)}px)`;
  ctx.drawImage(sourceCanvas, 0, 0);
  ctx.restore();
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

  // Offscreen copy of base image for baking pixelate & blur effects accurately
  const baseSnap = document.createElement("canvas");
  baseSnap.width = w;
  baseSnap.height = h;
  const bctx = baseSnap.getContext("2d");
  if (bctx) {
    bctx.drawImage(sourceImage, 0, 0, w, h);
  }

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
        ctx.font = `600 ${ann.fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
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
        ctx.font = `700 ${Math.round(ann.radius * 1.1)}px -apple-system, BlinkMacSystemFont, sans-serif`;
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
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      if ("rect" in ann) {
        ctx.strokeRect(ann.rect.x - 4, ann.rect.y - 4, ann.rect.width + 8, ann.rect.height + 8);
      } else if (ann.kind === "step_badge") {
        ctx.beginPath();
        ctx.arc(ann.at.x, ann.at.y, ann.radius + 6, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ann.kind === "arrow") {
        ctx.beginPath();
        ctx.moveTo(ann.from.x, ann.from.y);
        ctx.lineTo(ann.to.x, ann.to.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Draw interactive resize / endpoint handles
      const handles = getAnnotationHandles(ann);
      for (const h of handles) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#0284c7";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(h.x, h.y, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

/**
 * Flatten the source image + all annotations + optional crop into sRGB PNG bytes.
 */
export async function exportFlattenedPngBytes(
  sourceImage: HTMLImageElement,
  doc: AnnotationDoc,
  scaleFactor: number,
  exportScale: ExportScale,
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

  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Failed to encode PNG");
  return new Uint8Array(await blob.arrayBuffer());
}
