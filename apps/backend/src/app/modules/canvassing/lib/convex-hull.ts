import type { LatLng } from '../types';

export const MIN_HULL_POINTS = 3;

/**
 * Convex hull (Andrew's monotone chain) of a set of lat/lng points — the honest
 * outer boundary of a turf's doors, used for the dashed coverage outline. Runs in
 * O(n log n); returns the input unchanged when there are fewer than three points.
 */
export function convexHull(points: LatLng[]): LatLng[] {
  if (points.length < MIN_HULL_POINTS) return points;
  const pts = [...points].sort((a, b) => a.lng - b.lng || a.lat - b.lat);
  const cross = (o: LatLng, a: LatLng, b: LatLng): number =>
    (a.lng - o.lng) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lng - o.lng);

  // One monotone-chain half; the caller feeds the points forwards then reversed.
  const half = (seq: LatLng[]): LatLng[] => {
    const acc: LatLng[] = [];
    for (const p of seq) {
      let a = acc[acc.length - 2];
      let b = acc[acc.length - 1];
      while (a && b && cross(a, b, p) <= 0) {
        acc.pop();
        a = acc[acc.length - 2];
        b = acc[acc.length - 1];
      }
      acc.push(p);
    }
    acc.pop(); // drop the shared endpoint
    return acc;
  };

  return half(pts).concat(half([...pts].reverse()));
}
