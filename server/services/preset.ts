/**
 * 프리셋 조회·이동·등록·삭제.
 *
 * 이 도구의 존재 이유 중 하나는 "OK 응답 ≠ 실제 동작"을 잡아내는 것이다.
 * presetInvoke 는 응답만 믿지 않고 getPosition 전후 비교로 이동을 검증한다.
 */

import type { CgiTransaction, Preset, PtzPosition } from "../../shared/types.js";
import { CGI_ENDPOINTS } from "../../shared/cgiSpec.js";
import { loopItems } from "../core/kvParser.js";
import * as session from "./session.js";
import * as ptz from "./ptz.js";

export interface PresetListResult {
  tx: CgiTransaction;
  presets: Preset[];
  /** 파싱은 됐지만 항목이 0개인지, 아예 형식이 달랐는지 구분한다. */
  parsedButEmpty: boolean;
}

export async function list(): Promise<PresetListResult> {
  const tx = await session.client().request(CGI_ENDPOINTS.listPreset);
  const rows = tx.parsed ? loopItems(tx.parsed, "preset") : [];

  const presets: Preset[] = rows
    .map((r) => ({
      presetID: Number(r.presetID),
      presetName: r.presetName ?? "",
    }))
    .filter((p) => Number.isFinite(p.presetID));

  // 루프 마커가 없는 장비를 대비해 평면 값에서도 한 번 더 시도한다.
  if (!presets.length && tx.parsed?.values.presetID) {
    presets.push({
      presetID: Number(tx.parsed.values.presetID),
      presetName: tx.parsed.values.presetName ?? "",
    });
  }

  return {
    tx,
    presets,
    parsedButEmpty: tx.ok && !presets.length,
  };
}

export interface InvokeResult {
  invokeTx: CgiTransaction;
  before?: PtzPosition;
  after?: PtzPosition;
  /** 좌표가 실제로 변했는가. getPosition 미지원이면 undefined. */
  moved?: boolean;
  verdict: "moved" | "no-movement" | "unverifiable" | "failed";
  detail: string;
}

/**
 * 프리셋으로 이동하고 실제 이동 여부까지 검증한다.
 * verify=false 면 명령만 보낸다 (getPosition 미지원 장비용).
 */
export async function invoke(presetID: number, verify = true): Promise<InvokeResult> {
  let before: PtzPosition | undefined;
  if (verify) {
    before = (await ptz.getPosition()).position;
  }

  const invokeTx = await session.client().request(CGI_ENDPOINTS.presetInvoke, { presetID });

  if (!invokeTx.ok) {
    return {
      invokeTx,
      before,
      verdict: "failed",
      detail: invokeTx.error ?? invokeTx.parsed?.error?.message ?? `HTTP ${invokeTx.response?.status ?? "?"}`,
    };
  }

  if (!verify || !before) {
    return {
      invokeTx,
      before,
      verdict: "unverifiable",
      detail: "명령은 OK. getPosition 을 쓸 수 없어 실제 이동은 검증하지 못함 (화면으로 확인 필요).",
    };
  }

  const { moved, final } = await ptz.waitForMovement(before);
  return {
    invokeTx,
    before,
    after: final,
    moved,
    verdict: moved ? "moved" : "no-movement",
    detail: moved
      ? `좌표 변화 확인: (${before.pan}, ${before.tilt}, ${before.zoom}) → (${final?.pan}, ${final?.tilt}, ${final?.zoom})`
      : `OK 응답을 받았으나 좌표가 변하지 않음. 이미 해당 위치였거나 프리셋이 비어 있을 수 있음. (현재 ${final?.pan}, ${final?.tilt}, ${final?.zoom})`,
  };
}

export async function add(presetID: number, presetName: string): Promise<CgiTransaction> {
  session.assertWritable();
  return session.client().request(CGI_ENDPOINTS.presetAdd, { presetID, presetName });
}

export async function remove(presetID: number): Promise<CgiTransaction> {
  session.assertWritable();
  return session.client().request(CGI_ENDPOINTS.presetDelete, { presetID });
}
