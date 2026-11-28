import assert from 'node:assert/strict';
import test from 'node:test';
import { isLostReporter } from './matches.js';

test('only the lost-report owner is treated as a match participant', () => {
  const match = {
    lostItem: { postedBy: { _id: 'lost-owner' } },
    foundItem: { postedBy: { _id: 'found-owner' } }
  };

  assert.equal(isLostReporter(match, 'lost-owner'), true);
  assert.equal(isLostReporter(match, 'found-owner'), false);
  assert.equal(isLostReporter(match, 'other-user'), false);
});
