import { describe, expect, it } from 'vitest';

import {
  AddDrawnBoundarySetObj,
  UploadBoundarySetObj,
  boundaryBBoxOf,
  boundaryGeometrySchema,
  boundaryPositionSchema,
  countBoundaryVertices,
  isBoundaryGeometry,
} from './boundaries.schema';

// G4-5: a map stored with the province of the other country is never found when turfs are cut.
describe('the province or state of a new map', () => {
  const map = { label: 'Wards', role: 'seat_area' };
  const schemas = {
    drawn: (value: object) => AddDrawnBoundarySetObj.safeParse({ ...map, ...value }),
    uploaded: (value: object) => UploadBoundarySetObj.safeParse({ ...map, file_id: '1', name_property: 'N', ...value }),
  };

  it.each(['drawn', 'uploaded'] as const)('belongs to the country of a %s map', (kind) => {
    const accepts = (value: object) => schemas[kind](value).success;
    expect(accepts({ jurisdiction: 'ca_municipal', region: 'ON' })).toBe(true);
    expect(accepts({ jurisdiction: 'us_local', region: 'OH' })).toBe(true);
    expect(accepts({ jurisdiction: 'us_local', region: null })).toBe(true);
    expect(accepts({ jurisdiction: 'other' })).toBe(true);
    expect(accepts({ jurisdiction: 'us_local', region: 'ON' })).toBe(false);
    expect(accepts({ jurisdiction: 'ca_provincial', region: 'OH' })).toBe(false);
    expect(accepts({ jurisdiction: 'other', region: 'ON' })).toBe(false);
  });
});

/**
 * GeoJSON positions may carry a third elevation element (RFC 7946 §3.1.1), and QGIS/KML exports
 * routinely write `[lng, lat, 0]`. These tests pin that such files parse, and that the third
 * element never leaks into anything computed from the geometry — only indices 0 and 1 are read.
 */
describe('boundaryPositionSchema', () => {
  it('accepts a plain [lng, lat] position', () => {
    expect(boundaryPositionSchema.safeParse([-75.7, 45.4]).success).toBe(true);
  });

  it('accepts a position with a third elevation element', () => {
    expect(boundaryPositionSchema.safeParse([-75.7, 45.4, 0]).success).toBe(true);
  });

  it('rejects a lone number and a non-numeric elevation', () => {
    expect(boundaryPositionSchema.safeParse([-75.7]).success).toBe(false);
    expect(boundaryPositionSchema.safeParse([-75.7, 45.4, 'sea level']).success).toBe(false);
  });

  it('still enforces the longitude and latitude ranges', () => {
    expect(boundaryPositionSchema.safeParse([-181, 45.4, 0]).success).toBe(false);
    expect(boundaryPositionSchema.safeParse([-75.7, 91, 0]).success).toBe(false);
  });
});

describe('boundaryGeometrySchema with elevation elements', () => {
  const elevatedSquare = {
    type: 'Polygon',
    coordinates: [
      [
        [-76, 45, 0],
        [-75, 45, 0],
        [-75, 46, 0],
        [-76, 46, 0],
        [-76, 45, 0],
      ],
    ],
  };

  it('parses a Polygon whose positions carry [lng, lat, 0]', () => {
    const parsed = boundaryGeometrySchema.safeParse(elevatedSquare);
    expect(parsed.success).toBe(true);
  });

  it('computes the bbox from indices 0 and 1 only', () => {
    const parsed = boundaryGeometrySchema.parse(elevatedSquare);
    expect(boundaryBBoxOf(parsed)).toEqual([-76, 45, -75, 46]);
  });

  it('counts vertices of an elevated ring the same as a flat one', () => {
    const parsed = boundaryGeometrySchema.parse(elevatedSquare);
    expect(countBoundaryVertices(parsed)).toBe(5);
  });

  it('recognises an outline and refuses anything else', () => {
    expect(isBoundaryGeometry(elevatedSquare)).toBe(true);
    expect(isBoundaryGeometry({ type: 'Point', coordinates: [-76, 45] })).toBe(false);
    expect(isBoundaryGeometry(null)).toBe(false);
  });
});
