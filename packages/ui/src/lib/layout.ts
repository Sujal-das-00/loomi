import dagre from '@dagrejs/dagre';
import type { Card, Scene, Wire } from './scene';

export interface Point {
  x: number;
  y: number;
}
export interface PlacedCard extends Card {
  /** Top-left corner and size of the card's bounding box on the canvas. */
  x: number;
  y: number;
  boxWidth: number;
  boxHeight: number;
}
export interface PlacedWire extends Wire {
  path: string;
  labelAt: Point;
  /** End point and direction in degrees, for the arrow head. */
  tip: Point & { angle: number };
}
export interface Placed {
  key: string;
  cards: PlacedCard[];
  wires: PlacedWire[];
  focus: string;
  width: number;
  height: number;
  iso: boolean;
  direction: 'LR' | 'TB';
  /** The canvas it was arranged for. */
  room: Room;
}

type Drawing = Omit<Placed, 'room'>;

const COS = Math.cos(Math.PI / 6);
const SIN = 0.5;
/** Floor coordinates to screen, looking down at a 30 degree isometric grid. */
const project = (p: Point): Point => ({ x: (p.x - p.y) * COS, y: (p.x + p.y) * SIN });
/** Stands a flat card up along the grid. */
export const ISO_MATRIX = `matrix(${COS.toFixed(4)}, -0.5, 0, 1, 0, 0)`;

const labelWidth = (label: string) => (label ? Math.min(label.length, 24) * 6.7 + 14 : 0);

export interface Room {
  width: number;
  height: number;
}

/** Card text cannot be read below this zoom. */
const LEGIBLE = 0.68;
const SIDE = 32;
const TOP = 60;
const BOTTOM = 70;

/** The opening camera: the whole drawing when that stays legible, otherwise starting at its focus. */
export function frame(placed: Drawing, room: Room): { x: number; y: number; zoom: number } {
  const width = room.width - SIDE * 2;
  const height = room.height - TOP - BOTTOM; // Clear of the title and the toolbar.
  const whole = Math.min(width / placed.width, height / placed.height);
  const zoom = Math.min(1.15, Math.max(LEGIBLE, whole));
  let x = (room.width - placed.width * zoom) / 2;
  let y = TOP + (height - placed.height * zoom) / 2;
  const c = placed.cards.find((card) => card.id === placed.focus) ?? placed.cards[0];
  if (c && whole < LEGIBLE) {
    const down = placed.direction === 'TB';
    if (placed.width * zoom > width) {
      const centred = (down ? room.width / 2 : room.width * 0.24) - (c.x + c.boxWidth / 2) * zoom;
      // No empty space on one side while cards are cut off on the other.
      const side = Math.min(SIDE, Math.max(8, (room.width - placed.width * zoom) / 2));
      x = Math.min(side, Math.max(room.width - side - placed.width * zoom, centred));
    }
    if (placed.height * zoom > height) {
      y = (down ? TOP + 24 : placed.iso ? TOP + (c.boxHeight * zoom) / 2 : room.height / 2) - (c.y + c.boxHeight / 2) * zoom;
    }
  }
  return { x, y, zoom };
}

/** How well the opening view explains the drawing: cards in sight, then size. */
function score(placed: Drawing, room: Room): number {
  const { x, y, zoom } = frame(placed, room);
  const seen = placed.cards.filter((c) => {
    const left = c.x * zoom + x;
    const top = c.y * zoom + y;
    return left >= 0 && top >= 0 && left + c.boxWidth * zoom <= room.width && top + c.boxHeight * zoom <= room.height;
  }).length;
  return (seen / placed.cards.length) * Math.min(1, zoom);
}

/** Long request paths open better top-down, wide call graphs left to right. */
export function place(scene: Scene, iso: boolean, room: Room): Placed {
  return { ...choose(scene, iso, room), room };
}

