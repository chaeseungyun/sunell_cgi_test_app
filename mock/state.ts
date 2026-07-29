/**
 * 목 카메라의 내부 상태.
 *
 * 실물 없이 개발하기 위한 기준 장비다. 두 가지를 흉내 낸다:
 *  - 제품군별 지원 범위 차이 (IPC / IPC-lite / NVR)
 *  - 현장에서 만날 고장 상황 (401, 지연, 깨진 응답, 빈 목록)
 */

export type MockProfile = "IPC" | "IPC-lite" | "NVR";

export interface ProfileDef {
  name: MockProfile;
  deviceInfo: Record<string, string>;
  ptzCap: Record<string, string>;
  /** 이 제품군이 지원하지 않는 기능. 요청하면 error 를 돌려준다. */
  unsupported: Set<string>;
  /** 스냅샷에 type=snap & streamID 가 필요한가. */
  snapshotNeedsType: boolean;
}

const PROFILES: Record<MockProfile, ProfileDef> = {
  IPC: {
    name: "IPC",
    deviceInfo: {
      deviceID: "159356",
      deviceName: "",
      deviceType: "1",
      productModel: "IPV57/41CLDR/Z/13",
      manufacturerID: "003",
      manufacturerName: "IPCamera",
      MACAddress: "00:1C:27:15:93:56",
      hardwareVer: "V060101_1",
      softwareVer: "v3.5.0804.1003.3.0.27.4.0",
      channelNum: "1",
      alarmInNum: "1",
      alarmOutNum: "1",
      RS485Num: "0",
      ubootVersion: "v1.0_20221109",
      kerneVersion: "v1.0_20221122",
      networkCardNum: "1",
    },
    ptzCap: { presetMaxNum: "16", tourMaxNum: "4", tourPresetMaxNum: "12", scanMaxNum: "12" },
    unsupported: new Set(),
    snapshotNeedsType: false,
  },

  "IPC-lite": {
    name: "IPC-lite",
    deviceInfo: {
      deviceID: "884411",
      deviceType: "1",
      productModel: "IPE41LITE/M/28",
      manufacturerName: "IPCamera",
      MACAddress: "00:1C:27:88:44:11",
      hardwareVer: "V010203_2",
      softwareVer: "v4.1.0220.1001.3.0.11.0.0",
      channelNum: "1",
    },
    ptzCap: { presetMaxNum: "8", tourMaxNum: "2", scanMaxNum: "0" },
    // 문서에서 "IPC excluding the lite series" 로 표시된 기능들
    unsupported: new Set([
      "streamAbility",
      "protocolInfo",
      "getPosition",
      "setPosition",
      "getPositionRange",
      "3DPosition",
      "zoom",
      "runAutoIris",
      "mjpegStream",
      "httpStream",
    ]),
    snapshotNeedsType: true,
  },

  NVR: {
    name: "NVR",
    deviceInfo: {
      deviceID: "770022",
      deviceType: "2",
      productModel: "NVR3116-P16",
      manufacturerName: "IPCamera",
      MACAddress: "00:1C:27:77:00:22",
      hardwareVer: "V020100_1",
      softwareVer: "v5.0.1120.1002.3.0.4.0.0",
      channelNum: "16",
    },
    ptzCap: { presetMaxNum: "255", tourMaxNum: "8", tourPresetMaxNum: "32", scanMaxNum: "4" },
    unsupported: new Set(["getPosition", "setPosition", "3DPosition", "mjpegStream", "httpStream"]),
    snapshotNeedsType: true,
  },
};

export interface FaultConfig {
  /** 요구하는 인증 방식. "any" 면 아무거나 통과, "none" 이면 인증 없음. */
  requireAuth: "basic" | "urlparam" | "any" | "none";
  /** 매 요청 앞에 붙는 인위적 지연(ms). */
  delayMs: number;
  /** 이 비율(0~1)로 요청을 무작위 실패시킨다. */
  failRate: number;
  /** 응답을 중간에서 자른다. 파서의 내성 확인용. */
  truncate: boolean;
  /** key=value 가 아닌 쓰레기 줄을 섞는다. */
  garbage: boolean;
  /** listPreset 이 빈 목록을 돌려준다. */
  emptyPresets: boolean;
  /**
   * 문서 2.5.1 의 "ptz.cgi 는 userName/password 가 첫 번째·두 번째 파라미터" 규칙을
   * 엄격히 강제한다. 켜 두면 클라이언트의 파라미터 순서 처리를 검증할 수 있다.
   */
  enforceCredOrder: boolean;
}

export interface StreamConfig {
  streamName: string;
  videoEncoderType: number;
  audioEncoderType: number;
  resolution: string;
  frameRate: number;
  iFrameInterval: number;
  bitRateType: number;
  bitRate: number;
  quality: number;
}

class MockState {
  profile: ProfileDef = PROFILES.IPC;

  pan = 0;
  tilt = 0;
  zoom = 1;

