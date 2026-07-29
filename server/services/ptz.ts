/**
 * PTZ 조작.
 *
 * 중요: rotate 는 "연속 이동"이다. 명령을 보내면 stop 을 받을 때까지 계속 돈다.
 * UI 는 버튼을 누르면 rotate, 떼면 stop 을 보낸다. 브라우저가 죽거나 네트워크가
 * 끊기면 카메라가 계속 도는 사고가 나므로, 서버가 자체 안전 타이머로 stop 을 건다.
 */

import type { CgiTransaction, PtzPosition } from "../../shared/types.js";
import { CGI_ENDPOINTS } from "../../shared/cgiSpec.js";
import * as session from "./session.js";

/** rotate 후 이 시간까지 stop 이 안 오면 서버가 대신 멈춘다. */
const DEADMAN_MS = 3000;

let deadman: NodeJS.Timeout | undefined;

function armDeadman(): void {
  clearTimeout(deadman);
  deadman = setTimeout(() => {
    void session.client().request(CGI_ENDPOINTS.stop, {}, { label: "정지 (안전 타이머)" });
  }, DEADMAN_MS);
}

function disarmDeadman(): void {
  clearTimeout(deadman);
  deadman = undefined;
}

/** 속도를 문서 범위(-63~63)로 제한. */
function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-63, Math.min(63, Math.trunc(v)));
}

export async function rotate(pan: number, tilt: number): Promise<CgiTransaction> {
  const tx = await session
    .client()
    .request(CGI_ENDPOINTS.rotate, { pan: clampSpeed(pan), tilt: clampSpeed(tilt) });
  armDeadman();
  return tx;
}

export async function stop(): Promise<CgiTransaction> {
  disarmDeadman();
  return session.client().request(CGI_ENDPOINTS.stop);
}

/** 문서상 zoom 의 pan 은 방향만 의미한다 (1 확대 / -1 축소). */
export async function zoom(direction: 1 | -1): Promise<CgiTransaction> {
  const tx = await session.client().request(CGI_ENDPOINTS.zoom, { pan: direction });
  armDeadman();
  return tx;
}

const SIMPLE_ACTIONS = {
  focusFar: CGI_ENDPOINTS.focusFar,
  focusNear: CGI_ENDPOINTS.focusNear,
  runAutoFocus: CGI_ENDPOINTS.runAutoFocus,
  irisIncrease: CGI_ENDPOINTS.irisIncrease,
  irisDecrease: CGI_ENDPOINTS.irisDecrease,
  goHome: CGI_ENDPOINTS.goHome,
} as const;

export type SimpleAction = keyof typeof SIMPLE_ACTIONS;

export async function simple(action: SimpleAction): Promise<CgiTransaction> {
  const spec = SIMPLE_ACTIONS[action];
  if (!spec) throw new Error(`지원하지 않는 동작: ${action}`);
  const tx = await session.client().request(spec);
  // 포커스/조리개도 연속 동작이라 정지가 필요하다.
  if (action === "focusFar" || action === "focusNear") armDeadman();
  return tx;
}

export async function setHome(): Promise<CgiTransaction> {
  session.assertWritable();
  return session.client().request(CGI_ENDPOINTS.setHome);
}

export async function getPosition(): Promise<{ tx: CgiTransaction; position?: PtzPosition }> {
  const tx = await session.client().request(CGI_ENDPOINTS.getPosition);
  const v = tx.parsed?.values ?? {};
  const pan = Number(v.pan);
  const tilt = Number(v.tilt);
  const zoomV = Number(v.zoom);
  const position =
    Number.isFinite(pan) && Number.isFinite(tilt)
      ? { pan, tilt, zoom: Number.isFinite(zoomV) ? zoomV : 0 }
      : undefined;
  return { tx, position };
}

export async function setPosition(p: PtzPosition): Promise<CgiTransaction> {
  return session.client().request(CGI_ENDPOINTS.setPosition, {
    pan: p.pan,
    tilt: p.tilt,
    zoom: p.zoom,
  });
}

export async function position3d(
  PontX: number,
  PontY: number,
  ZoomRate: number,
): Promise<CgiTransaction> {
  return session.client().request(CGI_ENDPOINTS.position3d, { PontX, PontY, ZoomRate });
}

export async function getPositionRange(): Promise<CgiTransaction> {
  return session.client().request(CGI_ENDPOINTS.getPositionRange);
}

const EPS = 0.05;

export function positionsDiffer(a?: PtzPosition, b?: PtzPosition): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a.pan - b.pan) > EPS ||
    Math.abs(a.tilt - b.tilt) > EPS ||
    Math.abs(a.zoom - b.zoom) > EPS
  );
}

/**
 * 좌표가 바뀔 때까지 폴링한다.
 * 명령의 "OK" 응답만으로는 실제 이동을 보장할 수 없기 때문에 필요하다.
 */
export async function waitForMovement(
  from: PtzPosition | undefined,
  timeoutMs = 6000,
  intervalMs = 400,
): Promise<{ moved: boolean; final?: PtzPosition; samples: PtzPosition[] }> {
  const samples: PtzPosition[] = [];
  if (!from) return { moved: false, samples };

  const deadline = Date.now() + timeoutMs;
  let final: PtzPosition | undefined;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const { position } = await getPosition();
    if (!position) continue;
    samples.push(position);
    final = position;
    if (positionsDiffer(from, position)) return { moved: true, final, samples };
  }
  return { moved: false, final, samples };
}
