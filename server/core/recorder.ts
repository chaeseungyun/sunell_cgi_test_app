/**
 * 모든 CGI 트랜잭션을 무조건 기록한다.
 *
 * 출장은 한 번뿐이고 재시도가 안 되므로, 성공이든 실패든 오간 내용을
 * 전부 파일로 남겨 귀국 후 분석할 수 있어야 한다.
 *
 * - 파일(JSONL): 비밀번호를 가려서 기록. 그대로 공유할 수 있게.
 * - 메모리(ring): 화면 콘솔용. 가리지 않은 전체 URL 을 보여 준다.
 */

import { EventEmitter } from "node:events";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { CgiTransaction } from "../../shared/types.js";

const RECORDINGS_DIR = join(process.cwd(), "recordings");
const RING_SIZE = 500;

export const MASK = "***";

/** URL 쿼리와 헤더에서 비밀번호를 가린다. */
export function redactUrl(url: string, password: string): string {
  let out = url;
  if (password) {
    // password= 파라미터 값과, 값이 URL 인코딩된 형태 둘 다 처리
    out = out.replace(/([?&](?:password|pwd)=)[^&]*/gi, `$1${MASK}`);
    out = out.split(encodeURIComponent(password)).join(MASK);
  }
  return out;
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = /^(authorization|proxy-authorization)$/i.test(k) ? MASK : v;
  }
  return out;
}

class Recorder extends EventEmitter {
  private ring: CgiTransaction[] = [];
  private stream?: WriteStream;
  private file?: string;
  private label?: string;

  /**
   * 세션 시작. 새 JSONL 파일을 연다.
   *
   * label 은 파일명 꼬리표다. 대상 IP 를 넣어 두면 카메라 2대를 동시에 검증할 때
   * 어느 파일이 어느 장비 것인지 파일명만 보고 가릴 수 있다. 타임스탬프만으로는
   * 두 프로세스가 같은 밀리초에 시작하면 파일명이 겹쳐 두 장비의 기록이 한 파일에
   * 섞인다 — 꼬리표가 그걸 막는다.
   *
   * 인자를 생략하면 직전 꼬리표를 유지한다 (record() 의 암묵적 재시작용).
   */
  start(label = this.label): string {
    this.stop();
    this.label = label;
    mkdirSync(RECORDINGS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const tag = label ? `-${label.replace(/[^A-Za-z0-9._-]+/g, "_")}` : "";
    this.file = join(RECORDINGS_DIR, `session-${stamp}${tag}.jsonl`);
    this.stream = createWriteStream(this.file, { flags: "a" });
    return this.file;
  }

  stop(): void {
    this.stream?.end();
    this.stream = undefined;
  }

  get currentFile(): string | undefined {
    return this.file;
  }

  newId(): string {
    return randomUUID();
  }

  /** 트랜잭션 1건 기록. 파일 쓰기 실패가 본 작업을 막아서는 안 된다. */
  record(tx: CgiTransaction, password: string): void {
    this.ring.push(tx);
    if (this.ring.length > RING_SIZE) this.ring.shift();
    this.emit("transaction", tx);

    if (!this.stream) this.start();
    const safe: CgiTransaction = {
      ...tx,
      request: {
        ...tx.request,
        url: redactUrl(tx.request.url, password),
        headers: redactHeaders(tx.request.headers),
      },
    };
    try {
      this.stream?.write(JSON.stringify(safe) + "\n");
    } catch {
      /* 기록 실패는 무시 — 검사 자체는 계속되어야 한다 */
    }
  }

  recent(limit = 200): CgiTransaction[] {
    return this.ring.slice(-limit);
  }

  find(id: string): CgiTransaction | undefined {
    return this.ring.find((t) => t.id === id);
  }

  all(): CgiTransaction[] {
    return [...this.ring];
  }

  clear(): void {
    this.ring = [];
  }
}

export const recorder = new Recorder();
