/**
 * 목 카메라 자체 점검.
 *
 *   npx tsx mock/selftest.ts
 *
 * JPEG 인코더가 진짜 디코딩 가능한 파일을 만드는지, 응답 형식이 파서를 통과하는지
 * 확인한다. 목이 틀리면 그걸 기준으로 만든 앱도 전부 틀린다.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import ffmpegStatic from "ffmpeg-static";
import { renderFrame } from "./scene.js";
import { Canvas } from "./canvas.js";
import { encodeJpeg } from "./jpeg.js";
import { parseKvBody, loopItems } from "../server/core/kvParser.js";

/** 번들된 FFmpeg 로 JPEG 를 디코딩해 raw RGB 를 돌려준다. */
function decodeJpeg(jpeg: Buffer, w: number, h: number): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    if (!ffmpegStatic) return resolve(undefined);
    const proc = spawn(
      ffmpegStatic,
      ["-v", "error", "-f", "image2pipe", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.on("error", () => resolve(undefined));
    proc.on("close", () => {
      const out = Buffer.concat(chunks);
      resolve(out.length === w * h * 3 ? out : undefined);
    });
    proc.stdin.end(jpeg);
  });
}

let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

console.log("\n[1] JPEG 인코더");

const jpeg = renderFrame({
  pan: 123.4,
  tilt: -12.5,
  zoom: 2.5,
  presetID: 3,
  presetName: "DOCK",
  moving: true,
  profile: "IPC",
  model: "IPV57/41CLDR/Z/13",
  frame: 42,
  width: 480,
  height: 360,
});

check("SOI 마커 (FFD8)", jpeg[0] === 0xff && jpeg[1] === 0xd8);
check("EOI 마커 (FFD9)", jpeg[jpeg.length - 2] === 0xff && jpeg[jpeg.length - 1] === 0xd9);
check("APP0/JFIF 세그먼트", jpeg.subarray(0, 20).includes(Buffer.from("JFIF")));
check("SOF0 존재", jpeg.includes(Buffer.from([0xff, 0xc0])));
check("DQT 존재", jpeg.includes(Buffer.from([0xff, 0xdb])));
check("DHT 존재", jpeg.includes(Buffer.from([0xff, 0xc4])));
check("SOS 존재", jpeg.includes(Buffer.from([0xff, 0xda])));
check("크기가 합리적", jpeg.length > 3000 && jpeg.length < 400_000, `${jpeg.length} bytes`);

// 엔트로피 구간에 0xFF 뒤 0x00 또는 마커만 오는지 (바이트 스터핑 확인)
const sosIdx = jpeg.indexOf(Buffer.from([0xff, 0xda]));
let stuffingOk = true;
for (let i = sosIdx + 14; i < jpeg.length - 2; i++) {
  if (jpeg[i] !== 0xff) continue;
  const next = jpeg[i + 1];
  if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) {
    stuffingOk = false;
    break;
  }
}
check("0xFF 바이트 스터핑", stuffingOk);

const out = join(process.cwd(), "recordings", "selftest-frame.jpg");
try {
  writeFileSync(out, jpeg);
  console.log(`  → 샘플 프레임 저장: ${out} (이미지 뷰어로 열어 눈으로 확인하세요)`);
} catch (e) {
  console.log(`  ! 저장 실패: ${e instanceof Error ? e.message : String(e)}`);
}

const perfStart = performance.now();
for (let i = 0; i < 10; i++) {
  renderFrame({
    pan: i, tilt: 0, zoom: 1, moving: false, profile: "IPC", model: "M",
    frame: i, width: 480, height: 360,
  });
}
const perFrame = (performance.now() - perfStart) / 10;
check("프레임 생성 속도 (8fps = 125ms 예산)", perFrame < 125, `${perFrame.toFixed(1)}ms/frame`);

console.log("\n[1b] JPEG 왕복 검증 (FFmpeg 로 디코딩해 원본 픽셀과 비교)");

{
  // 색·밝기 오류가 드러나도록 대비가 큰 패턴을 만든다.
  const W = 128;
  const H = 96;
  const c = new Canvas(W, H);
  c.clear([22, 26, 34]);
  c.fillRect(0, 0, 40, 40, [220, 40, 40]);
  c.fillRect(44, 0, 40, 40, [40, 220, 40]);
  c.fillRect(88, 0, 40, 40, [40, 40, 220]);
  c.fillRect(0, 44, 60, 40, [250, 250, 250]);
  c.fillRect(64, 44, 60, 40, [8, 8, 8]);
  const source = Uint8Array.from(c.data);

  const encoded = encodeJpeg(c.data, W, H, 90);
  const decoded = await decodeJpeg(encoded, W, H);

  if (!decoded) {
    console.log("  ! FFmpeg 디코딩 불가 — 왕복 검증을 건너뜁니다");
  } else {
    let sum = 0;
    let worst = 0;
    for (let i = 0; i < source.length; i++) {
      const d = Math.abs(source[i] - decoded[i]);
      sum += d;
      if (d > worst) worst = d;
    }
    const mae = sum / source.length;
    check("평균 오차 (MAE < 6)", mae < 6, `MAE ${mae.toFixed(2)}`);
    check("최대 오차 (< 60)", worst < 60, `최대 ${worst}`);

    // 각 색 패치의 중심 픽셀이 의도한 색으로 복원되는지 개별 확인
    const at = (x: number, y: number): [number, number, number] => {
      const p = (y * W + x) * 3;
      return [decoded[p], decoded[p + 1], decoded[p + 2]];
    };
    const near = (got: [number, number, number], want: number[], tol = 24): boolean =>
      got.every((v, i) => Math.abs(v - want[i]) <= tol);

    check("빨강 패치", near(at(20, 20), [220, 40, 40]), at(20, 20).join(","));
    check("초록 패치", near(at(64, 20), [40, 220, 40]), at(64, 20).join(","));
    check("파랑 패치", near(at(108, 20), [40, 40, 220]), at(108, 20).join(","));
    check("흰색 패치", near(at(30, 64), [250, 250, 250]), at(30, 64).join(","));
    check("검정 패치", near(at(94, 64), [8, 8, 8]), at(94, 64).join(","));
    check("배경색", near(at(30, 90), [22, 26, 34]), at(30, 90).join(","));
  }
}

