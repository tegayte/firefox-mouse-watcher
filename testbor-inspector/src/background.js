// background.js (service worker, type: module)
//
// Отвечает за:
//  - подписку на chrome.webRequest (метаданные всех запросов — но НЕ тело ответа,
//    Chrome такого не даёт ни в каком manifest version, это принципиальное
//    ограничение платформы, не наше);
//  - приём сообщений от content-скриптов (тела fetch/XHR, действия пользователя,
//    DOM-снэпшоты, storage-снэпшоты, детект фреймворков);
//  - персистентность в chrome.storage.local (service worker может быть выгружен
//    в любой момент простоя — поэтому не держим единственный источник правды
//    только в памяти);
//  - навигацию (chrome.webNavigation) — триггерим у контент-скрипта повторный
//    DOM/storage снэпшот после существенных переходов;
//  - экспорт: собираем всё и отдаём popup.js (он же архивирует и качает файл).

import { redactHeaders, redactBodyText, stripBlobs } from "./lib/redact.js";
import { buildArchitectureReport } from "./lib/report.js";
import { extractTask, isTaskRelevantEntry, TaskExportError, downloadFileName } from "./lib/taskExtractor.js";
import { compactTask, codeTask, copyGaps } from "./lib/compact.js";
import { liteBody } from "./lib/geometry.js";
import { initTabSwitcher, setTabSwitcherEnabled, tabSwitcherStatus } from "./lib/tabSwitcher.js";

const STORAGE_KEY = "testbor_inspector_state_v1";

const EMPTY_STATE = () => ({
  recording: false,
  sessionId: null,
  startedAt: null,
  stoppedAt: null,
  webRequestLog: [],   // метаданные всех сетевых запросов (webRequest API)
  pageHookLog: [],     // fetch/XHR с телами (из content-main-world.js)
  actions: [],         // клики/инпуты/навигация
  pages: [],           // DOM-снэпшоты
  storageSnapshots: [],// localStorage/sessionStorage/IndexedDB метаданные
  scripts: [],         // обнаруженные <script>/<link>, детект фреймворков
  notes: []            // "это не удалось получить, потому что..."
});

let state = EMPTY_STATE();
let persistTimer = null;

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(async () => {
    persistTimer = null;
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: state });
    } catch (e) {
      state.notes.push(`Не удалось сохранить состояние в storage.local: ${e}`);
    }
  }, 300);
}

async function hydrateFromStorage() {
  try {
    const got = await chrome.storage.local.get(STORAGE_KEY);
    if (got && got[STORAGE_KEY]) {
      state = got[STORAGE_KEY];
    }
  } catch (e) {
    // первый запуск / нет данных — это нормально
  }
}
hydrateFromStorage();

// ---------- Native Tab Switcher (переключатель в попапе) ----------
// Слушатель onStartup будит фоновый скрипт при запуске браузера, чтобы
// включённый переключатель сразу подключился к nm_host.py.
chrome.runtime.onStartup.addListener(() => {});
initTabSwitcher();

// ---------- Export Task: небольшой буфер ответов с данными задания ----------
// Кнопка Export Task должна работать и без START RECORDING. Поэтому из тех же
// сообщений PAGE_NETWORK_ENTRY (тот же перехват, второй не создаётся) держим
// последние GraphQL-ответы getQuestion/getTopic/renderTemplate и теории
// задания (getRemember/getExample). Хранится в chrome.storage.session:
// только в памяти браузера, очищается при его закрытии и по CLEAR.

const TASK_BUFFER_KEY = "testbor_task_buffer_v1";
const TASK_BUFFER_MAX = 40;
// chrome.storage.session — 10 МБ на расширение (QUOTA_BYTES). Буфер держим в 80 % квоты, по размеру,
// а не только по числу записей: getQuestion с картинками GeoGebra бывает до нескольких МБ, и 20 таких
// записей не поместятся — set() упадёт, а после выгрузки service worker буфер пропадёт целиком.
// Самая новая запись остаётся всегда (её размер ограничен TASK_BODY_MAX_CHARS в content-main-world.js).
const SESSION_QUOTA_BYTES = (chrome.storage.session && chrome.storage.session.QUOTA_BYTES) || 10485760;
export const TASK_BUFFER_BUDGET_BYTES = Math.floor(SESSION_QUOTA_BYTES * 0.8);
let taskBuffer = [];
const sessionStore = chrome.storage.session || null;

const taskBufferReady = (async () => {
  if (!sessionStore) return;
  try {
    const got = await sessionStore.get(TASK_BUFFER_KEY);
    if (got && Array.isArray(got[TASK_BUFFER_KEY])) taskBuffer = got[TASK_BUFFER_KEY];
  } catch (e) {
    /* нет данных — нормально */
  }
})();

