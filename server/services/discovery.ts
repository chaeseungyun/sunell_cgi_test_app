/**
 * 장비 탐색.
 *
 * 출장지에 도착하면 카메라 IP 를 모를 가능성이 높다. 두 가지 방법을 쓴다.
 *  1. ONVIF WS-Discovery — 멀티캐스트 한 방으로 대역 내 장비가 스스로 응답
 *  2. 포트 스캔 — 멀티캐스트가 막힌 망에서의 대안
 */

import { createSocket } from "node:dgram";
import { Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { randomUUID } from "node:crypto";
import type { DiscoveredDevice } from "../../shared/types.js";

const MCAST_ADDR = "239.255.255.250";
const MCAST_PORT = 3702;

/** 카메라가 웹 UI 를 여는 흔한 포트들. */
export const COMMON_PORTS = [80, 8080, 8000, 554];

function probeMessage(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
            xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
            xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>uuid:${randomUUID()}</w:MessageID>
    <w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe>
  </e:Body>
</e:Envelope>`;
}

function extractAll(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<(?:\\w+:)?${tag}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "gi");
  for (const m of xml.matchAll(re)) out.push(m[1].trim());
  return out;
}

/** ONVIF WS-Discovery 로 카메라를 찾는다. */
export async function onvifDiscover(timeoutMs = 4000): Promise<DiscoveredDevice[]> {
  const found = new Map<string, DiscoveredDevice>();
  const socket = createSocket({ type: "udp4", reuseAddr: true });

  return new Promise((resolve) => {
    const done = (): void => {
      try {
        socket.close();
      } catch {
        /* 이미 닫힌 경우 무시 */
      }
      resolve([...found.values()]);
    };

    socket.on("error", done);

    socket.on("message", (msg, rinfo) => {
      const xml = msg.toString("utf8");
      if (!/ProbeMatch/i.test(xml)) return;
      const xaddrs = extractAll(xml, "XAddrs").flatMap((s) => s.split(/\s+/)).filter(Boolean);
      const scopes = extractAll(xml, "Scopes").flatMap((s) => s.split(/\s+/)).filter(Boolean);
      const hint = scopes
        .filter((s) => /name|hardware/i.test(s))
        .map((s) => decodeURIComponent(s.split("/").pop() ?? ""))
        .join(" / ");

      found.set(rinfo.address, {
        address: rinfo.address,
        source: "onvif",
        xaddrs,
        scopes,
        hint: hint || undefined,
      });
    });

    socket.bind(() => {
      socket.setBroadcast(true);
      try {
        socket.setMulticastTTL(2);
      } catch {
        /* 일부 환경에서 미지원 */
      }
      const msg = Buffer.from(probeMessage(), "utf8");
      // 인터페이스가 여러 개면 어느 쪽으로 나갈지 모르니 모두에 보낸다.
      socket.send(msg, MCAST_PORT, MCAST_ADDR, () => undefined);
      setTimeout(() => socket.send(msg, MCAST_PORT, MCAST_ADDR, () => undefined), 500);
      setTimeout(done, timeoutMs);
    });
  });
}

function checkPort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = new Socket();
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs);
    s.once("connect", () => finish(true));
    s.once("timeout", () => finish(false));
    s.once("error", () => finish(false));
    s.connect(port, host);
  });
}

/** 동시 실행 개수를 제한하며 작업을 처리한다. 스캔이 네트워크를 마비시키지 않도록. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 이 PC 가 물려 있는 /24 대역 후보. 스캔 시작값 자동 제안용.
 *
 * DISCOVERY_SUBNETS 로 대역을 앞에 끼워 넣을 수 있다 (쉼표 구분).
 * 목을 루프백에 띄워 리허설할 때 쓴다 — 루프백은 internal 이라 아래 루프가 걸러내므로
 * 이 통로 없이는 자동 찾기가 목을 영원히 못 본다.
 */
export function localSubnets(): string[] {
  const out: string[] = [];
  for (const s of (process.env.DISCOVERY_SUBNETS ?? "").split(",")) {
    const subnet = s.trim();
    if (subnet) out.push(subnet);
  }
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family !== "IPv4" || ni.internal) continue;
      out.push(ni.address.split(".").slice(0, 3).join(".") + ".0/24");
    }
  }
  return [...new Set(out)];
}

export interface ScanOptions {
  /** "192.168.1.0/24" 또는 "192.168.1" 형태. */
  subnet: string;
  ports?: number[];
  timeoutMs?: number;
  concurrency?: number;
}

/** /24 대역을 훑어 지정 포트가 열린 호스트를 찾는다. */
export async function portScan(opts: ScanOptions): Promise<DiscoveredDevice[]> {
  const prefix = opts.subnet.replace(/\/\d+$/, "").split(".").slice(0, 3).join(".");
  const ports = opts.ports ?? COMMON_PORTS;
  const timeoutMs = opts.timeoutMs ?? 400;
  const concurrency = opts.concurrency ?? 128;

  const targets: { host: string; port: number }[] = [];
  for (let i = 1; i <= 254; i++) {
    for (const port of ports) targets.push({ host: `${prefix}.${i}`, port });
  }

  const flags = await pool(targets, concurrency, (t) => checkPort(t.host, t.port, timeoutMs));

  const byHost = new Map<string, number[]>();
  targets.forEach((t, i) => {
    if (!flags[i]) return;
    const arr = byHost.get(t.host) ?? [];
    arr.push(t.port);
    byHost.set(t.host, arr);
  });

  return [...byHost.entries()].map(([address, openPorts]) => ({
    address,
    source: "portscan" as const,
    openPorts: openPorts.sort((a, b) => a - b),
    hint: openPorts.includes(554) ? "RTSP 포트 열림 — 카메라일 가능성 높음" : undefined,
  }));
}

/** 단일 호스트의 포트만 빠르게 확인. 수동 입력 검증용. */
export async function checkHost(host: string, ports = COMMON_PORTS): Promise<DiscoveredDevice> {
  const results = await Promise.all(ports.map((p) => checkPort(host, p, 1200)));
  return {
    address: host,
    source: "manual",
    openPorts: ports.filter((_, i) => results[i]),
  };
}
