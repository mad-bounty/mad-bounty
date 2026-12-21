import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryData } from '../src/chain/delivery';
import { stringToHex } from 'viem';
test('never silently publish or silently send only a hash', () => {
  const raw = '{"id":5,"url":"https://example.org"}';
  assert.throws(() => deliveryData(5n, raw));
  assert.throws(() => deliveryData(6n, 'public:' + raw));
  assert.ok(deliveryData(5n, 'public:' + raw).endsWith(stringToHex('MADBEVID1' + raw).slice(2)));
  assert.equal(deliveryData(5n, 'external:' + raw).length, 138);
});
