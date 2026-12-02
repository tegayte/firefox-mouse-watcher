/**
 * TestBor → Google Таблица: статистика задач и Remember по классам.
 *
 * Скрипт сам входит в TestBor (e-mail и пароль хранятся в настройках скрипта), собирает
 * «Всего / Одобрено / Черновик / В ожидании / Отклонено / Повторно утвердить / Без статуса»
 * по каждому классу источника и пишет числа в таблицы «Translate» и «Remember» на листе Stats.
 * Ячейки с формулами и оформление не трогаются. Каждый запуск дописывается в лист «История».
 * Расширение TestBor Inspector для этого не нужно (но оно по-прежнему может присылать цифры сюда, см. doPost).
 *
 * Установка (один раз):
 *  1. Расширения → Apps Script → вставить этот код в ОДИН файл, сохранить.
 *  2. Обновить таблицу → меню «TestBor → Настроить вход» → e-mail и пароль админки TestBor.
 *  3. «TestBor → Обновить стату». По желанию: «TestBor → Обновлять каждый день».
 *
 * Пароль хранится в свойствах скрипта: его может прочитать любой, кто может редактировать этот скрипт.
 */

const TB_CONFIG = {
  sheetName: "Stats",       // лист с таблицами Translate и Remember; пусто — первый лист
  sourceId: 152,            // источник данных TestBor (01. Общая математика)
  titles: {                 // заголовок таблицы (левая верхняя ячейка) -> что в неё писать
    Translate: "questions",
    Remember: "remembers"
  },
  historySheet: "История",  // пусто — историю не вести
  api: "https://api.testbor.com",
  language: "ru",           // язык ответов TestBor (названия классов)
  dailyHour: 7              // во сколько обновлять при «Обновлять каждый день»
};

// подпись строки в первой колонке таблицы -> статус
const TB_ROW_KEYS = {
  "все": "ALL", "всего": "ALL", "all": "ALL", "total all": "ALL",
  "approve": "APPROVED", "approved": "APPROVED", "одобрено": "APPROVED",
  "draft": "DRAFT", "черновик": "DRAFT",
  "pending": "PENDING_APPROVAL", "в ожидании": "PENDING_APPROVAL",
  "reject": "REJECTED", "rejected": "REJECTED", "отклонено": "REJECTED",
  "re-approve": "RE_APPROVE", "reapprove": "RE_APPROVE", "повторно утвердить": "RE_APPROVE",
  "empty": "NONE", "без статуса": "NONE",
  "не одобрено": "NOT_APPROVED"
};

const TB_STATUSES = [null, "APPROVED", "DRAFT", "PENDING_APPROVAL", "REJECTED", "RE_APPROVE"];
const TB_KIND_LABELS = { questions: "Задачи", remembers: "Remember" };

// Тексты запросов TestBor (только чтение + вход). Совпадают с теми, что шлёт сам сайт.
const TB_Q = {
  login: "query LoginWithEmail($email: String!, $password: String!) { loginWithEmail(email: $email, password: $password) { token refreshToken } }",
  refresh: "query RefreshToken { refreshToken { token refreshToken } }",
  sources: "query ListSources($page: Int, $size: Int) { listSources(page: $page, size: $size) { items { name id } } }",
  children: "query TopicFolderChildren($sourceId: BigInteger!, $parentTopicId: BigInteger) { listTopicFolderChildren(sourceId: $sourceId, parentTopicId: $parentTopicId) { name folder id rowNumber } }",
  questions: "query ListQuestions($page: Int, $size: Int, $query: QuestionQueryInput) { listQuestions(page: $page, size: $size, query: $query) { totalCount } }",
  remembers: "query ListRemembers($page: Int, $size: Int, $query: RememberQueryInput) { listRemembers(page: $page, size: $size, query: $query) { totalCount } }"
};


/* ---------- MENU ---------- */

/** Меню «TestBor». Если в проекте уже есть своя onOpen — удалите эту и вызовите tbAddMenu() из своей. */
function onOpen() {
  tbAddMenu();
}

