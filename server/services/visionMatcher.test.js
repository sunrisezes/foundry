import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import test from 'node:test';

process.env.RENDER = 'true';
delete process.env.VISION_OFFLINE;
const {
  areItemsCompatible,
  areItemsFromDifferentReporters,
  extractEmbedding,
  cosineSimilarity,
  scoreItemPair
} = await import('./visionMatcher.js');

test('uses the lightweight Render descriptor, which is deterministic and normalized', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'campus-vision-'));
  try {
    const imagePath = path.join(directory, 'item.png');
    await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 3,
        background: { r: 190, g: 70, b: 35 }
      }
    }).png().toFile(imagePath);

    const first = await extractEmbedding(imagePath);
    const second = await extractEmbedding(imagePath);
    assert.equal(first.length, 160);
    assert.ok(first.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...first) - 1) < 1e-6);
    assert.deepEqual(first, second);
    assert.equal(cosineSimilarity(first, second), 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('cosine similarity is normalized into a bounded score', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0.5);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), 0);
  assert.equal(cosineSimilarity([1], [1, 0]), 0);
});

test('scores a manually linked claim using the same weighted match factors', () => {
  const scores = scoreItemPair(
    { embedding: [1, 0], locationTag: 'Library', category: 'Keys', itemDate: '2026-01-01' },
    { embedding: [0, 1], locationTag: 'Other', category: 'Other', itemDate: '2026-01-01' }
  );
  assert.equal(scores.visualScore, 0.5);
  assert.equal(scores.locationScore, 0.2);
  assert.equal(scores.categoryScore, 0.5);
  assert.ok(Math.abs(scores.totalScore - 0.425) < 1e-12);
});

test('does not match lost and found reports from the same reporter', () => {
  assert.equal(areItemsFromDifferentReporters(
    { postedBy: 'lost-owner' },
    { postedBy: 'found-owner' }
  ), true);
  assert.equal(areItemsFromDifferentReporters(
    { postedBy: { _id: 'same-owner' } },
    { postedBy: 'same-owner' }
  ), false);
});

test('rejects cross-category visual matches without shared identifying words', () => {
  assert.equal(areItemsCompatible(
    { category: 'ID & Cards', title: 'rtx', description: 'rtx color' },
    { category: 'Other', title: 'shoes', description: 'red shoes' },
    0.93
  ), false);
  assert.equal(areItemsCompatible(
    { category: 'ID & Cards', title: 'rtx', description: 'rtx color' },
    { category: 'Other', title: 'rtx', description: 'graphics card' }
  ), true);
});

test('rejects same-category false positives unless image or text evidence is strong', () => {
  assert.equal(areItemsCompatible(
    { category: 'Other', title: 'watch', description: 'titan dial' },
    { category: 'Other', title: 'shoe', description: 'red sneaker' },
    0.922
  ), false);
  assert.equal(areItemsCompatible(
    { category: 'Other', title: 'shoes', description: 'red shoes' },
    { category: 'Other', title: 'shoe', description: 'red sneaker' },
    0.93
  ), true);
  assert.equal(areItemsCompatible(
    { category: 'Other', title: 'unknown item', description: '' },
    { category: 'Other', title: 'unidentified item', description: '' },
    0.99
  ), true);
});
