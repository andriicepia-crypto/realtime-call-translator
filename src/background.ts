// background.ts
// Роль: Оркестратор. Управляет жизненным циклом захвата: idle → capturing → idle.

let creating: Promise<void> | null = null;
let isCapturing = false;
let currentTabId: number | null = null;

async function setupOffscreenDocument(path: string) {
  const offscreenUrl = chrome.runtime.getURL(path);
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl]
  });

  if (existingContexts.length > 0) return;

  if (creating) {
    await creating;
  } else {
    creating = chrome.offscreen.createDocument({
      url: path,
      reasons: [chrome.offscreen.Reason.USER_MEDIA],
      justification: 'Recording audio from tab for transcription',
    });
    await creating;
    creating = null;
  }
}

async function closeOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl]
  });
  if (existingContexts.length > 0) {
    await chrome.offscreen.closeDocument();
  }
}

// Обновляем бейдж на иконке — визуальная индикация состояния
function updateBadge(active: boolean) {
  chrome.action.setBadgeText({ text: active ? 'REC' : '' });
  chrome.action.setBadgeBackgroundColor({ color: active ? '#e53935' : '#00000000' });
  chrome.action.setTitle({ title: active ? 'Stop Capture' : 'Start Capture' });
}

// Сбрасываем состояние, если вкладку закрыли
chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (isCapturing && tabId === currentTabId) {
    await stopCapture();
  }
});

// Сбрасываем состояние при смене активной вкладки (иначе streamId привязан к старой)
chrome.tabs.onActivated.addListener(async () => {
  if (isCapturing) {
    await stopCapture();
  }
});

async function stopCapture() {
  if (!isCapturing) return;
  isCapturing = false;
  currentTabId = null;

  // Отправляем команду стоп в offscreen
  chrome.runtime.sendMessage({
    type: 'STOP_CAPTURE',
    target: 'offscreen'
  }).catch(() => {}); // offscreen может уже не существовать

  // Небольшая пауза, чтобы offscreen успел закрыть MediaRecorder
  await new Promise((r) => setTimeout(r, 200));
  await closeOffscreenDocument();

  updateBadge(false);
  console.log('[Background] Capture stopped');
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;

  // Если уже идет запись — останавливаем
  if (isCapturing) {
    await stopCapture();
    return;
  }

  try {
    // 1. Создаем Offscreen
    await setupOffscreenDocument('offscreen.html');

    // 2. Получаем streamId. Это должно происходить в жесте пользователя — ок, клик есть.
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tab.id
    });

    // 3. Отправляем ID в Offscreen
    chrome.runtime.sendMessage({
      type: 'START_CAPTURE',
      target: 'offscreen',
      data: { streamId }
    });

    isCapturing = true;
    currentTabId = tab.id;
    updateBadge(true);

    console.log('[Background] Capture started on tab', tab.id, 'streamId:', streamId);
  } catch (err) {
    console.error('[Background] Failed to start capture:', err);
    // Откатываем состояние при ошибке
    isCapturing = false;
    currentTabId = null;
    updateBadge(false);
    await closeOffscreenDocument();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message.target === 'background' && message.type === 'TRANSCRIPT_READY') {
    console.log('[Background] Transcript received:', message.text);
  }
});