function tbAddMenu() {
  SpreadsheetApp.getUi().createMenu("TestBor")
    .addItem("Обновить стату", "tbRefreshStats")
    .addSeparator()
    .addItem("Настроить вход", "tbLoginDialog")
    .addItem("Обновлять каждый день", "tbEnableDaily")
    .addItem("Не обновлять автоматически", "tbDisableDaily")
    .addToUi();
}


/* ---------- ВХОД ---------- */

function tbLoginDialog() {
  const email = PropertiesService.getScriptProperties().getProperty("TB_EMAIL") || "";
  const html = HtmlService.createHtmlOutput(
    '<div style="font:14px sans-serif">' +
    '<p>Логин админки TestBor. Хранится в настройках этого скрипта — его видят те, кто может редактировать скрипт.</p>' +
    '<p><input id="e" type="email" placeholder="e-mail" style="width:100%;padding:6px" value="' + tbEsc_(email) + '"></p>' +
    '<p><input id="p" type="password" placeholder="пароль" style="width:100%;padding:6px"></p>' +
    '<p><button id="b" onclick="save()" style="padding:6px 14px">Сохранить и проверить</button> <span id="s"></span></p></div>' +
    '<script>function save(){var b=document.getElementById("b"),s=document.getElementById("s");b.disabled=true;s.textContent="Проверяю…";' +
    'google.script.run.withSuccessHandler(function(r){s.textContent=r;b.disabled=false;})' +
    '.withFailureHandler(function(e){s.textContent="Ошибка: "+e.message;b.disabled=false;})' +
    '.tbSaveLogin(document.getElementById("e").value,document.getElementById("p").value);}</script>'
  ).setWidth(400).setHeight(260);
  SpreadsheetApp.getUi().showModalDialog(html, "TestBor: вход");
}

/** Вызывается из окна «Настроить вход». Проверяет логин и сохраняет его. */
function tbSaveLogin(email, password) {
  email = String(email || "").trim();
  if (!email || !password) throw new Error("нужны e-mail и пароль");
  const res = tbLoginRequest_(email, password); // бросит ошибку, если вход не прошёл
  const props = PropertiesService.getScriptProperties();
  props.setProperties({ TB_EMAIL: email, TB_PASSWORD: String(password) });
  tbStoreTokens_(res.token, res.refreshToken);
  return "Вход работает ✓ Теперь «TestBor → Обновить стату».";
}

function tbLoginRequest_(email, password) {
  const r = tbPost_("/auth/graphql", TB_Q.login, { email: email, password: password }, null);
  const d = r.data && r.data.loginWithEmail;
  if (!d || !d.token) throw new Error("TestBor не пустил: " + tbErrText_(r));
  return d;
}

function tbStoreTokens_(token, refreshToken) {
  const p = { TB_TOKEN: token || "" };
  if (refreshToken) p.TB_REFRESH = refreshToken;
  PropertiesService.getScriptProperties().setProperties(p);
}

/** Время истечения JWT (мс) или 0, если токен не JWT. */
function tbJwtExp_(token) {
  try {
    const part = String(token).split(".")[1];
    const json = Utilities.newBlob(Utilities.base64DecodeWebSafe(part + "===".slice((part.length + 3) % 4))).getDataAsString();
    const exp = JSON.parse(json).exp;
    return exp ? exp * 1000 : 0;
  } catch (e) {
    return 0;
  }
}

/** Действующий токен: сохранённый → продлённый по refreshToken → новый вход по паролю. */
function tbToken_(force) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty("TB_TOKEN");
  if (!force && token) {
    const exp = tbJwtExp_(token);
    if (!exp || exp > Date.now() + 60 * 1000) return token;
  }
  const refresh = props.getProperty("TB_REFRESH");
  if (refresh) {
    try {
      const r = tbPost_("/auth/graphql", TB_Q.refresh, {}, refresh);
      const d = r.data && r.data.refreshToken;
      if (d && d.token) { tbStoreTokens_(d.token, d.refreshToken); return d.token; }
    } catch (e) { /* refreshToken протух — входим заново */ }
  }
  const email = props.getProperty("TB_EMAIL"), password = props.getProperty("TB_PASSWORD");
  if (!email || !password) throw new Error("не настроен вход: меню «TestBor → Настроить вход»");
  const d = tbLoginRequest_(email, password);
  tbStoreTokens_(d.token, d.refreshToken);
  return d.token;
}


