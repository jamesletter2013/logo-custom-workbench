// A bounded color-distribution guard, not a semantic or pixel-identity proof.
const PER_IMAGE_SAMPLES = 16384, SPATIAL_SIDE = 128, MAX_PIXELS = 16 * 1024 * 1024;
const INVALID = '无法可靠核对原图与AI候选的颜色，原图已保留。';
const DIFFERENT = 'AI候选的主色或白色笔画与原图差异较大，原图已保留。';
const NEIGHBORS = Array.from({length: 512}, (_, index) => {
  const r = index >> 6, g = index >> 3 & 7, b = index & 7, result = [];
  for (let dr = -1; dr <= 1; dr++) for (let dg = -1; dg <= 1; dg++) for (let db = -1; db <= 1; db++) {
    if (dr * dr + dg * dg + db * db > 2 || r + dr < 0 || r + dr > 7 || g + dg < 0 || g + dg > 7 || b + db < 0 || b + db > 7) continue;
    result.push((r + dr) * 64 + (g + dg) * 8 + b + db);
  }
  return result;
});

function jitter(value) {
  value = Math.imul(value ^ value >>> 16, 0x45d9f3b);
  value = Math.imul(value ^ value >>> 16, 0x45d9f3b);
  return ((value ^ value >>> 16) >>> 0) / 4294967296;
}

function palette(image) {
  const width = image?.width, height = image?.height, data = image?.data;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > MAX_PIXELS || !(data instanceof Uint8ClampedArray || data instanceof Uint8Array) || data.length !== width * height * 4) return null;
  const full = width * height <= PER_IMAGE_SAMPLES;
  const nx = full ? width : Math.min(width, Math.max(1, Math.floor(Math.sqrt(PER_IMAGE_SAMPLES * width / height))));
  const ny = full ? height : Math.min(height, Math.floor(PER_IMAGE_SAMPLES / nx));
  const bins = new Float64Array(512);
  const bounds = [width,height,0,0], strongBounds = [width,height,0,0];
  let weight = 0, white = 0, chromatic = 0, foregroundSamples = 0;
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const cell = y * nx + x, sx = full ? x : Math.floor((x + jitter(cell * 2 + 1)) * width / nx), sy = full ? y : Math.floor((y + jitter(cell * 2 + 2)) * height / ny);
    const at = (sy * width + sx) * 4, alpha = data[at + 3] / 255;
    if (!alpha) continue;
    for (const box of alpha >= .5 ? [bounds,strongBounds] : [bounds]) {box[0]=Math.min(box[0],sx);box[1]=Math.min(box[1],sy);box[2]=Math.max(box[2],sx+1);box[3]=Math.max(box[3],sy+1);}
    const r = data[at], g = data[at + 1], b = data[at + 2], low = Math.min(r, g, b), high = Math.max(r, g, b);
    bins[(r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)] += alpha; weight += alpha; foregroundSamples++;
    if (low >= 232 && high - low <= 24) white += alpha;
    if (high >= 48 && high - low >= 32) chromatic += alpha;
  }
  if (!weight) return null;
  for (let i = 0; i < bins.length; i++) bins[i] /= weight;
  return {bins, white: white / weight, chromatic: chromatic / weight, samples: nx * ny, foregroundSamples, bounds: strongBounds[2] > strongBounds[0] ? strongBounds : bounds};
}

function retention(source, candidate) {
  let retained = 0;
  for (let i = 0; i < source.length; i++) if (source[i]) {
    let nearby = 0;
    for (const j of NEIGHBORS[i]) nearby += candidate[j];
    retained += Math.min(source[i], nearby);
  }
  return Math.min(1, retained);
}

function spatialGrid(image, bounds) {
  const grid = new Uint8Array(SPATIAL_SIDE * SPATIAL_SIDE * 4), [left,top,right,bottom] = bounds;
  for (let y=0;y<SPATIAL_SIDE;y++) for (let x=0;x<SPATIAL_SIDE;x++) {
    const sx=Math.min(image.width-1,Math.floor(left+(x+.5)*(right-left)/SPATIAL_SIDE)), sy=Math.min(image.height-1,Math.floor(top+(y+.5)*(bottom-top)/SPATIAL_SIDE));
    const from=(sy*image.width+sx)*4, at=(y*SPATIAL_SIDE+x)*4;
    for(let c=0;c<4;c++)grid[at+c]=image.data[from+c];
  }
  return grid;
}

