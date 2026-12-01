import { traceRaster } from './trace-core.js';

// A cutout mask is immutable for the lifetime of a preview refresh. Zoom and
// appearance changes can reuse its production contour without tracing again.
const traces = new WeakMap();

function productionTrace(mask) {
  if (traces.has(mask)) return traces.get(mask);
  const data = mask.data;
  let traceable = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= 128) { traceable = true; break; }
  }
  let trace = null;
  if (traceable) {
    try {
      trace = traceRaster(mask, { threshold: 128, speckle: 0, maxSize: 2400, subpixel: true, simplify: .08 });
    } catch (error) {
      // A mask containing only weak/white coverage is still useful while the
      // operator adjusts the cutout. Other tracing errors remain visible.
      if (error.code !== 'EMPTY_FOREGROUND') throw error;
    }
  }
  traces.set(mask, trace);
  return trace;
}

/** Render the same refined polygon used by production, without altering mask
 * alpha, source RGB, or the contour. Native/color/weak-edge previews retain the
 * original backing size. The return value maps mask coordinates to this canvas.
 */
export function renderCutoutPreview(canvas, {
  mask, colorCanvas, maskCanvas, appearanceMode, edgeRefinement, zoom = 1,
}) {
  const width = mask?.width, height = mask?.height;
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new TypeError('抠图预览尺寸无效');
  }
  const refine = appearanceMode !== 'color' && (edgeRefinement === 'fine' || edgeRefinement === 'smooth');
  const trace = refine ? productionTrace(mask) : null;
  let factor = 1;
  if (trace) {
    const parentWidth = Number(canvas.parentElement?.clientWidth) || width;
    const dpr = Number(globalThis.devicePixelRatio) > 0 && Number.isFinite(Number(globalThis.devicePixelRatio))
      ? Number(globalThis.devicePixelRatio) : 1;
    const viewZoom = Number(zoom) > 0 && Number.isFinite(Number(zoom)) ? Number(zoom) : 1;
    // The cap limits supersampling only. An existing large mask is never reduced.
    factor = Math.max(1, Math.min(3, parentWidth * viewZoom * dpr / width, 2400 / Math.max(width, height)));
  }
  canvas.width = Math.round(width * factor);
  canvas.height = Math.round(height * factor);
  const scaleX = canvas.width / width, scaleY = canvas.height / height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法绘制抠图预览');
  if (trace) {
    ctx.save();
    ctx.scale(scaleX, scaleY);
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    for (const ring of trace.rings) {
      ctx.moveTo(ring[0][0], ring[0][1]);
      for (let i = 1; i < ring.length - 1; i++) ctx.lineTo(ring[i][0], ring[i][1]);
      ctx.closePath();
    }
    ctx.fill('evenodd');
    ctx.restore();
  } else {
    const source = appearanceMode === 'color' ? colorCanvas : maskCanvas;
    if (!source) throw new TypeError('缺少抠图预览图像');
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  }
  return { scaleX, scaleY };
}
