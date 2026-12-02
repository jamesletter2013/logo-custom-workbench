const vendor = new URL('./vendor/logo-ocr/', import.meta.url);
let engineLoad;
let recognitionQueue = Promise.resolve();

function loadEngine() {
  if (engineLoad) return engineLoad;
  engineLoad = (async () => {
    await import(new URL('tesseract.min.js', vendor).href);
    return globalThis.Tesseract.createWorker(['chi_sim', 'eng'], 1, {
      workerPath: new URL('worker.min.js', vendor).href,
      corePath: new URL('tesseract-core-lstm.wasm.js', vendor).href,
      langPath: vendor.href,
      workerBlobURL: false,
    });
  })().catch(error => {
    engineLoad = undefined;
    throw error;
  });
  return engineLoad;
}

export function logoNameFromLines(lines) {
  const candidates = [];
  for (const {text, confidence, height} of lines) {
    if (!Number.isFinite(confidence) || !Number.isFinite(height) || height <= 0) continue;
    const name = String(text ?? '').normalize('NFKC').trim()
      .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '')
      .replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const letters = name.match(/\p{L}/gu)?.length ?? 0;
    const han = name.match(/\p{Script=Han}/gu)?.length ?? 0;
    if (!letters || name.length > 80 || /^[A-F\d]{12,}$/i.test(name)) continue;
    if (confidence < (han > 1 ? 60 : han === 1 && letters === 1 ? 90 : 74)) continue;
    if (letters < 2 && !han) continue;
    const score = height * (0.6 + confidence / 100) * (han ? 1.15 : 1);
    candidates.push({name, score});
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.name ?? '';
}

async function logoCanvas(source) {
  const image = new Image();
  image.src = source;
  await image.decode();
  const {naturalWidth: width, naturalHeight: height} = image;
  const scale = Math.min(4, Math.max(1, 320 / Math.min(width, height)), 1800 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  const padding = 16;
  canvas.width = Math.max(1, Math.round(width * scale)) + padding * 2;
  canvas.height = Math.max(1, Math.round(height * scale)) + padding * 2;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, padding, padding, canvas.width - padding * 2, canvas.height - padding * 2);
  return canvas;
}

function recognizedLines(data) {
  return (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))
    .map(({text, confidence, bbox}) => ({text, confidence, bbox, height: bbox.y1 - bbox.y0}));
}

async function browserLogoName(engine, canvas) {
  await engine.setParameters({tessedit_pageseg_mode: '11'});
  const {data} = await engine.recognize(canvas, undefined, {blocks: true});
  const lines = recognizedLines(data).sort((a, b) => b.height - a.height);
  const primary = lines[0];
  if (!primary || logoNameFromLines([primary])) return logoNameFromLines(lines);

  // A large stylized name can be segmented as stray letters on the first pass.
  // Recognize that line on its own before using smaller readable lettering.
  const {x0, y0, x1, y1} = primary.bbox;
  const crop = document.createElement('canvas');
  const margin = Math.max(12, Math.round(primary.height * 0.16));
  crop.width = x1 - x0 + margin * 2;
  crop.height = y1 - y0 + margin * 2;
  const context = crop.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, crop.width, crop.height);
  context.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, margin, margin, x1 - x0, y1 - y0);
  await engine.setParameters({tessedit_pageseg_mode: '13'});
  const retry = await engine.recognize(crop, undefined, {blocks: true});
  return logoNameFromLines([...lines, ...recognizedLines(retry.data)]);
}

export function recognizeLogoName(source, recognizeMacLogo) {
  // The worker retains its active image and parameters. Queue requests from multiple uploads.
  const result = recognitionQueue.then(async () => {
    const canvas = await logoCanvas(source);
    if (recognizeMacLogo) {
      const text = await recognizeMacLogo(canvas.toDataURL('image/png'));
      const name = logoNameFromLines(text.split('\n').map(line => ({text: line, confidence: 90, height: 1})));
      if (name) return name;
    }
    return browserLogoName(await loadEngine(), canvas);
  });
  recognitionQueue = result.catch(() => {});
  return result;
}
