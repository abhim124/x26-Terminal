// Pure gesture maths for hand tracking. No React, no DOM, no MediaPipe imports,
// so every function here can be unit-tested with plain arrays of points.
//
// Coordinate system (straight from MediaPipe):
//   - Landmarks are normalised 0..1 in the RAW camera image (NOT mirrored).
//   - x grows toward the camera's right, which is the USER's left.
//   - y grows downward.
// The preview is mirrored with CSS only, so the maths always uses raw coordinates.

export type Point = { x: number; y: number };
export type Landmark = Point & { z?: number };
export type Hand = Landmark[]; // 21 landmarks per hand

// Landmark indices we use (MediaPipe hand model).
export const LM = {
  WRIST: 0,
  THUMB_TIP: 4,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9, // middle-finger knuckle
} as const;

// Pinch thresholds, as a fraction of hand size. Starting guesses: tune these on stage.
// Start < release is the hysteresis: you must close tighter to start a pinch than
// you need to stay inside to keep it, so a hand hovering near the line doesn't flicker.
export const PINCH_START = 0.3;
export const PINCH_RELEASE = 0.45;

// Rotation tuning.
export const ROTATE_SWEEP_RADIANS = Math.PI; // full frame width of hand travel = half a turn
export const ROTATE_DEAD_ZONE = 0.002; // per-frame movement (in frame widths) treated as jitter
// Direction flips. Set to false to un-flip one axis if it feels backwards on stage.
export const INVERT_X = true; // left/right
export const INVERT_Y = true; // up/down

// Zoom tuning.
export const ZOOM_DEAD_ZONE = 0.004; // ignore per-frame size changes under 0.4%
export const ZOOM_MAX_STEP = 1.15; // clamp: never more than 15% zoom in one frame

// Smoothing window (frames).
export const SMOOTH_FRAMES = 5;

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
  return distance(hand[LM.THUMB_TIP], hand[LM.INDEX_TIP], aspect) / size;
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

/** The point we track while pinching: midway between thumb tip and index tip. */
export function pinchPoint(hand: Hand): Point {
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
