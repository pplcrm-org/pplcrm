import { SentenceLabelPipe } from './sentence-label.pipe';

describe('SentenceLabelPipe', () => {
  const pipe = new SentenceLabelPipe();

  it('capitalizes the first letter only', () => {
    expect(pipe.transform('active')).toBe('Active');
  });

  it('turns underscores into spaces', () => {
    expect(pipe.transform('no_show')).toBe('No show');
  });

  it('returns an empty string when there is no value', () => {
    expect(pipe.transform(null)).toBe('');
    expect(pipe.transform(undefined)).toBe('');
  });
});
