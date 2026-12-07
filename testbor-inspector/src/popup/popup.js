// popup/popup.js
// UI-логика попапа. Экспорт (сборка zip через JSZip и скачивание) сделан
// именно здесь, а не в background, потому что background — ES-модуль
// service worker и не может подключить jszip.min.js (обычный, не-ESM файл)
// без лишних сложностей с динамическим импортом.

function send(cmd, extra = {}) {
  return chrome.runtime.sendMessage({ __testborInspector: true, cmd, ...extra });
}

const els = {
  currentTab: document.getElementById("currentTab"),
  currentUrl: document.getElementById("currentUrl"),
  statusLabel: document.getElementById("statusLabel"),
  duration: document.getElementById("duration"),
  countRequests: document.getElementById("countRequests"),
  countActions: document.getElementById("countActions"),
  countPages: document.getElementById("countPages"),
  btnStart: document.getElementById("btnStart"),
  btnStop: document.getElementById("btnStop"),
  btnExport: document.getElementById("btnExport"),
  btnClear: document.getElementById("btnClear"),
  exportStatus: document.getElementById("exportStatus")
};

let pollTimer = null;

function formatDuration(startedAt) {
  if (!startedAt) return "";
  const sec = Math.floor((Date.now() - startedAt) / 1000);
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

async function refreshStatus() {
  const status = await send("GET_STATUS");
  if (!status) return;
  els.statusLabel.textContent = status.recording ? "Recording..." : "Not recording";
  els.duration.textContent = status.recording ? formatDuration(status.startedAt) : "";
  els.countRequests.textContent = status.counts.requests;
  els.countActions.textContent = status.counts.actions;
  els.countPages.textContent = status.counts.pages;
  els.btnStart.disabled = status.recording;
  els.btnStop.disabled = !status.recording;
  const badge = document.getElementById("recBadge");
  if (badge) badge.textContent = status.recording ? "● идёт запись" : "";
}

async function refreshTabInfo() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) {
    els.currentTab.textContent = tab.title || "—";
    els.currentUrl.textContent = tab.url || "—";
  }
}

els.btnStart.addEventListener("click", async () => {
  await send("START_RECORDING");
  refreshStatus();
});

els.btnStop.addEventListener("click", async () => {
  await send("STOP_RECORDING");
  refreshStatus();
});

els.btnClear.addEventListener("click", async () => {
  if (!confirm("Очистить все собранные данные текущей сессии?")) return;
  await send("CLEAR");
  els.exportStatus.textContent = "";
  refreshStatus();
});

els.btnExport.addEventListener("click", async () => {
  els.exportStatus.textContent = "Собираю данные...";
  try {
    const resp = await send("EXPORT_REQUEST");
    if (!resp || !resp.ok) {
      els.exportStatus.textContent = "Ошибка экспорта.";
      return;
    }
    const { data, report } = resp;
    const zip = new JSZip();
    const root = zip.folder("testbor-inspection");

    root.file(
      "session.json",
      JSON.stringify(
        {
          sessionId: data.sessionId,
          startedAt: data.startedAt,
          stoppedAt: data.stoppedAt,
          notes: data.notes
        },
        null,
        2
      )
    );
    const network = root.folder("network");
    network.file("webRequest.json", JSON.stringify(data.webRequestLog, null, 2));
    network.file("pageHook.json", JSON.stringify(data.pageHookLog, null, 2));
    root.file("actions.json", JSON.stringify(data.actions, null, 2));
    root.file("pages.json", JSON.stringify(data.pages, null, 2));
    root.file("storage.json", JSON.stringify(data.storageSnapshots, null, 2));
    root.file("scripts.json", JSON.stringify(data.scripts, null, 2));
    root.file("architecture-report.json", JSON.stringify(report, null, 2));
    root.file(
      "README.txt",
      "Дамп собран расширением TestBor Inspector (наблюдение, ничего не отправлялось на сторонние серверы).\n" +
        "См. architecture-report.json для быстрой сводки, остальные файлы — сырые данные.\n"
    );

    els.exportStatus.textContent = "Архивирую...";
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const filename = `testbor-inspection-${data.sessionId || Date.now()}.zip`;

    await chrome.downloads.download({ url, filename, saveAs: false });
    els.exportStatus.textContent = `Готово: ${filename}`;
  } catch (e) {
    els.exportStatus.textContent = `Ошибка: ${e}`;
  }
});