/* ---------- ЗАПРОСЫ К TESTBOR ---------- */

function tbRequest_(path, query, variables, token) {
  const headers = { "accept": "application/graphql-response+json, application/json", "accept-language": TB_CONFIG.language };
  if (token) headers.authorization = "Bearer " + token;
  return {
    url: TB_CONFIG.api + path,
    method: "post",
    contentType: "application/json",
    headers: headers,
    payload: JSON.stringify({ query: query, variables: variables || {} }),
    muteHttpExceptions: true
  };
}

function tbParse_(resp) {
  const code = resp.getResponseCode();
  let json = null;
  try { json = JSON.parse(resp.getContentText()); } catch (e) { /* не JSON */ }
  if (code === 401 || code === 403) return { auth: true, json: json, code: code };
  if (!json) throw new Error("TestBor ответил " + code + ": " + resp.getContentText().slice(0, 200));
  return { auth: false, json: json, code: code };
}

function tbErrText_(json) {
  return json && json.errors ? json.errors.map(function (e) { return e.message; }).join("; ") : "нет данных";
}

function tbIsAuthError_(json) {
  return !!(json && json.errors && json.errors.some(function (e) {
    return /unauthori|forbidden|expired|token|not authenticated/i.test(e.message || "");
  }));
}

/** Один запрос; при ошибке входа — один повтор с новым токеном. */
function tbPost_(path, query, variables, token) {
  const r = tbParse_(UrlFetchApp.fetch(TB_CONFIG.api + path, tbRequest_(path, query, variables, token)));
  if (r.auth) throw new Error("TestBor: нет доступа (" + r.code + ")");
  return r.json;
}

function tbCore_(query, variables) {
  const once = function (token) {
    return tbParse_(UrlFetchApp.fetch(TB_CONFIG.api + "/core/graphql", tbRequest_("/core/graphql", query, variables, token)));
  };
  let r = once(tbToken_(false));
  // 401/403 или «token expired» — продлеваем токен (или входим заново) и повторяем один раз
  if (r.auth || tbIsAuthError_(r.json)) r = once(tbToken_(true));
  if (r.auth) throw new Error("TestBor: нет доступа (" + r.code + ") — проверьте логин в «TestBor → Настроить вход»");
  if (r.json.errors && !r.json.data) throw new Error("TestBor: " + tbErrText_(r.json));
  return r.json.data;
}

/** Много запросов к core параллельно (UrlFetchApp.fetchAll), пачками. -> массив data. */
function tbCoreAll_(items) {
  let token = tbToken_(false);
  const out = new Array(items.length);
  const BATCH = 40;
  for (let i = 0; i < items.length; i += BATCH) {
    const part = items.slice(i, i + BATCH);
    let resps = UrlFetchApp.fetchAll(part.map(function (it) { return tbRequest_("/core/graphql", it.query, it.variables, token); }));
    let parsed = resps.map(tbParse_);
    if (parsed.some(function (r) { return r.auth || tbIsAuthError_(r.json); })) {
      token = tbToken_(true);
      resps = UrlFetchApp.fetchAll(part.map(function (it) { return tbRequest_("/core/graphql", it.query, it.variables, token); }));
      parsed = resps.map(tbParse_);
    }
    parsed.forEach(function (r, j) {
      if (r.auth) throw new Error("TestBor: нет доступа (" + r.code + ")");
      if (r.json.errors && !r.json.data) throw new Error("TestBor: " + tbErrText_(r.json));
      out[i + j] = r.json.data;
    });
  }
  return out;
}


/* ---------- СБОР И ЗАПИСЬ ---------- */

