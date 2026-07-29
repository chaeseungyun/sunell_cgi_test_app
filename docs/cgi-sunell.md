# Sunell 계열 CGI 요약

원문: `CGI Protocol Documentation-20251126 -en.docx` (695페이지). 현장에서 필요한 부분만 추린 것으로,
**의심스러우면 항상 원문과 실제 응답을 우선한다.**

---

## 기본 규칙

- 형식: `http://<ip>[:port]/cgi-bin/<module>.cgi?<params>`
- 인증: **HTTP Basic** 또는 **URL 파라미터**(`userName`/`password`). 원문에 Digest 언급은 **없음**
- 응답: JSON 아님. **줄 단위 `key=value` 평문**
- 오류: `error, Return=<코드>`
- 채널: `cameraID` 는 **1부터** (한화의 0-based 와 다름)

### 모듈

| 모듈 | 용도 |
|---|---|
| `param.cgi` | 장치 정보·설정 조회/변경 |
| `ptz.cgi` | PTZ 조작·프리셋 전체 |
| `image.cgi` | 스냅샷 |
| `video.cgi` | 실시간 영상 |
| `record.cgi` | 녹화 조회/재생 |
| `alarm.cgi` `operate.cgi` `sensor.cgi` `audio.cgi` | 알람·재부팅·화질·오디오 |

### 목록 응답 형식

목록은 마커로 감싼 반복 블록이다. 중첩될 수 있다.

```
presetBegin=1
presetID=1
presetName=GATE
next_presetURL=2
presetID=2
presetName=YARD
presetEnd=2
```

규칙: 루프 이름이 `X` 이면 `XBegin` / `next_XURL` / `XEnd`, 개수는 `XCount`.

---

## 자주 쓰는 엔드포인트

### 장치 정보

```
GET /cgi-bin/param.cgi?action=get&type=deviceInfo
→ deviceID=159356
  deviceType=1
  productModel=IPV57/41CLDR/Z/13
  MACAddress=00:1C:27:15:93:56
  softwareVer=v3.5...
  channelNum=1
```

```
GET /cgi-bin/param.cgi?action=get&type=protocolInfo      (lite 미지원)
→ rtspRule = rtsp://ip:port/snl/live/cameraid/streamed
  onvifUuid=4e043800-...
```

### 스트림 설정

```
GET /cgi-bin/param.cgi?action=get&type=streamAbility&cameraID=1   (능력, 중첩 루프)
GET /cgi-bin/param.cgi?action=get&type=AVStream&cameraID=1&streamID=1   (현재 설정)
GET /cgi-bin/param.cgi?action=set&type=AVStream&cameraID=1&streamID=1&videoEncoderType=2
```

`videoEncoderType` 상수: **1** H264 · **2** MJPEG · **4** H264_MAIN · **5** H264_HIGH · **8** H265_MAIN

> MJPEG 최대 프레임레이트는 H.264 보다 낮다(원문 주석). 메인은 H.265 로 두고
> 서브스트림 하나만 MJPEG 로 잡아 미리보기용으로 쓰는 구성이 현실적이다.

### 영상

```
# RTSP 주소 조회 — 영상이 아니라 문자열만 온다
GET /cgi-bin/video.cgi?type=RTSP&cameraID=1&streamID=1
→ rtsp://192.168.1.121:554/snl/live/1/1

# MJPEG 직결 — 대상 스트림이 지금 MJPEG(2) 여야 한다
GET /cgi-bin/video.cgi?type=HTTP&cameraID=1&streamID=3&mjpegplay=1
→ multipart/x-mixed-replace; boundary=myboundary  /  image/jpeg

# HTTP H.264 (IPC 전용)
GET /cgi-bin/video.cgi?type=HTTP&cameraID=1&streamID=1&AudioFlag=0
→ multipart/x-mixed-replace  /  video/h264

# 스냅샷 (quality 1~9)
GET /cgi-bin/image.cgi?cameraID=1&quality=5
GET /cgi-bin/image.cgi?type=snap&cameraID=1&streamID=1&quality=5   ← lite/NVR
```

### PTZ

