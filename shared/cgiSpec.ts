/**
 * CGI 엔드포인트를 "코드"가 아니라 "데이터"로 선언한다.
 *
 * 이 파일이 이 프로젝트의 핵심이다. 출장지에서 문서와 실제 장비가 다를 때
 * 서비스 코드를 고치는 대신 여기 한 줄만 바꾸면 된다.
 * UI 의 [스펙] 탭이 이 정의를 런타임에 덮어쓸 수 있게 되어 있다.
 *
 * 출처: CGI Protocol Documentation-20251126 (Sunell 계열, RTSP 경로 /snl/live/...)
 */

import type { CgiEndpointSpec } from "./types.js";

const ALL: CgiEndpointSpec["families"] = ["IPC", "IPC-lite", "NVR"];

export const CGI_ENDPOINTS: Record<string, CgiEndpointSpec> = {
  // --- param.cgi : 장비 정보와 설정 -----------------------------------------

  deviceInfo: {
    id: "deviceInfo",
    label: "장비 정보",
    module: "param.cgi",
    params: { action: "get", type: "deviceInfo" },
    parse: "kv",
    families: ALL,
    docRef: "2.6.1",
    note: "연결 프로브의 판정 기준. 가장 먼저 성공해야 하는 요청.",
  },

  ptzCap: {
    id: "ptzCap",
    label: "PTZ 능력",
    module: "ptz.cgi",
    params: { action: "get", type: "ptzCap", cameraID: "{cameraID}" },
    parse: "kv",
    families: ALL,
    docRef: "2.5.2",
    note: "presetMaxNum 으로 프리셋 최대 개수를 확인한다.",
  },

  streamAbility: {
    id: "streamAbility",
    label: "스트림 능력",
    module: "param.cgi",
    params: { action: "get", type: "streamAbility", cameraID: "{cameraID}" },
    parse: "loop",
    loop: { name: "AVStream", itemKeys: ["streamID"] },
    families: ["IPC", "NVR"],
    docRef: "2.6.4",
    note: "MJPEG(2) 지원 여부와 해상도 목록. 중첩 루프라 파싱이 가장 까다롭다.",
  },

  protocolInfo: {
    id: "protocolInfo",
    label: "프로토콜 정보",
    module: "param.cgi",
    params: { action: "get", type: "protocolInfo" },
    parse: "kv",
    families: ["IPC", "NVR"],
    docRef: "2.6.7.1",
    note: "rtspRule 로 RTSP 경로 규칙을, onvifUuid 로 ONVIF 지원을 확인.",
  },

  avStreamGet: {
    id: "avStreamGet",
    label: "스트림 설정 조회",
    module: "param.cgi",
    params: {
      action: "get",
      type: "AVStream",
      cameraID: "{cameraID}",
      streamID: "{streamID}",
    },
    parse: "kv",
    families: ALL,
    docRef: "2.6.4.1",
    note: "videoEncoderType 이 2(MJPEG)여야 MJPEG 직결 스트리밍이 된다.",
  },

  avStreamSet: {
    id: "avStreamSet",
    label: "스트림 설정 변경",
    module: "param.cgi",
    params: {
      action: "set",
      type: "AVStream",
      cameraID: "{cameraID}",
      streamID: "{streamID}",
      videoEncoderType: "{videoEncoderType}",
    },
    parse: "ok",
    families: ["IPC", "NVR"],
    write: true,
    docRef: "2.6.4.2",
    note: "실행 전 avStreamGet 결과를 백업해 두고, 원복 버튼으로 되돌린다.",
  },

  // --- ptz.cgi : 프리셋 -----------------------------------------------------

  listPreset: {
    id: "listPreset",
    label: "프리셋 목록",
    module: "ptz.cgi",
    params: { action: "listPreset", cameraID: "{cameraID}" },
    parse: "loop",
    loop: { name: "preset", itemKeys: ["presetID", "presetName"] },
    families: ALL,
    docRef: "2.5.4.4",
    note: "presetBegin / next_presetURL / presetEnd 마커로 끊어 읽는다.",
  },

  presetInvoke: {
    id: "presetInvoke",
    label: "프리셋 이동",
    module: "ptz.cgi",
    params: {
      action: "presetInvoke",
      cameraID: "{cameraID}",
      presetID: "{presetID}",
    },
    parse: "ok",
    families: ALL,
    docRef: "2.5.4.2",
    note: "OK 응답만 믿지 말 것. getPosition 전후 비교로 실제 이동을 검증한다.",
  },

  presetAdd: {
    id: "presetAdd",
    label: "프리셋 등록",
    module: "ptz.cgi",
    params: {
      action: "presetAdd",
      cameraID: "{cameraID}",
      presetID: "{presetID}",
      presetName: "{presetName}",
    },
    parse: "ok",
    families: ALL,
    write: true,
    docRef: "2.5.4.1",
  },

  presetDelete: {
    id: "presetDelete",
    label: "프리셋 삭제",
    module: "ptz.cgi",
    params: {
      action: "presetDelete",
      cameraID: "{cameraID}",
      presetID: "{presetID}",
    },
    parse: "ok",
    families: ALL,
    write: true,
    docRef: "2.5.4.3",
  },

  // --- ptz.cgi : 조작 -------------------------------------------------------

  rotate: {
    id: "rotate",
    label: "방향 이동",
    module: "ptz.cgi",
    params: {
      action: "rotate",
      cameraID: "{cameraID}",
      pan: "{pan}",
      tilt: "{tilt}",
    },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.3",
    note: "pan/tilt 는 각도가 아니라 속도(-63~63). 부호가 방향, 크기가 속도.",
  },

  zoom: {
    id: "zoom",
    label: "줌",
    module: "ptz.cgi",
    params: { action: "zoom", cameraID: "{cameraID}", pan: "{pan}" },
    parse: "ok",
    families: ["IPC"],
    docRef: "2.5.3.1",
    note: "pan = 1(확대) / -1(축소). rotate 의 pan 과 의미가 다르다.",
  },

  stop: {
    id: "stop",
    label: "정지",
    module: "ptz.cgi",
    params: { action: "stop", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.2",
    note: "rotate 는 연속 이동이라 반드시 stop 을 보내야 멈춘다.",
  },

  focusFar: {
    id: "focusFar",
    label: "포커스 멀리",
    module: "ptz.cgi",
    params: { action: "focusFar", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.2",
  },

  focusNear: {
    id: "focusNear",
    label: "포커스 가까이",
    module: "ptz.cgi",
    params: { action: "focusNear", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.2",
  },

  runAutoFocus: {
    id: "runAutoFocus",
    label: "오토포커스",
    module: "ptz.cgi",
    params: { action: "runAutoFocus", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.2",
  },

  irisIncrease: {
    id: "irisIncrease",
    label: "조리개 확대",
    module: "ptz.cgi",
    params: { action: "irisIncrease", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.2",
  },

  irisDecrease: {
    id: "irisDecrease",
    label: "조리개 축소",
    module: "ptz.cgi",
    params: { action: "irisDecrease", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.3.2",
  },

  getPosition: {
    id: "getPosition",
    label: "현재 좌표 조회",
    module: "ptz.cgi",
    params: { action: "getPosition", cameraID: "{cameraID}" },
    parse: "kv",
    families: ["IPC"],
    docRef: "2.5.9.1",
    note: "pan/tilt/zoom 을 float 으로 반환. 이동 검증의 기준값.",
  },

  setPosition: {
    id: "setPosition",
    label: "절대 좌표 이동",
    module: "ptz.cgi",
    params: {
      action: "setPosition",
      cameraID: "{cameraID}",
      pan: "{pan}",
      tilt: "{tilt}",
      zoom: "{zoom}",
    },
    parse: "ok",
    families: ["IPC"],
    docRef: "2.5.9.2",
  },

  getPositionRange: {
    id: "getPositionRange",
    label: "좌표 범위",
    module: "ptz.cgi",
    params: { action: "getPositionRange", cameraID: "{cameraID}" },
    parse: "kv",
    families: ["IPC"],
    docRef: "2.5.9.5",
  },

  position3d: {
    id: "position3d",
    label: "3D 포지셔닝",
    module: "ptz.cgi",
    params: {
      action: "3DPosition",
      cameraID: "{cameraID}",
      PontX: "{PontX}",
      PontY: "{PontY}",
      ZoomRate: "{ZoomRate}",
    },
    parse: "ok",
    families: ["IPC"],
    docRef: "2.5.9.4",
    note: "문서 원문의 오타(PontX/PontY)를 그대로 따른다. 실장비도 이럴 가능성이 높다.",
  },

  goHome: {
    id: "goHome",
    label: "홈 이동",
    module: "ptz.cgi",
    params: { action: "goHome", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    docRef: "2.5.1",
  },

  setHome: {
    id: "setHome",
    label: "홈 지정",
    module: "ptz.cgi",
    params: { action: "setHome", cameraID: "{cameraID}" },
    parse: "ok",
    families: ALL,
    write: true,
    docRef: "2.5.1",
  },

  // --- 영상 -----------------------------------------------------------------

  rtspUrl: {
    id: "rtspUrl",
    label: "RTSP 주소 조회",
    module: "video.cgi",
    params: {
      type: "RTSP",
      cameraID: "{cameraID}",
      streamID: "{streamID}",
    },
    parse: "text",
    families: ALL,
    docRef: "2.1.1.1",
    note: "영상이 아니라 주소 문자열만 반환한다. 재생은 FFmpeg 몫.",
  },

  snapshot: {
    id: "snapshot",
    label: "스냅샷",
    module: "image.cgi",
    params: { cameraID: "{cameraID}", quality: "{quality}" },
    parse: "binary",
    families: ALL,
    docRef: "2.3.1",
    note: "가장 단순한 영상 경로. 연결 확인 후 제일 먼저 시도할 것.",
  },

  snapshotLite: {
    id: "snapshotLite",
    label: "스냅샷 (lite/NVR)",
    module: "image.cgi",
    params: {
      type: "snap",
      cameraID: "{cameraID}",
      streamID: "{streamID}",
      quality: "{quality}",
    },
    parse: "binary",
    families: ["IPC-lite", "NVR"],
    docRef: "2.3.1",
    note: "lite/NVR 은 type=snap 과 streamID 가 추가로 필요하다.",
  },

  mjpegStream: {
    id: "mjpegStream",
    label: "MJPEG 스트림",
    module: "video.cgi",
    params: {
      type: "HTTP",
      cameraID: "{cameraID}",
      streamID: "{streamID}",
      mjpegplay: "1",
    },
    parse: "binary",
    families: ["IPC"],
    docRef: "2.1.1.2",
    note: "대상 스트림이 videoEncoderType=2(MJPEG)로 설정돼 있어야 한다.",
  },

  httpH264Stream: {
    id: "httpH264Stream",
    label: "HTTP H.264 스트림",
    module: "video.cgi",
    params: {
      type: "HTTP",
      cameraID: "{cameraID}",
      streamID: "{streamID}",
      AudioFlag: "0",
    },
    parse: "binary",
    families: ["IPC"],
    docRef: "2.1.1.2",
    note: "multipart 안에 H.264. 결국 디코더가 필요해 RTSP 대비 실익은 적다.",
  },
};

/** ptz.cgi 는 userName/password 가 첫 번째·두 번째 파라미터여야 한다 (문서 2.5.1). */
export const CREDENTIALS_MUST_BE_FIRST: ReadonlySet<string> = new Set(["ptz.cgi"]);

/** 프로브가 시도할 베이스 경로 후보. 위쪽이 문서 표준. */
export const BASE_PATH_CANDIDATES = ["/cgi-bin", "/cgi-bin/", "/", "/stw-cgi"];

export function listEndpoints(): CgiEndpointSpec[] {
  return Object.values(CGI_ENDPOINTS);
}

export function getEndpoint(id: string): CgiEndpointSpec {
  const spec = CGI_ENDPOINTS[id];
  if (!spec) throw new Error(`알 수 없는 엔드포인트: ${id}`);
  return spec;
}
