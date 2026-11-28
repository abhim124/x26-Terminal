"use client";

// Webcam preview + MediaPipe hand tracking. Never touches scene data:
// it only dispatches the browser events defined in CLAUDE.md
// (hand-rotate, hand-state; hand-zoom comes in the next step).

import { useCallback, useEffect, useRef, useState } from "react";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import {
  averagePoints,
  distance,
  isPinching,
  pinchPoint,
  pushWindow,
  rotateDelta,
  SMOOTH_FRAMES,
  zoomFactor,
  type Hand,
  type Point,
} from "@/lib/gestures";

// Must match the installed package version: run `npm ls @mediapipe/tasks-vision` in web/.
const TASKS_VISION_VERSION = "1.2.3";
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const PREVIEW_WIDTH = 240;

type Gesture = "none" | "rotate" | "zoom";
type Status = "loading" | "error" | "off" | "no-hand" | "tracking" | "rotating" | "zooming";

const STATUS_LABEL: Record<Status, string> = {
  loading: "Starting camera…",
  error: "Camera error",
  "no-hand": "No hand",
  tracking: "Tracking",
  rotating: "Rotating",
  zooming: "Zooming",
  off: "Hands off",
};

export default function HandControls() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);
  // On/off switch. The ref is what the frame loop reads (it runs outside React);
  // the state is only there so the button re-renders.
  const [enabled, setEnabled] = useState(true);
  const enabledRef = useRef(true);

  const toggle = useCallback(() => {
    enabledRef.current = !enabledRef.current;
    setEnabled(enabledRef.current);
  }, []);

  // Press H to toggle (for the stage). Ignored while typing in a text box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "h" || e.key === "H") toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let landmarker: HandLandmarker | null = null;
    let connections: { start: number; end: number }[] = [];

    // Memory carried between frames.
    let pinching = new Map<string, boolean>(); // per hand, for hysteresis
    let trail: Point[] = []; // last N pinch points, for smoothing
    let lastSmoothed: Point | null = null; // previous smoothed point, for the delta
    let rotateHandKey: string | null = null; // which hand is driving rotation
    let zoomTrails = new Map<string, Point[]>(); // smoothing trail per hand while zooming
    let lastGap: number | null = null; // previous distance between the two pinch points
    let lastVideoTime = -1;
    let lastStatus: Status = "loading";
    let lastState = { tracking: false, gesture: "none" as Gesture };

    const updateStatus = (s: Status) => {
      if (s !== lastStatus) {
        lastStatus = s;
        setStatus(s); // only re-render React when the label actually changes
      }
    };

    const sendState = (tracking: boolean, gesture: Gesture) => {
      if (tracking === lastState.tracking && gesture === lastState.gesture) return;
      lastState = { tracking, gesture };
      window.dispatchEvent(new CustomEvent("hand-state", { detail: { tracking, gesture } }));
    };

    const resetRotate = () => {
      trail = [];
      lastSmoothed = null;
      rotateHandKey = null;
    };

    const resetZoom = () => {
      zoomTrails = new Map();
      lastGap = null;
    };

    function draw(hands: Hand[], pinchFlags: boolean[]) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const w = canvas.width;
      const h = canvas.height;

      hands.forEach((hand, i) => {
        const color = pinchFlags[i] ? "#22c55e" : "#ffffff";
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 2;
        for (const { start, end } of connections) {
          ctx.beginPath();
          ctx.moveTo(hand[start].x * w, hand[start].y * h);
          ctx.lineTo(hand[end].x * w, hand[end].y * h);
          ctx.stroke();
        }
        for (const p of hand) {
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        if (pinchFlags[i]) {
          const p = pinchPoint(hand);
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      });
    }

    function frame() {
      rafId = requestAnimationFrame(frame);
      const video = videoRef.current;
      if (!video || !landmarker || video.readyState < 2) return;

      if (!enabledRef.current) {
        // Switched off: forget every gesture, clear the drawing, tell the viewer.
        if (lastStatus !== "off") {
          resetRotate();
          resetZoom();
          pinching = new Map();
          const c = canvasRef.current;
          c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
          sendState(false, "none");
          updateStatus("off");
        }
        return;
      }
      // Only run the model when the camera has produced a new frame.
      if (video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;

      const result = landmarker.detectForVideo(video, performance.now());
      const hands = result.landmarks as Hand[];
      const aspect = video.videoWidth / video.videoHeight || 1;

      // Key each hand by handedness ("Left"/"Right") so pinch memory follows the
      // right hand even if MediaPipe returns them in a different order next frame.
      const seen = new Set<string>();
      const keys = hands.map((_, i) => {
        let k = result.handedness[i]?.[0]?.categoryName ?? `hand${i}`;
        if (seen.has(k)) k = `${k}${i}`; // both hands labelled the same: fall back to index
        seen.add(k);
        return k;
      });

      // 1. Pinch state per hand, with hysteresis.
      const nextPinching = new Map<string, boolean>();
      const pinchFlags = hands.map((hand, i) => {
        const now = isPinching(hand, pinching.get(keys[i]) ?? false, aspect);
        nextPinching.set(keys[i], now);
        return now;
      });
      pinching = nextPinching; // hands that disappeared are forgotten

      draw(hands, pinchFlags);

      // 2. Decide the gesture.
      const pinchingIdx = pinchFlags.flatMap((p, i) => (p ? [i] : []));
      let gesture: Gesture = "none";

      if (pinchingIdx.length !== 2) resetZoom();
      if (pinchingIdx.length !== 1) resetRotate();

      if (pinchingIdx.length === 1) {
        // ROTATE: exactly one hand pinching.
        const i = pinchingIdx[0];
        if (rotateHandKey !== keys[i]) resetRotate(); // new pinch or hand switched: no jump
        rotateHandKey = keys[i];

        trail = pushWindow(trail, pinchPoint(hands[i]), SMOOTH_FRAMES);
        const smoothed = averagePoints(trail);
        if (lastSmoothed) {
          const { dx, dy } = rotateDelta(lastSmoothed, smoothed);
          if (dx !== 0 || dy !== 0) {
            window.dispatchEvent(new CustomEvent("hand-rotate", { detail: { dx, dy } }));
          }
        }
        lastSmoothed = smoothed;
        gesture = "rotate";
      } else if (pinchingIdx.length === 2) {
        // ZOOM: both hands pinching. Smooth each pinch point separately,
        // then compare the gap between them to last frame's gap.
        const smoothed = pinchingIdx.map((i) => {
          const t = pushWindow(zoomTrails.get(keys[i]) ?? [], pinchPoint(hands[i]), SMOOTH_FRAMES);
          zoomTrails.set(keys[i], t);
          return averagePoints(t);
        });
        const gap = distance(smoothed[0], smoothed[1], aspect);
        if (lastGap !== null) {
          const factor = zoomFactor(lastGap, gap);
          if (factor !== 1) {
            window.dispatchEvent(new CustomEvent("hand-zoom", { detail: { factor } }));
          }
        }
        lastGap = gap;
        gesture = "zoom";
      }

      const tracking = hands.length > 0;
      sendState(tracking, gesture);
      updateStatus(
        gesture === "rotate"
          ? "rotating"
          : gesture === "zoom"
            ? "zooming"
            : tracking
              ? "tracking"
              : "no-hand",
      );
    }

    async function start() {
      try {
        const vision = await import("@mediapipe/tasks-vision"); // browser-only, so load lazily
        connections = vision.HandLandmarker.HAND_CONNECTIONS;
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
        const lm = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
          runningMode: "VIDEO",
          numHands: 2,
        });
        if (cancelled) {
          lm.close();
          return;
        }
        landmarker = lm;

        const s = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, facingMode: "user" },
          audio: false,
        });
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;

        const video = videoRef.current!;
        video.srcObject = s;
        await video.play();
        const canvas = canvasRef.current!;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        updateStatus("no-hand");
        frame();
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        updateStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      landmarker?.close();
      window.dispatchEvent(
        new CustomEvent("hand-state", { detail: { tracking: false, gesture: "none" } }),
      );
    };
  }, []);

  const mirrored: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    transform: "scaleX(-1)", // mirror for display only; maths uses raw coords
  };

  return (
    <div
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        width: PREVIEW_WIDTH,
        zIndex: 50,
        borderRadius: 8,
        overflow: "hidden",
        background: "#000",
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <div style={{ position: "relative", width: "100%", aspectRatio: "4 / 3" }}>
        <video ref={videoRef} muted playsInline style={{ ...mirrored, objectFit: "cover" }} />
        <canvas ref={canvasRef} style={mirrored} />
      </div>
      <div
        title={error ?? undefined}
        style={{
          padding: "4px 8px",
          fontSize: 12,
          color: "#fff",
          background:
            status === "rotating" || status === "zooming"
              ? "#16a34a"
              : status === "tracking"
                ? "#2563eb"
                : "#374151",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span>
          {STATUS_LABEL[status]}
          {error ? `: ${error}` : ""}
        </span>
        <button
          onClick={toggle}
          title="Turn hand tracking on/off (H)"
          style={{
            font: "inherit",
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 4,
            border: "1px solid rgba(255,255,255,0.5)",
            background: enabled ? "transparent" : "#dc2626",
            color: "#fff",
            cursor: "pointer",
          }}
        >
          {enabled ? "Hands: ON" : "Hands: OFF"}
        </button>
      </div>
    </div>
  );
}
