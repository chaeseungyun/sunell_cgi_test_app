/**
 * 서버·UI·목 카메라가 공유하는 도메인 모델.
 *
 * 설계 원칙: 어떤 응답도 "파싱 실패 = 실패"가 되어서는 안 된다.
 * 모든 응답 구조는 파싱 결과와 raw 본문을 함께 들고 다닌다.
 * 문서와 실제 장비가 다를 때 진실은 항상 raw 쪽이다.
 */

/** 문서가 구분하는 제품군. 절 제목의 괄호 표기가 곧 지원 범위다. */
export type ProductFamily = "IPC" | "IPC-lite" | "NVR";

/**
 * 인증 방식.
 * 문서 1.2절은 basic과 urlparam 두 가지만 명시하지만,
 * 실제 장비가 다를 수 있어 digest/none까지 프로브 대상에 넣는다.
 */
export type AuthMode = "basic" | "urlparam" | "digest" | "none";

export const AUTH_MODES: AuthMode[] = ["basic", "urlparam", "digest", "none"];

/** 검사 대상 카메라 한 대. */
export interface CameraTarget {
  host: string;
  port: number;
  username: string;
  password: string;
  /** 문서 기준 1-based. 한화(0-based)와 다르니 주의. */
  cameraID: number;
  streamID: number;
  /**
   * MJPEG 직결에만 쓰는 대상 스트림.
   *
   * 비워 두면 videoEncoderType=2 인 슬롯을 자동으로 찾는다.
   * MJPEG 은 "지금 그 슬롯이 MJPEG 이어야" 되는 유일한 방식이라(문서 2.1.1 Table 2-1-2),
   * 나머지 방식과 달리 대상을 따로 가진다. 값을 넣으면 자동 탐색보다 우선한다.
   */
  mjpegStreamID?: number;
  authMode: AuthMode;
  /** 기본 "/cgi-bin". 장비가 다른 경로를 쓸 경우 현장에서 교체한다. */
  basePath: string;
  timeoutMs: number;
}

export const DEFAULT_TARGET: CameraTarget = {
  host: "127.0.0.1",
  port: 8080,
  username: "admin",
  password: "admin",
  cameraID: 1,
  streamID: 1,
  authMode: "basic",
  basePath: "/cgi-bin",
  timeoutMs: 8000,
};

// ---------------------------------------------------------------------------
// CGI 스펙 (shared/cgiSpec.ts 에서 사용)
// ---------------------------------------------------------------------------

export type CgiModule =
  | "param.cgi"
  | "ptz.cgi"
  | "image.cgi"
  | "video.cgi"
  | "record.cgi"
  | "alarm.cgi"
  | "operate.cgi"
  | "sensor.cgi"
  | "audio.cgi"
  | "upgrade.cgi";

/**
 * 응답 해석 방식.
 * - kv     : `key=value` 평문
 * - loop   : `XBegin` / `next_XURL` / `XEnd` 반복 블록
 * - ok     : "OK" 또는 "error, Return=N"
 * - text   : 단일 문자열 (RTSP URL 등)
 * - binary : 이미지/스트림. 본문을 문자열로 다루지 않는다.
 */
export type ParseMode = "kv" | "loop" | "ok" | "text" | "binary";

export interface LoopSpec {
  /** 마커 접두사. "preset" → presetBegin / next_presetURL / presetEnd */
  name: string;
  /** 항목 하나를 구성하는 키. 이 키가 다시 나오면 새 항목으로 본다. */
  itemKeys: string[];
}

export interface CgiEndpointSpec {
  id: string;
  label: string;
  module: CgiModule;
  /** 값에 `{cameraID}` 같은 자리표시자를 쓸 수 있다. */
  params: Record<string, string>;
  parse: ParseMode;
  loop?: LoopSpec;
  families: ProductFamily[];
  /** 장비 상태를 바꾸는가. true면 쓰기 모드에서만 실행된다. */
  write?: boolean;
  /** 문서 절 번호. 현장에서 원문 대조용. */
  docRef: string;
  note?: string;
}

// ---------------------------------------------------------------------------
// 파싱 결과
// ---------------------------------------------------------------------------

export interface ParsedKv {
  /** 단일 값 키. 같은 키가 반복되면 마지막 값이 남고 repeated 에도 쌓인다. */
  values: Record<string, string>;
  /** 루프 블록. 키는 루프 이름(preset, AVStream ...). */
  loops: Record<string, ParsedLoopItem[]>;
  /** 같은 키가 여러 번 등장한 경우 전부 보관. */
  repeated: Record<string, string[]>;
  /** `error, Return=N` 형태의 오류 응답. */
  error?: { code: number; message: string };
  /** `key=value` 로 해석되지 않은 줄. 포맷이 다를 때의 단서. */
  unparsedLines: string[];
}

export interface ParsedLoopItem {
  values: Record<string, string>;
  /** 중첩 루프 (예: AVStream 안의 videoResolution). */
  loops: Record<string, ParsedLoopItem[]>;
}

// ---------------------------------------------------------------------------
// 트랜잭션 기록
// ---------------------------------------------------------------------------

