/**
 * 연결 프로브 — 경로 × 인증 조합 스윕.
 *
 * 출장 첫 5분을 좌우하는 기능. 문서대로 안 될 때 무엇이 맞는지 자동으로 찾는다.
 * 판정 기준은 deviceInfo 응답이다. 실패한 조합도 응답 앞부분을 그대로 남겨,
 * "전부 실패"일 때 원인을 짚을 수 있게 한다.
 */

import type {
  CameraTarget,
  ProbeAttempt,
  ProbeResult,
  ProductFamily,
} from "../../shared/types.js";
import { AUTH_MODES } from "../../shared/types.js";
import { BASE_PATH_CANDIDATES, CGI_ENDPOINTS } from "../../shared/cgiSpec.js";
import { CgiClient } from "../core/cgiClient.js";

/** deviceInfo 응답으로 보이는가. 이 키들이 있으면 성공으로 본다. */
function looksLikeDeviceInfo(values: Record<string, string>): boolean {
  const keys = ["deviceID", "productModel", "MACAddress", "softwareVer", "deviceType"];
  return keys.filter((k) => k in values).length >= 2;
}

/** deviceInfo 로 제품군을 추정한다. 이후 기능 지원 범위 판단의 기준이 된다. */
export function guessFamily(values: Record<string, string>): ProductFamily {
  const model = (values.productModel ?? "").toUpperCase();
  const deviceType = values.deviceType ?? "";
  const channels = Number(values.channelNum ?? "1");

  if (/NVR|DVR|XVR/.test(model) || deviceType === "2" || channels > 4) return "NVR";
  if (/LITE|MINI|\bE\d/.test(model)) return "IPC-lite";
  return "IPC";
}

export interface ProbeOptions {
  basePaths?: string[];
  authModes?: CameraTarget["authMode"][];
  /** 조합당 타임아웃. 스윕이 오래 끌지 않도록 기본값을 짧게 잡는다. */
  timeoutMs?: number;
}

export async function runProbe(
  target: CameraTarget,
  opts: ProbeOptions = {},
): Promise<ProbeResult> {
  const basePaths = opts.basePaths ?? BASE_PATH_CANDIDATES;
  const authModes = opts.authModes ?? AUTH_MODES;
  const timeoutMs = opts.timeoutMs ?? Math.min(target.timeoutMs, 5000);

  const attempts: ProbeAttempt[] = [];
  let winner: ProbeResult["winner"];
  let deviceInfo: ProbeResult["deviceInfo"];
  let family: ProductFamily | undefined;

  outer: for (const basePath of basePaths) {
    for (const authMode of authModes) {
      const probeTarget: CameraTarget = { ...target, basePath, authMode, timeoutMs };
      const c = new CgiClient(probeTarget);
      const tx = await c.request(CGI_ENDPOINTS.deviceInfo, {}, { basePath, label: `프로브 ${basePath} / ${authMode}` });

      const body = tx.response?.bodyRaw ?? "";
      const values = tx.parsed?.values ?? {};
      const success = tx.response?.status === 200 && looksLikeDeviceInfo(values);

      attempts.push({
        basePath,
        authMode,
        status: tx.response?.status,
        durationMs: tx.durationMs,
        success,
        preview: tx.error ? `⚠ ${tx.error}` : body.slice(0, 300).trim() || "(빈 응답)",
        error: tx.error,
      });

      if (success) {
        winner = { basePath, authMode };
        deviceInfo = tx.parsed;
        family = guessFamily(values);
        break outer;
      }
    }
  }

  return { attempts, winner, deviceInfo, family };
}

/**
 * 스윕 결과를 사람이 읽을 수 있는 진단으로 바꾼다.
 * 전부 실패했을 때 다음에 뭘 해야 하는지 알려주는 게 목적.
 */
export function diagnose(result: ProbeResult): string {
  if (result.winner) {
    return `연결 성공 — 경로 ${result.winner.basePath}, 인증 ${result.winner.authMode}, 제품군 ${result.family}`;
  }
  const a = result.attempts;
  if (!a.length) return "시도된 조합이 없습니다.";

  if (a.every((x) => x.error?.includes("타임아웃") || x.error?.includes("도달 불가"))) {
    return "모든 조합이 타임아웃/도달 불가입니다. IP 대역과 케이블, PC 의 IP 설정을 먼저 확인하세요. 장비 탐색 탭의 포트 스캔을 돌려 보세요.";
  }
  if (a.every((x) => x.error?.includes("연결 거부"))) {
    return "포트에 HTTP 서버가 없습니다. 웹 포트가 80 이 아닐 수 있습니다 (8000/8080 시도).";
  }
  if (a.some((x) => x.status === 401)) {
    return "장비는 응답하지만 인증이 거부됐습니다 (401). 아이디/비밀번호를 확인하고, 인증 방식을 수동으로 바꿔 재시도하세요.";
  }
  if (a.some((x) => x.status === 404)) {
    return "장비는 응답하지만 CGI 경로가 다릅니다 (404). 베이스 경로 후보를 직접 추가해 보세요.";
  }
  if (a.some((x) => x.status === 200)) {
    return "200 응답은 오지만 deviceInfo 형식이 아닙니다. 응답 미리보기를 확인하고, 필요하면 스펙의 파라미터명을 수정하세요.";
  }
  return "알려진 패턴에 해당하지 않습니다. 각 시도의 응답 미리보기를 직접 확인하세요.";
}
