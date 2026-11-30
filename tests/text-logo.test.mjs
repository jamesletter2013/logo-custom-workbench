import test from 'node:test';
import assert from 'node:assert/strict';
import {validateTextRecipe,unsupportedCharacters,TEXT_LAYOUT_VERSION} from '../dist/text-logo.js';

test('Chinese and multiline typing retain exact content and normalized layout parameters',()=>{
  const r=validateTextRecipe({content:'聚宝盆柴火桩\r\n店名 ABC 123'});assert.equal(r.content,'聚宝盆柴火桩\n店名 ABC 123');assert.equal(r.fontFamily,'sans');assert.equal(r.weight,400);assert.equal(r.layoutVersion,TEXT_LAYOUT_VERSION);
});
test('blank, oversized, excessive lines and control characters are rejected',()=>{
  for(const content of [' \n　','字'.repeat(121),Array(9).fill('字').join('\n'),'店\u0000名'])assert.throws(()=>validateTextRecipe({content}));
});
test('invalid fonts and nonfinite geometry cannot enter a text project',()=>{
  for(const overrides of [{fontFamily:'arbitrary-font'},{weight:900},{letterSpacingEm:NaN},{lineHeightEm:Infinity},{align:'evil'},{style:'unknown'},{strokeEm:0}])assert.throws(()=>validateTextRecipe({content:'店名',...overrides}));
});
test('glyph coverage detects missing astral and Chinese codepoints without silently falling back',()=>{
  const ranges=[[32,126],[0x4e00,0x4e10],[0x5e97,0x5e97]];assert.deepEqual(unsupportedCharacters('ABC 店\n名🙂🙂',ranges),['名','🙂']);assert.deepEqual(unsupportedCharacters('ABC 店\n',ranges),[]);
});
test('markup stays literal text and valid outline settings survive round trip',()=>{
  const input={content:'<店名> & ABC',fontFamily:'serif',weight:700,style:'outline',strokeEm:.05,letterSpacingEm:-.05,lineHeightEm:1.2,align:'right'};const r=validateTextRecipe(input);assert.equal(r.content,input.content);assert.equal(r.style,'outline');assert.equal(r.strokeEm,.05);assert.equal(validateTextRecipe(JSON.parse(JSON.stringify(r))).content,input.content);
});
test('custom face recipes validate without requiring fonts to be installed or loaded',()=>{
  const input={content:'自定义字样',fontId:'customer-calligraphy-heavy',fontFamily:'客户字体',weight:900,fontVersion:'a'.repeat(64)};
  const recipe=validateTextRecipe(input);assert.equal(recipe.fontId,input.fontId);assert.equal(recipe.fontFamily,input.fontFamily);assert.equal(recipe.weight,900);
  assert.equal(validateTextRecipe({content:'冻结字样',fontId:'font-no-longer-installed'}).fontId,'font-no-longer-installed');
});
test('legacy recipes normalize to the old exact face and explicit face ids remain primary',()=>{
  assert.equal(validateTextRecipe({content:'旧字样',fontFamily:'serif',weight:700}).fontId,'serif-bold');
  assert.equal(validateTextRecipe({content:'字样',fontId:'sans-regular',fontFamily:'serif',weight:700}).fontId,'sans-regular');
});