`ptz.cgi` 는 **`userName`/`password` 가 첫 번째·두 번째 파라미터여야 한다** (원문 2.5.1).

```
GET /cgi-bin/ptz.cgi?action=get&type=ptzCap&cameraID=1
→ presetMaxNum=16  tourMaxNum=4  tourPresetMaxNum=12  scanMaxNum=12
```

| 동작 | 파라미터 |
|---|---|
| `rotate` | `pan`,`tilt` = **속도** −63~63 (부호가 방향) |
| `stop` | — (rotate 는 연속 이동이라 필수) |
| `zoom` | `pan` = 1 확대 / −1 축소 ※ rotate 의 pan 과 의미가 다름 |
| `focusFar` `focusNear` `runAutoFocus` | — |
| `irisIncrease` `irisDecrease` `runAutoIris` | — |
| `getPosition` | → `pan=45.000000 tilt=30.000000 zoom=3.000000` |
| `setPosition` | `pan`,`tilt`,`zoom` (절대 좌표, float) |
| `3DPosition` | `PontX`,`PontY`,`ZoomRate` ※ 원문 오타 그대로 |
| `goHome` `setHome` `restoreHome` `setNorthPosition` | — |

### 프리셋

```
GET /cgi-bin/ptz.cgi?cameraID=1&action=listPreset
GET /cgi-bin/ptz.cgi?cameraID=1&action=presetInvoke&presetID=1
GET /cgi-bin/ptz.cgi?cameraID=1&action=presetAdd&presetID=1&presetName=GATE
GET /cgi-bin/ptz.cgi?cameraID=1&action=presetDelete&presetID=1
```

`presetID` 범위 1~400 (실제 상한은 `ptzCap` 의 `presetMaxNum`).

---

## 제품군별 지원 차이

원문은 IPC / IPC(lite 제외) / IPC(lite) / NVR 을 한 문서에 합친 것이라, **절 제목의 괄호 표기가 곧 지원 범위**다.

| 기능 | IPC | IPC-lite | NVR |
|---|:--:|:--:|:--:|
| `streamAbility` / `protocolInfo` | ✓ | ✗ | ✓ |
| `getPosition` / `setPosition` / `3DPosition` | ✓ | ✗ | ✗ |
| MJPEG · HTTP 직결 스트리밍 | ✓ | ✗ | ✗ |
| `zoom` / `runAutoIris` | ✓ | ✗ | ✓* |
| 스냅샷에 `type=snap` 필요 | ✗ | ✓ | ✓ |

실제 대상이 정해지면 `deviceInfo` 와 `ptzCap` 을 먼저 찔러 보는 게 확실하다.

---

## 한화비전과의 차이 (기존 프로젝트에서 옮겨올 때)

| 항목 | 한화비전 | 이 계열 |
|---|---|---|
| 베이스 경로 | `/stw-cgi/*.cgi` | `/cgi-bin/*.cgi` |
| 인증 | Digest | **Basic 또는 URL 파라미터** |
| 응답 | JSON | **`key=value` 평문 + 루프 마커** |
| 채널 | `Channel=0` (0-based) | `cameraID=1` (**1-based**) |
| 프리셋 조회 | `ptzconfig.cgi?msubmenu=preset&action=view` | `ptz.cgi?action=listPreset` |
| 프리셋 이동 | `ptzcontrol.cgi?msubmenu=preset&Preset=N` | `ptz.cgi?action=presetInvoke&presetID=N` |
| RTSP 경로 | `/profile2/media.smp` | `/snl/live/<cameraID>/<streamID>` |
| MJPEG | FFmpeg 트랜스코딩 필요 | **카메라가 직접 제공** |

---

## 오류 코드

`error, Return=<n>` 형식. 원문 3.2절 참조. 현장에서 자주 보는 것:

| 코드 | 대략적 의미 |
|---|---|
| 2 | 인증/권한 |
| 3 | 명령 오류 |
| 5 | 일반 실패 |
| 6 | 잘못된 파라미터 (없는 presetID 등) |
| 8 | 미지원 기능 |

정확한 의미는 장비마다 다를 수 있으니, 코드만 믿지 말고 raw 응답 전체를 확인할 것.
