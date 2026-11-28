import assert from 'node:assert/strict';
import test from 'node:test';
import { publishMatchUpdates, subscribeToMatchUpdates } from './matchEvents.js';

function createResponse() {
  const listeners = new Map();
  return {
    destroyed: false,
    writableEnded: false,
    writes: [],
    write(message) { this.writes.push(message); },
    once(event, callback) { listeners.set(event, callback); },
    close() { listeners.get('close')?.(); }
  };
}

test('publishes match updates to connected clients and removes closed clients', () => {
  const first = createResponse();
  const second = createResponse();
  const unsubscribeFirst = subscribeToMatchUpdates(first);
  subscribeToMatchUpdates(second);

  publishMatchUpdates();
  assert.deepEqual(first.writes, ['event: matches-updated\ndata: {}\n\n']);
  assert.deepEqual(second.writes, ['event: matches-updated\ndata: {}\n\n']);

  unsubscribeFirst();
  publishMatchUpdates();
  assert.equal(first.writes.length, 1);
  assert.equal(second.writes.length, 2);
  second.close();
  publishMatchUpdates();
  assert.equal(second.writes.length, 2);
});
