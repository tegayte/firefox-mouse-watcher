// content/content-isolated.js
// Изолированный мир: имеет доступ к chrome.runtime, но НЕ видит переменные
// страницы напрямую. Задачи:
//  1. Пересылать в background события, пойманные content-main-world.js
//     (fetch/XHR тела, history-навигация, детект React/Next).
//  2. Сама ловить действия пользователя (click/input/change/submit) —
//     для этого доступ к chrome.runtime не нужен, DOM общий.
//  3. Снимать DOM-снэпшоты и метаданные storage/IndexedDB.

const SENSITIVE_KEY_PATTERN =
  /token|authorization|auth|cookie|session|password|secret|api[_-]?key|jwt|bearer/i;

function send(cmd, entry) {
  try {
    chrome.runtime.sendMessage({ __testborInspector: true, cmd, entry }).catch(() => {});
  } catch (e) {
    /* контекст расширения мог перезагрузиться — не критично */
  }
}

// ---------- 1. Ретрансляция сообщений от MAIN world ----------
let mainWorldSeen = false; // перехватчик в MAIN world подал голос (он шлёт "env" сразу при загрузке)
window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || !data.__testborInspectorPage) return;
  mainWorldSeen = true;

  if (data.kind === "network") send("PAGE_NETWORK_ENTRY", data.entry);
  else if (data.kind === "history") send("PAGE_ACTION", { type: "history", ...data.entry });
  else if (data.kind === "clipboard") send("PAGE_ACTION", { type: "clipboard-write", ...data.entry });
  else if (data.kind === "env") send("SCRIPTS_INFO", { type: "env", ...data.entry, capturedAt: Date.now() });
});

// ---------- 2. Действия пользователя ----------
function cssPathFor(el) {
  if (!(el instanceof Element)) return null;
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && parts.length < 6) {
    let sel = node.tagName.toLowerCase();
    if (node.id) {
      sel += `#${node.id}`;
      parts.unshift(sel);
      break;
    } else if (node.className && typeof node.className === "string") {
      sel += "." + node.className.trim().split(/\s+/).slice(0, 2).join(".");
    }
    const parent = node.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
      if (siblings.length > 1) sel += `:nth-of-type(${siblings.indexOf(node) + 1})`;
    }
    parts.unshift(sel);
    node = node.parentElement;
  }
  return parts.join(" > ");
}

function isSensitiveField(el) {
  if (!el) return false;
  const type = (el.type || "").toLowerCase();
  if (type === "password") return true;
  const name = `${el.name || ""} ${el.id || ""} ${el.getAttribute("aria-label") || ""}`;
  return SENSITIVE_KEY_PATTERN.test(name);
}

function describeElement(el, includeValue) {
  if (!(el instanceof Element)) return null;
  const text = (el.innerText || el.textContent || "").trim().slice(0, 120);
  const desc = {
    tag: el.tagName.toLowerCase(),
    id: el.id || null,
    classes: el.className && typeof el.className === "string" ? el.className : null,
    name: el.getAttribute("name"),
    ariaLabel: el.getAttribute("aria-label"),
    visibleText: text || null,
    selector: cssPathFor(el),
    url: location.href
  };
  if (includeValue && !("value" in el) && el.isContentEditable) {
    desc.value = String(el.textContent || "").slice(0, 500);
  }
  if (includeValue && "value" in el) {
    desc.value = isSensitiveField(el) ? "[REDACTED]" : String(el.value).slice(0, 500);
  }
  return desc;
}

["click", "submit"].forEach((evtName) => {
  document.addEventListener(
    evtName,
    (e) => {
      send("PAGE_ACTION", { type: evtName, at: Date.now(), ...describeElement(e.target, false) });
    },
    true
  );
});

["input", "change"].forEach((evtName) => {
  document.addEventListener(
    evtName,
    (e) => {
      send("PAGE_ACTION", { type: evtName, at: Date.now(), ...describeElement(e.target, true) });
    },
    true
  );
});

