// Pure gesture maths for hand tracking. No React, no DOM, no MediaPipe imports,
// so every function here can be unit-tested with plain arrays of points.
//
// Coordinate system (straight from MediaPipe):
//   - Landmarks are normalised 0..1 in the RAW camera image (NOT mirrored).
//   - x grows toward the camera's right, which is the USER's left.
//   - y grows downward.
// The preview is mirrored with CSS only, so the maths always uses raw coordinates.

import type { Shape, Vec3 } from "@/lib/geometry";

export type Point = { x: number; y: number };
export type Landmark = Point & { z?: number };
export type Hand = Landmark[]; // 21 landmarks per hand

// Landmark indices we use (MediaPipe hand model).
export const LM = {
  WRIST: 0,
  THUMB_IP: 3, // thumb middle joint
  THUMB_TIP: 4,
  INDEX_DIP: 7, // index joint just below the tip
  INDEX_TIP: 8,
  MIDDLE_MCP: 9, // middle-finger knuckle
} as const;

// Which gesture means "grab":
//   "pinch": thumb + index together (default)
//   "fist":  close your hand; far more reliable when fingertips are hidden from the camera
export const GRAB_MODE: "pinch" | "fist" = "pinch";

// Pinch thresholds, as a fraction of hand size. Starting guesses: tune these on stage.
// Start < release is the hysteresis: you must close tighter to start a pinch than
// you need to stay inside to keep it, so a hand hovering near the line doesn't flicker.
// 2D ratio (thumb-index gap / hand size). The live value is drawn on the preview: tune from it.
export const PINCH_START = 0.3;
export const PINCH_RELEASE = 0.7; // generous: motion blur pushes the number up mid-drag

// A pinch only ends after this many bad frames IN A ROW (~30 fps, so 4 = ~0.13 s).
// One noisy frame (white shirt, motion blur) can no longer drop the pinch.
export const PINCH_RELEASE_FRAMES = 6;

// If a hand vanishes for a moment, remember it (and its pinch) for this many frames.
export const HAND_LOST_FRAMES = 15; // ~0.5 s

// Max wrist movement between frames (in frame widths) to count as "the same hand".
export const MATCH_MAX_DIST = 0.35;

// A brand-new hand must be seen this many frames before it may pinch (blocks ghost hands).
export const NEW_HAND_FRAMES = 3;

// Two-hand pan: ignore midpoint movement under this per frame (frame widths).
export const PAN_DEAD_ZONE = 0.0025;

/** Two-hand pan step from the midpoint between the hands, mirrored like rotate (dx > 0 = right). */
export function panDelta(prev: Point, curr: Point, deadZone = PAN_DEAD_ZONE): { dx: number; dy: number } {
  const dx = -(curr.x - prev.x);
  const dy = curr.y - prev.y;
  const mag = Math.hypot(dx, dy);
  if (mag <= deadZone) return { dx: 0, dy: 0 };
  const k = (mag - deadZone) / mag;
  return { dx: dx * k, dy: dy * k };
}

// Rotation tuning.
export const ROTATE_SWEEP_RADIANS = Math.PI * 3; // a third of the frame width of hand travel = half a turn
export const ROTATE_DEAD_ZONE = 0.0008; // tiny: the 6-frame average already removes jitter, so slow moves still count
// Direction flips. Set to false to un-flip one axis if it feels backwards on stage.
export const INVERT_X = true; // left/right
export const INVERT_Y = true; // up/down

// Zoom tuning.
export const ZOOM_DEAD_ZONE = 0.004; // ignore per-frame size changes under 0.4%
export const ZOOM_MAX_STEP = 1.15; // clamp: never more than 15% zoom in one frame

// Smoothing window (frames).
export const SMOOTH_FRAMES = 6;

/**
 * Distance between two points. `aspect` = videoWidth / videoHeight.
 * x is normalised by width and y by height, so on a 640x480 camera one unit of x
 * is longer than one unit of y. Multiplying x by aspect puts both in "frame heights".
 */
export function distance(a: Point, b: Point, aspect = 1): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/** Hand size = wrist to middle knuckle. It barely changes when fingers move. */
export function handSize(hand: Hand, aspect = 1): number {
  return distance(hand[LM.WRIST], hand[LM.MIDDLE_MCP], aspect);
}