refreshTabInfo();
refreshStatus();
pollTimer = setInterval(refreshStatus, 1000);


// ---------- Export for AI Review ----------
// Только чтение уже пойманных ответов TestBor и локальный экспорт: ничего не
// отправляется ни в TestBor, ни куда-либо ещё.

const taskEls = {
  btn: document.getElementById("btnExportTask"),
  error: document.getElementById("taskError"),
  result: document.getElementById("taskResult"),
  title: document.getElementById("taskTitle"),
  checklist: document.getElementById("taskChecklist"),
  warnings: document.getElementById("taskWarnings"),
  copy: document.getElementById("btnCopyJson"),
  status: document.getElementById("taskActionStatus"),
  optPreview: document.getElementById("optPreview"),
  optTheory: document.getElementById("optTheory"),
  optPhotos: document.getElementById("optPhotos"),
  fmtCode: document.getElementById("fmtCode"),
  fmtText: document.getElementById("fmtText"),
  langs: document.getElementById("langOpts"),
  translate: document.getElementById("optTranslate")
};

// Настройки копии запоминаются между открытиями popup.
const PREFS_KEY = "testbor_copy_prefs_v1";
let copyFormat = "code"; // "code" — HTML ровно как в TestBor + JSON, "text" — читаемый текст
let langsOff = []; // языки, с которых сняты галочки (новые языки задания по умолчанию включены)

function applyFormatUi() {
  taskEls.fmtCode.classList.toggle("active", copyFormat === "code");
  taskEls.fmtText.classList.toggle("active", copyFormat === "text");
}
function savePrefs() {
  chrome.storage.local.set({ [PREFS_KEY]: { format: copyFormat, preview: taskEls.optPreview.checked,
    theory: taskEls.optTheory.checked, photos: taskEls.optPhotos.checked, langsOff, translateTo: taskEls.translate.value } }).catch(() => {});
}
(async () => {
  try {
    const got = await chrome.storage.local.get(PREFS_KEY);
    const p = got && got[PREFS_KEY];
    if (p) {
      copyFormat = p.format === "text" ? "text" : "code";
      taskEls.optPreview.checked = !!p.preview;
      taskEls.optTheory.checked = !!p.theory;
      taskEls.optPhotos.checked = !!p.photos;
      langsOff = Array.isArray(p.langsOff) ? p.langsOff : [];
      taskEls.translate.value = p.translateTo || "";
    }
  } catch (e) { /* не критично */ }
  applyFormatUi();
})();
taskEls.fmtCode.addEventListener("click", () => { copyFormat = "code"; applyFormatUi(); savePrefs(); });
taskEls.fmtText.addEventListener("click", () => { copyFormat = "text"; applyFormatUi(); savePrefs(); });
[taskEls.optPreview, taskEls.optTheory, taskEls.optPhotos, taskEls.translate].forEach((el) => el.addEventListener("change", savePrefs));
// Галочки языков: строятся по языкам открытого задания (УЗ, РУ, EN, …).
const LANG_NAMES = { UZ: "УЗ", RU: "РУ", EN: "EN" };
function renderLangs(languages) {
  taskEls.langs.textContent = "";
  for (const code of languages || []) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = code;
    box.checked = !langsOff.includes(code);
    box.addEventListener("change", () => {
      langsOff = langsOff.filter((x) => x !== code);
      if (!box.checked) langsOff.push(code);
      savePrefs();
    });
    label.append(box, ` ${LANG_NAMES[code] || code}`);
    taskEls.langs.appendChild(label);
  }
}
function selectedLanguages() {
  return [...taskEls.langs.querySelectorAll("input:checked")].map((b) => b.value);
}