/** Собирает задачи и Remember по классам источника -> { source, tables } (тот же формат, что шлёт расширение). */
function tbCollect_() {
  const sourceId = TB_CONFIG.sourceId;
  const srcData = tbCore_(TB_Q.sources, { page: 1, size: 50 });
  const src = ((srcData.listSources && srcData.listSources.items) || []).filter(function (s) { return Number(s.id) === sourceId; })[0];
  const kids = (tbCore_(TB_Q.children, { sourceId: sourceId }).listTopicFolderChildren || [])
    .slice().sort(function (a, b) { return (a.rowNumber || 0) - (b.rowNumber || 0); });

  const items = [];
  ["questions", "remembers"].forEach(function (kind) {
    kids.forEach(function (t) {
      TB_STATUSES.forEach(function (st) {
        const q = { topicIds: [t.id] };
        if (st) q.status = st;
        items.push({ kind: kind, topic: t.name, status: st || "ALL", query: TB_Q[kind], variables: { page: 1, size: 1, query: q } });
      });
    });
  });
  const data = tbCoreAll_(items);

  const tables = {};
  ["questions", "remembers"].forEach(function (kind) {
    const counts = {};
    kids.forEach(function (t) { counts[t.name] = {}; });
    tables[kind] = { columns: kids.map(function (t) { return t.name; }), counts: counts };
  });
  items.forEach(function (it, i) {
    const d = data[i];
    const box = kind => d && d[kind === "questions" ? "listQuestions" : "listRemembers"];
    const n = box(it.kind) ? box(it.kind).totalCount : null;
    tables[it.kind].counts[it.topic][it.status] = typeof n === "number" ? n : null;
  });
  ["questions", "remembers"].forEach(function (kind) {
    const t = tables[kind];
    const total = {};
    t.columns.forEach(function (name) {
      const c = t.counts[name];
      const byStatus = TB_STATUSES.slice(1).reduce(function (s, st) { return s + (c[st] || 0); }, 0);
      c.NONE = c.ALL != null ? Math.max(0, c.ALL - byStatus) : null;
      Object.keys(c).forEach(function (k) { total[k] = (total[k] || 0) + (c[k] || 0); });
    });
    t.counts.Total = total;
  });
  return { source: { id: sourceId, name: src ? src.name : String(sourceId) }, tables: tables, generatedAt: new Date().toISOString() };
}

function tbWrite_(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = TB_CONFIG.sheetName ? ss.getSheetByName(TB_CONFIG.sheetName) : ss.getSheets()[0];
  if (!sheet) throw new Error("лист «" + TB_CONFIG.sheetName + "» не найден");
  const report = [];
  for (const title in TB_CONFIG.titles) {
    const kind = TB_CONFIG.titles[title];
    if (data.tables && data.tables[kind]) report.push(tbFillTable(sheet, title, data.tables[kind]));
  }
  if (TB_CONFIG.historySheet) tbAppendHistory(ss, data);
  return report;
}

/** Меню «TestBor → Обновить стату» и ежедневный триггер. */
function tbRefreshStats() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("уже обновляется, попробуйте через минуту");
  const started = Date.now();
  try {
    tbToast_("Собираю статистику TestBor…");
    const report = tbWrite_(tbCollect_());
    const msg = "Стата обновлена за " + Math.round((Date.now() - started) / 1000) + " с. " + report.join("; ");
    tbToast_(msg);
    return msg;
  } catch (e) {
    tbToast_("Не получилось: " + e.message);
    throw e;
  } finally {
    lock.releaseLock();
  }
}

function tbToast_(text) {
  try { SpreadsheetApp.getActiveSpreadsheet().toast(text, "TestBor", 10); } catch (e) { /* запуск по триггеру */ }
}


/* ---------- АВТООБНОВЛЕНИЕ ---------- */

function tbEnableDaily() {
  tbDisableDaily(true);
  ScriptApp.newTrigger("tbRefreshStats").timeBased().everyDays(1).atHour(TB_CONFIG.dailyHour).create();
  tbToast_("Стата будет обновляться каждый день около " + TB_CONFIG.dailyHour + ":00.");
}

function tbDisableDaily(silent) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "tbRefreshStats") ScriptApp.deleteTrigger(t);
  });
  if (silent !== true) tbToast_("Автообновление выключено.");
}


/* ---------- ПРИЁМ ОТ РАСШИРЕНИЯ (необязательно) ---------- */
// Расширение TestBor Inspector тоже может присылать цифры: веб-приложение + ключ из tbSetup.

function tbSetup() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty("SECRET");
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, "");
    props.setProperty("SECRET", secret);
  }
  return tbShowKey();
}

