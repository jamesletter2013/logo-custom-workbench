import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {proposeProductRegions} from '../web/product-query-regions.js';

const screenshot = JSON.parse(await readFile(new URL('./fixtures/multi-product-chat-pixels.json', import.meta.url), 'utf8'));
const realPixels = () => ({width: screenshot.width, height: screenshot.height, data: new Uint8ClampedArray(Buffer.from(screenshot.rgba, 'base64'))});

function canvas(width = 100, height = 260) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  return {width, height, data};
}
function fill(image, box, rgba = [205, 205, 205, 255]) {
  for (let y = box.y; y < box.y + box.height; y++) for (let x = box.x; x < box.x + box.width; x++) {
    image.data.set(rgba, (y * image.width + x) * 4);
  }
  return image;
}
const twoCards = () => {
  const image = canvas();
  fill(image, {x: 0, y: 0, width: 97, height: 105}, [215, 215, 200, 255]);
  fill(image, {x: 0, y: 146, width: 97, height: 114});
  // A small chat bubble and sender text do not become product-card proposals.
  fill(image, {x: 0, y: 119, width: 16, height: 11}, [90, 90, 90, 255]);
  return image;
};

test('the user’s long chat screenshot proposes the complete bowl and plate cards separately', () => {
  const pixels = realPixels(), before = pixels.data.slice();
  const regions = proposeProductRegions(pixels, screenshot.originalWidth, screenshot.originalHeight);
  assert.equal(regions.length, 2);
  const [bowl, plate] = regions;
  assert.equal(bowl.x, 0); assert.equal(bowl.width, 634); assert.equal(bowl.y, 0);
  assert.ok(bowl.y + bowl.height >= 600, 'the bowl crop retains its bottom size/weight/capacity caption');
  assert.ok(bowl.y + bowl.height < 640, 'the separate chat message is outside the bowl crop');
  assert.ok(plate.y <= 818 && plate.y >= 780, 'the plate crop starts before its 8-inch heading');
  assert.equal(plate.y + plate.height, 1438, 'the plate image reaches the screenshot bottom');
  assert.ok(bowl.y + bowl.height < plate.y, 'a real chat separator remains between the cards');
  assert.deepEqual(pixels.data, before, 'the proposal never changes the source image');
});

test('proposals use supplied original dimensions rather than preview coordinates', () => {
  const image = twoCards(), preview = proposeProductRegions(image), scaled = proposeProductRegions(image, 1000, 2600);
  assert.equal(preview.length, 2);
  for (let index = 0; index < preview.length; index++) {
    assert.equal(scaled[index].x, 0);
    assert.equal(scaled[index].width, 1000);
    assert.equal(scaled[index].y, preview[index].y * 10);
    assert.equal(scaled[index].height, preview[index].height * 10);
  }
});

test('small white reflections inside an image card do not create extra products', () => {
  const image = twoCards();
  fill(image, {x: 0, y: 54, width: 100, height: 3}, [255, 255, 255, 255]);
  const regions = proposeProductRegions(image);
  assert.equal(regions.length, 2);
  assert.ok(regions[0].y + regions[0].height >= 105);
});

test('blank, uniform, noisy and single-card images have no speculative multiple-card split', () => {
  const white = canvas(), uniform = canvas(), noise = canvas(), oneCard = canvas();
  fill(uniform, {x: 0, y: 0, width: 100, height: 260});
  let seed = 73;
  for (let offset = 0; offset < noise.data.length; offset += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const value = seed % 210;
    noise.data.set([value, value, value, 255], offset);
  }
  fill(oneCard, {x: 0, y: 20, width: 97, height: 180});
  for (const image of [white, uniform, noise, oneCard]) assert.deepEqual(proposeProductRegions(image), []);
});

test('sparse chat fragments alone and dense content between cards cannot justify a split', () => {
  const bubbles = canvas();
  fill(bubbles, {x: 0, y: 0, width: 25, height: 105});
  fill(bubbles, {x: 0, y: 146, width: 25, height: 114});
  assert.deepEqual(proposeProductRegions(bubbles), []);
  const crowded = twoCards();
  fill(crowded, {x: 0, y: 105, width: 37, height: 41});
  assert.deepEqual(proposeProductRegions(crowded), [], 'a separator with too much content is not a confident chat gap');
});

test('transparent RGB content is treated as white rather than a hidden product card', () => {
  const image = canvas();
  fill(image, {x: 0, y: 0, width: 100, height: 105}, [0, 0, 0, 0]);
  fill(image, {x: 0, y: 146, width: 100, height: 114}, [0, 0, 0, 0]);
  assert.deepEqual(proposeProductRegions(image), []);
});

test('narrow strips, landscape images and malformed input do not produce product regions', () => {
  for (const image of [null, {}, {width: 100, height: 260, data: new Uint8ClampedArray(10)}, {width: 12, height: 260, data: []}]) {
    assert.deepEqual(proposeProductRegions(image), []);
  }
  const image = twoCards();
  for (const dimensions of [[0, 260], [100, NaN], [100, Infinity], [260, 100]]) {
    assert.deepEqual(proposeProductRegions(image, ...dimensions), []);
  }
});

test('very long screenshots keep bounded proposals and valid pixel coordinates', () => {
  const image = canvas(100, 1800);
  for (let index = 0; index < 12; index++) fill(image, {x: 0, y: index * 150, width: 97, height: 110});
  const regions = proposeProductRegions(image, 1000, 18000);
  assert.equal(regions.length, 10);
  for (let index = 0; index < regions.length; index++) {
    const region = regions[index];
    assert.equal(region.width, 1000);
    assert.ok(Number.isInteger(region.y) && Number.isInteger(region.height));
    assert.ok(region.y >= 0 && region.y + region.height <= 18000);
    if (index) assert.ok(regions[index - 1].y + regions[index - 1].height < region.y);
  }
});
