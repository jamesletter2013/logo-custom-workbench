// Propose stacked image-card ranges, rather than physical object detections.
// Wide, mostly-white chat separators are the evidence for each split. A range
// keeps the card's SKU heading and dimensions alongside its product photograph.
const MAX_REGIONS = 10;
const MAX_COLUMNS = 192;
const MAX_ROWS = 1024;

export function proposeProductRegions(imageData, originalWidth = imageData?.width, originalHeight = imageData?.height) {
  const width = imageData?.width, height = imageData?.height, data = imageData?.data;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 32 ||
      !data || data.length < width * height * 4 ||
      !Number.isFinite(originalWidth) || !Number.isFinite(originalHeight) || originalWidth <= 0 || originalHeight <= 0 ||
      originalHeight / originalWidth < 1.4) return [];

  const columns = Math.min(width, MAX_COLUMNS), rows = Math.min(height, MAX_ROWS);
  const coverage = new Float32Array(rows);
  for (let row = 0; row < rows; row++) {
    const y = Math.min(height - 1, Math.floor((row + .5) / rows * height));
    let occupied = 0;
    for (let column = 0; column < columns; column++) {
      const x = Math.min(width - 1, Math.floor((column + .5) / columns * width)), offset = (y * width + x) * 4;
      const alpha = data[offset + 3] / 255;
      // Transparent pixels are white canvas, regardless of hidden RGB values.
      const minimum = Math.min(data[offset], data[offset + 1], data[offset + 2]) * alpha + 255 * (1 - alpha);
      if (minimum < 239) occupied++;
    }
    coverage[row] = occupied / columns;
  }

  const dense = Array.from(coverage, value => value >= .46);
  // A white reflection or narrow strip within a card must not split it.
  const shortGap = Math.max(1, Math.round(width / height * rows * .04));
  for (let start = 0; start < rows;) {
    if (dense[start]) { start++; continue; }
    let end = start + 1;
    while (end < rows && !dense[end]) end++;
    if (start > 0 && end < rows && end - start <= shortGap) dense.fill(true, start, end);
    start = end;
  }

  const minimumHeight = Math.max(8, width / height * rows * .38), bands = [];
  for (let start = 0; start < rows;) {
    if (!dense[start]) { start++; continue; }
    let end = start + 1;
    while (end < rows && dense[end]) end++;
    if (end - start >= minimumHeight) bands.push({start, end});
    start = end;
  }
  if (bands.length < 2) return [];

  // Require an actual broad, sparse separator between every proposed card.
  // Dense product images and noise without chat gaps remain a single query.
  const minimumGap = Math.max(3, width / height * rows * .08);
  for (let index = 1; index < bands.length; index++) {
    const start = bands[index - 1].end, end = bands[index].start;
    let occupied = 0;
    for (let row = start; row < end; row++) occupied += coverage[row];
    if (end - start < minimumGap || occupied / (end - start) > .24) return [];
  }

  const padding = Math.max(1, Math.round(width / height * rows * .008));
  return bands.slice(0, MAX_REGIONS).map(({start, end}) => {
    const top = Math.max(0, Math.floor((start - padding) / rows * originalHeight));
    const bottom = Math.min(originalHeight, Math.ceil((end + padding) / rows * originalHeight));
    return {x: 0, y: top, width: originalWidth, height: bottom - top};
  });
}
