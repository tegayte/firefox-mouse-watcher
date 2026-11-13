// lib/tabSwitcher.js
//
// Переключатель вкладок «Tabs» (раньше — отдельное расширение Native Tab Switcher POC).
//
// Получает команды от Python (watcher → nm_host.py) через Native Messaging:
//
//   {"command": "next_tab"}   → переключить на следующую вкладку текущего окна
//                               (после последней — на первую).
//
// Включается/выключается переключателем в попапе. Состояние хранится в
// chrome.storage.local (TAB_SWITCHER_KEY), по умолчанию — выключено.
// Пока выключено, connectNative() не вызывается и nm_host.py не запущен:
// Firefox сам запускает хост при подключении и завершает при отключении.
//
// Работает только там, где есть runtime.connectNative и разрешение
// "nativeMessaging" (сборка для Firefox). В Chrome модуль просто неактивен.

const HOST_NAME = "com.local.native_tab_switcher";
export const TAB_SWITCHER_KEY = "testbor_tab_switcher_enabled_v1";
const RECONNECT_DELAY_MS = 5000;

let port = null;
let enabled = false;
let lastError = null;
let reconnectTimer = null;
let ready = Promise.resolve();

const log = (...a) => console.log("[NativeTabSwitcher]", ...a);
const warn = (...a) => console.warn("[NativeTabSwitcher]", ...a);

export function tabSwitcherSupported() {
  return typeof chrome.runtime.connectNative === "function";
}

/** Состояние для попапа; ждёт, пока настройка прочитается из storage. */
export async function tabSwitcherStatus() {
  await ready;
  return {
    supported: tabSwitcherSupported(),
    enabled,
    connected: !!port,
    error: lastError
  };
}

function clearReconnect() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function connect() {
  if (port || !enabled || !tabSwitcherSupported()) return;
  clearReconnect();
  try {
    port = chrome.runtime.connectNative(HOST_NAME);
  } catch (err) {
    lastError = `connectNative(): ${err && err.message ? err.message : err}`;
    warn(lastError);
    port = null;
    return;
  }
  lastError = null;
  const thisPort = port;
  thisPort.onMessage.addListener(handleMessage);
  thisPort.onDisconnect.addListener((p) => {
    // Firefox кладёт ошибку в port.error, Chrome — в runtime.lastError
    const err = (p && p.error) || chrome.runtime.lastError;
    if (err) {
      lastError = err.message || String(err);
      warn("Native host disconnected with error:", lastError);
    } else {
      log("Native host disconnected.");
    }
    if (port === thisPort) port = null;
    // если хост упал, а переключатель включён — пробуем снова через паузу
    if (enabled && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, RECONNECT_DELAY_MS);
    }
  });
  log(`Connected to native host "${HOST_NAME}".`);
}

function disconnect() {
  clearReconnect();
  if (port) {
    try {
      port.disconnect();
    } catch (e) {
      /* уже отключён */
    }
    port = null;
    log("Disconnected by user.");
  }
  lastError = null;
}

export async function setTabSwitcherEnabled(value) {
  await ready;
  enabled = !!value;
  try {
    await chrome.storage.local.set({ [TAB_SWITCHER_KEY]: enabled });
  } catch (e) {
    warn("Failed to save setting:", e);
  }
  if (enabled) connect();
  else disconnect();
  return tabSwitcherStatus();
}

export function initTabSwitcher() {
  if (!tabSwitcherSupported()) return ready;
  ready = (async () => {
    try {
      const got = await chrome.storage.local.get(TAB_SWITCHER_KEY);
      enabled = !!(got && got[TAB_SWITCHER_KEY]);
    } catch (e) {
      enabled = false;
    }
    if (enabled) connect();
  })();
  return ready;
}

function sendResponse(response) {
  if (!port) {
    warn("Cannot send response, port is not connected:", response);
    return;
  }
  try {
    port.postMessage(response);
  } catch (err) {
    warn("Failed to post message to native host:", err);
  }
}

async function handleMessage(message) {
  log("Received message from native host:", message);

  if (!message || typeof message !== "object" || Array.isArray(message)) {
    sendResponse({ status: "error", message: "Malformed message: expected a JSON object." });
    return;
  }

  const { command } = message;

  if (command === undefined || command === null || command === "") {
    sendResponse({ status: "error", message: "Missing 'command' field." });
    return;
  }

  if (!enabled) {
    sendResponse({ status: "error", message: "Tab switcher is disabled." });
    return;
  }

  if (command === "next_tab") {
    await handleNextTab();
    return;
  }

  sendResponse({ status: "error", message: `Unknown command: '${command}'.` });
}

async function handleNextTab() {
  let tabs;
  try {
    tabs = await chrome.tabs.query({ currentWindow: true });
  } catch (err) {
    sendResponse({ status: "error", message: `Failed to query tabs: ${err.message}` });
    return;
  }

  if (!tabs || tabs.length === 0) {
    sendResponse({ status: "error", message: "No open tabs." });
    return;
  }

  // Явно сортируем по позиции вкладки в Firefox.
  tabs.sort((a, b) => a.index - b.index);

  const activeIndex = tabs.findIndex((tab) => tab.active);
  if (activeIndex === -1) {
    sendResponse({ status: "error", message: "Could not determine active tab." });
    return;
  }

  // Следующая вкладка; после последней — снова первая.
  const nextIndex = (activeIndex + 1) % tabs.length;
  const targetTab = tabs[nextIndex];

  try {
    await chrome.tabs.update(targetTab.id, { active: true });
    await chrome.windows.update(targetTab.windowId, { focused: true });
  } catch (err) {
    sendResponse({ status: "error", message: `Failed to activate tab: ${err.message}` });
    return;
  }

  log(`Switched tab ${activeIndex} → ${nextIndex} (tabId=${targetTab.id})`);

  sendResponse({
    status: "ok",
    command: "next_tab",
    from: activeIndex,
    to: nextIndex,
    total_tabs: tabs.length
  });
}