/**
 * Thumb-to-index gap divided by hand size.
 * Dividing makes it distance-independent: near the camera both numbers grow,
 * far away both shrink, and the ratio stays the same.
 * Roughly 0.1–0.2 when pinched, 0.8+ when open.
 */
export function pinchRatio(hand: Hand, aspect = 1): number {
  const size = handSize(hand, aspect);
  if (size === 0) return Infinity;
  // Closest of three pairs: when the camera can't see the tips and MediaPipe
  // misplaces one of them, a neighbouring joint still shows the fingers are together.
  const gap = Math.min(
    distance(hand[LM.THUMB_TIP], hand[LM.INDEX_TIP], aspect),
    distance(hand[LM.THUMB_TIP], hand[LM.INDEX_DIP], aspect),
    distance(hand[LM.THUMB_IP], hand[LM.INDEX_TIP], aspect),
  );
  return gap / size;
}

/**
 * Fist reading on the same 0..1 scale as the pinch ratio, so the same thresholds work.
 * A finger counts as curled when its tip is closer to the wrist than its middle joint.
 *   4 curled -> 0.00   3 -> 0.25   2 -> 0.50   1 -> 0.75   0 (open) -> 1.00
 * With START 0.3 / RELEASE 0.7: grab starts at 3+ curled, ends at 1 or fewer.
 */
export function fistRatio(hand: Hand, aspect = 1): number {
  const fingers: [number, number][] = [
    [8, 6], // index tip, index middle joint
    [12, 10], // middle
    [16, 14], // ring
    [20, 18], // pinky
  ];
  const w = hand[LM.WRIST];
  let curled = 0;
  for (const [tip, pip] of fingers) {
    if (distance(hand[tip], w, aspect) < distance(hand[pip], w, aspect)) curled += 1;
  }
  return 1 - curled / 4;
}

/** The grab reading for the current GRAB_MODE. Lower = more grabbed. */
export function grabRatio(hand: Hand, aspect = 1): number {
  return GRAB_MODE === "fist" ? fistRatio(hand, aspect) : pinchRatio(hand, aspect);
}

/**
 * Pinch detection with hysteresis. Pass whether this hand was pinching last frame.
 *   not pinching -> pinching  only when ratio drops below PINCH_START
 *   pinching -> not pinching  only when ratio rises above PINCH_RELEASE
 */
export function isPinching(
  hand: Hand,
  wasPinching: boolean,
  aspect = 1,
  start = PINCH_START,
  release = PINCH_RELEASE,
): boolean {
  const r = pinchRatio(hand, aspect);
  return wasPinching ? r < release : r < start;
}

/** 3D distance. Used with MediaPipe world landmarks (real metres, centred on the hand). */
export function distance3(a: Landmark, b: Landmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
}

/**
 * Pinch ratio in 3D: thumb-index gap / wrist-to-knuckle, both in metres.
 * A flat 2D measurement changes when the hand tilts (fingers that touch can look
 * apart from the camera's angle). The 3D one doesn't.
 */
export function pinchRatio3D(world: Hand): number {
  const size = distance3(world[LM.WRIST], world[LM.MIDDLE_MCP]);
  if (size === 0) return Infinity;
  return distance3(world[LM.THUMB_TIP], world[LM.INDEX_TIP]) / size;
}

/** Pinch memory for one hand. offFrames = consecutive frames the ratio said "released". */
export type PinchState = { pinching: boolean; offFrames: number };
export const NO_PINCH: PinchState = { pinching: false, offFrames: 0 };

/**
 * One frame of pinch logic, with hysteresis AND a release delay:
 *   not pinching -> starts immediately when ratio < start
 *   pinching     -> stays while ratio < release
 *                -> ends only after `releaseFrames` bad frames in a row
 */
export function updatePinch(
  prev: PinchState,
  ratio: number,
  start = PINCH_START,
  release = PINCH_RELEASE,
  releaseFrames = PINCH_RELEASE_FRAMES,
): PinchState {
  if (!prev.pinching) return ratio < start ? { pinching: true, offFrames: 0 } : NO_PINCH;
  if (ratio < release) return { pinching: true, offFrames: 0 };
  const off = prev.offFrames + 1;
  return off >= releaseFrames ? NO_PINCH : { pinching: true, offFrames: off };
}