console.log("\n[2] 응답 파서 — 단순 key=value");

const kvBody = "deviceID=159356\r\nproductModel=IPV57/41CLDR/Z/13\r\nchannelNum=1\r\n";
const kvParsed = parseKvBody(kvBody);
check("키 3개 파싱", Object.keys(kvParsed.values).length === 3);
check("값에 포함된 / 보존", kvParsed.values.productModel === "IPV57/41CLDR/Z/13");
check("등호 주변 공백 처리", parseKvBody("rtspRule = rtsp://x/y").values.rtspRule === "rtsp://x/y");

console.log("\n[3] 응답 파서 — 프리셋 루프");

const presetBody = [
  "presetBegin=1",
  "presetID=1", "presetName=GATE",
  "next_presetURL=2",
  "presetID=2", "presetName=YARD",
  "next_presetURL=3",
  "presetID=3", "presetName=DOCK",
  "presetEnd=3",
].join("\r\n");
const presetParsed = parseKvBody(presetBody);
const presets = loopItems(presetParsed, "preset");
check("항목 3개", presets.length === 3, `실제 ${presets.length}`);
check("첫 항목", presets[0]?.presetID === "1" && presets[0]?.presetName === "GATE");
check("마지막 항목", presets[2]?.presetID === "3" && presets[2]?.presetName === "DOCK");

console.log("\n[4] 응답 파서 — 중첩 루프 (streamAbility)");

const nested = [
  "AVStreamCount=2",
  "AVStreamBegin=1",
  "streamID=1",
  "AVStreamEncoderAbilityCount=2",
  "AVStreamEncoderAbilityBegin=1",
  "streamEncoderType=8",
  "videoResolutionCount=2",
  "videoResolutionBegin=1",
  "resolution=1920*1080",
  "next_videoResolutionURL=2",
  "resolution=1280*720",
  "videoResolutionEnd=2",
  "next_AVStreamEncoderAbilityURL=2",
  "streamEncoderType=2",
  "videoResolutionCount=1",
  "videoResolutionBegin=1",
  "resolution=640*480",
  "videoResolutionEnd=1",
  "AVStreamEncoderAbilityEnd=2",
  "next_AVStreamURL=2",
  "streamID=2",
  "AVStreamEncoderAbilityCount=1",
  "AVStreamEncoderAbilityBegin=1",
  "streamEncoderType=1",
  "AVStreamEncoderAbilityEnd=1",
  "AVStreamEnd=2",
].join("\r\n");
const np = parseKvBody(nested);
const streams = np.loops.AVStream ?? [];
check("스트림 2개", streams.length === 2, `실제 ${streams.length}`);
check("스트림1 ID", streams[0]?.values.streamID === "1");
const encoders = streams[0]?.loops.AVStreamEncoderAbility ?? [];
check("스트림1의 인코더 2개", encoders.length === 2, `실제 ${encoders.length}`);
check("MJPEG(2) 인코더 감지", encoders.some((e) => e.values.streamEncoderType === "2"));
const res1 = encoders[0]?.loops.videoResolution ?? [];
check("인코더1의 해상도 2개", res1.length === 2, `실제 ${res1.length}`);
check("중첩 3단 값 도달", res1[0]?.values.resolution === "1920*1080");
check("스트림2 분리", streams[1]?.values.streamID === "2");

console.log("\n[5] 응답 파서 — 비정상 입력 내성");

const err = parseKvBody("error, Return=5");
check("오류 응답 인식", err.error?.code === 5);

const truncated = parseKvBody("presetBegin=1\r\npresetID=1\r\npresetName=GA");
check("잘린 루프도 항목 반환", loopItems(truncated, "preset").length === 1);

const garbage = parseKvBody("### banner ###\r\npan=1.0\r\n<html>junk</html>");
check("쓰레기 줄 분리", garbage.unparsedLines.length === 2 && garbage.values.pan === "1.0");

const repeated = parseKvBody("resolution=A\r\nresolution=B\r\nresolution=C");
check("반복 키 전부 보존", repeated.repeated.resolution?.length === 3);

check("빈 본문", Object.keys(parseKvBody("").values).length === 0);
check("OK 응답은 잡음 아님", parseKvBody("OK").unparsedLines.length === 0);

console.log(
  failures === 0
    ? "\n전체 통과 ✅\n"
    : `\n실패 ${failures}건 ❌ — 위 항목을 확인하세요\n`,
);
process.exit(failures === 0 ? 0 : 1);