  /** 연속 이동 속도. rotate 로 설정되고 stop 으로 지워진다. */
  panSpeed = 0;
  tiltSpeed = 0;
  zoomSpeed = 0;

  /** 프리셋 이동 목표. 도달하면 지워진다. */
  target?: { pan: number; tilt: number; zoom: number };
  lastPresetID?: number;
  lastPresetName?: string;

  presets = new Map<number, { name: string; pan: number; tilt: number; zoom: number }>();

  streams = new Map<number, StreamConfig>();

  faults: FaultConfig = {
    requireAuth: "any",
    delayMs: 0,
    failRate: 0,
    truncate: false,
    garbage: false,
    emptyPresets: false,
    enforceCredOrder: false,
  };

  frame = 0;

  constructor() {
    this.reset();
  }

  reset(): void {
    // 주입한 오류도 함께 해제한다.
    // 안 지우면 폴트가 누적돼, 다음 검사의 실패 원인을 장비 문제로 오진하게 된다.
    this.faults = {
      requireAuth: "any",
      delayMs: 0,
      failRate: 0,
      truncate: false,
      garbage: false,
      emptyPresets: false,
      enforceCredOrder: false,
    };

    this.pan = 0;
    this.tilt = 0;
    this.zoom = 1;
    this.panSpeed = 0;
    this.tiltSpeed = 0;
    this.zoomSpeed = 0;
    this.target = undefined;
    this.lastPresetID = undefined;
    this.lastPresetName = undefined;

    this.presets = new Map([
      [1, { name: "GATE", pan: 0, tilt: 0, zoom: 1 }],
      [2, { name: "YARD", pan: 60, tilt: 10, zoom: 2 }],
      [3, { name: "DOCK", pan: 120, tilt: -15, zoom: 1.5 }],
      [4, { name: "ROAD", pan: 200, tilt: 20, zoom: 3 }],
    ]);

    this.streams = new Map([
      [1, mkStream("stream1", 8, "1920*1080", 25, 4096)],
      [2, mkStream("stream2", 1, "1280*720", 15, 2048)],
      [3, mkStream("stream3", 2, "640*480", 10, 1024)], // MJPEG 인 서브스트림
    ]);
  }

  setProfile(name: MockProfile): void {
    this.profile = PROFILES[name] ?? PROFILES.IPC;
  }

  supports(feature: string): boolean {
    return !this.profile.unsupported.has(feature);
  }

  get moving(): boolean {
    return !!this.target || this.panSpeed !== 0 || this.tiltSpeed !== 0 || this.zoomSpeed !== 0;
  }

  /** 100ms 마다 호출. 속도/목표에 따라 좌표를 갱신한다. */
  tick(dtMs: number): void {
    const dt = dtMs / 1000;

    if (this.target) {
      const t = this.target;
      const speed = 90; // deg/s
      const stepBudget = speed * dt;
      const dPan = shortestDelta(this.pan, t.pan);
      const dTilt = t.tilt - this.tilt;
      const dZoom = t.zoom - this.zoom;
      const dist = Math.hypot(dPan, dTilt);

      if (dist <= stepBudget) {
        this.pan = norm360(t.pan);
        this.tilt = t.tilt;
        this.zoom = t.zoom;
        this.target = undefined;
      } else {
        this.pan = norm360(this.pan + (dPan / dist) * stepBudget);
        this.tilt = clamp(this.tilt + (dTilt / dist) * stepBudget, -90, 90);
        this.zoom = clamp(this.zoom + dZoom * dt * 2, 1, 30);
      }
      return;
    }

    // rotate 속도(-63~63)를 초당 각도로 환산
    if (this.panSpeed) this.pan = norm360(this.pan + (this.panSpeed / 63) * 60 * dt);
    if (this.tiltSpeed) this.tilt = clamp(this.tilt + (this.tiltSpeed / 63) * 40 * dt, -90, 90);
    if (this.zoomSpeed) this.zoom = clamp(this.zoom + this.zoomSpeed * dt * 1.5, 1, 30);
  }

  stopAll(): void {
    this.panSpeed = 0;
    this.tiltSpeed = 0;
    this.zoomSpeed = 0;
    this.target = undefined;
  }

  gotoPreset(id: number): boolean {
    const p = this.presets.get(id);
    if (!p) return false;
    this.stopAll();
    this.target = { pan: p.pan, tilt: p.tilt, zoom: p.zoom };
    this.lastPresetID = id;
    this.lastPresetName = p.name;
    return true;
  }
}

function mkStream(
  streamName: string,
  videoEncoderType: number,
  resolution: string,
  frameRate: number,
  bitRate: number,
): StreamConfig {
  return {
    streamName,
    videoEncoderType,
    audioEncoderType: 102,
    resolution,
    frameRate,
    iFrameInterval: 50,
    bitRateType: 2,
    bitRate,
    quality: 5,
  };
}

function norm360(v: number): number {
  return ((v % 360) + 360) % 360;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function shortestDelta(from: number, to: number): number {
  let d = ((to - from + 180) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

export const state = new MockState();
export { PROFILES };