/**
 * Follow hands by position instead of MediaPipe's Left/Right label (which flips
 * when a hand crosses in front of the body). Each new wrist is paired with the
 * closest previous wrist, closest pairs first. Returns the matched previous index
 * for each new wrist, or -1 if it's a new hand.
 */
export function matchHands(prev: Point[], curr: Point[], maxDist = MATCH_MAX_DIST): number[] {
  const pairs: { p: number; c: number; d: number }[] = [];
  prev.forEach((pp, p) =>
    curr.forEach((cc, c) => {
      const d = distance(pp, cc);
      if (d <= maxDist) pairs.push({ p, c, d });
    }),
  );
  pairs.sort((a, b) => a.d - b.d);
  const out = curr.map(() => -1);
  const usedPrev = new Set<number>();
  for (const { p, c } of pairs) {
    if (out[c] !== -1 || usedPrev.has(p)) continue;
    out[c] = p;
    usedPrev.add(p);
  }
  return out;
}

/** The point we track while pinching: midway between thumb tip and index tip. */
/**
 * Where the hand is AIMING: the index-finger knuckle. Unlike the fingertips it doesn't
 * move when you close a pinch, so the cursor stays on target as you pinch, and closing
 * your fingers doesn't nudge the camera.
 */
export function aimPoint(hand: Hand): Point {
  if (GRAB_MODE === "fist") return { x: hand[LM.MIDDLE_MCP].x, y: hand[LM.MIDDLE_MCP].y };
  const k = hand[5]; // index knuckle (MCP)
  return { x: k.x, y: k.y };
}

// Camera rotation only starts once the pinched hand has moved this far (frame widths)
// from where the pinch began. Like a mouse: a press that doesn't move isn't a drag.
export const ROTATE_START_DIST = 0.025;

