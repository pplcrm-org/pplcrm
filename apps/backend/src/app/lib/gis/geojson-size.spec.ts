import { describe, expect, it } from 'vitest';

import { countPositions, measureGeoJson } from './geojson-size';

const measure = (text: string) => measureGeoJson(Buffer.from(text, 'utf8'));

describe('measureGeoJson', () => {
  it('counts the positions of an outline, with or without spaces and an elevation', () => {
    const ring = [
      [-76.1, 45],
      [0, -45.5, 12],
      [1, 1],
      [-76.1, 45],
    ];
    const text = { type: 'Polygon', coordinates: [ring] };
    expect(measure(JSON.stringify(text)).points).toBe(4);
    expect(measure(JSON.stringify(text, null, 2)).points).toBe(4);
    expect(measure(JSON.stringify(text, null, '\t')).values).toBe(measure(JSON.stringify(text)).values);
  });

  it('does not count what stands inside a text', () => {
    const properties = { NAME: 'North [1,2], [3,4] {5} "quoted" \\', note: '\\\\"[1,[2' };
    expect(measure(JSON.stringify({ properties }))).toEqual({ points: 0, values: 3 });
    expect(measure(JSON.stringify({ properties, point: [1, 2] }))).toEqual({ points: 1, values: 6 });
  });

  it('counts empty objects and lists, which take memory too', () => {
    expect(measure('[{},{},[],[]]')).toEqual({ points: 0, values: 8 });
    expect(measure('')).toEqual({ points: 0, values: 0 });
  });
});

describe('countPositions', () => {
  it('counts every ring of every part, and nothing in a value that is no list', () => {
    const ring = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ];
    expect(countPositions([ring, ring])).toBe(8);
    expect(countPositions([[ring], [ring, ring]])).toBe(12);
    expect(countPositions(null)).toBe(0);
    expect(countPositions([['x', 'y'], {}])).toBe(0);
  });
});
