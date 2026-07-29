/**
 * 장비 정보·능력 조회.
 *
 * 여기서 얻는 값이 이후 모든 판단의 근거가 된다:
 *  - deviceInfo    → 제품군 (지원 기능 범위가 갈린다)
 *  - ptzCap        → 프리셋 최대 개수
 *  - streamAbility → MJPEG 지원 여부 (스트리밍 방식 선택)
 *  - protocolInfo  → RTSP 경로 규칙, ONVIF 지원
 */

import type {
  CgiTransaction,
  ParsedKv,
  PtzCapability,
  StreamInfo,
  StreamPickSource,
} from "../../shared/types.js";
import { VIDEO_ENCODER_TYPES } from "../../shared/types.js";
import { CGI_ENDPOINTS } from "../../shared/cgiSpec.js";
import { num } from "../core/kvParser.js";
import * as session from "./session.js";

export interface DeviceSnapshot {
  deviceInfo?: ParsedKv;
  ptzCap?: PtzCapability;
  protocolInfo?: ParsedKv;
  streams: StreamInfo[];
  transactions: CgiTransaction[];
  /** 조회 중 실패한 항목. 실패도 결과의 일부다. */
  failures: { id: string; reason: string }[];
}

function toPtzCap(parsed: ParsedKv): PtzCapability {
  const support = parsed.values.ptzSupport ?? parsed.values["p tz Support"];
  return {
    presetMaxNum: num(parsed, "presetMaxNum"),
    tourMaxNum: num(parsed, "tourMaxNum"),
    tourPresetMaxNum: num(parsed, "tourPresetMaxNum"),
    scanMaxNum: num(parsed, "scanMaxNum"),
    ptzSupport: support === undefined ? undefined : support !== "0",
    raw: parsed,
  };
}

const encName = (t: number): string => VIDEO_ENCODER_TYPES[t] ?? `타입${t}`;

/**
 * streamAbility 의 중첩 루프에서 스트림별 *능력*을 뽑아낸다.
 * 여기서 나오는 인코더 목록은 "낼 수 있는 것"이지 "지금 설정된 것"이 아니다.
 */
function toStreamCapabilities(parsed: ParsedKv): StreamInfo[] {
  const items = parsed.loops.AVStream ?? [];
  return items.map((item, idx) => {
    const streamID = Number(item.values.streamID ?? idx + 1);
    const encoders = item.loops.AVStreamEncoderAbility ?? [];
    const capableEncoderTypes = encoders
      .map((e) => Number(e.values.streamEncoderType))
      .filter((n) => Number.isFinite(n));

    // 중첩 루프를 쓰지 않는 장비를 대비해 평면 값도 본다.
    const flat = Number(item.values.streamEncoderType);
    if (Number.isFinite(flat) && !capableEncoderTypes.includes(flat)) {
      capableEncoderTypes.push(flat);
    }

    const capableResolutions = [
      ...new Set(
        encoders
          .flatMap((e) => e.loops.videoResolution ?? [])
          .map((r) => r.values.resolution)
          .filter((r): r is string => !!r),
      ),
    ];

    return {
      streamID,
      capableEncoderTypes,
      capableEncoderNames: capableEncoderTypes.map(encName).join(", "),
      capableResolutions,
      mjpegCapable: capableEncoderTypes.includes(2),
      mjpegReady: false, // 현재 설정은 아래에서 AVStream 으로 채운다
    };
  });
}

/** AVStream(get) 으로 스트림의 *현재* 설정을 채워 넣는다. */
function applyCurrentConfig(info: StreamInfo, parsed: ParsedKv): StreamInfo {
  const t = Number(parsed.values.videoEncoderType);
  const hasType = Number.isFinite(t);
  return {
    ...info,
    streamName: parsed.values.streamName ?? info.streamName,
    videoEncoderType: hasType ? t : info.videoEncoderType,
    videoEncoderName: hasType ? encName(t) : info.videoEncoderName,
    resolution: parsed.values.resolution ?? info.resolution,
    frameRate: num(parsed, "frameRate") ?? info.frameRate,
    bitRate: num(parsed, "bitRate") ?? info.bitRate,
    mjpegReady: hasType && t === 2,
    // 능력 조회가 안 되는 장비라면 현재 인코더라도 능력 목록에 넣어 준다.
    mjpegCapable: info.mjpegCapable || (hasType && t === 2),
  };
}

