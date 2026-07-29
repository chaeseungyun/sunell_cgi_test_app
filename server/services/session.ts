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

const state: SessionState = {
  target: { ...DEFAULT_TARGET },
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
  Object.assign(state.target, patch);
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
  return recorder.currentFile ?? recorder.start();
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
