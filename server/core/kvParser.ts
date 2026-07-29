/**
 * `key=value` 평문 응답 파서.
 *
 * 이 장비는 JSON 을 쓰지 않는다. 응답은 줄 단위 key=value 이고,
 * 목록은 Begin / next_URL / End 마커로 감싼 반복 블록이다:
 *
 *   presetBegin=1
 *   presetID=1
 *   presetName=A
 *   next_presetURL=2
 *   presetID=2
 *   presetName=sd
 *   presetEnd=3
 *
 * streamAbility 처럼 루프가 중첩되는 응답이 있어 스택으로 처리한다.
 * 파싱에 실패해도 예외를 던지지 않는다 — 해석 못 한 줄은 unparsedLines 에
 * 남겨 두고, 호출부는 언제나 raw 본문을 함께 보여 준다.
 */

import type { ParsedKv, ParsedLoopItem } from "../../shared/types.js";

interface Container {
  values: Record<string, string>;
  loops: Record<string, ParsedLoopItem[]>;
  repeated: Record<string, string[]>;
}

interface LoopFrame {
  name: string;
  items: ParsedLoopItem[];
  current: Container;
}

const BEGIN_RE = /^(.+?)Begin$/;
const NEXT_RE = /^next_(.+?)URL$/;
const END_RE = /^(.+?)End$/;
const ERROR_RE = /error\s*,\s*Return\s*=\s*(-?\d+)/i;

function newContainer(): Container {
  return { values: {}, loops: {}, repeated: {} };
}

function toItem(c: Container): ParsedLoopItem {
  return { values: c.values, loops: c.loops };
}

/** 빈 항목(값도 중첩 루프도 없는)은 마커만 있고 내용이 없던 경우이므로 버린다. */
function isEmpty(c: Container): boolean {
  return Object.keys(c.values).length === 0 && Object.keys(c.loops).length === 0;
}

export function parseKvBody(body: string): ParsedKv {
  const root = newContainer();
  const stack: LoopFrame[] = [];
  const unparsedLines: string[] = [];
  let error: ParsedKv["error"] | undefined;

  const top = (): Container => (stack.length ? stack[stack.length - 1].current : root);

  /** 루프를 닫고 수집한 항목을 부모 컨테이너에 붙인다. */
  const closeLoop = (): void => {
    const frame = stack.pop();
    if (!frame) return;
    if (!isEmpty(frame.current)) frame.items.push(toItem(frame.current));
    const parent = top();
    const existing = parent.loops[frame.name];
    parent.loops[frame.name] = existing ? existing.concat(frame.items) : frame.items;
  };

  /**
   * name 루프가 스택에 열려 있으면 그 위의 프레임들을 먼저 닫는다.
   * End 마커가 빠진 응답(잘린 응답 등)에서도 구조가 무너지지 않게 하기 위함.
   */
  const unwindTo = (name: string): boolean => {
    const idx = stack.findIndex((f) => f.name === name);
    if (idx === -1) return false;
    while (stack.length - 1 > idx) closeLoop();
    return true;
  };

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (!error) {
      const m = ERROR_RE.exec(line);
      if (m) {
        error = { code: Number(m[1]), message: line };
        continue;
      }
    }

    const eq = line.indexOf("=");
    if (eq === -1) {
      // "OK" 처럼 값만 있는 줄은 정상이므로 잡음으로 취급하지 않는다.
      if (line.toUpperCase() !== "OK") unparsedLines.push(line);
      continue;
    }

    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!key) {
      unparsedLines.push(line);
      continue;
    }

    // --- 루프 마커 처리 ---
    const nextM = NEXT_RE.exec(key);
    if (nextM && unwindTo(nextM[1])) {
      const frame = stack[stack.length - 1];
      if (!isEmpty(frame.current)) frame.items.push(toItem(frame.current));
      frame.current = newContainer();
      continue;
    }

    const endM = END_RE.exec(key);
    if (endM && unwindTo(endM[1])) {
      closeLoop();
      continue;
    }

    const beginM = BEGIN_RE.exec(key);
    if (beginM) {
      stack.push({ name: beginM[1], items: [], current: newContainer() });
      continue;
    }

    // --- 일반 key=value ---
    const c = top();
    if (key in c.values) {
      // resolution 처럼 같은 키가 연달아 나오는 응답이 있다. 전부 보존한다.
      (c.repeated[key] ??= [c.values[key]]).push(value);
    }
    c.values[key] = value;
  }

  while (stack.length) closeLoop();

  return { values: root.values, loops: root.loops, repeated: root.repeated, error, unparsedLines };
}

/** "OK" 응답인지. 성공 판정에 쓴다. */
export function isOkBody(body: string): boolean {
  const t = body.trim();
  if (!t) return false;
  if (ERROR_RE.test(t)) return false;
  return /^ok$/i.test(t.split(/\r?\n/)[0].trim());
}

/** 루프 항목을 평범한 객체 배열로 펴 준다. 화면 표시용. */
export function loopItems(parsed: ParsedKv, name: string): Record<string, string>[] {
  return (parsed.loops[name] ?? []).map((i) => i.values);
}

export function num(parsed: ParsedKv, key: string): number | undefined {
  const v = parsed.values[key];
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