function choose(scene: Scene, iso: boolean, room: Room): Drawing {
  if (iso || scene.direction !== 'auto') return arrange(scene, iso, iso ? 'LR' : 'TB');
  const across = arrange(scene, false, 'LR');
  const down = arrange(scene, false, 'TB');
  // Left to right reads more naturally, so it wins close calls.
  return score(down, room) > score(across, room) * 1.1 ? down : across;
}

function arrange(scene: Scene, iso: boolean, direction: 'LR' | 'TB'): Drawing {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({
    rankdir: direction,
    nodesep: iso ? 70 : 26,
    edgesep: iso ? 30 : 16,
    ranksep: iso ? 90 : direction === 'LR' ? 44 : 34,
  });
  g.setDefaultEdgeLabel(() => ({}));
  // On the isometric floor a standing card is thin along the flow and wide across it.
  for (const c of scene.cards) g.setNode(c.id, iso ? { width: 30, height: c.width } : { width: c.width, height: c.height });
  const present = new Set(scene.cards.map((c) => c.id));
  const wires = scene.wires.filter((w) => present.has(w.source) && present.has(w.target) && w.source !== w.target);
  for (const w of wires) {
    g.setEdge(w.source, w.target, { width: iso ? (w.label ? 60 : 0) : labelWidth(w.label), height: w.label ? 22 : 0, labelpos: 'c' }, w.id);
  }
  dagre.layout(g);

  const cards = scene.cards.map((c): PlacedCard => {
    const at = g.node(c.id) as Point;
    if (!iso) return { ...c, x: at.x - c.width / 2, y: at.y - c.height / 2, boxWidth: c.width, boxHeight: c.height };
    const corner = project({ x: at.x, y: at.y + c.width / 2 });
    const rise = c.width * SIN;
    return { ...c, x: corner.x, y: corner.y - c.height - rise, boxWidth: c.width * COS, boxHeight: c.height + rise };
  });
  const byId = new Map(cards.map((c) => [c.id, c]));

  const placed = wires.map((w): PlacedWire => {
    const e = g.edge({ v: w.source, w: w.target, name: w.id }) as { points: Point[]; x?: number; y?: number };
    const mid = e.points[Math.floor(e.points.length / 2)]!;
    const label = e.x === undefined || e.y === undefined ? mid : { x: e.x, y: e.y };
    if (!iso) {
      attachToSides(e.points, byId.get(w.source)!, byId.get(w.target)!, direction);
      const path = curve(e.points, direction);
      const end = e.points.at(-1)!;
      const before = e.points.at(-2)!;
      const back = direction === 'LR' ? end.x < before.x : end.y < before.y;
      const angle = direction === 'LR' ? (back ? 180 : 0) : back ? -90 : 90;
      return { ...w, path, labelAt: label, tip: { ...end, angle } };
    }
    const lift = (p: Point): Point => ({ x: p.x, y: p.y - 27 }); // Half a card above the floor.
    const target = byId.get(w.target)!;
    const line = clipToCard(gridSteps(e.points).map(project).map(lift), target);
    const end = line.at(-1)!;
    const before = line.at(-2) ?? end;
    const angle = (Math.atan2(end.y - before.y, end.x - before.x) * 180) / Math.PI;
    return { ...w, path: rounded(line, 14), labelAt: lift(project(label)), tip: { ...end, angle } };
  });

  // Shift everything so the drawing starts at 0,0.
  const minX = Math.min(...cards.map((c) => c.x), 0) - 0;
  const minY = Math.min(...cards.map((c) => c.y), 0) - 0;
  const width = Math.max(...cards.map((c) => c.x + c.boxWidth), 1) - minX;
  const height = Math.max(...cards.map((c) => c.y + c.boxHeight), 1) - minY;
  if (minX || minY) {
    for (const c of cards) {
      c.x -= minX;
      c.y -= minY;
    }
    for (const w of placed) {
      w.path = shift(w.path, -minX, -minY);
      w.labelAt = { x: w.labelAt.x - minX, y: w.labelAt.y - minY };
      w.tip = { x: w.tip.x - minX, y: w.tip.y - minY, angle: w.tip.angle };
    }
  }
  return { key: `${scene.key}:${iso}:${direction}`, cards, wires: placed, focus: scene.focus, width, height, iso, direction };
}

