/**
 * 서버가 들고 있는 현재 세션 상태.
 *
 * 검사 도구라서 다중 사용자를 상정하지 않는다. 프로세스당 대상 1대.
 * 쓰기 작업은 writeEnabled 가 켜져 있을 때만 통과시킨다.
 */

import type { CameraTarget, ProbeResult, ProductFamily, SessionState } from "../../shared/types.js";
import { DEFAULT_TARGET } from "../../shared/types.js";
import { CgiClient } from "../core/cgiClient.js";
import { recorder } from "../core/recorder.js";

/**
 * 시작 대상. 환경변수로 덮을 수 있다.
 *
 * 카메라 2대를 각각 다른 인스턴스로 볼 때, 양쪽이 같은 기본값으로 뜨면 두 화면이
 * 같은 장비를 보게 된다. 프로세스마다 대상을 미리 박아 그 사고를 없앤다.
 * UI 는 시작할 때 이 값을 읽어 가므로 (App 의 refreshState) 따로 입력하지 않아도 된다.
 */
function initialTarget(): CameraTarget {
  const target = { ...DEFAULT_TARGET };
  // TARGET_BLANK=1 — 대상을 비워 둔다. 기본값이 우연히 맞아떨어져 탐색·연결 단계를
  // 건너뛰는 일을 막는다. 현장 흐름(찾기 → 고르기 → 연결)을 연습하려면 이게 필요하다.
  if (process.env.TARGET_BLANK === "1") {
    target.host = "";
    return target;
  }
  const host = process.env.TARGET_HOST;
  const port = Number(process.env.TARGET_PORT);
  if (host) target.host = host;
  if (Number.isInteger(port) && port > 0 && port < 65536) target.port = port;
  return target;
}

const state: SessionState = {
  target: initialTarget(),
  writeEnabled: false,
  backups: {},
};

export function getState(): SessionState {
  return { ...state, target: { ...state.target } };
}

export function getTarget(): CameraTarget {
  return state.target;
}

export function setTarget(patch: Partial<CameraTarget>): CameraTarget {
  const before = state.target.host;
  Object.assign(state.target, patch);
  // 대상 장비가 바뀌면 기록 파일도 새로 연다. 한 파일에 두 장비가 섞이면
  // 귀국 후 어느 응답이 어느 장비 것인지 가릴 수 없다.
  if (state.target.host && state.target.host !== before) recorder.start(state.target.host);
  return state.target;
}

/**
 * MJPEG 수동 지정을 해제해 자동 선택으로 되돌린다.
 * JSON 은 undefined 를 실어 나르지 못해 "지움"을 patch 로 표현할 수 없다.
 */
export function clearMjpegStreamID(): void {
  delete state.target.mjpegStreamID;
}

export function setWriteEnabled(on: boolean): void {
  state.writeEnabled = on;
}

export function isWriteEnabled(): boolean {
  return state.writeEnabled;
}

export function setProbe(result: ProbeResult): void {
  state.probe = result;
  if (result.family) state.family = result.family;
  if (result.winner) {
    state.target.basePath = result.winner.basePath;
    state.target.authMode = result.winner.authMode;
  }
}

export function getFamily(): ProductFamily | undefined {
  return state.family;
}

export function setFamily(f: ProductFamily): void {
  state.family = f;
}

/** 쓰기 전 원본 설정 저장. 원복 버튼이 이걸 쓴다. */
export function saveBackup(key: string, values: Record<string, string>): void {
  if (!(key in state.backups)) state.backups[key] = values;
}

export function getBackup(key: string): Record<string, string> | undefined {
  return state.backups[key];
}

export function listBackups(): Record<string, Record<string, string>> {
  return { ...state.backups };
}

export function clearBackup(key: string): void {
  delete state.backups[key];
}

export function client(): CgiClient {
  return new CgiClient(state.target);
}

export function ensureRecording(): string {
  return recorder.currentFile ?? recorder.start(state.target.host || undefined);
}

/** 쓰기 작업 가드. 서비스가 아니라 라우트 진입점에서 부른다. */
export class WriteBlockedError extends Error {
  constructor() {
    super("쓰기 모드가 꺼져 있습니다. 장비 설정을 바꾸려면 먼저 쓰기 모드를 켜세요.");
    this.name = "WriteBlockedError";
  }
}

export function assertWritable(): void {
  if (!state.writeEnabled) throw new WriteBlockedError();
}
