import { compactText, previewLengths, previewText } from './connector-preview';

describe('Connector preview limits', () => {
  it('keeps late previews readable in a full packet without splitting surrogate pairs', () => {
    const lengths = previewLengths(Array<string>(50).fill('x'.repeat(2000)));
    expect(lengths).toEqual(Array<number>(50).fill(240));
    expect(previewLengths(['hi', 'abc', 'abcdef'], 10)).toEqual([2, 3, 5]);
    expect(previewText('abc🌙', 4)).toBe('abc');
    expect(previewLengths(['', 'short', 'abc'], 0)).toEqual([0, 0, 0]);
  });

  it('caps UTF-8 bytes, not code units', () => {
    const sample = '汉'.repeat(170);
    expect(compactText(sample + '🌙')).toBe(sample);
    expect(compactText('x'.repeat(513))).toHaveLength(512);
    expect(compactText('hello')).toBe('hello');
  });
});
