import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileFormula, evalFormula, normalizeValue, addDays, today, matchFilter } from '../public/js/shared.js';

test('formula and value rules', () => {
  const c = [{ id: 'n', type: 'number', title: 'N', settings: {} }], it = { name: 'x', vals: { n: 12 } }, f = (s) => evalFormula({ settings: { formula: s } }, it, c);
  assert.equal(f('({N} + 3) * 2 - 10 / 4'), 27.5); assert.equal(f('10 - 3 - 2'), 5); assert.equal(f('IF({N} > 10, "Large", "Small")'), 'Large'); assert.equal(f('ROUND({N} / 7, 2)'), 1.71); assert.equal(f('DAYS("2026-03-01", "2026-02-27")'), 2); assert.equal(f('{N} / 0'), 0); assert.match(f('{Missing}'), /No column/);
  for (const bad of ['1 +', 'constructor()', '(1', '1 1']) assert.throws(() => compileFormula(bad));
  assert.throws(() => normalizeValue({ type: 'link', settings: {} }, 'javascript:alert(1)')); assert.deepEqual(normalizeValue({ type: 'timeline' }, { from: '2026-02-02', to: '2026-01-01' }), { from: '2026-01-01', to: '2026-02-02' });
  assert.equal(matchFilter({ col: 'd', op: 'range', val: 'overdue' }, { vals: { d: addDays(today(), -1) } }, [{ id: 'd', type: 'date' }], {}), true);
});