const encoder = new TextEncoder();
const entrySizes = new WeakMap();
/** Байты записи так, как их считает chrome.storage (JSON в UTF-8). */
export function entryBytes(e) {
  let n = entrySizes.get(e);
  if (n === undefined) {
    n = encoder.encode(JSON.stringify(e)).length;
    entrySizes.set(e, n);
  }
  return n;
}

/** getQuestion -> "questionId|язык" (параметры каждого языка приходят своим запросом), иначе null. */
function questionKey(e) {
  const body = typeof e.responseBody === "string" ? e.responseBody : "";
  if (!/"getQuestion"\s*:/.test(body)) return null;
  const req = typeof e.requestBody === "string" ? e.requestBody : JSON.stringify(e.requestBody || "");
  const id = (req.match(/"questionId"\s*:\s*"?(\d+)/) || body.match(/"getQuestion"\s*:\s*\{\s*"id"\s*:\s*"?(\d+)/) || [])[1] || "?";
  let lang = "";
  for (const [k, v] of Object.entries(e.requestHeaders || {})) if (k.toLowerCase() === "accept-language") lang = String(v).slice(0, 2).toLowerCase();
  return `${id}|${lang}|${e.tabId ?? ""}`;
}

/**
 * Что вытеснять, когда буфер полон: сначала старые превью/теория/темы и устаревшие копии getQuestion,
 * и только потом — самый новый getQuestion каждого задания и языка. Раньше уходили просто самые старые
 * записи: несколько превью (renderTemplate) вытесняли getQuestion, и параметры UZ/RU пропадали.
 * Последняя запись остаётся всегда.
 */
export function trimTaskBuffer(buf, budget = TASK_BUFFER_BUDGET_BYTES, max = TASK_BUFFER_MAX) {
  const out = buf.slice();
  const keys = out.map(questionKey);
  const newest = new Map();
  keys.forEach((k, i) => { if (k) newest.set(k, i); });
  const rank = (i) => (i === out.length - 1 ? 3 : keys[i] && newest.get(keys[i]) === i ? 2 : keys[i] ? 1 : 0);
  const ranks = out.map((_, i) => rank(i));
  let total = out.reduce((s, e) => s + entryBytes(e), 0);
  const alive = out.map(() => true);
  let count = out.length;
  for (let r = 0; r < 3 && (count > max || total > budget); r++) {
    for (let i = 0; i < out.length && (count > max || total > budget); i++) {
      if (!alive[i] || ranks[i] !== r) continue;
      alive[i] = false;
      count--;
      total -= entryBytes(out[i]);
    }
  }
  return out.filter((_, i) => alive[i]);
}

async function persistTaskBuffer() {
  if (!sessionStore) return;
  try {
    await sessionStore.set({ [TASK_BUFFER_KEY]: taskBuffer });
  } catch (e) {
    // квота всё же превышена (например, другая оценка размера): оставляем только последнюю запись
    taskBuffer = taskBuffer.slice(-1);
    try {
      await sessionStore.set({ [TASK_BUFFER_KEY]: taskBuffer });
    } catch (e2) {
      console.warn("[TestBor Inspector] task buffer not persisted:", e2);
    }
  }
}

function rememberForTaskExport(entry, sender) {
  if (!isTaskRelevantEntry(entry)) return;
  taskBuffer.push({ ...entry, tabId: sender && sender.tab ? sender.tab.id : null });
  taskBuffer = trimTaskBuffer(taskBuffer);
  persistTaskBuffer();
}

async function taskRecords() {
  await taskBufferReady;
  const seen = new Set();
  const records = [];
  for (const e of [...taskBuffer, ...state.pageHookLog.filter(isTaskRelevantEntry)]) {
    const key = recordKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    records.push(e);
  }
  return records;
}

// Одна и та же запись приходит и в буфер, и в журнал записи — склеиваем. Язык запроса и тело входят
// в ключ: сайт запрашивает параметры EN и UZ в одну миллисекунду, ответы бывают одной длины.
function recordKey(e) {
  const h = e.requestHeaders || {};
  const lang = h["accept-language"] || h["Accept-Language"] || "";
  const body = typeof e.requestBody === "string" ? e.requestBody : JSON.stringify(e.requestBody || "");
  return `${e.startTime}|${e.url}|${lang}|${body.length}:${body.slice(0, 300)}|${(e.responseBody || "").length}`;
}

