/**
 * Positions at the "all" camera are a low-discrepancy, elliptical field.
 * Keep the central area for detailed meshes. Slot assignment uses the full
 * directory, not search order, status, the chosen agent or the active window.
 */
export const OVERVIEW_DISTANCE = 28;
export const HOME_DISTANCE = 14.52;
export const HALF_FOV = Math.tan((19 * Math.PI) / 180);
export type Slot = { x: number; y: number; z: number };

export function placeSatellites(ids: string[], aspect: number) {
  const slots = new Map<string, Slot>();
  const width = Math.min(3.1, aspect);
  const order = ids.slice().sort();
  const golden = Math.PI * (3 - Math.sqrt(5));
  // Even in the widest view keep a margin for halos, captions and the frame edge.
  const reach = OVERVIEW_DISTANCE * HALF_FOV * 0.92;
  for (let i = 0; i < order.length; i++) {
    const phase = (i + 0.5) * golden;
    const t = (i + 0.5) / order.length;
    const angle = phase + 0.025 * Math.sin(i * 1.67);
    const radius = Math.sqrt(0.142 + 0.858 * t);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    // Ease towards the corners of the viewport on the outer orbits.
    const correction = 1 / Math.pow(c ** 4 + s ** 4, 0.25);
    const r = radius * (1 + (correction - 1) * (0.16 + t * 0.84));
    const z = Math.sin(phase * 1.82) * 3.65 + Math.cos(3 * angle + 0.74) * 1.15;
    const distance = reach * r * (1 - z / OVERVIEW_DISTANCE);
    slots.set(order[i], { x: distance * width * c, y: distance * s, z });
  }
  return slots;
}
