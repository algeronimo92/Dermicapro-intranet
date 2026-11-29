import { replayMismatch, sameLines } from '../requestReplay';

describe('sameLines', () => {
  it('mismas líneas en otro orden son el mismo envío', () => {
    expect(sameLines(
      [{ productId: 'a', value: '1' }, { productId: 'b', value: '2' }],
      [{ productId: 'b', value: '2' }, { productId: 'a', value: '1' }],
    )).toBe(true);
  });

  it('otra cantidad, un producto de más o de menos es otro envío', () => {
    const stored = [{ productId: 'a', value: '1' }];
    expect(sameLines(stored, [{ productId: 'a', value: '2' }])).toBe(false);
    expect(sameLines(stored, [...stored, { productId: 'b', value: '1' }])).toBe(false);
    expect(sameLines(stored, [])).toBe(false);
  });
});

describe('replayMismatch', () => {
  it('dice qué pasó y a qué registro ir', () => {
    expect(replayMismatch('compra', 'x')).toEqual(expect.objectContaining({ existingId: 'x', replayMismatch: true }));
    expect(replayMismatch('compra', 'x').error).toMatch(/no se guardó/);
  });
});