const COPY_LABEL = "Копировать задание"; // название кнопки — меняется здесь
taskEls.copy.textContent = COPY_LABEL;

let exported = null; // { task, summary, fileName }
let exportedFullSize = 0;

function setJsonButtons(enabled) {
  taskEls.copy.disabled = !enabled;
}

// короткие подписи для плашек; полный текст — во всплывающей подсказке
const CHIP_LABELS = { UZ: "УЗ", RU: "РУ", Parameters: "Параметры", Template: "Шаблон", Answers: "Ответ",
  Images: "Фото", Remember: "Remember", Example: "Example", Preview: "Превью" };

function chipText(c) {
  const label = CHIP_LABELS[c.item] || c.item;
  const n = (c.text.match(/:\s*(\d+)/) || [])[1];
  return n && (c.item === "Parameters" || c.item === "Images") ? `${label} ${n}` : label;
}

function showTaskError(text) {
  taskEls.result.hidden = true;
  taskEls.error.hidden = false;
  taskEls.error.textContent = text;
  taskEls.title.textContent = "Задание: не найдено";
  setJsonButtons(false);
}

async function runExport() {
  exported = null;
  setJsonButtons(false);
  taskEls.error.hidden = true;
  taskEls.result.hidden = true;
  taskEls.status.textContent = "";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const resp = await send("EXPORT_TASK", { tab: tab ? { id: tab.id, url: tab.url, title: tab.title } : null });
    if (!resp) return showTaskError("Нет ответа от расширения. Попробуйте ещё раз.");
    if (!resp.ok) {
      if (resp.detail) console.warn("[Export Task]", resp.code, resp.detail);
      return showTaskError(resp.message);
    }
    exported = resp;
    const s = resp.summary;
    taskEls.title.textContent = s.kind ? `${s.kind} #${s.questionId}` : `Задание #${s.questionId}`;
    taskEls.checklist.textContent = "";
    for (const c of s.checklist || []) {
      const li = document.createElement("li");
      li.className = `chip ${c.status}`;
      li.textContent = `${c.status === "ok" ? "✓" : "⚠"} ${chipText(c)}`;
      li.title = c.text;
      taskEls.checklist.appendChild(li);
    }
    taskEls.warnings.textContent = "";
    // missing UZ/RU is already in the checklist; the list below keeps the other notes
    for (const w of (s.warnings || []).filter((x) => !/^Нет (узбекской|русской) версии/.test(x))) {
      const li = document.createElement("li");
      li.textContent = w;
      taskEls.warnings.appendChild(li);
    }
    renderLangs(s.languages);
    taskEls.result.hidden = false;
    exportedFullSize = JSON.stringify(resp.task).length;
    setJsonButtons(true);
  } catch (e) {
    console.error("[Export Task]", e);
    showTaskError("Не удалось собрать JSON задания.");
  }
}

taskEls.btn.addEventListener("click", runExport);

