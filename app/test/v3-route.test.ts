// PURE: v3 preview routes never carry a deployment; legacy routes are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHashRoute } from '../src/model/version';

test('v3 routes parse and legacy routes are unchanged', () => {
  assert.deepEqual(parseHashRoute('#/'), { name: 'browse' });
  assert.deepEqual(parseHashRoute('#/bounty/12'), { name: 'bounty', id: 12n, version: 1 });
  assert.deepEqual(parseHashRoute('#/v2/bounty/12'), { name: 'bounty', id: 12n, version: 2 });
  assert.deepEqual(parseHashRoute('#/v3'), { name: 'v3' });
  assert.deepEqual(parseHashRoute('#/v3/'), { name: 'v3' });
  assert.deepEqual(parseHashRoute('#/v3/bounty/4'), { name: 'v3bounty', id: 4n });
  assert.deepEqual(parseHashRoute('#/v3?core=0x1234'), { name: 'v3' });
  assert.equal(parseHashRoute('#/v3/bounty/4/extra').name, 'notfound');
  assert.equal(parseHashRoute('#/v3/bounty/abc').name, 'notfound');
  assert.equal(parseHashRoute('#/v3/core/0x1234').name, 'notfound');
});