export function pinchPoint(hand: Hand): Point {
  if (GRAB_MODE === "fist") return { x: hand[LM.MIDDLE_MCP].x, y: hand[LM.MIDDLE_MCP].y };
  const a = hand[LM.THUMB_TIP];
  const b = hand[LM.INDEX_TIP];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Append a point and keep only the last `size` points. Returns a new array. */
export function pushWindow(buf: Point[], p: Point, size = SMOOTH_FRAMES): Point[] {
  const next = [...buf, p];
  return next.length > size ? next.slice(next.length - size) : next;
}

/** Average of the points: a moving average that removes landmark jitter. */
export function averagePoints(points: Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

/**
 * Turn movement of the (smoothed) pinch point between two frames into radians.
 *
 * Direction convention, matching a mouse drag on the mirrored preview:
 *   dx > 0  hand moved to the user's right (raw x DEcreased, hence the minus sign)
 *   dy > 0  hand moved down
 *
 * Dead zone: if the hand moved less than `deadZone` this frame, return zero.
 * Above it we subtract the dead zone instead of passing the full value through,
 * so output ramps up from 0 with no jump at the threshold.
 */
export function rotateDelta(
  prev: Point,
  curr: Point,
  sweep = ROTATE_SWEEP_RADIANS,
  deadZone = ROTATE_DEAD_ZONE,
): { dx: number; dy: number } {
  const mx = -(curr.x - prev.x); // un-mirror
  const my = curr.y - prev.y;
  const mag = Math.hypot(mx, my);
  if (mag <= deadZone) return { dx: 0, dy: 0 };
  const k = (mag - deadZone) / mag;
  const sx = INVERT_X ? -1 : 1;
  const sy = INVERT_Y ? -1 : 1;
  return { dx: sx * mx * k * sweep, dy: sy * my * k * sweep };
}

/**
 * Two-hand zoom. factor = current gap between the two pinch points / last frame's gap.
 *   hands moving apart  -> factor > 1 -> zoom in   (like spreading fingers on a phone)
 *   hands moving closer -> factor < 1 -> zoom out
 * Dead zone: changes under ZOOM_DEAD_ZONE return exactly 1 (no change), so the
 * model doesn't breathe in and out while you hold still.
 * Clamp: one bad frame (MediaPipe briefly misplacing a hand) can't slam the camera.
 */
export function zoomFactor(
  prevGap: number,
  currGap: number,
  deadZone = ZOOM_DEAD_ZONE,
  maxStep = ZOOM_MAX_STEP,
): number {
  if (prevGap <= 0 || currGap <= 0) return 1;
  const f = currGap / prevGap;
  if (Math.abs(f - 1) <= deadZone) return 1;
  return Math.min(maxStep, Math.max(1 / maxStep, f));
}

// ---------- Hand editing (grab a shape, resize it with two hands) ----------

// Master switch. false = hands only move the camera, exactly like before.
export const HAND_EDIT = true;

// Cursor sensitivity. The middle (1 - 2 x margin) of the camera frame maps to the whole
// viewport: 0.28 -> the middle 44% of the frame covers the screen, so small hand moves
// cross the whole view and your hand never has to leave the camera to reach an edge.
export const CURSOR_MARGIN = 0.23; // middle 54% of the frame covers the screen

// Resize limits per gesture (0.2x .. 5x of the size when you grabbed it).
export const SCALE_MIN = 0.2;
export const SCALE_MAX = 5;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Pinch point (raw camera coords) -> cursor position as a fraction of the viewport.
 * x is un-mirrored so the cursor moves the same way your hand does.
 */
export function cursorFromPoint(p: Point, margin = CURSOR_MARGIN): Point {
  const span = 1 - 2 * margin;
  return { x: clamp01((1 - p.x - margin) / span), y: clamp01((p.y - margin) / span) };
}

/** Half the shape's height (mm). Used to keep its bottom on the same spot when resizing. */
export function halfHeight(shape: Shape): number {
  const d = shape.dims as Record<string, number>;
  if (shape.type === "box") return (d.y ?? 0) / 2;
  if (shape.type === "sphere") return d.radius ?? 0;
  return (d.height ?? 0) / 2; // cylinder, cone
}

/**
 * Where the shape's centre goes when scaled by `s`, keeping its bottom where it was
 * (a part sitting on the floor stays on the floor instead of sinking into it).
 */
export function scaledPosition(shape: Shape, s: number): Vec3 {
  const [x, y, z] = shape.position;
  const h = halfHeight(shape);
  const bottom = y - h;
  return [x, bottom + h * s, z];
}

/** New dims + position for the API, every size multiplied by `s`, rounded to 1 mm. */
export function scaledShape(shape: Shape, s: number): { dims: Shape["dims"]; position: Vec3 } {
  const dims: Record<string, number> = {};
  for (const [k, v] of Object.entries(shape.dims as Record<string, number>)) {
    dims[k] = Math.max(1, Math.round(v * s));
  }
  const [x, y, z] = scaledPosition(shape, s);
  return { dims: dims as Shape["dims"], position: [x, Math.round(y * 10) / 10, z] };
}

// ---------- Cursor smoothing: One-Euro filter ----------
// Strong smoothing when the hand moves slowly (kills jitter when aiming at a handle),
// light smoothing when it moves fast (no lag on big moves). Standard for pointers.
//   EURO_MIN_CUTOFF: lower = steadier when still (more lag)
//   EURO_BETA:       higher = less lag on fast moves
export const EURO_MIN_CUTOFF = 0.6; // steadier when the hand is still or moving slowly
export const EURO_BETA = 4; // still quick on fast moves

export type EuroState = { x: number; dx: number; t: number } | null;

const euroAlpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

/** Filter one value. t in seconds. Returns the filtered value and the state to pass next time. */
export function oneEuro(
  prev: EuroState,
  value: number,
  t: number,
  minCutoff = EURO_MIN_CUTOFF,
  beta = EURO_BETA,
): { value: number; state: EuroState } {
  if (!prev || t <= prev.t) return { value, state: { x: value, dx: 0, t } };
  const dt = t - prev.t;
  const rawDx = (value - prev.x) / dt;
  const dx = prev.dx + euroAlpha(1, dt) * (rawDx - prev.dx);
  const cutoff = minCutoff + beta * Math.abs(dx);
  const x = prev.x + euroAlpha(cutoff, dt) * (value - prev.x);
  return { value: x, state: { x, dx, t } };
}