// ---------- Работает ли перехват на этой вкладке ----------
// Вкладка, открытая до загрузки или обновления расширения, остаётся без перехватчика: TestBor —
// одностраничное приложение, и переходы внутри такой вкладки ничего не ловят (сессия 1790935295713:
// 4 задания из 10 потеряны). Спрашиваем content-скрипт вкладки; страницу сами не перезагружаем.
const TESTBOR_URL_RE = /^https:\/\/(testbor-217\.vercel\.app|[\w-]+\.testbor\.com)\//;
const TASK_PAGE_RE = /\/(?:builder\/[\w-]+|topic\/(?:remember|example))\/\d+(?:[/?#]|$)/;
const HOOK_WARNING = "Перехватчик на этой вкладке не активен: она открыта до загрузки или обновления расширения. " +
  "Обновите страницу (F5) и повторите экспорт.";

// Firefox: доступ к сайтам у MV3-дополнения пользователь может не выдать или отозвать
// (about:addons → Разрешения). Без него content-скрипты не встраиваются и ничего не ловится.
// сайты TestBor — из host_permissions манифеста (без локального reviewer), чтобы не дублировать список
const TESTBOR_ORIGINS = ((chrome.runtime.getManifest && chrome.runtime.getManifest().host_permissions) || [])
  .filter((h) => !h.includes("127.0.0.1"));
const NO_ACCESS_WARNING = "У расширения нет доступа к сайтам TestBor — перехват не работает. " +
  "Нажмите «Разрешить доступ», затем обновите страницу (F5).";

async function hasSiteAccess() {
  if (!chrome.permissions || !chrome.permissions.contains || !TESTBOR_ORIGINS.length) return true;
  try {
    return await chrome.permissions.contains({ origins: TESTBOR_ORIGINS });
  } catch (e) {
    return true; // проверить нельзя — не мешаем
  }
}

function showAccessButton(warn) {
  const btn = document.createElement("button");
  btn.className = "btn";
  btn.textContent = "Разрешить доступ к TestBor";
  btn.addEventListener("click", async () => {
    // permissions.request можно вызвать только из обработчика клика пользователя
    const ok = await chrome.permissions.request({ origins: TESTBOR_ORIGINS }).catch(() => false);
    warn.textContent = ok ? "Доступ выдан. Обновите страницу (F5) и повторите экспорт." : NO_ACCESS_WARNING;
  });
  warn.appendChild(btn);
}

async function checkHook(tab) {
  const warn = document.getElementById("hookWarning");
  if (!warn || !tab || !TESTBOR_URL_RE.test(tab.url || "")) return true;
  if (!(await hasSiteAccess())) {
    warn.hidden = false;
    warn.textContent = NO_ACCESS_WARNING;
    showAccessButton(warn);
    return false;
  }
  let hooked = false;
  try {
    const resp = await Promise.race([
      chrome.tabs.sendMessage(tab.id, { __testborInspector: true, cmd: "PING" }, { frameId: 0 }),
      new Promise((resolve) => setTimeout(() => resolve(null), 1500))
    ]);
    hooked = !!(resp && resp.ok && resp.hooked);
  } catch (e) {
    hooked = false; // «Receiving end does not exist»: content-скрипта во вкладке нет
  }
  warn.hidden = hooked;
  warn.textContent = hooked ? "" : HOOK_WARNING;
  return hooked;
}

// При открытии popup на странице задания экспорт делается сразу — Copy JSON доступна без лишнего клика.
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await checkHook(tab);
  if (tab && TESTBOR_URL_RE.test(tab.url || "") && TASK_PAGE_RE.test(tab.url || "")) await runExport();
})();

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    // запасной путь, если Clipboard API недоступен
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

// Копия задания — компактный текст (lib/compact.js): UZ и RU отдельно, формулы ⟦…⟧, картинки маркерами.
// Shift+клик копирует полный JSON (тот же, что получают Python/AI Review).
taskEls.copy.addEventListener("click", async (ev) => {
  if (!exported) return;
  let text;
  let kind = "";
  let gapsNote = "";
  if (ev.shiftKey) {
    text = JSON.stringify(exported.task, null, 2);
    kind = "полный JSON";
  } else {
    const languages = selectedLanguages();
    if (!languages.length) { taskEls.status.textContent = "Отметьте хотя бы один язык."; return; }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    taskEls.status.textContent = "Собираю…";
    const resp = await send("COPY_TASK", {
      tab: tab ? { id: tab.id, url: tab.url, title: tab.title } : null,
      opts: { format: copyFormat, preview: taskEls.optPreview.checked, theory: taskEls.optTheory.checked,
        photos: taskEls.optPhotos.checked, languages,
        translateTo: copyFormat === "code" ? taskEls.translate.value : "" }
    });
    if (!resp || !resp.ok) {
      taskEls.status.textContent = (resp && resp.message) || "Не удалось собрать копию.";
      return;
    }
    text = resp.text;
    gapsNote = resp.gaps && resp.gaps.length ? ` ⚠ ${resp.gaps.join(", ")}` : "";
  }
  if (!(await copyText(text))) {
    taskEls.status.textContent = "Не удалось скопировать.";
    return;
  }
  refreshBatch();
  const n = (x) => x.toLocaleString("ru-RU");
  taskEls.status.textContent = kind
    ? `Скопировано (${kind}): ${n(text.length)} симв.`
    : `Скопировано (${copyFormat === "code" ? "код" : "текст"}, ${selectedLanguages().map((c) => LANG_NAMES[c] || c).join(" + ")}): ${n(text.length)} симв.${gapsNote}`;
});