async function tryGet(
  id: keyof typeof CGI_ENDPOINTS,
  failures: DeviceSnapshot["failures"],
  transactions: CgiTransaction[],
): Promise<ParsedKv | undefined> {
  const tx = await session.client().request(CGI_ENDPOINTS[id]);
  transactions.push(tx);
  if (!tx.ok) {
    failures.push({ id, reason: tx.error ?? `HTTP ${tx.response?.status ?? "?"} / ${tx.parsed?.error?.message ?? "형식 불일치"}` });
    return undefined;
  }
  return tx.parsed;
}

/** 장비 정보를 한 번에 훑는다. 개별 실패는 전체를 중단시키지 않는다. */
export async function collect(): Promise<DeviceSnapshot> {
  const transactions: CgiTransaction[] = [];
  const failures: DeviceSnapshot["failures"] = [];

  const deviceInfo = await tryGet("deviceInfo", failures, transactions);
  const ptzCapRaw = await tryGet("ptzCap", failures, transactions);
  const protocolInfo = await tryGet("protocolInfo", failures, transactions);
  const abilityRaw = await tryGet("streamAbility", failures, transactions);

  let streams = abilityRaw ? toStreamCapabilities(abilityRaw) : [];

  // streamAbility 가 없는 장비(lite 계열)는 현재 대상 스트림 하나만 다룬다.
  if (!streams.length) {
    streams = [
      {
        streamID: session.getTarget().streamID,
        capableEncoderTypes: [],
        capableResolutions: [],
        mjpegCapable: false,
        mjpegReady: false,
      },
    ];
  }

  // 각 스트림의 *현재* 설정을 AVStream 으로 읽어 채운다.
  // 능력과 현재 설정을 섞으면 "MJPEG 되는 줄 알았는데 안 되는" 상황이 생긴다.
  streams = await Promise.all(
    streams.map(async (s) => {
      const tx = await session
        .client()
        .request(CGI_ENDPOINTS.avStreamGet, { streamID: s.streamID }, { label: `스트림 ${s.streamID} 현재 설정` });
      transactions.push(tx);
      return tx.ok && tx.parsed ? applyCurrentConfig(s, tx.parsed) : s;
    }),
  );

  if (deviceInfo) {
    const { guessFamily } = await import("./probe.js");
    session.setFamily(guessFamily(deviceInfo.values));
  }

  streamCache = { key: cacheKey(), streams, trusted: failures.length === 0 };

  return {
    deviceInfo,
    ptzCap: ptzCapRaw ? toPtzCap(ptzCapRaw) : undefined,
    protocolInfo,
    streams,
    transactions,
    failures,
  };
}

// ---------------------------------------------------------------------------
// MJPEG 대상 스트림 자동 선택
// ---------------------------------------------------------------------------

/**
 * MJPEG 직결은 대상 슬롯이 *지금* MJPEG 로 설정돼 있어야 하는 유일한 방식이다.
 * (문서 2.1.1 Table 2-1-2 — mjpegplay=1 은 "MJPEG stream access" 전용)
 *
 * RTSP·스냅샷에는 이런 제약이 없다. RTSP 는 슬롯의 코덱을 그대로 실어 나르고,
 * image.cgi 의 streamID 는 optional 이라(문서 2.3 Table 2-3-2) 어느 슬롯이든 JPEG 이 온다.
 * 그래서 자동 선택은 MJPEG 에만 적용한다.
 */
export interface MjpegStreamPick {
  streamID: number;
  source: StreamPickSource;
  /** 판단 근거로 쓴 스트림 목록. 화면·리포트에 그대로 보여 준다. */
  candidates: StreamInfo[];
  /** 자동 선택을 못 한 이유. 실패 메시지에 그대로 실린다. */
  reason?: string;
}

/**
 * collect() 결과 캐시. 재생 버튼마다 전체 조회를 돌릴 수는 없다.
 *
 * trusted=false 는 조회 중 실패가 있었다는 뜻이라 자동 선택 근거로 쓰지 않는다.
 * 깨진 응답 한 번을 캐시에 눌러앉히면, 망이 회복돼도 잘못된 판단이 계속 남는다.
 */
let streamCache: { key: string; streams: StreamInfo[]; trusted: boolean } | undefined;

function cacheKey(): string {
  const t = session.getTarget();
  return `${t.host}:${t.port}${t.basePath}/${t.cameraID}`;
}

/** 대상 변경·인코더 변경 후에는 반드시 호출한다. 안 그러면 옛 판단이 남는다. */
export function invalidateStreamCache(): void {
  streamCache = undefined;
}

