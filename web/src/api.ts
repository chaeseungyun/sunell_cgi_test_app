/**
 * 서버 호출 래퍼.
 *
 * 실패해도 예외를 삼키지 않는다 — 오류 메시지는 화면에 그대로 띄워야 한다.
 * 서버가 이미 모든 트랜잭션을 기록하므로 여기서는 별도 로깅을 하지 않는다.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg =
      (data as { error?: string })?.error ?? (typeof data === "string" ? data : res.statusText);
    throw new ApiError(msg, res.status, data);
  }
  return data as T;
}

export const get = <T,>(path: string): Promise<T> => call<T>(`/api${path}`);

export const post = <T,>(path: string, body?: unknown): Promise<T> =>
  call<T>(`/api${path}`, { method: "POST", body: JSON.stringify(body ?? {}) });

export const put = <T,>(path: string, body?: unknown): Promise<T> =>
  call<T>(`/api${path}`, { method: "PUT", body: JSON.stringify(body ?? {}) });

/** 목 카메라 제어는 목 서버(기본 8080)로 직접 간다. */
export async function mock<T>(path: string, host = "127.0.0.1:8080"): Promise<T> {
  const res = await fetch(`http://${host}${path}`);
  if (!res.ok) throw new ApiError(`목 제어 실패 (${res.status})`, res.status);
  return (await res.json()) as T;
}