// Лёгкие версии тел ответов (тексты вместо base64 сцен, SVG и GeoGebra) — для копии «для ИИ».
// Считаются один раз на запись: распаковка GeoGebra и разбор сцен не бесплатны.
const liteCache = new Map();
const ggbCache = new Map();
async function liteRecords(records) {
  const out = [];
  for (const e of records) {
    const key = recordKey(e);
    if (!liteCache.has(key)) {
      let body = e.responseBody;
      try { body = await liteBody(e.responseBody, ggbCache); } catch (err) { console.warn("[TestBor Inspector] liteBody:", err); }
      liteCache.set(key, body);
      if (liteCache.size > 200) liteCache.delete(liteCache.keys().next().value);
    }
    out.push({ ...e, responseBody: liteCache.get(key) });
  }
  return out;
}

async function exportTask(tab) {
  const records = await liteRecords(await taskRecords());
  try {
    const manifest = chrome.runtime.getManifest();
    const { task, summary } = extractTask(records, tab, { exporter: `${manifest.name} ${manifest.version}` });
    return { ok: true, task, summary, fileName: downloadFileName(task) };
  } catch (e) {
    const err = e instanceof TaskExportError ? e : new TaskExportError("EXTRACTION_FAILED", String(e), e);
    console.error("[TestBor Inspector] Export Task:", err.code, err.detail || "", err.cause || "");
    return { ok: false, code: err.code, message: err.message, detail: err.detail };
  }
}

// «Копировать задание». «Код (HTML / JSON)» — HTML ровно как в TestBor (сырые записи, keepBlobs:
// сцены геометрии, SVG, base64 не вырезаны); «Текст» — из лёгкой версии (тексты вместо base64).
// ---------- накопитель скопированных заданий ----------
// Каждое удачное «Копировать задание» (попап или кнопка на странице) кладёт копию сюда.
// Ключ — номер задания (теория — номер + страница): повторное копирование перезаписывает запись.
const BATCH_KEY = "testbor_batch_v1";
async function batchGet() {
  try { return (await chrome.storage.local.get(BATCH_KEY))[BATCH_KEY] || {}; } catch (e) { return {}; }
}
async function batchPut(task, text, tab, opts, gaps) {
  const id = task && task.task && task.task.id;
  if (id == null) return null;
  const key = task.theory_page ? `${id}-${task.theory_page}` : String(id);
  const batch = await batchGet();
  batch[key] = {
    key, id: String(id), title: (task.task && task.task.title) || "", type: (task.task && task.task.type) || "", topic: (task.task && task.task.topic) || "",
    theory: task.theory_page || "", url: (tab && tab.url) || "", format: opts.format === "text" ? "text" : "code",
    chars: text.length, gaps: gaps || [], savedAt: Date.now(), text
  };
  await chrome.storage.local.set({ [BATCH_KEY]: batch });
  return { key, count: Object.keys(batch).length };
}
/** Список без текстов — для попапа. Сначала свежие. */
async function batchList() {
  const batch = await batchGet();
  const items = Object.values(batch).map(({ text, ...rest }) => rest).sort((a, b) => b.savedAt - a.savedAt);
  return { ok: true, items };
}

async function copyTask(tab, opts) {
  try {
    const exact = opts.format !== "text";
    const records = exact ? await taskRecords() : await liteRecords(await taskRecords());
    const { task } = extractTask(records, tab, exact ? { keepBlobs: true } : {});
    const text = exact ? codeTask(task, opts) : compactTask(task, opts);
    const gaps = copyGaps(task, opts);
    let batch = null;
    // Перевод для ИИ (инструкция сверху) в накопитель не кладём — это не копия задания для проверки.
    if (!opts.translateTo && opts.batch !== false) {
      try { batch = await batchPut(task, text, tab, opts, gaps); } catch (e) { console.warn("[TestBor Inspector] batch:", e); }
    }
    return { ok: true, text, batch, gaps };
  } catch (e) {
    const err = e instanceof TaskExportError ? e : new TaskExportError("EXTRACTION_FAILED", String(e), e);
    console.error("[TestBor Inspector] copy:", err.code, err.detail || "", err.cause || "");
    return { ok: false, code: err.code, message: err.message, detail: err.detail };
  }
}