// ---------- Накопитель скопированных заданий ----------
// Записи кладёт background при каждом удачном «Копировать задание» (ключ — номер задания).
const batchEls = { count: document.getElementById("batchCount"), list: document.getElementById("batchList"),
  zip: document.getElementById("btnBatchZip"), copy: document.getElementById("btnBatchCopy"),
  clear: document.getElementById("btnBatchClear"), status: document.getElementById("batchStatus") };
const batchName = (it) => `№ ${it.id}${it.theory ? ` · ${it.theory}` : ""}${it.title ? ` · ${it.title}` : it.topic ? ` · ${it.topic}` : ""}`;
const batchTime = (t) => new Date(t).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
function renderBatch(items) {
  items = items || [];
  batchEls.count.textContent = String(items.length);
  batchEls.list.textContent = "";
  for (const it of items) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "b-name"; name.textContent = batchName(it); name.title = it.url || "";
    const meta = document.createElement("span");
    meta.className = "b-meta"; meta.textContent = `${it.gaps && it.gaps.length ? "⚠ " : ""}${batchTime(it.savedAt)} · ${it.format === "text" ? "текст" : "код"}`;
    if (it.gaps && it.gaps.length) meta.title = it.gaps.join(", ");
    const del = document.createElement("button");
    del.textContent = "×"; del.title = "Убрать из накопителя";
    del.addEventListener("click", async () => renderBatch((await send("BATCH_REMOVE", { key: it.key })).items));
    li.append(name, meta, del);
    batchEls.list.appendChild(li);
  }
  batchEls.zip.disabled = batchEls.copy.disabled = batchEls.clear.disabled = !items.length;
}
async function refreshBatch() {
  try { const r = await send("BATCH_LIST"); renderBatch(r && r.items); } catch (e) { renderBatch([]); }
}
refreshBatch();
function batchIndex(items) {
  return ["# Накопитель TestBor Inspector", "", `Заданий: ${items.length}. Выгружено: ${new Date().toLocaleString("ru-RU")}.`, "",
    ...items.map((it, i) => `${i + 1}. ${batchName(it)} — \`${it.key}.md\`${it.url ? ` — ${it.url}` : ""}${it.gaps && it.gaps.length ? ` — ⚠ ${it.gaps.join(", ")}` : ""}`)].join("\n");
}
batchEls.zip.addEventListener("click", async () => {
  batchEls.status.textContent = "Собираю…";
  try {
    const { items } = await send("BATCH_ALL");
    if (!items || !items.length) { batchEls.status.textContent = "Накопитель пуст."; return; }
    const zip = new JSZip();
    const root = zip.folder("testbor-batch");
    root.file("index.md", batchIndex(items));
    for (const it of items) root.file(`${it.key}.md`, it.text);
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const filename = `testbor-batch-${stamp}-${items.length}.zip`;
    await chrome.downloads.download({ url, filename, saveAs: false });
    batchEls.status.textContent = `Готово: ${filename}`;
  } catch (e) {
    batchEls.status.textContent = `Ошибка: ${e}`;
  }
});
batchEls.copy.addEventListener("click", async () => {
  const { items } = await send("BATCH_ALL");
  if (!items || !items.length) { batchEls.status.textContent = "Накопитель пуст."; return; }
  const text = items.map((it) => `=== задание ${it.key} ===\n${it.text}`).join("\n\n");
  batchEls.status.textContent = (await copyText(text))
    ? `Скопировано заданий: ${items.length} (${text.length.toLocaleString("ru-RU")} симв.)` : "Не удалось скопировать.";
});
batchEls.clear.addEventListener("click", async () => {
  // Двойное нажатие вместо confirm(): попап закрывается от системных диалогов.
  if (batchEls.clear.dataset.armed !== "1") {
    batchEls.clear.dataset.armed = "1";
    batchEls.clear.textContent = "Точно очистить?";
    setTimeout(() => { batchEls.clear.dataset.armed = ""; batchEls.clear.textContent = "Очистить"; }, 3000);
    return;
  }
  batchEls.clear.dataset.armed = "";
  batchEls.clear.textContent = "Очистить";
  renderBatch((await send("BATCH_CLEAR")).items);
  batchEls.status.textContent = "Накопитель очищен.";
});

