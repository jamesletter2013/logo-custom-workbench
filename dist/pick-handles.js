/** Neutral editor-only selection furniture. No DOM, fonts, or dependencies.
 * Box angle is radians; scale is CSS pixels per world pixel. The caller's
 * context is already in world coordinates. Display handles are displaced from
 * their TRUE anchors, which must be used for resize grab-offset calculations.
 */
export const PICK_HANDLE_OFFSET_CSS = 6;
export const PICK_HANDLE_SIZE_CSS = 8;

const POSITIONS = Object.freeze([
  [-1,-1], [0,-1], [1,-1], [1,0], [1,1], [0,1], [-1,1], [-1,0],
]);
const AXIS_CURSORS = ['ew-resize','nwse-resize','ns-resize','nesw-resize'];

function configuration(g, options = {}) {
  if (!g || !['cx','cy','width','height','angle'].every(k => Number.isFinite(g[k])) || g.width <= 0 || g.height <= 0) {
    throw new TypeError('选择框需要有限的中心、正宽高和弧度角度');
  }
  const scale = options.scale ?? 1, mode = options.mode ?? 'scale';
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('画布缩放比例必须大于0');
  if (mode !== 'scale' && mode !== 'rotate') throw new RangeError('选择模式必须是scale或rotate');
  return { scale, mode };
}

function resizeCursor(sx, sy, angle) {
  // Four bidirectional CSS cursor axes cover all eight screen directions.
  const direction = angle + Math.atan2(sy, sx);
  const axis = ((direction % Math.PI) + Math.PI) % Math.PI;
  return AXIS_CURSORS[Math.round(axis / (Math.PI / 4)) % 4];
}

/** Clockwise from NW. Every scale box has all 8 handles, including tiny boxes. */
export function pickHandles(g, options = {}) {
  const { scale, mode } = configuration(g, options);
  const c = Math.cos(g.angle), s = Math.sin(g.angle), offset = PICK_HANDLE_OFFSET_CSS / scale;
  return POSITIONS.filter(([sx,sy]) => mode === 'scale' || (sx && sy)).map(([sx,sy]) => {
    const lx = sx * g.width / 2, ly = sy * g.height / 2;
    const dx = lx + sx * offset, dy = ly + sy * offset;
    return {
      sx, sy,
      x: g.cx + dx*c - dy*s, y: g.cy + dx*s + dy*c,
      ax: g.cx + lx*c - ly*s, ay: g.cy + lx*s + ly*c,
      cursor: mode === 'rotate' ? 'crosshair' : resizeCursor(sx,sy,g.angle),
    };
  });
}

function centerMark(ctx, g, scale, rotate) {
  ctx.strokeStyle = '#000000'; ctx.lineWidth = .85 / scale;
  ctx.beginPath();
  if (rotate) {
    const arm = 5 / scale, radius = 2.75 / scale;
    ctx.moveTo(g.cx-arm,g.cy); ctx.lineTo(g.cx+arm,g.cy);
    ctx.moveTo(g.cx,g.cy-arm); ctx.lineTo(g.cx,g.cy+arm);
    ctx.moveTo(g.cx+radius,g.cy); ctx.arc(g.cx,g.cy,radius,0,Math.PI*2);
  } else {
    const arm = 2.75 / scale;
    ctx.moveTo(g.cx-arm,g.cy-arm); ctx.lineTo(g.cx+arm,g.cy+arm);
    ctx.moveTo(g.cx-arm,g.cy+arm); ctx.lineTo(g.cx+arm,g.cy-arm);
  }
  ctx.stroke();
}

function curvedArrow(ctx, handle, scale, angle) {
  const radius = 4.5 / scale;
  const orientation = angle + Math.atan2(handle.sy,handle.sx);
  const start = orientation - Math.PI*.8, end = orientation + Math.PI*.7;
  // A small white under-stroke keeps the neutral black mark legible on dark
  // product photos. Its hit point remains the descriptor's display center.
  ctx.beginPath(); ctx.arc(handle.x,handle.y,radius,start,end);
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3.5 / scale; ctx.stroke();
  ctx.strokeStyle = '#000000'; ctx.lineWidth = 1.5 / scale; ctx.stroke();
  const tipX = handle.x+radius*Math.cos(end), tipY = handle.y+radius*Math.sin(end);
  const tangentX = -Math.sin(end), tangentY = Math.cos(end);
  const radialX = Math.cos(end), radialY = Math.sin(end);
  const length = 3.5/scale, halfWidth = 2.2/scale;
  const baseX = tipX-tangentX*length, baseY = tipY-tangentY*length;
  ctx.beginPath(); ctx.moveTo(tipX,tipY);
  ctx.lineTo(baseX+radialX*halfWidth,baseY+radialY*halfWidth);
  ctx.lineTo(baseX-radialX*halfWidth,baseY-radialY*halfWidth);
  ctx.closePath(); ctx.fillStyle = '#000000'; ctx.fill();
}

/** Draw editor furniture only, returning the same hit descriptors for reuse. */
export function drawPickSelection(ctx, g, options = {}) {
  const { scale, mode } = configuration(g,options);
  const handles = pickHandles(g,{scale,mode});
  if (!ctx || typeof ctx.save !== 'function' || typeof ctx.restore !== 'function') throw new TypeError('需要Canvas 2D画布上下文');
  const corners = mode === 'rotate' ? handles : handles.filter(h => h.sx && h.sy);
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
    ctx.lineWidth = .75/scale; ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.setLineDash([3/scale,3/scale]);
    ctx.beginPath();
    corners.forEach((h,i) => i ? ctx.lineTo(h.ax,h.ay) : ctx.moveTo(h.ax,h.ay));
    ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    if (mode === 'scale') {
      const half = PICK_HANDLE_SIZE_CSS/2/scale, border = 1/scale;
      for (const h of handles) {
        ctx.fillStyle = '#ffffff'; ctx.fillRect(h.x-half-border,h.y-half-border,(half+border)*2,(half+border)*2);
        ctx.fillStyle = '#000000'; ctx.fillRect(h.x-half,h.y-half,half*2,half*2);
      }
    } else {
      ctx.lineCap = 'round';
      for (const h of handles) curvedArrow(ctx,h,scale,g.angle);
    }
    centerMark(ctx,g,scale,mode==='rotate');
  } finally { ctx.restore(); }
  return handles;
}