// Адреса картинок каждого поля по языкам — чтобы «Вставить в редактор» заменял заглушки [фото] настоящими.
async function taskImages(tab) {
  const srcs = (html) => [...String(html || "").matchAll(/<img\b[^>]*?\bsrc\s*=\s*(["'])((?:https?:|data:)[^"']+)\1/gi)].map((m) => m[2]);
  try {
    const { task } = extractTask(await taskRecords(), tab, { keepBlobs: true });
    const out = {};
    for (const [lang, v] of [["uz", task.uz], ["ru", task.ru], ...Object.entries(task.other_languages || {})]) {
      if (!v) continue;
      out[lang] = { condition: srcs(v.condition_html), explanation: srcs(v.explanation_html), variants: (v.choices_html || []).map(srcs) };
    }
    return { ok: true, images: out };
  } catch (e) {
    return { ok: false, images: {} };
  }
}

function updateBadge() {
  const text = state.recording ? String(state.webRequestLog.length + state.pageHookLog.length) : "";
  chrome.action.setBadgeText({ text: text.length > 4 ? "9999+" : text });
  chrome.action.setBadgeBackgroundColor({ color: state.recording ? "#d33" : "#888" });
}

// ---------- webRequest: наблюдение (никакого blocking/изменения) ----------

const requestMeta = new Map(); // requestId -> partial entry, собираем по кусочкам

// "extraHeaders" есть только в Chrome (без него Chrome скрывает часть заголовков). Firefox такого
// значения не знает и бросает исключение прямо в addListener — фоновый скрипт падал бы целиком.
function withExtraHeaders(spec, optionsEnum) {
  const known = optionsEnum ? Object.values(optionsEnum) : [];
  return known.includes("extraHeaders") ? [...spec, "extraHeaders"] : spec;
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (!state.recording) return;
    let bodyPreview = null;
    if (details.requestBody) {
      if (details.requestBody.raw) {
        try {
          const decoder = new TextDecoder("utf-8");
          bodyPreview = details.requestBody.raw
            .map((chunk) => (chunk.bytes ? decoder.decode(chunk.bytes) : ""))
            .join("");
        } catch (e) {
          bodyPreview = "[не удалось декодировать raw body]";
        }
      } else if (details.requestBody.formData) {
        bodyPreview = JSON.stringify(details.requestBody.formData);
      }
    }
    requestMeta.set(details.requestId, {
      requestId: details.requestId,
      tabId: details.tabId,
      frameId: details.frameId,
      url: details.url,
      method: details.method,
      resourceType: details.type,
      initiator: details.initiator || null,
      timestampStart: details.timeStamp,
      requestBody: bodyPreview ? redactBodyText(stripBlobs(bodyPreview)).slice(0, 200000) : null
    });
  },
  { urls: ["https://testbor-217.vercel.app/*", "https://*.testbor.com/*"] },
  ["requestBody"]
);

chrome.webRequest.onSendHeaders.addListener(
  (details) => {
    if (!state.recording) return;
    const meta = requestMeta.get(details.requestId);
    if (meta) {
      const headersObj = {};
      (details.requestHeaders || []).forEach((h) => (headersObj[h.name] = h.value));
      meta.requestHeaders = redactHeaders(headersObj);
    }
  },
  { urls: ["https://testbor-217.vercel.app/*", "https://*.testbor.com/*"] },
  withExtraHeaders(["requestHeaders"], chrome.webRequest.OnSendHeadersOptions)
);

function finalizeRequest(details, extra) {
  const meta = requestMeta.get(details.requestId);
  if (!meta) return;
  requestMeta.delete(details.requestId);
  const headersObj = {};
  (details.responseHeaders || []).forEach((h) => (headersObj[h.name] = h.value));
  const entry = {
    ...meta,
    status: details.statusCode || null,
    statusLine: details.statusLine || null,
    responseHeaders: redactHeaders(headersObj),
    responseBody: null, // webRequest принципиально не даёт тело ответа
    timestampEnd: details.timeStamp,
    ...extra
  };
  state.webRequestLog.push(entry);
  updateBadge();
  schedulePersist();
}

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (!state.recording) return;
    finalizeRequest(details, {});
  },
  { urls: ["https://testbor-217.vercel.app/*", "https://*.testbor.com/*"] },
  withExtraHeaders(["responseHeaders"], chrome.webRequest.OnCompletedOptions)
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    if (!state.recording) return;
    finalizeRequest(details, { error: details.error });
  },
  { urls: ["https://testbor-217.vercel.app/*", "https://*.testbor.com/*"] }
);

// ---------- Навигация: просим контент-скрипт обновить снэпшоты ----------

function pingContentForSnapshot(tabId, reason) {
  if (!state.recording || tabId < 0) return;
  chrome.tabs
    .sendMessage(tabId, { __testborInspector: true, cmd: "REQUEST_SNAPSHOT", reason })
    .catch(() => {
      /* контент-скрипт может быть ещё не готов — не критично */
    });
}

