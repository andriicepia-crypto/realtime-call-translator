
# Realtime Call Translator

A Chrome extension (Manifest V3) that captures audio from any browser tab and transcribes it in real time using Groq Whisper. This is the MVP foundation for a commercial SaaS product that will eventually translate voice calls while preserving the speaker's voice.

> **Repository status:** Private. Source code is available for review upon request during technical interviews.

---

## Project Overview

This project is a real-time speech-to-text pipeline for web messengers and video platforms (Telegram Web, WhatsApp Web, YouTube, etc.). The current MVP focuses on **Stage 1: audio capture and transcription**. Future stages will add LLM-based translation, text-to-speech, and voice cloning.

### Architecture (Stage 1)

```
┌─────────────────┐
│   Tab Audio     │  (YouTube / Telegram Web / any tab)
└────────┬────────┘
         │ chrome.tabCapture.getMediaStreamId()
         ▼
┌─────────────────────────┐
│  Service Worker         │  background.ts
│  (orchestrator)         │  - manages lifecycle (idle / capturing)
│                         │  - passes streamId to offscreen
└────────┬────────────────┘
         │ chrome.runtime.sendMessage({ type: 'START_CAPTURE' })
         ▼
┌─────────────────────────┐
│  Offscreen Document     │  offscreen.ts
│  (audio processing)     │  - getUserMedia({ chromeMediaSource: 'tab' })
│                         │  - MediaRecorder → sliding window of chunks
│                         │  - restores audio to user via AudioContext
└────────┬────────────────┘
         │ POST /openai/v1/audio/transcriptions
         ▼
┌─────────────────────────┐
│  Groq Whisper API       │  whisper-large-v3-turbo
│  (STT)                  │  returns transcribed text
└─────────────────────────┘
```

### Why Offscreen Document?

Manifest V3 Service Workers have no access to the DOM, `MediaRecorder`, or `AudioContext`. Chrome provides the **Offscreen API** specifically for use cases like audio processing. The Service Worker only orchestrates; all audio work happens in the offscreen document.

### Sliding Window Strategy

Naive chunk-by-chunk sending fails because only the **first** `MediaRecorder` chunk contains the WebM/EBML header. Subsequent chunks are raw data and are rejected by Whisper (`invalid_media_file`).

This project solves it with a **sliding window**:
- The first chunk (header) is stored separately and never discarded.
- The last N chunks (~4 seconds) are kept in a rolling buffer.
- Every 4 seconds, `[header] + [window]` is concatenated into a valid WebM blob and sent to Groq.

Result: no duplicated text, no invalid media errors, constant memory usage.

---

## Tech Stack

- **Chrome Manifest V3** — Service Worker + Offscreen API
- **TypeScript** — strict mode
- **Web Audio API** — `AudioContext`, `MediaStreamSource`
- **MediaRecorder API** — WebM/Opus encoding
- **Groq API** — `whisper-large-v3-turbo` for speech-to-text
- **esbuild** — bundling

---

## Getting Started

### Prerequisites

- Node.js 20+
- Google Chrome (or Chromium-based browser)
- A free Groq API key: https://console.groq.com/keys

### Installation

```bash
git clone https://github.com/USERNAME/realtime-call-translator.git
cd realtime-call-translator
npm install
```

### Configure API key

Open `src/offscreen.ts` and replace the placeholder:

```typescript
const GROQ_API_KEY = 'YOUR_GROQ_API_KEY_HERE';
```

> The API key is intentionally not committed to the repository. In production (Stage 3), it will be moved to a backend proxy to avoid exposing it client-side.

### Build

```bash
# macOS / Linux
npm run build

# Windows
npm run build:win
```

The output is placed in `dist/`.

### Load in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select the `dist/` folder
4. Pin the extension to the toolbar

### Usage

1. Open a tab with audio (YouTube, Telegram Web, etc.)
2. Start playback
3. Click the extension icon → badge shows **REC**
4. Open the offscreen console to see transcripts:
   - `chrome://extensions` → extension card → **offscreen.html**
5. Click the icon again to stop

Expected output:

```
[Offscreen] Header chunk captured, size: 1234
[Offscreen] Recording started
[Transcript] ¡Hola chicos! ¡Mirad qué tetera tan chula hay en la
[Transcript] cocina! ¡Está haciendo un ruido muy gracioso!
```

---

## Project Structure

```
realtime-call-translator/
├── public/
│   ├── manifest.json        # MV3 manifest
│   ├── offscreen.html       # Offscreen document shell
│   └── icons/               # 16/48/128 px icons
├── src/
│   ├── background.ts        # Service Worker: lifecycle + streamId
│   └── offscreen.ts         # Audio capture + sliding window + Groq
├── package.json
├── tsconfig.json
└── README.md
```

---

## Known Limitations (MVP)

- **Chunk boundaries split words.** With a 4-second window, phrases may be cut mid-sentence. Fix planned for Stage 2 via VAD (Voice Activity Detection) and overlapping windows with deduplication.
- **No translation yet.** This stage produces transcriptions in the source language only. Translation is Stage 2.
- **Hardcoded single language removed.** `language` parameter is intentionally omitted to enable automatic language detection (multilingual support).
- **Stream lock on tab switch.** Chrome binds `tabCapture` to a specific tab; switching tabs auto-stops capture.

---

## Roadmap

- [x] **Stage 1 — Capture & STT**: `tabCapture` + Offscreen + Groq Whisper
- [ ] **Stage 2 — Translation & TTS**: LLM translation (Groq llama-3.3-70b) + TTS (ElevenLabs / XTTS) + subtitle overlay via Content Script
- [ ] **Stage 3 — SaaS**: User accounts, Stripe/Paddle billing, usage metering, Chrome Web Store release
- [ ] **Stage 4 — Desktop**: Tauri/Electron app with virtual audio cables (Windows/macOS)
- [ ] **Stage 5 — Mobile**: iOS/Android via WebRTC / VoIP gateway

---

## My Contribution

Designed and implemented the full MVP end-to-end:

- Architected the MV3 pipeline around the Offscreen API constraint.
- Solved the WebM header-loss problem using a sliding window with a preserved EBML header.
- Preserved user audio playback by routing the captured stream through `AudioContext.destination`.
- Implemented a lifecycle state machine in the Service Worker (idle / capturing) with automatic cleanup on tab close or switch.
- Integrated Groq Whisper with automatic language detection.

---

## License

This project is currently **private and unlicensed**. All rights reserved.  
Commercial use, redistribution, or derivative works are not permitted without explicit permission from the author.

For collaboration or code review requests, please contact me directly.

---

## Contact

- **Author:** [Andrii]
- **GitHub:** [@andriicepia-crypto](https://github.com/andriicepia-crypto)