function spatialRetention(source, candidate) {
  const counts=new Float64Array(512), kept=new Float64Array(512);let weight=0, matched=0;
  for(let y=0;y<SPATIAL_SIDE;y++)for(let x=0;x<SPATIAL_SIDE;x++){
    const at=(y*SPATIAL_SIDE+x)*4, alpha=source[at+3]/255;if(!alpha)continue;
    const r=source[at],g=source[at+1],b=source[at+2],bin=(r>>5)*64+(g>>5)*8+(b>>5);let best=0;
    for(let yy=Math.max(0,y-1);yy<=Math.min(SPATIAL_SIDE-1,y+1);yy++)for(let xx=Math.max(0,x-1);xx<=Math.min(SPATIAL_SIDE-1,x+1);xx++){
      const other=(yy*SPATIAL_SIDE+xx)*4, a=candidate[other+3]/255;
      if(a&&((r-candidate[other])**2+(g-candidate[other+1])**2+(b-candidate[other+2])**2)<=4096)best=Math.max(best,Math.min(alpha,a));
    }
    counts[bin]+=alpha;kept[bin]+=best;weight+=alpha;matched+=best;
  }
  if(!weight)return {overall:0,significant:0};
  let significant=1;
  for(let i=0;i<512;i++)if(counts[i]>=weight*.01)significant=Math.min(significant,kept[i]/counts[i]);
  return {overall:matched/weight,significant};
}

/** Compare alpha-weighted foreground palettes; padding and transparent RGB carry no color mass. */
export function compareLogoColors(sourceImageData, candidateImageData) {
  const source = palette(sourceImageData), candidate = palette(candidateImageData);
  if (!source || !candidate) return {accepted: false, message: INVALID, metrics: {valid: false}};
  const sourceRetention = retention(source.bins, candidate.bins), candidateRetention = retention(candidate.bins, source.bins);
  const sourceGrid=spatialGrid(sourceImageData,source.bounds),candidateGrid=spatialGrid(candidateImageData,candidate.bounds);
  const forward=spatialRetention(sourceGrid,candidateGrid),backward=spatialRetention(candidateGrid,sourceGrid);
  const maxWhite = Math.max(source.white, candidate.white), whiteDifference = Math.abs(source.white - candidate.white);
  const whiteChanged = maxWhite >= .06 && Math.min(source.white, candidate.white) < maxWhite * .60 && whiteDifference > .03;
  const maxChroma = Math.max(source.chromatic, candidate.chromatic), chromaDifference = Math.abs(source.chromatic - candidate.chromatic);
  const chromaLost = maxChroma >= .12 && Math.min(source.chromatic, candidate.chromatic) < maxChroma * .50 && chromaDifference > .08;
  const spatialSignificantRetention=Math.min(forward.significant,backward.significant);
  const accepted = sourceRetention >= .90 && candidateRetention >= .90 && !whiteChanged && !chromaLost && forward.overall>=.90 && backward.overall>=.90 && spatialSignificantRetention>=.80;
  const metrics = {valid: true, sourceRetention, candidateRetention, distributionDifference: 1 - (sourceRetention + candidateRetention) / 2, spatialSourceRetention:forward.overall, spatialCandidateRetention:backward.overall, spatialSignificantRetention, sourceWhiteFraction: source.white, candidateWhiteFraction: candidate.white, sourceChromaticFraction: source.chromatic, candidateChromaticFraction: candidate.chromatic, whiteChanged, chromaLost, sourceSamples: source.samples, candidateSamples: candidate.samples, sampledPixels: source.samples + candidate.samples + 2*SPATIAL_SIDE*SPATIAL_SIDE, sourceForegroundSamples: source.foregroundSamples, candidateForegroundSamples: candidate.foregroundSamples};
  return {accepted, message: accepted ? '颜色分布检查通过，仍需对照原图核对颜色与细节。' : DIFFERENT, metrics};
}