// ---------- Отладка: структура окна «Параметры шаблона» ----------
// Нужна, если авто-вставка IF_ELSE не находит поля: скелет окна (теги, роли, подписи, БЕЗ введённых значений)
// копируется в буфер, его можно прислать для подстройки поиска полей.
document.getElementById("btnDump").addEventListener("click", async () => {
  const st = document.getElementById("dumpStatus");
  st.textContent = "";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const resp = await chrome.tabs.sendMessage(tab.id, { __testborInspector: true, cmd: "DUMP_STRUCTURE" }, { frameId: 0 });
    if (!resp || !resp.ok) { st.textContent = "Открытого окна не нашёл. Откройте «Параметры шаблона» и выберите IF_ELSE."; return; }
    const ok = await copyText(resp.text);
    st.textContent = ok ? `Скопировано: ${resp.text.length} симв.${resp.found ? "" : " (блок if/else не найден — это общий вид окна)"}` : "Не удалось скопировать.";
  } catch (e) {
    st.textContent = "Нет связи со страницей. Обновите страницу (F5) и повторите.";
  }
});

// ---------- Native Tab Switcher: переключатель вкл/выкл ----------

const tabSw = {
  section: document.getElementById("tabSwitcherSection"),
  toggle: document.getElementById("tabSwitcherToggle"),
  state: document.getElementById("tabSwitcherState"),
  error: document.getElementById("tabSwitcherError")
};

function renderTabSwitcher(st) {
  if (!st || !st.supported) {
    tabSw.section.hidden = true; // нет nativeMessaging (сборка для Chrome)
    return;
  }
  tabSw.section.hidden = false;
  tabSw.toggle.checked = !!st.enabled;
  tabSw.state.classList.remove("on", "warn");
  if (!st.enabled) {
    tabSw.state.textContent = "выключен";
  } else if (st.connected) {
    tabSw.state.textContent = "включён · nm_host подключён";
    tabSw.state.classList.add("on");
  } else {
    tabSw.state.textContent = "включён · нет связи с nm_host";
    tabSw.state.classList.add("warn");
  }
  const showErr = st.enabled && st.error;
  tabSw.error.hidden = !showErr;
  tabSw.error.textContent = showErr ? `Native Messaging: ${st.error}. Запущен ли ./install.sh?` : "";
}

async function refreshTabSwitcher() {
  try {
    renderTabSwitcher(await send("TAB_SWITCHER_STATUS"));
  } catch (e) {
    tabSw.section.hidden = true;
  }
}

tabSw.toggle.addEventListener("change", async () => {
  tabSw.toggle.disabled = true;
  try {
    renderTabSwitcher(await send("TAB_SWITCHER_SET", { enabled: tabSw.toggle.checked }));
  } finally {
    tabSw.toggle.disabled = false;
  }
  // ошибка подключения приходит асинхронно (onDisconnect) — перепроверяем
  setTimeout(refreshTabSwitcher, 800);
});

refreshTabSwitcher();
