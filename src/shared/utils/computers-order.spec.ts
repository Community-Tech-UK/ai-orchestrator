import { describe, expect, it } from 'vitest';
import { orderComputers, ownTestMachines } from './computers-order';

const node = (id: string, name = id) => ({ id, name });

describe('orderComputers', () => {
  it('puts saved computers first in the saved order, then the rest in the order given', () => {
    const ordered = orderComputers([node('a'), node('b'), node('c'), node('d')], [{ id: 'c' }, { id: 'a' }]);
    expect(ordered.map(entry => entry.id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('ignores a saved choice for a computer that is no longer paired', () => {
    expect(orderComputers([node('a')], [{ id: 'gone' }, { id: 'a' }]).map(entry => entry.id)).toEqual(['a']);
  });
});

describe('ownTestMachines', () => {
  it('keeps test machines separate when either side of the pairing is ambiguous', () => {
    const first = node('one', 'pc');
    const second = node('two', 'pc');
    expect(ownTestMachines([first, second], [{ nodeName: 'pc' }]).size).toBe(0);
    expect(ownTestMachines([first], [{ nodeName: 'pc' }, { nodeName: 'pc' }]).size).toBe(0);
    const owned = ownTestMachines([first], [{ nodeName: 'pc' }, { nodeName: null }, { nodeName: 'nobody' }]);
    expect([...owned.keys()]).toEqual([first]);
  });
});
