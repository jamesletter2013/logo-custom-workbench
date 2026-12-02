import test from 'node:test';
import assert from 'node:assert/strict';
import {logoNameFromLines} from '../web/logo-name-ocr.js';

const line = (text, confidence, height) => ({text, confidence, height});

test('prominent lettering supplies the editable name and omits small romanization', () => {
  assert.equal(logoNameFromLines([line('· 郑 远 元', 85, 31), line('ZHENGYUANYUAN', 94, 10)]), '郑远元');
  assert.equal(logoNameFromLines([line('５２０   Bar', 86, 23)]), '520 Bar');
});

test('weak readings and generated IDs never become logo names', () => {
  assert.equal(logoNameFromLines([line('交还区', 20, 50), line('ee', 35, 12), line('4ddf1d5ae340163afe94e8e5f1b98d5e', 96, 25)]), '');
});