// ---------- 2b. Текст диалогов (v0.4.3) ----------
// Окна вроде «Параметры» с кнопкой «Копировать», просмотр JSON/HTML: DOM-снэпшот текст не берёт,
// а сети тут нет. После клика смотрим открытые диалоги и сохраняем их видимый текст и значения
// textarea/pre/code. Одинаковый текст повторно не шлём.
const EMBED_RE = /data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=]{200,}/g;
const XML_RE = /(data-xml\s*=\s*\\?["'])[A-Za-z0-9+/=]{200,}/g;
const lastDialogText = new Map();
function dialogText(dlg) {
  const parts = [];
  parts.push(String(dlg.innerText || "").trim());
  dlg.querySelectorAll("textarea, input[type=text]").forEach((t) => parts.push(`[${t.tagName.toLowerCase()}] ${t.value}`));
  dlg.querySelectorAll("pre, code").forEach((t) => parts.push(`[${t.tagName.toLowerCase()}] ${t.textContent}`));
  return parts.join("\n").replace(EMBED_RE, "[data-uri removed]").replace(XML_RE, "$1[ggb removed]").slice(0, 60000);
}
function captureDialogs(trigger) {
  document.querySelectorAll('[role="dialog"], .mantine-Modal-content, .mantine-Drawer-content').forEach((dlg, i) => {
    const text = dialogText(dlg);
    if (!text || lastDialogText.get(i) === text) return;
    lastDialogText.set(i, text);
    send("PAGE_ACTION", { type: "dialog-text", at: Date.now(), url: location.href, trigger, length: text.length, text });
  });
  if (!document.querySelector('[role="dialog"], .mantine-Modal-content, .mantine-Drawer-content')) lastDialogText.clear();
}
document.addEventListener("click", (e) => {
  const label = (e.target && e.target.innerText || "").trim().slice(0, 60);
  setTimeout(() => captureDialogs(label), 500);
}, true);

// ---------- 3. DOM-снэпшоты ----------
function summarizeDom() {
  const forms = Array.from(document.forms).map((f) => ({
    id: f.id || null,
    action: f.action || null,
    method: f.method || null,
    inputs: Array.from(f.elements).map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.type || null,
      name: el.name || null,
      id: el.id || null
    }))
  }));
  const buttons = Array.from(document.querySelectorAll("button, [role=button]"))
    .slice(0, 200)
    .map((b) => ({ text: (b.innerText || "").trim().slice(0, 60), id: b.id || null }));
  const links = Array.from(document.querySelectorAll("a[href]"))
    .slice(0, 300)
    .map((a) => a.getAttribute("href"));
  const dataAttrEls = Array.from(document.querySelectorAll("[data-testid],[data-id],[data-key]"))
    .slice(0, 200)
    .map((el) => {
      const attrs = {};
      for (const a of el.attributes) if (a.name.startsWith("data-")) attrs[a.name] = a.value;
      return { tag: el.tagName.toLowerCase(), attrs };
    });
  const iframes = Array.from(document.querySelectorAll("iframe")).map((f) => ({
    src: f.src || null,
    id: f.id || null
  }));
  const scripts = Array.from(document.scripts).map((s) => ({
    src: s.src || null,
    type: s.type || null,
    async: s.async,
    defer: s.defer,
    inlineLength: s.src ? null : (s.textContent || "").length
  }));

  return {
    url: location.href,
    title: document.title,
    at: Date.now(),
    forms,
    buttons,
    links,
    dataAttributeElements: dataAttrEls,
    iframes,
    scriptsCount: scripts.length,
    scripts: scripts.slice(0, 100)
  };
}

function sendDomSnapshot() {
  send("PAGE_SNAPSHOT", summarizeDom());
}

// ---------- 4. Storage: localStorage / sessionStorage / IndexedDB (метаданные) ----------
function redactStorageValue(key, value) {
  if (SENSITIVE_KEY_PATTERN.test(key)) return "[REDACTED]";
  if (typeof value === "string" && value.length > 2000) return value.slice(0, 2000) + "...[truncated]";
  return value;
}

async function snapshotStorage() {
  const localStorageEntries = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      localStorageEntries.push({ key, value: redactStorageValue(key, localStorage.getItem(key)) });
    }
  } catch (e) {
    /* доступ может быть заблокирован политиками страницы — пропускаем */
  }

  const sessionStorageEntries = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      sessionStorageEntries.push({ key, value: redactStorageValue(key, sessionStorage.getItem(key)) });
    }
  } catch (e) {
    /* см. выше */
  }

  let indexedDBEntries = [];
  try {
    if (indexedDB.databases) {
      const dbs = await indexedDB.databases();
      indexedDBEntries = dbs.map((d) => ({ name: d.name, version: d.version }));
    }
  } catch (e) {
    /* indexedDB.databases() не везде доступен — не критично, это только метаданные */
  }

  send("STORAGE_SNAPSHOT", {
    url: location.href,
    at: Date.now(),
    localStorage: localStorageEntries,
    sessionStorage: sessionStorageEntries,
    indexedDB: indexedDBEntries
  });
}

// ---------- 5. Реакция на запросы снэпшота от background (после навигации) ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.__testborInspector) return;
  if (msg.cmd === "PING") {
    // popup спрашивает, работает ли перехват на этой вкладке. Во вкладке, открытой до загрузки или
    // обновления расширения, этого скрипта нет вовсе — тогда popup получает ошибку, а не ответ.
    if (mainWorldSeen) {
      sendResponse({ ok: true, hooked: true });
      return;
    }
    // MAIN world мог прислать "env" раньше, чем этот скрипт начал слушать: спрашиваем его явно
    window.postMessage({ __testborInspectorPing: true }, window.location.origin);
    setTimeout(() => sendResponse({ ok: true, hooked: mainWorldSeen }), 300);
    return true;
  }
  if (msg.cmd === "REQUEST_SNAPSHOT") {
    sendDomSnapshot();
    snapshotStorage();
    sendResponse({ ok: true });
  }
});

// ---------- 6. Начальный снэпшот при загрузке страницы ----------
function initialSnapshot() {
  sendDomSnapshot();
  snapshotStorage();
}
if (document.readyState === "complete" || document.readyState === "interactive") {
  initialSnapshot();
} else {
  document.addEventListener("DOMContentLoaded", initialSnapshot, { once: true });
}

// ---------- 7. Сводка по мутациям DOM (не полный дамп на каждое изменение) ----------
let mutationCounter = { added: 0, removed: 0, attr: 0 };
let mutationFlushTimer = null;
const observer = new MutationObserver((mutations) => {
  for (const m of mutations) {
    mutationCounter.added += m.addedNodes.length;
    mutationCounter.removed += m.removedNodes.length;
    if (m.type === "attributes") mutationCounter.attr += 1;
  }
  if (!mutationFlushTimer) {
    mutationFlushTimer = setTimeout(() => {
      send("PAGE_ACTION", {
        type: "mutation-summary",
        at: Date.now(),
        url: location.href,
        ...mutationCounter
      });
      mutationCounter = { added: 0, removed: 0, attr: 0 };
      mutationFlushTimer = null;
    }, 2000);
  }
});
observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