const n = (v: number) => Math.round(v * 10) / 10;

/** Dagre may leave a card through its corner; the middle of the facing side reads better. */
function attachToSides(points: Point[], from: PlacedCard, to: PlacedCard, direction: 'LR' | 'TB') {
  const start = direction === 'LR' ? { x: from.x + from.boxWidth, y: from.y + from.boxHeight / 2 } : { x: from.x + from.boxWidth / 2, y: from.y + from.boxHeight };
  const end = direction === 'LR' ? { x: to.x, y: to.y + to.boxHeight / 2 } : { x: to.x + to.boxWidth / 2, y: to.y };
  const forward = direction === 'LR' ? end.x > start.x : end.y > start.y;
  if (!forward) return; // Loops back; dagre's own route is clearer.
  points[0] = start;
  points[points.length - 1] = end;
}

/** S-curves through dagre's waypoints, which already steer around other cards. */
function curve(points: Point[], direction: 'LR' | 'TB'): string {
  let d = `M${n(points[0]!.x)},${n(points[0]!.y)}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (direction === 'LR') {
      const m = (a.x + b.x) / 2;
      d += ` C${n(m)},${n(a.y)} ${n(m)},${n(b.y)} ${n(b.x)},${n(b.y)}`;
    } else {
      const m = (a.y + b.y) / 2;
      d += ` C${n(a.x)},${n(m)} ${n(b.x)},${n(m)} ${n(b.x)},${n(b.y)}`;
    }
  }
  return d;
}

/** Follows the grid lines: along, across, along. */
function gridSteps(points: Point[]): Point[] {
  const start = points[0]!;
  const end = points.at(-1)!;
  const out = [start];
  const inner = points.length > 3 ? points.slice(1, -1) : [];
  let at = start;
  for (const p of [...inner, end]) {
    if (Math.abs(p.y - at.y) > 1) {
      const m = (at.x + p.x) / 2;
      out.push({ x: m, y: at.y }, { x: m, y: p.y });
    }
    out.push(p);
    at = p;
  }
  return out;
}

/** Stops the line where it would slide behind the target card. */
function clipToCard(line: Point[], card: PlacedCard): Point[] {
  const inside = (p: Point) => {
    const across = (p.x - card.x) / COS;
    const top = card.y + card.width * SIN - across * SIN;
    return across >= -4 && across <= card.width + 4 && p.y >= top - 4 && p.y <= top + card.height + 4;
  };
  const out = [...line];
  while (out.length > 2 && inside(out.at(-2)!)) out.pop();
  const b = out.at(-1)!;
  const a = out.at(-2)!;
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2);
  for (let i = steps; i > 0; i--) {
    const p = { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps };
    if (!inside(p)) {
      out[out.length - 1] = p;
      return out;
    }
  }
  return out;
}

function rounded(points: Point[], radius: number): string {
  let d = `M${n(points[0]!.x)},${n(points[0]!.y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1]!, points[i]!, points[i + 1]!];
    const before = Math.hypot(b.x - a.x, b.y - a.y);
    const after = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, before / 2, after / 2);
    if (r < 0.5) continue;
    const p = { x: b.x - ((b.x - a.x) * r) / before, y: b.y - ((b.y - a.y) * r) / before };
    const q = { x: b.x + ((c.x - b.x) * r) / after, y: b.y + ((c.y - b.y) * r) / after };
    d += ` L${n(p.x)},${n(p.y)} Q${n(b.x)},${n(b.y)} ${n(q.x)},${n(q.y)}`;
  }
  const last = points.at(-1)!;
  return `${d} L${n(last.x)},${n(last.y)}`;
}

const shift = (path: string, dx: number, dy: number) =>
  path.replace(/(-?[\d.]+),(-?[\d.]+)/g, (_, x, y) => `${n(Number(x) + dx)},${n(Number(y) + dy)}`);