chrome.webNavigation.onCommitted.addListener((d) => pingContentForSnapshot(d.tabId, "navigation:" + d.transitionType));
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => pingContentForSnapshot(d.tabId, "spa-navigation"));

// ---------- Сообщения от content-скриптов и popup ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.__testborInspector) return;

  switch (msg.cmd) {
    case "START_RECORDING": {
      state = EMPTY_STATE();
      state.recording = true;
      state.sessionId = `sess_${Date.now()}`;
      state.startedAt = Date.now();
      updateBadge();
      schedulePersist();
      sendResponse({ ok: true, sessionId: state.sessionId });
      break;
    }
    case "STOP_RECORDING": {
      state.recording = false;
      state.stoppedAt = Date.now();
      updateBadge();
      schedulePersist();
      sendResponse({ ok: true });
      break;
    }
    case "CLEAR": {
      state = EMPTY_STATE();
      taskBuffer = [];
      if (sessionStore) sessionStore.remove(TASK_BUFFER_KEY).catch(() => {});
      updateBadge();
      chrome.storage.local.remove(STORAGE_KEY);
      sendResponse({ ok: true });
      break;
    }
    case "GET_STATUS": {
      sendResponse({
        recording: state.recording,
        startedAt: state.startedAt,
        counts: {
          requests: state.webRequestLog.length + state.pageHookLog.length,
          actions: state.actions.length,
          pages: state.pages.length
        }
      });
      break;
    }
    case "PAGE_NETWORK_ENTRY": {
      rememberForTaskExport(msg.entry, sender);
      if (state.recording) {
        state.pageHookLog.push(msg.entry);
        updateBadge();
        schedulePersist();
      }
      sendResponse({ ok: true });
      break;
    }
    case "PAGE_ACTION": {
      if (state.recording) {
        state.actions.push(msg.entry);
        schedulePersist();
      }
      sendResponse({ ok: true });
      break;
    }
    case "PAGE_SNAPSHOT": {
      if (state.recording) {
        state.pages.push(msg.entry);
        schedulePersist();
      }
      sendResponse({ ok: true });
      break;
    }
    case "STORAGE_SNAPSHOT": {
      if (state.recording) {
        state.storageSnapshots.push(msg.entry);
        schedulePersist();
      }
      sendResponse({ ok: true });
      break;
    }
    case "SCRIPTS_INFO": {
      if (state.recording) {
        state.scripts.push(msg.entry);
        schedulePersist();
      }
      sendResponse({ ok: true });
      break;
    }
    case "EXPORT_TASK": {
      exportTask(msg.tab || null).then(sendResponse);
      return true; // ответ асинхронный
    }
    case "TASK_IMAGES": {
      taskImages(sender && sender.tab ? { id: sender.tab.id, url: sender.tab.url } : null).then(sendResponse);
      return true; // ответ асинхронный
    }
    case "COPY_TASK": {
      // Кнопка на странице задания не знает id вкладки — берём вкладку отправителя.
      copyTask(msg.tab && msg.tab.id != null ? msg.tab
        : sender && sender.tab ? { id: sender.tab.id, url: sender.tab.url, title: sender.tab.title } : msg.tab || null,
        msg.opts || {}).then(sendResponse);
      return true; // ответ асинхронный
    }
    case "BATCH_LIST": {
      batchList().then(sendResponse);
      return true;
    }
    case "BATCH_ALL": { // все записи с текстами, по порядку добавления
      batchGet().then((b) => sendResponse({ ok: true, items: Object.values(b).sort((x, y) => x.savedAt - y.savedAt) }));
      return true;
    }
    case "BATCH_REMOVE": {
      batchGet().then(async (b) => {
        delete b[msg.key];
        await chrome.storage.local.set({ [BATCH_KEY]: b });
        sendResponse(await batchList());
      });
      return true;
    }
    case "BATCH_CLEAR": {
      chrome.storage.local.remove(BATCH_KEY).then(() => sendResponse({ ok: true, items: [] }));
      return true;
    }
    case "TAB_SWITCHER_STATUS": {
      tabSwitcherStatus().then(sendResponse);
      return true; // ответ асинхронный
    }
    case "TAB_SWITCHER_SET": {
      setTabSwitcherEnabled(!!msg.enabled).then(() => tabSwitcherStatus()).then(sendResponse);
      return true; // ответ асинхронный
    }
    case "EXPORT_REQUEST": {
      const report = buildArchitectureReport(state);
      sendResponse({ ok: true, data: state, report });
      break;
    }
    default:
      break;
  }
  // Для синхронных sendResponse выше return не нужен, но раз ветки есть — вернём true
  // на случай, если понадобится сделать что-то из них асинхронным в будущем.
  return true;
});