export interface CgiTransaction {
  id: string;
  ts: string;
  label: string;
  target: string;
  request: {
    method: string;
    /** UI 표시용 전체 URL. 파일에 기록될 때는 비밀번호가 가려진다. */
    url: string;
    authMode: AuthMode;
    headers: Record<string, string>;
  };
  response?: {
    status: number;
    statusText: string;
    contentType: string;
    headers: Record<string, string>;
    /** 텍스트 응답의 raw 본문. binary면 생략되고 bodyBytes만 남는다. */
    bodyRaw?: string;
    bodyBytes: number;
  };
  parsed?: ParsedKv;
  durationMs: number;
  ok: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// 프로브 (경로 × 인증 조합 스윕)
// ---------------------------------------------------------------------------

export interface ProbeAttempt {
  basePath: string;
  authMode: AuthMode;
  status?: number;
  durationMs: number;
  /** deviceInfo 로 판정한 성공 여부. */
  success: boolean;
  /** 응답 앞부분. 실패해도 이걸 보고 원인을 짚는다. */
  preview: string;
  error?: string;
}

export interface ProbeResult {
  attempts: ProbeAttempt[];
  winner?: { basePath: string; authMode: AuthMode };
  deviceInfo?: ParsedKv;
  family?: ProductFamily;
}

// ---------------------------------------------------------------------------
// 장비 정보
// ---------------------------------------------------------------------------

export interface PtzCapability {
  presetMaxNum?: number;
  tourMaxNum?: number;
  tourPresetMaxNum?: number;
  scanMaxNum?: number;
  ptzSupport?: boolean;
  raw: ParsedKv;
}

export interface Preset {
  presetID: number;
  presetName: string;
}

export interface PtzPosition {
  pan: number;
  tilt: number;
  zoom: number;
}

/** 문서 2.6절 videoEncoderType 상수. */
export const VIDEO_ENCODER_TYPES: Record<number, string> = {
  1: "H264",
  2: "MJPEG",
  4: "H264_MAIN",
  5: "H264_HIGH",
  8: "H265_MAIN",
};

/**
 * 스트림 한 개의 정보.
 *
 * 능력(capability)과 현재 설정(current)을 반드시 구분한다.
 * streamAbility 는 "이 스트림이 낼 수 있는 인코더 목록"을 주고,
 * AVStream(get) 은 "지금 무엇으로 설정돼 있는지"를 준다.
 * MJPEG 직결 스트리밍은 *지금* MJPEG 여야 되므로 후자가 기준이다.
 */
export interface StreamInfo {
  streamID: number;
  streamName?: string;
  /** 현재 설정된 인코더 (AVStream get). */
  videoEncoderType?: number;
  videoEncoderName?: string;
  /** 낼 수 있는 인코더 목록 (streamAbility). */
  capableEncoderTypes: number[];
  capableEncoderNames?: string;
  /** 현재 설정된 해상도. */
  resolution?: string;
  /** 지원 해상도 목록. */
  capableResolutions: string[];
  frameRate?: number;
  bitRate?: number;
  /** MJPEG 로 전환할 수 있는가 (능력). */
  mjpegCapable: boolean;
  /** 지금 당장 MJPEG 직결 스트리밍이 되는가 (현재 설정이 2). */
  mjpegReady: boolean;
}

// ---------------------------------------------------------------------------
// 스트리밍
// ---------------------------------------------------------------------------

export type StreamMethod = "snapshot" | "mjpeg" | "rtsp" | "http-h264";

/**
 * MJPEG 대상 스트림을 고른 근거.
 *
 *  manual   — 사용자가 직접 지정 (자동 탐색보다 우선)
 *  auto     — videoEncoderType=2 로 설정된 슬롯을 찾아냄
 *  fallback — MJPEG 슬롯이 없어 현재 target.streamID 로 시도
 */
export type StreamPickSource = "manual" | "auto" | "fallback";

export interface StreamMethodStatus {
  method: StreamMethod;
  state: "idle" | "testing" | "live" | "ok" | "failed";
  /** 첫 바이트/첫 프레임까지 걸린 시간. */
  firstByteMs?: number;
  framesReceived?: number;
  bytesReceived?: number;
  fps?: number;
  contentType?: string;
  error?: string;
  /** RTSP 실패 시 원인 파악에 필수. */
  ffmpegLog?: string[];
  /** 실제로 요청한 streamID. MJPEG 은 자동 선택될 수 있어 결과를 남긴다. */
  streamID?: number;
  /** 그 streamID 를 고른 근거. 현장에서 "왜 됐는지"를 재구성하려면 필요하다. */
  streamSource?: StreamPickSource;
}

// ---------------------------------------------------------------------------
// 시나리오 자동 실행
// ---------------------------------------------------------------------------

export type StepVerdict = "pass" | "fail" | "warn" | "skip";

export interface ScenarioStepResult {
  id: string;
  label: string;
  verdict: StepVerdict;
  durationMs: number;
  detail: string;
  /** 화면에서 raw 를 펼쳐볼 수 있도록 트랜잭션 id 를 물려준다. */
  transactionId?: string;
}

export interface ScenarioResult {
  startedAt: string;
  finishedAt: string;
  target: string;
  steps: ScenarioStepResult[];
  summary: { pass: number; fail: number; warn: number; skip: number };
}

// ---------------------------------------------------------------------------
// 탐색
// ---------------------------------------------------------------------------

export interface DiscoveredDevice {
  address: string;
  source: "onvif" | "portscan" | "manual";
  /** ONVIF WS-Discovery 가 준 XAddrs / 스코프. */
  xaddrs?: string[];
  scopes?: string[];
  openPorts?: number[];
  hint?: string;
}

// ---------------------------------------------------------------------------
// 세션 (서버가 들고 있는 현재 상태)
// ---------------------------------------------------------------------------

export interface SessionState {
  target: CameraTarget;
  writeEnabled: boolean;
  family?: ProductFamily;
  probe?: ProbeResult;
  /** 쓰기 전 원본 설정 백업. 원복 버튼이 이걸 쓴다. */
  backups: Record<string, Record<string, string>>;
  recordingFile?: string;
}
