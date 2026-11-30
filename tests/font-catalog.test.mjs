import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFontSelection,validateFontCatalog,validateCoverage,resolveFontFace,fontFaceLabel,filterFontFaces,fontLicenseInfo} from '../dist/font-catalog.js';

const face = (overrides={}) => ({id:'customer-brush',family:'客户书法',familyName:'客户书法字体',fullName:'客户书法 重黑斜体',sourceFile:'客户书法-HeavyItalic.otf',weight:900,style:'italic',url:'assets/fonts/customer-brush.woff2',sha256:'a'.repeat(64),coverage:[[32,126],[0x4e00,0x9fff]],...overrides});

test('all four legacy family and weight pairs keep their original face ids',()=>{
  for(const fontFamily of ['sans','serif'])for(const weight of [400,700])assert.equal(normalizeFontSelection({fontFamily,weight}).fontId,`${fontFamily}-${weight===700?'bold':'regular'}`);
  assert.deepEqual(normalizeFontSelection(),{fontId:'sans-regular',fontFamily:'sans',weight:400});
});
test('explicit face id accepts custom metadata and takes precedence over stale family/weight',()=>{
  const catalog=validateFontCatalog({version:2,fonts:[face()]});
  assert.equal(resolveFontFace(catalog,{fontId:'customer-brush',fontFamily:'sans',weight:400}).weight,900);
  assert.equal(resolveFontFace(catalog,{fontId:'customer-brush',fontFamily:'任意字体名',weight:500}).style,'italic');
  assert.equal(normalizeFontSelection({fontId:'missing-but-safe'}).fontId,'missing-but-safe','a frozen project does not need the installed catalog');
});
test('recipe selection rejects URLs, markup and malformed ids without accepting arbitrary CSS families',()=>{
  for(const fontId of ['', 'with spaces','https://example.com/font.woff2','<font>','a'.repeat(129),42])assert.throws(()=>normalizeFontSelection({fontId}));
  assert.throws(()=>normalizeFontSelection({fontFamily:'arbitrary-font'}));
  assert.throws(()=>normalizeFontSelection({weight:900}));
  assert.throws(()=>normalizeFontSelection({fontId:'safe',weight:Infinity}));
});
test('catalog validates faces, preserves embedding metadata, and defaults old files to normal style',()=>{
  const original=face({fsType:8,style:undefined}),catalog=validateFontCatalog({version:2,fonts:[original]});
  assert.equal(catalog.fonts[0].style,'normal');assert.equal(catalog.fonts[0].fsType,8);assert.equal(original.style,undefined);
  const lazy=validateFontCatalog({fonts:[face({coverage:undefined,coverageUrl:'assets/fonts/coverage/customer.json'})]});
  assert.equal(lazy.fonts[0].coverageUrl,'assets/fonts/coverage/customer.json');
});
test('invalid or duplicate catalog records and unordered coverage are rejected',()=>{
  for(const fonts of [[],[face(),face()],[face({sha256:'bad'})],[face({style:'synthetic-bold'})],[face({weight:0})],[face({coverage:undefined})],[face({coverage:[[32,100],[90,120]]})]])assert.throws(()=>validateFontCatalog({fonts}));
  for(const ranges of [null,[[2,1]],[[0,0x110000]],[[0,.5]],[[2,3],[0,1]]])assert.throws(()=>validateCoverage(ranges));
});
test('unavailable stored faces are rejected at generation rather than substituted',()=>{
  assert.throws(()=>resolveFontFace(validateFontCatalog({fonts:[face()]}),{fontId:'not-installed'}),/暂不可用/);
});
test('font search matches names and source files while retaining the selected face',()=>{
  const fonts=[face(),face({id:'second',fullName:'另一款字体',familyName:'第二家族',family:'第二家族',sourceFile:'Source-B.ttf'})];
  assert.deepEqual(filterFontFaces(fonts,'source-b','customer-brush').map(f=>f.id),['customer-brush','second']);
  assert.deepEqual(filterFontFaces(fonts,'source-b').map(f=>f.id),['second']);
  assert.deepEqual(filterFontFaces(fonts,'不存在','customer-brush').map(f=>f.id),['customer-brush']);
  assert.equal(fontFaceLabel(fonts[0]),'客户书法 重黑斜体');
});
test('license metadata follows the selected face and never claims customer fonts are free',()=>{
  assert.equal(fontLicenseInfo(face({licenseUrl:'https://example.com/license'})).href,'https://example.com/license');
  assert.equal(fontLicenseInfo(face()).href,'');assert.match(fontLicenseInfo(face()).notice,/原文件/);
  assert.equal(fontLicenseInfo({id:'sans-regular'}).href,'./assets/fonts/LICENSE-SANS.txt');
  assert.equal(fontLicenseInfo({id:'serif-bold'}).href,'./assets/fonts/LICENSE-SERIF.txt');
  assert.equal(fontLicenseInfo(face({licenseUrl:'javascript:alert(1)'})).href,'');
});