function tbShowKey() {
  const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
  const text = secret ? "Секретный ключ для расширения:\n\n" + secret : "Ключа ещё нет — запустите tbSetup.";
  Logger.log(text);
  try { SpreadsheetApp.getUi().alert(text); } catch (e) { /* запуск не из таблицы */ }
  return secret;
}

function doGet() {
  return tbJson({ ok: true, app: "TestBor stats", time: new Date().toISOString() });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
    if (!secret) return tbJson({ ok: false, error: "в скрипте ещё нет ключа: запустите функцию tbSetup и вставьте показанный ключ в расширение" });
    if (data.secret !== secret) return tbJson({ ok: false, error: "ключ не совпадает: запустите tbShowKey в Apps Script и вставьте в расширение именно его (не ID развёртывания)" });
    return tbJson({ ok: true, report: tbWrite_(data) });
  } catch (err) {
    return tbJson({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}


/* ---------- ЗАПИСЬ В ЛИСТ ---------- */

function tbNorm(v) {
  return String(v == null ? "" : v).trim().toLowerCase().replace(/\s+/g, " ");
}

/** Пишет числа в таблицу с заголовком title. Формулы остаются формулами. */
function tbFillTable(sheet, title, table) {
  const range = sheet.getDataRange();
  const values = range.getValues();
  const formulas = range.getFormulas();
  let r0 = -1, c0 = -1;
  for (let r = 0; r < values.length && r0 < 0; r++) {
    for (let c = 0; c < values[r].length; c++) {
      if (tbNorm(values[r][c]) === tbNorm(title)) { r0 = r; c0 = c; break; }
    }
  }
  if (r0 < 0) return title + ": заголовок не найден";

  const counts = {};
  for (const name in table.counts) counts[tbNorm(name)] = table.counts[name];
  const header = values[r0];
  let lastRow = r0;
  for (let r = r0 + 1; r < values.length && tbNorm(values[r][c0]); r++) lastRow = r;
  if (lastRow === r0) return title + ": под заголовком нет строк со статусами";

  const block = sheet.getRange(r0 + 2, c0 + 2, lastRow - r0, header.length - c0 - 1);
  const out = block.getValues();
  let written = 0, missing = {};
  for (let r = r0 + 1; r <= lastRow; r++) {
    const key = TB_ROW_KEYS[tbNorm(values[r][c0])];
    for (let c = c0 + 1; c < header.length; c++) {
      const i = r - r0 - 1, j = c - c0 - 1;
      if (formulas[r][c]) { out[i][j] = formulas[r][c]; continue; }
      if (!key) continue;
      const col = tbNorm(header[c]);
      if (!col) continue;
      const cnt = counts[col];
      if (!cnt) { missing[header[c]] = true; continue; }
      const v = key === "NOT_APPROVED" ? (cnt.ALL != null ? cnt.ALL - (cnt.APPROVED || 0) : null) : cnt[key];
      if (v == null) continue;
      out[i][j] = v;
      written++;
    }
  }
  block.setValues(out);
  const miss = Object.keys(missing);
  return title + ": записано ячеек " + written + (miss.length ? "; нет данных для колонок: " + miss.join(", ") : "");
}

function tbAppendHistory(ss, data) {
  let sh = ss.getSheetByName(TB_CONFIG.historySheet);
  if (!sh) {
    sh = ss.insertSheet(TB_CONFIG.historySheet);
    sh.appendRow(["Дата", "Что", "Тема", "Всего", "Одобрено", "Черновик", "В ожидании", "Отклонено", "Повторно утвердить", "Без статуса"]);
    sh.setFrozenRows(1);
  }
  const when = data.generatedAt ? new Date(data.generatedAt) : new Date();
  const rows = [];
  for (const kind in (data.tables || {})) {
    const t = data.tables[kind];
    for (const name of t.columns.concat(["Total"])) {
      const c = t.counts[name];
      if (!c) continue;
      rows.push([when, TB_KIND_LABELS[kind] || kind, name, c.ALL, c.APPROVED, c.DRAFT, c.PENDING_APPROVAL, c.REJECTED, c.RE_APPROVE, c.NONE]);
    }
  }
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function tbJson(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function tbEsc_(s) {
  return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
}