async function streamsForPick(): Promise<StreamInfo[]> {
  // 캐시는 "MJPEG 슬롯을 찾았다"는 *긍정* 답만 재사용한다.
  //
  // 부정 답("못 찾음")은 잘린 응답·일시적 오류로도 똑같이 나온다. 게다가 잘린 본문은
  // HTTP 200 이라 tx.ok 가 true 여서 failures 에도 안 잡힌다. 그걸 캐시에 눌러앉히면
  // 망이 회복된 뒤에도 "이 장비는 MJPEG 이 없다"는 오판이 계속 남는다.
  const reusable =
    streamCache?.key === cacheKey() &&
    streamCache.trusted &&
    streamCache.streams.some((s) => s.mjpegReady);

  if (reusable && streamCache) return streamCache.streams;
  return (await collect()).streams;
}

export async function resolveMjpegStream(): Promise<MjpegStreamPick> {
  const t = session.getTarget();

  // 1. 수동 지정이 최우선. 자동화가 진단을 막아서는 안 된다.
  if (t.mjpegStreamID !== undefined) {
    return {
      streamID: t.mjpegStreamID,
      source: "manual",
      candidates: streamCache?.streams ?? [],
    };
  }

  // 2. 제품군이 아예 미지원이면 조회할 이유가 없다.
  const family = session.getFamily();
  if (family && !CGI_ENDPOINTS.mjpegStream.families.includes(family)) {
    return {
      streamID: t.streamID,
      source: "fallback",
      candidates: [],
      reason: `${family} 제품군은 MJPEG 직결을 지원하지 않습니다 (문서 2.1.1)`,
    };
  }

  const streams = await streamsForPick();
  const ready = streams
    .filter((s) => s.mjpegReady)
    .sort((a, b) => a.streamID - b.streamID);

  if (ready.length) {
    return { streamID: ready[0].streamID, source: "auto", candidates: streams };
  }

  // 3. MJPEG 슬롯이 없어도 막지 않는다.
  //    "MJPEG 아니면 거부한다"는 규칙은 문서에 명시돼 있지 않고, 목이 강제할 뿐이다.
  //    실물이 다를 수 있으므로 시도해 보고 raw 응답을 남긴다.
  const convertible = streams.filter((s) => s.mjpegCapable).map((s) => s.streamID);
  return {
    streamID: t.streamID,
    source: "fallback",
    candidates: streams,
    reason: convertible.length
      ? `MJPEG 로 설정된 스트림이 없습니다. streamID ${convertible.join(", ")} 는 전환할 수 있습니다 (쓰기 모드 → 인코더를 2로 변경)`
      : "MJPEG 로 설정된 스트림이 없습니다",
  };
}

/** 현재 streamID 의 인코더 설정을 읽어 백업해 둔다. 변경 전에 반드시 호출. */
export async function readStreamConfig(): Promise<{ tx: CgiTransaction; values: Record<string, string> }> {
  const tx = await session.client().request(CGI_ENDPOINTS.avStreamGet);
  const values = tx.parsed?.values ?? {};
  if (tx.ok && Object.keys(values).length) {
    const t = session.getTarget();
    session.saveBackup(`AVStream:${t.cameraID}:${t.streamID}`, values);
  }
  return { tx, values };
}

/** 인코더 타입 변경 (MJPEG 전환 등). 쓰기 모드 필요. */
export async function setEncoderType(videoEncoderType: number): Promise<CgiTransaction> {
  session.assertWritable();
  await readStreamConfig(); // 백업 먼저
  const tx = await session.client().request(CGI_ENDPOINTS.avStreamSet, { videoEncoderType });
  invalidateStreamCache(); // 인코더가 바뀌었으면 MJPEG 자동 선택도 다시 판단해야 한다
  return tx;
}

/** 백업해 둔 인코더 설정으로 원복. */
export async function restoreStreamConfig(): Promise<CgiTransaction | undefined> {
  session.assertWritable();
  const t = session.getTarget();
  const key = `AVStream:${t.cameraID}:${t.streamID}`;
  const backup = session.getBackup(key);
  if (!backup?.videoEncoderType) return undefined;
  const tx = await session
    .client()
    .request(CGI_ENDPOINTS.avStreamSet, { videoEncoderType: backup.videoEncoderType });
  if (tx.ok) session.clearBackup(key);
  invalidateStreamCache();
  return tx;
}
