// offscreen.ts
// Роль: Захват аудио вкладки, нарезка на скользящее окно, отправка в Groq Whisper.
//
// Логика окна:
//   [headerChunk] — первый чанк MediaRecorder (содержит EBML-заголовок WebM)
//   [recentChunks] — последние N чанков (по 1 сек), окно скользящее
//   Каждые SEND_INTERVAL_MS склеиваем headerChunk + recentChunks → валидный WebM → Groq
//
// Это устраняет дублирование текста (каждый запрос — только свежие ~4 сек).

let mediaRecorder: MediaRecorder | null = null;
let audioContext: AudioContext | null = null;
let mediaStream: MediaStream | null = null;

// Буфер аудио
let headerChunk: Blob | null = null;   // первый чанк с EBML-заголовком
let recentChunks: Blob[] = [];         // скользящее окно свежих чанков

// Тайминги (можно крутить под себя)
const CHUNK_INTERVAL_MS = 1000;        // MediaRecorder отдаёт чанк каждую 1 сек
const SEND_INTERVAL_MS = 4000;         // отправка в Groq каждые 4 сек
const WINDOW_MS = 4000;                // сколько секунд держим в окне
const MAX_RECENT = Math.ceil(WINDOW_MS / CHUNK_INTERVAL_MS); // 4 чанка
const MIN_BLOB_SIZE = 2000;            // минимальный размер для отправки (байт)

// ⚠️ ВСТАВЬ СВОЙ КЛЮЧ GROQ СЮДА
const GROQ_API_KEY = 'YOUR_GROQ_API_KEY_HERE';

// ─────────────────────────────────────────────────────────────
// Управление жизненным циклом
// ─────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener(async (message) => {
  if (message.target !== 'offscreen') return;

  if (message.type === 'START_CAPTURE') {
    await startCapture(message.data.streamId);
  } else if (message.type === 'STOP_CAPTURE') {
    await stopCapture();
  }
});

// ─────────────────────────────────────────────────────────────
// Старт захвата
// ─────────────────────────────────────────────────────────────

async function startCapture(streamId: string) {
  try {
    // 1. Получаем поток вкладки по streamId
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      } as any,
      video: false
    });

    // 2. Восстанавливаем звук для пользователя (иначе вкладка замолчит)
    audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(mediaStream);
    source.connect(audioContext.destination);

    // 3. Сбрасываем состояние буферов
    headerChunk = null;
    recentChunks = [];

    // 4. Инициализируем MediaRecorder
    const options = { mimeType: 'audio/webm;codecs=opus' };
    mediaRecorder = new MediaRecorder(mediaStream, options);

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size === 0) return;

      // Первый чанк = EBML-заголовок WebM. Сохраняем отдельно.
      if (!headerChunk) {
        headerChunk = event.data;
        console.log('[Offscreen] Header chunk captured, size:', event.data.size);
        return;
      }

      // Остальные — в скользящее окно
      recentChunks.push(event.data);

      // Обрезаем окно — держим только последние MAX_RECENT чанков
      while (recentChunks.length > MAX_RECENT) {
        recentChunks.shift();
      }
    };

    // 5. Запускаем запись (куски по 1 сек)
    mediaRecorder.start(CHUNK_INTERVAL_MS);
    console.log('[Offscreen] Recording started');

    // 6. Запускаем цикл отправки в Groq
    scheduleTranscription();

  } catch (err) {
    console.error('[Offscreen] Capture failed:', err);
    // Откатываем состояние при ошибке
    await cleanup();
  }
}

// ─────────────────────────────────────────────────────────────
// Периодическая отправка в Groq
// ─────────────────────────────────────────────────────────────

let transcriptionTimer: ReturnType<typeof setInterval> | null = null;

function scheduleTranscription() {
  if (transcriptionTimer) clearInterval(transcriptionTimer);

  transcriptionTimer = setInterval(async () => {
    // Нужен заголовок + минимум 2 свежих чанка
    if (!headerChunk || recentChunks.length < 2) return;

    // Склеиваем: [заголовок] + [окно]
    const blob = new Blob([headerChunk, ...recentChunks], { type: 'audio/webm' });

    if (blob.size < MIN_BLOB_SIZE) return;

    await transcribeChunk(blob);
  }, SEND_INTERVAL_MS);
}

// ─────────────────────────────────────────────────────────────
// Стоп захвата
// ─────────────────────────────────────────────────────────────

async function stopCapture() {
  console.log('[Offscreen] Stopping capture...');

  // 1. Останавливаем таймер отправки
  if (transcriptionTimer) {
    clearInterval(transcriptionTimer);
    transcriptionTimer = null;
  }

  // 2. Останавливаем MediaRecorder и дожидаемся финального чанка
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    await new Promise<void>((resolve) => {
      mediaRecorder!.onstop = () => resolve();
      mediaRecorder!.stop();
    });
  }
  mediaRecorder = null;

  // 3. Финальная отправка остатка (если есть)
  if (headerChunk && recentChunks.length > 0) {
    const finalBlob = new Blob([headerChunk, ...recentChunks], { type: 'audio/webm' });
    if (finalBlob.size > MIN_BLOB_SIZE) {
      await transcribeChunk(finalBlob);
    }
  }

  // 4. Чистим буферы и освобождаем ресурсы
  await cleanup();
  console.log('[Offscreen] Capture stopped');
}

// ─────────────────────────────────────────────────────────────
// Освобождение ресурсов
// ─────────────────────────────────────────────────────────────

async function cleanup() {
  headerChunk = null;
  recentChunks = [];

  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }

  if (audioContext) {
    try {
      await audioContext.close();
    } catch {
      // уже закрыт — игнорируем
    }
    audioContext = null;
  }
}

// ─────────────────────────────────────────────────────────────
// Отправка в Groq Whisper
// ─────────────────────────────────────────────────────────────

async function transcribeChunk(blob: Blob) {
  if (blob.size < 1000) return;

  const formData = new FormData();
  formData.append('file', blob, 'audio.webm');
  formData.append('model', 'whisper-large-v3-turbo');
  formData.append('response_format', 'json');
  // language НЕ указываем → авто-детект (важно для мультиязычности)

  try {
    const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${GROQ_API_KEY}`
      },
      body: formData
    });

    if (!response.ok) {
      const err = await response.text();
      console.error('[Groq] Error:', err);
      return;
    }

    const data = await response.json();
    if (data.text && data.text.trim()) {
      console.log('[Transcript]', data.text);
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'TRANSCRIPT_READY',
        text: data.text
      });
    }
  } catch (err) {
    console.error('[Network] Groq request failed:', err);
  }
}