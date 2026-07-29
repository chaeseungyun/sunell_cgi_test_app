/**
 * 목 카메라의 화면 생성.
 *
 * 핵심 목적: PTZ 명령이 화면에 실제로 반영되는 것을 눈으로 확인하는 것.
 * pan/tilt 는 격자와 랜드마크를 이동시키고, zoom 은 격자 간격을 바꾼다.
 * 이렇게 해야 "명령 → 장비 상태 → 영상"의 전체 루프가 검증된다.
 */

import { Canvas, type RGB } from "./canvas.js";
import { encodeJpeg } from "./jpeg.js";

const BG: RGB = [22, 26, 34];
const GRID: RGB = [46, 56, 74];
const GRID_MAJOR: RGB = [70, 88, 116];
const FG: RGB = [235, 240, 248];
const ACCENT: RGB = [86, 196, 158];
const WARN: RGB = [232, 168, 74];
const PANEL: RGB = [12, 14, 20];

/** 월드 좌표에 고정된 랜드마크. pan/tilt 를 돌리면 이것들이 지나간다. */
const LANDMARKS: { pan: number; tilt: number; color: RGB; label: string }[] = [
  { pan: 0, tilt: 0, color: [214, 96, 96], label: "A" },
  { pan: 60, tilt: 10, color: [96, 158, 214], label: "B" },
  { pan: 120, tilt: -15, color: [176, 138, 220], label: "C" },
  { pan: 200, tilt: 20, color: [220, 196, 96], label: "D" },
  { pan: 280, tilt: -5, color: [120, 208, 140], label: "E" },
  { pan: 330, tilt: 25, color: [220, 130, 170], label: "F" },
];

export interface SceneState {
  pan: number;
  tilt: number;
  zoom: number;
  presetID?: number;
  presetName?: string;
  moving: boolean;
  profile: string;
  model: string;
  frame: number;
  width: number;
  height: number;
}

/** 각도 차이를 -180~180 으로 정규화. 랜드마크가 화면을 자연스럽게 넘어가도록. */
function angleDelta(a: number, b: number): number {
  let d = ((a - b + 180) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

export function renderFrame(s: SceneState, quality = 62): Buffer {
  return encodeJpeg(renderCanvas(s).data, s.width, s.height, quality);
}

/**
 * 장면을 그려 RGB 표면째로 돌려준다.
 * JPEG(스냅샷·MJPEG)과 H.264(RTSP) 양쪽이 같은 화면을 쓰도록 분리해 둔다.
 */
export function renderCanvas(s: SceneState): Canvas {
  const c = new Canvas(s.width, s.height);
  c.clear(BG);

  const zoom = Math.max(1, s.zoom);
  // 줌이 커지면 화면상 픽셀/도 가 커진다 = 시야각이 좁아진다.
  const pxPerDeg = (s.width / 60) * zoom;
  const cx = s.width / 2;
  const cy = s.height / 2;

  // --- 격자 ---------------------------------------------------------------
  const gridDeg = zoom >= 4 ? 2 : zoom >= 2 ? 5 : 10;
  const step = gridDeg * pxPerDeg;
  if (step >= 6) {
    const panOff = ((-s.pan * pxPerDeg) % step + step) % step;
    for (let x = panOff % step; x < s.width; x += step) {
      const worldDeg = Math.round((x - cx) / pxPerDeg + s.pan);
      c.vLine(Math.round(x), worldDeg % 30 === 0 ? GRID_MAJOR : GRID);
    }
    const tiltOff = ((s.tilt * pxPerDeg) % step + step) % step;
    for (let y = tiltOff % step; y < s.height; y += step) {
      c.hLine(Math.round(y), GRID);
    }
  }

  // --- 랜드마크 -------------------------------------------------------------
  for (const lm of LANDMARKS) {
    const x = cx + angleDelta(lm.pan, s.pan) * pxPerDeg;
    const y = cy - (lm.tilt - s.tilt) * pxPerDeg;
    const size = Math.max(10, 26 * Math.min(zoom, 4));
    if (x < -size || x > s.width + size || y < -size || y > s.height + size) continue;
    c.fillRect(x - size / 2, y - size / 2, size, size, lm.color);
    c.strokeRect(x - size / 2, y - size / 2, size, size, FG);
    c.text(lm.label, x - 3, y - 5, PANEL, Math.max(1, Math.round(size / 14)));
  }

  // --- 조준선 ---------------------------------------------------------------
  c.fillRect(cx - 12, cy, 24, 1, ACCENT);
  c.fillRect(cx, cy - 12, 1, 24, ACCENT);

  // --- 상단 정보판 -----------------------------------------------------------
  c.fillRect(0, 0, s.width, 22, PANEL);
  c.text(`MOCK ${s.profile} ${s.model}`, 6, 7, FG, 1);
  const stamp = new Date().toISOString().slice(11, 23).replace(/[.]/g, ":");
  c.text(stamp, s.width - 6 - stamp.length * 6, 7, FG, 1);

  // --- 하단 상태판 -----------------------------------------------------------
  const bh = 34;
  c.fillRect(0, s.height - bh, s.width, bh, PANEL);
  const line1 = `PAN ${s.pan.toFixed(1)}  TILT ${s.tilt.toFixed(1)}  ZOOM ${s.zoom.toFixed(1)}`;
  c.text(line1, 6, s.height - bh + 5, ACCENT, 2);

  const preset =
    s.presetID !== undefined ? `PRESET ${s.presetID} ${s.presetName ?? ""}`.trim() : "PRESET -";
  c.text(preset, 6, s.height - 13, FG, 1);

  const right = `FRAME ${s.frame}  ${s.width}X${s.height}`;
  c.text(right, s.width - 6 - right.length * 6, s.height - 13, FG, 1);

  // 이동 중에는 눈에 띄게 표시한다. stop 이 안 갔을 때 바로 보인다.
  if (s.moving) {
    c.textBox("MOVING", s.width - 62, 28, PANEL, WARN, 1);
  }

  return c;
}
