import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareConfirmationDraft, recordPreparedConfirmation} from '../web/order-core.js';

test('截图订单自动准备确认资料，不因此记录客户已确认', () => {
  const project = {revision:6,orderNo:'261201-123456789012345',customerName:'张**',note:'加logo，白色盘子不发货',orderDetails:'数量：6件',confirmed:null};
  const draft = prepareConfirmationDraft(project);
  assert.equal(draft.person, '张**');
  assert.equal(draft.orderNo, project.orderNo);
  assert.match(draft.note, /白色盘子不发货/);
  assert.match(draft.note, /数量：6件/);
  assert.equal(project.confirmed, null);
  assert.equal(draft.at, undefined);
});

test('点击记录当前版本，包含最新备注，不沿用旧草稿或声称已核对实物尺寸', () => {
  const project = {revision:8,orderNo:'TEST-001',customerName:'测试客户',note:'修改后的备注',confirmationDraft:{revision:7,note:'旧备注'}};
  const record = recordPreparedConfirmation(project, '2026-12-01T01:00:00Z');
  assert.equal(record.revision, 8);
  assert.equal(record.at, '2026-12-01T01:00:00Z');
  assert.equal(record.source, 'operator-click');
  assert.match(record.note, /修改后的备注/);
  assert.doesNotMatch(record.note, /旧备注/);
  assert.equal(record.sizeReviewed, false);
});
