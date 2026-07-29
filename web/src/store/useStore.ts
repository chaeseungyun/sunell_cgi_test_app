import { create } from "zustand";
import type { CameraTarget, CgiTransaction, ProductFamily, SessionState } from "@shared/types";
import { get, post } from "../api";

export type TabId = "connect" | "check" | "device" | "stream" | "ptz" | "logs";

/**
 * 화면 복잡도.
 *
 * simple — 현장에서 카메라를 확인하는 사람이 쓰는 기본 화면.
 *          연결 → 점검 → 조작 3단계만 보인다.
 * expert — 문서와 실제가 다를 때 파고들기 위한 전체 화면.
 *          스펙 편집·임의 요청·쓰기 작업 같은 탈출구가 여기 있다.
 */
export type UiMode = "simple" | "expert";

const MODE_KEY = "cgi-lab-ui-mode";

interface Store {
  tab: TabId;
  setTab: (t: TabId) => void;

  mode: UiMode;
  setMode: (m: UiMode) => void;

  target: CameraTarget;
  setTargetLocal: (patch: Partial<CameraTarget>) => void;
  pushTarget: () => Promise<void>;

  writeEnabled: boolean;
  setWriteEnabled: (on: boolean) => Promise<void>;

  family?: ProductFamily;
  recordingFile?: string;
  localSubnets: string[];

  logs: CgiTransaction[];
  addLog: (tx: CgiTransaction) => void;
  clearLogs: () => Promise<void>;

  /** 화면 상단에 띄우는 일회성 알림. 오류를 삼키지 않기 위한 통로. */
  toast?: { kind: "ok" | "err"; text: string };
  notify: (kind: "ok" | "err", text: string) => void;

  /**
   * 간단 모드의 "연결하고 점검하기" 한 방 흐름용.
   * 연결 화면이 켜 두면 점검 화면이 열리면서 자동으로 점검을 시작하고 끈다.
   */
  autoCheck: boolean;
  setAutoCheck: (v: boolean) => void;

  refreshState: () => Promise<void>;
  connectLogStream: () => void;
}

const DEFAULT: CameraTarget = {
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

let sse: EventSource | undefined;

function loadMode(): UiMode {
  try {
    return localStorage.getItem(MODE_KEY) === "expert" ? "expert" : "simple";
  } catch {
    return "simple";
  }
}

export const useStore = create<Store>((set, getState) => ({
  tab: "connect",
  setTab: (tab) => set({ tab }),

  mode: loadMode(),
  setMode: (mode) => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* 저장 실패해도 이번 세션에는 적용된다 */
    }
    // 모드를 바꾸면 없어지는 탭이 있으므로 안전한 탭으로 되돌린다.
    const valid: TabId[] =
      mode === "simple" ? ["connect", "check", "ptz"] : ["connect", "device", "stream", "ptz", "logs"];
    set((s) => ({ mode, tab: valid.includes(s.tab) ? s.tab : "connect" }));
  },

  target: DEFAULT,
  setTargetLocal: (patch) => set((s) => ({ target: { ...s.target, ...patch } })),

  pushTarget: async () => {
    const t = getState().target;
    await post("/target", t);
  },

  writeEnabled: false,
  setWriteEnabled: async (on) => {
    await post("/write-mode", { enabled: on });
    set({ writeEnabled: on });
  },

  localSubnets: [],
  logs: [],

  addLog: (tx) =>
    set((s) => {
      const logs = [...s.logs, tx];
      return { logs: logs.length > 400 ? logs.slice(-400) : logs };
    }),

  clearLogs: async () => {
    await post("/logs/clear");
    set({ logs: [] });
  },

  notify: (kind, text) => {
    set({ toast: { kind, text } });
    setTimeout(() => set({ toast: undefined }), kind === "err" ? 8000 : 3500);
  },

  autoCheck: false,
  setAutoCheck: (autoCheck) => set({ autoCheck }),

  refreshState: async () => {
    const s = await get<SessionState & { localSubnets: string[] }>("/state");
    set({
      target: s.target,
      writeEnabled: s.writeEnabled,
      family: s.family,
      recordingFile: s.recordingFile,
      localSubnets: s.localSubnets ?? [],
    });
  },

  connectLogStream: () => {
    sse?.close();
    sse = new EventSource("/api/logs/stream");
    sse.onmessage = (e) => {
      try {
        getState().addLog(JSON.parse(e.data) as CgiTransaction);
      } catch {
        /* 파싱 실패한 이벤트는 버린다 */
      }
    };
  },
}));
