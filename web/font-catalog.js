/** Pure metadata helpers. Font availability is checked only when regenerating. */
const FONT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LEGACY_FAMILIES = new Set(['sans', 'serif']);

export function normalizeFontSelection(input = {}) {
  const explicitId = input.fontId !== undefined && input.fontId !== null;
  const fontFamily = input.fontFamily ?? (explicitId ? '' : 'sans');
  const weight = input.weight ?? 400;
  if (typeof fontFamily !== 'string' || fontFamily.length > 256 || /[\x00-\x1f]/.test(fontFamily)) throw new Error('字体名称无效');
  if (explicitId) {
    if (typeof input.fontId !== 'string' || !FONT_ID.test(input.fontId)) throw new Error('字体编号无效');
    if (!Number.isFinite(weight) || weight < 1 || weight > 1000) throw new Error('字体字重无效');
    return { fontId: input.fontId, fontFamily, weight };
  }
  if (!LEGACY_FAMILIES.has(fontFamily) || ![400, 700].includes(weight)) throw new Error('请选择可用字体和字重');
  return { fontId: `${fontFamily}-${weight === 700 ? 'bold' : 'regular'}`, fontFamily, weight };
}

export function validateFontCatalog(input) {
  if (!input || !Array.isArray(input.fonts) || !input.fonts.length) throw new Error('字体清单无效');
  const ids = new Set();
  const fonts = input.fonts.map(face => {
    if (!face || typeof face.id !== 'string' || !FONT_ID.test(face.id) || ids.has(face.id)) throw new Error('字体清单包含无效或重复编号');
    ids.add(face.id);
    if (typeof face.url !== 'string' || !face.url || !SHA256.test(face.sha256 || '')) throw new Error('字体清单缺少有效文件信息');
    if (!Number.isFinite(face.weight) || face.weight < 1 || face.weight > 1000) throw new Error('字体清单字重无效');
    const style = face.style ?? 'normal';
    if (!['normal', 'italic', 'oblique'].includes(style)) throw new Error('字体清单样式无效');
    if (face.coverage !== undefined) validateCoverage(face.coverage);
    else if (typeof face.coverageUrl !== 'string' || !face.coverageUrl) throw new Error('字体清单缺少字形覆盖信息');
    return { ...face, style };
  });
  return { ...input, fonts };
}

export function validateCoverage(ranges) {
  if (!Array.isArray(ranges)) throw new Error('字体字形覆盖信息无效');
  let end = -1;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger) || range[0] <= end || range[0] < 0 || range[0] > range[1] || range[1] > 0x10ffff) throw new Error('字体字形覆盖信息无效');
    end = range[1];
  }
  return ranges;
}

export function resolveFontFace(catalog, input) {
  const selection = normalizeFontSelection(input), font = catalog.fonts.find(face => face.id === selection.fontId);
  if (!font) throw new Error('保存的字体或所选字体暂不可用，请选择另一种字体；原效果仍保留');
  return font;
}

export function fontFaceLabel(font) {
  const legacy={'sans-regular':'黑体 · 常规','sans-bold':'黑体 · 加粗','serif-regular':'宋体 · 常规','serif-bold':'宋体 · 加粗'};
  return String(font.label || legacy[font.id] || font.fullName || [font.familyName || font.family, font.faceName || font.subfamilyName].filter(Boolean).join(' · ') || font.sourceFile || font.id);
}

export function filterFontFaces(fonts, query = '', selectedId = '') {
  const words = String(query).trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return fonts.filter(font => font.id === selectedId || words.every(word => [fontFaceLabel(font), font.familyName, font.family, font.faceName, font.subfamilyName, font.fullName, font.postScriptName, font.sourceFile, ...(Array.isArray(font.sourceFiles)?font.sourceFiles:[]), font.id].filter(Boolean).join(' ').toLocaleLowerCase().includes(word)));
}

/** Metadata URLs come from the asset catalog, never from an imported recipe. */
export function fontLicenseInfo(font) {
  let href = font?.licenseUrl || font?.licenseFile || font?.license?.url || '';
  if (!href && ['sans-regular', 'sans-bold'].includes(font?.id)) href = './assets/fonts/LICENSE-SANS.txt';
  if (!href && ['serif-regular', 'serif-bold'].includes(font?.id)) href = './assets/fonts/LICENSE-SERIF.txt';
  if (typeof href !== 'string' || !/^(?:https?:\/\/|\.?\.?\/|assets\/)/i.test(href)) href = '';
  return { href, label: String(font?.licenseLabel || '字体资料 / 许可'), notice: href ? '使用范围以该字体许可为准。' : '字体授权以原文件附带的许可为准。' };
}
