// content/content-paste.js
// «Вставить в редактор»: плавающая панель на странице редактирования задания (…/builder/<тип>/<id>/edit).
// В панель вставляется блок одного или нескольких языков в формате копии «Код (HTML / JSON)»
// (### Заявление (HTML) / ### Варианты (HTML) / ### Объяснение (HTML) / ### Параметры XX (JSON)).
// Расширение само открывает каждое поле → «HTML-код» → кладёт HTML → «Применить» → «Применить к черновику»;
// параметры — «Параметры» → «Переменные в JSON» → «Применить».
//
// ВАЖНО: «Сохранить черновик», «Отправить на утверждение», «Сохранять» (параметры) расширение
// НЕ нажимает никогда — проверяете и сохраняете вы. Без сохранения TestBor ничего не получает.
// Кнопки ищутся по подписям (не по классам вида m_811560b9 — они меняются при каждой сборке сайта).

(function () {
  if (window.__testborPasteInstalled || window !== window.top) return;
  window.__testborPasteInstalled = true;

  // ---------- разбор вставленного текста ----------
  const SECTION = [
    [/заявл|услови|shart|statement|condition/i, "condition"],
    [/вариант|variant/i, "variants"],
    [/объясн|izoh|yechim|explanation|solution/i, "explanation"],
    [/параметр|parametr|parameter/i, "params"]
  ];

  // Заголовок: markdown (#…######) или «голая» короткая строка вроде «Заявление (HTML)» / «**Варианты**» —
  // при копировании ответа ИИ из чата метки ``` и # часто теряются.
  function headingOf(line) {
    const t = line.trim();
    let m = t.match(/^#{1,6}\s+(.+)$/);
    if (m) return m[1].replace(/\*\*/g, "").trim();
    const bare = t.replace(/^\*\*|\*\*$/g, "").replace(/:$/, "").trim();
    if (bare.length && bare.length < 70 && !/[<>{}\[\]"]/.test(bare)
      && /^(заявлени|услови|вариант|объяснени|параметр|ключ ответа|превью|preview|remember|example|shart|izoh|statement|explanation|variants?|parameters?)/i.test(bare)) return bare;
    if (/^(UZ|RU|EN)(\s*[·:—-].*)?$/.test(bare)) return bare;
    return null;
  }

  /** Текст копии «Код» (или ответ ИИ в том же виде, даже без ``` и с другими заголовками) ->
   *  { langs: { RU: {condition, variants[], explanation, params, paramsFrom, errors[]} }, order: [] } */
  function parsePaste(text) {
    const langs = {};
    const order = [];
    let lang = "?";
    let section = null;      // condition | variants | explanation | params | null (пропуск)
    let sectionTitle = "";
    let skipLang = false;    // внутри превью — до следующего языка
    let buf = [];
    const cur = () => {
      if (!langs[lang]) { langs[lang] = { condition: null, variants: null, explanation: null, params: null, paramsFrom: null, answerKey: null, errors: [] }; order.push(lang); }
      return langs[lang];
    };
    const flush = () => {
      const body = buf.filter((l) => !/^\s*```/.test(l)).join("\n").trim();
      buf = [];
      if (!section || !body) return;
      const L = cur();
      if (section === "params") {
        const i = body.indexOf("["), j = body.lastIndexOf("]");
        try {
          const arr = JSON.parse(body.slice(i, j + 1));
          if (!Array.isArray(arr)) throw new Error("не массив");
          L.params = arr.map((o) => {
            const { type, optionType, ...rest } = o || {};
            return { name: rest.name, optionType: optionType || type, ...rest };
          });
          const from = sectionTitle.match(/с вкладки\s+([A-Za-z]{2})/i);
          L.paramsFrom = from ? from[1].toUpperCase() : null;
        } catch (e) { L.errors.push(`Параметры: JSON не читается (${e.message})`); }
      } else if (section === "answerKey") {
        // «Ключ ответа (JSON)» не вставляется (окна для него нет), но нужен для напоминания после вставки
        const i = body.indexOf("{"), j = body.lastIndexOf("}");
        try { L.answerKey = JSON.parse(body.slice(i, j + 1)); } catch (e) { /* не обязателен */ }
      } else if (section === "variants") {
        const parts = body.split(/<!--\s*(?:вариант|variant)\s*\d+[^>]*-->/i).map((x) => x.trim()).filter(Boolean);
        L.variants = parts.length ? parts : [body];
      } else {
        L[section] = body;
      }
    };
    for (const line of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
      // внутри блока кода заголовки не ищем
      const inFence = buf.filter((l) => /^\s*```/.test(l)).length % 2 === 1;
      const h = inFence ? null : headingOf(line);
      if (h === null) { buf.push(line); continue; }
      flush();
      section = null;
      sectionTitle = h;
      const lm = h.match(/^(UZ|RU|EN|TR|KZ|KK|TJ|KY)\b/);
      if (lm) { lang = lm[1].toUpperCase(); skipLang = false; continue; }
      if (/превью|preview/i.test(h)) { skipLang = true; continue; }
      if (!skipLang && /^ключ ответа/i.test(h)) { section = "answerKey"; continue; }
      if (skipLang || /remember|example|ключ|answer|замечани|notes?\b/i.test(h)) continue;
      for (const [re, sec] of SECTION) if (re.test(h)) { section = sec; break; }
    }
    flush();
    return { langs, order: order.filter((l) => { const v = langs[l]; return v.condition || v.variants || v.explanation || v.params || v.errors.length; }) };
  }

  // ---------- проверки перед вставкой (идея из сборки 0.17 друга) ----------
  // [{ level: "err"|"warn", key, text }]: err снимает и блокирует галочку поля, warn только показывается.
  function checkLang(L) {
    const out = [];
    const fields = [];
    if (L.condition) fields.push(["condition", "Заявление", L.condition]);
    (L.variants || []).forEach((v, i) => fields.push([`variant${i + 1}`, `Вариант ${i + 1}`, v]));
    if (L.explanation) fields.push(["explanation", "Объяснение", L.explanation]);
    const used = new Set();
    for (const [key, name, h] of fields) {
      if (/\[ggb (removed|texts)/i.test(h)) out.push({ level: "err", key, text: `${name}: заглушка GeoGebra [ggb …] — вставка сотрёт рисунок. Это поле правьте в редакторе.` });
      if (/model-response-message-content/i.test(h)) out.push({ level: "warn", key, text: `${name}: в HTML попала обёртка чата (model-response-message-content).` });
      const yo = (h.match(/[ёЁ]/g) || []).length;
      if (yo) out.push({ level: "warn", key, text: `${name}: «ё» × ${yo}.` });
      if (/(^|[^{])\{[A-Za-z_]\w*\}\}|\{\{[A-Za-z_]\w*\}($|[^}])/.test(h)) out.push({ level: "warn", key, text: `${name}: сломанные скобки параметра ({b}} или {{b}).` });
      if (/so['‘’`]m\b|\bga teng\b|\bva\b/i.test(h.replace(/<[^>]*>/g, " "))) out.push({ level: "warn", key, text: `${name}: остался узбекский текст (so'm / va / ga teng).` });
      for (const m of h.matchAll(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g)) used.add(m[1]);
    }
    if (L.params) {
      const declared = new Set(L.params.map((p) => p && p.name).filter(Boolean));
      declared.add("response");
      const missing = [...used].filter((n) => !declared.has(n));
      if (missing.length) out.push({ level: "warn", key: "params", text: `Не объявлены параметры: ${missing.map((n) => `{{${n}}}`).join(", ")}.` });
      const yo = (JSON.stringify(L.params).match(/[ёЁ]/g) || []).length;
      if (yo) out.push({ level: "warn", key: "params", text: `Параметры: «ё» × ${yo}.` });
    }
    return out;
  }
  const fixYo = (s) => String(s).replace(/ё/g, "е").replace(/Ё/g, "Е");
  /** Копия языка с «ё» → «е» во всех полях и словах параметров. */
  function withoutYo(L) {
    return { ...L,
      condition: L.condition && fixYo(L.condition),
      explanation: L.explanation && fixYo(L.explanation),
      variants: L.variants && L.variants.map(fixYo),
      params: L.params && JSON.parse(fixYo(JSON.stringify(L.params))) };
  }

  // ---------- работа со страницей ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!(el && (el.offsetParent || (el.getClientRects && el.getClientRects().length)));
  const text = (el) => String((el && (el.innerText || el.textContent)) || "").replace(/\s+/g, " ").trim();
  const label = (el) => `${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`.trim();

  async function waitFor(fn, timeout = 8000, what = "элемент") {
    const t0 = Date.now();
    for (;;) {
      let v = null;
      try { v = fn(); } catch (e) { /* ещё нет */ }
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`не дождался: ${what}`);
      await sleep(100);
    }
  }

  function dialogs() {
    const all = [...document.querySelectorAll('[role="dialog"], .mantine-Drawer-content, .mantine-Modal-content')].filter(visible);
    return all.filter((d) => !all.some((o) => o !== d && o.contains(d))); // только внешние
  }

  function buttonByText(root, re) {
    return [...root.querySelectorAll("button")].find((b) => visible(b) && re.test(text(b)));
  }

  const nativeTextareaSet = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  function setTextarea(el, value) {
    el.focus();
    nativeTextareaSet.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /** Кнопки «Редактировать» у полей (не переключатель режимов «Посмотреть / Редактировать»). */
  function fieldButtons() {
    return [...document.querySelectorAll("button")].filter((b) => visible(b)
      && /^(редактировать|tahrirlash|edit)$/i.test(text(b))
      && !b.closest('[class*="SegmentedControl"]'));
  }

  /** Открытое окно редактора поля: диалог/панель, где есть ProseMirror. */
  function openEditor() {
    for (const d of dialogs()) {
      const pm = d.querySelector(".ProseMirror");
      if (pm && visible(pm)) return { box: d.closest('[role="dialog"]') || d, pm };
    }
    return null;
  }

  // Кнопка «HTML-код» в панели инструментов. Только по подписи «HTML» / «исходный код» / «source»:
  // просто «Код» / «Code» — это «Блок кода», её нажимать нельзя. Если подписи нет — пользователь
  // один раз нажимает кнопку сам, и мы запоминаем её (подпись или иконку).
  const HTML_BTN_KEY = "testbor_paste_html_button_v1";
  let learnedSig = null;
  try { chrome.storage.local.get(HTML_BTN_KEY).then((g) => { learnedSig = (g && g[HTML_BTN_KEY]) || null; }).catch(() => {}); } catch (e) { /* нет storage */ }

  function toolbarButtons(box) {
    const bars = [...box.querySelectorAll('[class*="RichTextEditor-toolbar"], [class*="toolbar"]')];
    const btns = (bars.length ? bars : [box]).flatMap((b) => [...b.querySelectorAll("button")]);
    return [...new Set(btns)].filter(visible);
  }
  function sigOf(btn) {
    const path = btn.querySelector("svg path, svg");
    return { label: label(btn), icon: path ? (path.getAttribute("d") || path.innerHTML || "").replace(/\s+/g, " ").slice(0, 120) : "" };
  }
  function sameSig(btn, sig) {
    if (!sig) return false;
    const s = sigOf(btn);
    if (sig.label) return s.label === sig.label;
    return !!sig.icon && s.icon === sig.icon;
  }
  function htmlButton(box) {
    const btns = toolbarButtons(box);
    return btns.find((b) => sameSig(b, learnedSig))
      || btns.find((b) => /html/i.test(label(b)))
      || btns.find((b) => /исходн|source/i.test(label(b)))
      || null;
  }
  function toolbarList(box) {
    return toolbarButtons(box).map((b, i) => `${i + 1}:${label(b) || "—"}`).join(" | ");
  }
  /** Ждём, пока пользователь сам нажмёт кнопку в панели инструментов окна; запоминаем её. */
  function learnClick(box, timeout = 90000) {
    return new Promise((resolve, reject) => {
      const onClick = (e) => {
        const btn = e.target.closest && e.target.closest("button");
        if (!btn || !box.contains(btn) || !toolbarButtons(box).includes(btn)) return;
        document.removeEventListener("click", onClick, true);
        clearTimeout(t);
        resolve(btn);
      };
      const t = setTimeout(() => { document.removeEventListener("click", onClick, true); reject(new Error("не дождался нажатия кнопки «HTML-код»")); }, timeout);
      document.addEventListener("click", onClick, true);
    });
  }
  function remember(btn) {
    learnedSig = sigOf(btn);
    try { chrome.storage.local.set({ [HTML_BTN_KEY]: learnedSig }).catch(() => {}); } catch (e) { /* ignore */ }
  }
  function forget() {
    learnedSig = null;
    try { chrome.storage.local.remove(HTML_BTN_KEY).catch(() => {}); } catch (e) { /* ignore */ }
  }

  /** Окно с textarea, открывшееся поверх (HTML-код / Переменные в JSON). */
  function textareaModal(exclude) {
    for (const d of dialogs().reverse()) {
      if (exclude && (d === exclude || exclude.contains(d))) continue;
      const ta = d.querySelector("textarea");
      if (ta && visible(ta)) return { box: d, ta };
    }
    return null;
  }

  async function closeWithoutChanges(box) {
    const cancel = buttonByText(box, /^(отмена|bekor qilish|cancel|закрыть)$/i)
      || [...box.querySelectorAll("button")].find((b) => visible(b) && /отмена|close|закрыть|cancel/i.test(label(b)));
    if (cancel) cancel.click();
    else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !document.contains(box) || !visible(box), 4000, "закрытие окна").catch(() => {});
  }

  /** Название строки, в которой стоит кнопка: «Заявление», «Подпись (заявление)», «Объяснение», «Помнить»… */
  function rowTitle(btn) {
    const own = text(btn);
    let el = btn.parentElement;
    for (let i = 0; i < 5 && el && el !== document.body; i++, el = el.parentElement) {
      const t = text(el).replace(own, "").trim();
      if (t) return t.length < 80 ? t : "";
    }
    return "";
  }

  /** Роль поля по подписи редактора (aria-label «Заявление» / «Объяснение» / «Вариант 2»).
   *  Неизвестное поле (например «Подпись (заявление)») — null: его не трогаем. */
  function roleOf(name) {
    if (/подпис|caption|izoh\s*\(|помнить|remember|eslatma|пример|example|misol/i.test(name)) return null;
    if (/заявл|услови|shart|statement|condition/i.test(name)) return { kind: "condition" };
    if (/объясн|izoh|yechim|explanation|solution/i.test(name)) return { kind: "explanation" };
    const n = (name.match(/(\d+)/) || [])[1];
    if (/вариант|variant|javob/i.test(name) && n) return { kind: "variant", i: Number(n) - 1 };
    return null;
  }

  const KIND_RU = { condition: "Заявление", explanation: "Объяснение", variant: "Вариант" };

  /** Вставляет HTML в поля. data: {condition, variants[], explanation}; want: Set ключей полей ("condition", "variant1", …). */
  // ---------- картинки: [фото] → настоящие адреса ----------
  const PH_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(\[фото\]|\[img\]|\[photo\]|фото|photo|)\2/gi;
  const srcsOf = (html) => [...String(html || "").matchAll(/<img\b[^>]*?\bsrc\s*=\s*(["'])((?:https?:|data:)[^"']+)\1/gi)].map((m) => m[2]);
  /** Заглушки картинок заменяются по порядку адресами из текущего поля, иначе — из того же поля другого языка. */
  function fixImages(html, current, fallback) {
    const need = (String(html).match(PH_RE) || []).length;
    if (!need) return { html, replaced: 0, missing: 0 };
    const cur = srcsOf(current);
    const pool = cur.length >= need ? cur : (fallback.length >= need ? fallback : [...cur, ...fallback]);
    let i = 0, missing = 0;
    const out = String(html).replace(PH_RE, (m, head, q) => {
      const src = pool[i++];
      if (!src) { missing++; return m; }
      return head + q + src + q;
    });
    return { html: out, replaced: need - missing, missing };
  }
  let taskImages = null; // { uz: {condition:[], explanation:[], variants:[[]]}, … } из пойманного задания
  async function loadTaskImages() {
    try {
      const r = await chrome.runtime.sendMessage({ __testborInspector: true, cmd: "TASK_IMAGES" });
      taskImages = r && r.ok ? r.images : {};
    } catch (e) { taskImages = {}; }
  }
  function fallbackImages(key) {
    const ed = editorLang().toLowerCase();
    const langs = Object.keys(taskImages || {}).sort((a, b) => ["uz", "ru", "en"].indexOf(a) - ["uz", "ru", "en"].indexOf(b));
    for (const l of langs) {
      if (l === ed) continue;
      const f = taskImages[l];
      const list = key.startsWith("variant") ? (f.variants || [])[Number(key.slice(7)) - 1] : f[key];
      if (list && list.length) return list;
    }
    return [];
  }

  // ---------- одно поле: открыть → «HTML-код» → вставить → «Применить» → «Применить к черновику» ----------
  async function insertField({ open, expect, title, html, key }, log) {
    if (openEditor()) await closeWithoutChanges(openEditor().box);
    open();
    const ed = await waitFor(openEditor, 15000, `окно редактора «${title}»`);
    const edName = ed.pm.getAttribute("aria-label") || text(ed.box.querySelector("h2, header, [class*='title']")) || "";
    if (!expect(edName)) {
      await closeWithoutChanges(ed.box);
      throw new Error(`${title}: открылось окно «${edName}» — не то поле, остановился, ничего не менял`);
    }
    let modal = null;
    try {
      let hb = htmlButton(ed.box);
      if (hb) {
        hb.click();
      } else {
        log(`${title}: не нашёл кнопку «HTML-код» по подписи. Нажмите её сами в открытом окне — запомню и дальше буду нажимать сам. (кнопки: ${toolbarList(ed.box).slice(0, 300)})`, true);
        hb = await learnClick(ed.box);
        remember(hb);
        log("Запомнил кнопку «HTML-код».");
      }
      modal = await waitFor(() => textareaModal(ed.box), 3000, "окно «HTML-код»").catch(() => null);
      if (!modal) {
        forget();
        throw new Error(`${title}: после нажатия не открылось окно «HTML-код» (с текстовым полем) — это не та кнопка. Окно поля закрыто без изменений; повторите — панель попросит показать кнопку`);
      }
    } catch (e) {
      await closeWithoutChanges(ed.box);
      throw e;
    }
    const img = fixImages(html, modal.ta.value, fallbackImages(key));
    setTextarea(modal.ta, img.html);
    await sleep(150);
    const apply = buttonByText(modal.box, /^(применить|qo'llash|qo‘llash|apply)$/i);
    if (!apply) {
      const cancelHtml = buttonByText(modal.box, /^(отмена|bekor qilish|cancel)$/i); if (cancelHtml) cancelHtml.click();
      await closeWithoutChanges(ed.box);
      throw new Error(`${title}: нет кнопки «Применить» в окне «HTML-код» — окно закрыто без изменений`);
    }
    apply.click();
    await waitFor(() => !document.contains(modal.ta) || !visible(modal.ta), 5000, "закрытие окна «HTML-код»");
    await sleep(200);
    // Кнопка окна поля, которая применяет правку: «Применить к черновику», а у шаблона в статусе «Черновик» —
    // «Представлять на рассмотрение» (внутри окна поля она только применяет до обновления страницы; отправляет
    // задание кнопка «Отправить на утверждение» наверху — её панель не нажимает). Ищем только внутри окна поля.
    const toDraft = buttonByText(ed.box, /черновик|qoralama|draft/i)
      || buttonByText(ed.box, /^(представлять на рассмотрение|submit)$/i);
    if (!toDraft) {
      // Например, у шаблона в статусе «Черновик» внизу окна «Представлять на рассмотрение» — эта кнопка
      // может отправить задание на утверждение. Её не нажимаем: решает пользователь, а мы ждём закрытия окна.
      const other = [...ed.box.querySelectorAll("button")].filter(visible).map(text)
        .filter((t) => t && !/^(отмена|bekor qilish|cancel)$/i.test(t)).pop() || "?";
      log(`${title}: в окне нет «Применить к черновику», есть «${other}» — его не нажимаю (может отправить задание на утверждение). ` +
        "Текст уже вставлен в окно: нажмите сами нужную кнопку или «Отмена». Жду…", true);
      await waitFor(() => !document.contains(ed.box) || !visible(ed.box), 10 * 60 * 1000, "закрытие окна поля вами");
      log(`· ${title}: окно закрыто вами, продолжаю`);
      await sleep(400);
      return;
    }
    toDraft.click();
    await waitFor(() => !document.contains(ed.box) || !visible(ed.box), 6000, "закрытие окна поля");
    await sleep(250);
    const imgNote = img.replaced ? ` (картинок подставлено: ${img.replaced})` : "";
    const imgMiss = img.missing ? ` — ${img.missing} картинок не нашёл, остались заглушки` : "";
    log(`✓ ${title}${imgNote}${imgMiss}`, !!img.missing);
  }

  // ---------- варианты: иконка ✎ в строке варианта (рядом — корзина, её не трогаем никогда) ----------
  const svgCls = (b) => [...b.querySelectorAll("svg")].map((x) => x.getAttribute("class") || "").join(" ");
  const isTrash = (b) => /trash|delete|remove|удал|o.chir/i.test(`${label(b)} ${svgCls(b)}`);
  const isEditIcon = (b) => !isTrash(b) && (/tabler-icon-(edit|pencil)/i.test(svgCls(b)) || /редакт|изменить|edit|tahrir/i.test(label(b)));
  function variantEditButtons() {
    const heads = [...document.querySelectorAll("body *")].filter((el) => el.children.length === 0 && /^(варианты|variants|javob variantlari|variantlar)$/i.test(text(el)) && visible(el) && !el.closest('[role="dialog"]'));
    if (!heads.length) return { buttons: [], why: "не нашёл блок «Варианты»" };
    const head = heads[0];
    const stop = [...document.querySelectorAll("body *")].find((el) => el.children.length === 0 && /^(подпись|объяснение|caption|explanation|izoh)/i.test(text(el))
      && (head.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    const btns = [...document.querySelectorAll("button")].filter((b) => visible(b) && !text(b) && !b.closest('[role="dialog"], .mantine-Drawer-content, .mantine-Modal-content')
      && !(host && host.contains(b))
      && (head.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (!stop || (b.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const edits = btns.filter(isEditIcon);
    return { buttons: edits, why: edits.length ? "" : `в блоке «Варианты» не узнал иконку ✎ (иконок без подписи: ${btns.length})` };
  }

  // Поля ответа {{response}}: при «HTML-код» → «Применить» редактор TestBor пересоздаёт их из HTML, и настройки
  // ответа (значение, способ проверки «Equivalent value / answer», альтернативы) сбрасываются. Расширение
  // эти настройки не заполняет (окно ответа ещё не изучено), поэтому после вставки выводит их список.
  const EVAL_RU = { EQUIVALENT_VALUE: "Equivalent value", EQUIVALENT_ANSWER: "Equivalent answer" };
  function answersReminder(L, want, log) {
    const html = [want.has("condition") ? L.condition : "", want.has("explanation") ? L.explanation : ""].join("\n");
    if (!/\{\{\s*response\d*\s*\}\}/.test(html)) return;
    const answers = L.answerKey && Array.isArray(L.answerKey.answers) ? L.answerKey.answers : null;
    if (!answers || !answers.length) {
      log("⚠ В заявлении есть поля ответа {{response}} — проверьте ответы: после вставки HTML редактор может сбросить их настройки.", true);
      return;
    }
    const line = (a, i) => {
      const alt = Array.isArray(a.alternatives) && a.alternatives.length ? `; альтернативы: ${a.alternatives.map((x) => (x && typeof x === "object" ? x.value ?? JSON.stringify(x) : x)).join(", ")}` : "";
      return `  ${i + 1}) ${a.value ?? "?"} — ${EVAL_RU[a.evaluationMethod] || a.evaluationMethod || "способ?"}${alt}`;
    };
    log(["⚠ Проверьте ответы: после вставки HTML редактор мог сбросить их. Было в копии:", ...answers.map(line)].join("\n"), true);
  }

  async function fillFields(data, want, log) {
    // поля с кнопкой «Редактировать»: роль по названию строки ДО нажатия — Remember, «Подпись» и прочее не открываются
    const targets = [];
    for (const btn of fieldButtons()) {
      const role = roleOf(rowTitle(btn));
      if (role && role.kind !== "variant") targets.push({ btn, role });
    }
    let done = 0;
    const plan = [];
    const cond = targets.find((t) => t.role.kind === "condition");
    const expl = targets.find((t) => t.role.kind === "explanation");
    if (want.has("condition") && data.condition) {
      if (!cond) throw new Error("не нашёл поле «Заявление» с кнопкой «Редактировать» — откройте режим «Редактировать»");
      plan.push({ open: () => cond.btn.click(), expect: (n) => !n || /заявл|услови|shart|statement|condition/i.test(n), title: "Заявление", html: data.condition, key: "condition" });
    }
    const vWanted = (data.variants || []).map((h, i) => ({ h, i })).filter(({ h, i }) => h && want.has(`variant${i + 1}`));
    if (vWanted.length) {
      const { buttons, why } = variantEditButtons();
      if (!buttons.length) {
        log(`· Варианты пропущены: ${why}. Закройте окна, нажмите «Структура окна» и пришлите результат.`, true);
      } else if (buttons.length !== (data.variants || []).length) {
        log(`· Варианты пропущены: на странице ${buttons.length}, во вставленном тексте ${(data.variants || []).length} — не буду гадать, какой куда.`, true);
      } else {
        for (const { h, i } of vWanted) {
          plan.push({ open: () => variantEditButtons().buttons[i].click(), expect: (n) => !n || /вариант|variant/i.test(n), title: `Вариант ${i + 1}`, html: h, key: `variant${i + 1}` });
        }
      }
    }
    if (want.has("explanation") && data.explanation) {
      if (!expl) throw new Error("не нашёл поле «Объяснение» с кнопкой «Редактировать»");
      plan.push({ open: () => expl.btn.click(), expect: (n) => !n || /объясн|izoh|yechim|explanation|solution/i.test(n), title: "Объяснение", html: data.explanation, key: "explanation" });
    }
    if (plan.some((p) => /\[фото\]|\[img\]|src\s*=\s*["']{2}/i.test(p.html))) await loadTaskImages();
    for (const p of plan) {
      await insertField(p, log);
      done++;
    }
    return done;
  }

  async function fillParams(params, log) {
    const open = buttonByText(document, /^(параметры|parametrlar|parameters)$/i);
    if (!open) throw new Error("нет кнопки «Параметры»");
    open.click();
    await sleep(500);
    const jsonBtn = await waitFor(() => {
      const all = [...document.querySelectorAll("button")].filter(visible);
      return all.find((b) => /json/i.test(label(b)) || /json/i.test(text(b)))
        || all.find((b) => b.closest('[class*="_header"]') && b.querySelector("svg") && !text(b) && b.closest('[role="dialog"], .mantine-Drawer-content, .mantine-Modal-content, [class*="Paper"]'));
    }, 5000, "кнопка «Переменные в JSON»");
    jsonBtn.click();
    const modal = await waitFor(() => textareaModal(null), 5000, "окно «Переменные в JSON»");
    setTextarea(modal.ta, JSON.stringify(params, null, 2));
    await sleep(150);
    const apply = buttonByText(modal.box, /^(применить|qo'llash|qo‘llash|apply)$/i);
    if (!apply) throw new Error("нет кнопки «Применить» в окне «Переменные в JSON»");
    apply.click();
    await waitFor(() => !document.contains(modal.ta) || !visible(modal.ta), 5000, "закрытие окна JSON");
    log(`✓ Параметры: ${params.length} — теперь нажмите «Сохранять» в окне параметров`);
  }

  /** Структура открытых окон без введённого текста — для подстройки поиска кнопок. */
  function structure() {
    const out = [];
    const walk = (el, depth) => {
      if (depth > 9 || out.length > 400) return;
      const cls = [...el.classList].filter((c) => /mantine|ProseMirror|toolbar|header|title|Drawer|Modal/i.test(c)).slice(0, 3).join(".");
      const tag = el.tagName.toLowerCase();
      const parts = [`${"  ".repeat(depth)}${tag}${cls ? "." + cls : ""}`];
      if (el.getAttribute("role")) parts.push(`role=${el.getAttribute("role")}`);
      if (label(el)) parts.push(`[${label(el)}]`);
      if (tag === "button") parts.push(`"${text(el).slice(0, 40)}"`);
      if (/^h\d$|label/.test(tag)) parts.push(`"${text(el).slice(0, 40)}"`);
      out.push(parts.join(" "));
      for (const c of el.children) if (!(c.classList && c.classList.contains("ProseMirror"))) walk(c, depth + 1);
    };
    const ds = dialogs();
    if (!ds.length) {
      const v = variantEditButtons();
      const all = [...document.querySelectorAll("button")].filter((b) => visible(b) && !text(b) && !(host && host.contains(b)));
      return ["Открытых окон нет. Кнопки-иконки на странице (подпись | классы svg):",
        ...all.slice(0, 120).map((b, i) => `${i + 1}: ${label(b) || "—"} | ${svgCls(b).slice(0, 80)}`),
        `блок «Варианты»: ${v.buttons.length} ✎ ${v.why}`].join("\n");
    }
    for (const d of ds) out.push(`панель инструментов: ${toolbarList(d)}`);
    ds.forEach((d, i) => { out.push(`=== окно ${i + 1} ===`); walk(d, 0); });
    return out.join("\n");
  }

  // ---------- панель ----------
  const isEditPage = () => /\/builder\/[\w-]+\/\d+\/edit(?:[/?#]|$)/.test(location.pathname + location.search);
  // Кнопка «Копировать» — на странице задания и на страницах Remember / Example темы (…/topic/remember/<id>).
  const isTaskPage = () => /\/(?:builder\/[\w-]+|topic\/(?:remember|example))\/\d+(?:[/?#]|$)/.test(location.pathname + location.search);
  const K_YO = "testbor_paste_fix_yo_v1";
  const K_AUTO = "testbor_copy_after_preview_v1";
  const K_POS = "testbor_paste_pos_v2"; // {right, bottom}, если вы перетащили кнопки; иначе — авто
  let userPos = null;
  try {
    const p = JSON.parse(localStorage.getItem(K_POS) || "null");
    if (p && Number.isFinite(p.right) && Number.isFinite(p.bottom)) userPos = p;
  } catch (e) { /* нет сохранённого места */ }
  /** Левый край открытой справа панели «Параметры шаблона» (или null). */
  function paramsPanelLeft() {
    for (const el of document.querySelectorAll("h1,h2,h3,h4,h5,h6,div,span,p")) {
      if (el.childElementCount > 1 || !/^\s*Параметры шаблона\s*$/.test(el.textContent || "")) continue;
      if (host && host.contains(el)) continue;
      let box = el;
      for (let i = 0; i < 12 && box && box !== document.body; i++, box = box.parentElement) {
        const r = box.getBoundingClientRect();
        if (r.width >= 250 && r.height >= 300 && r.width < innerWidth * 0.9) {
          return r.left > innerWidth / 3 && r.width > 0 ? r.left : null;
        }
      }
    }
    return null;
  }
  /** Авто: правый нижний угол; если открыта «Параметры шаблона» — вплотную левее неё. */
  function place() {
    if (!host) return;
    let right = 16, bottom = 16;
    if (userPos) { right = userPos.right; bottom = userPos.bottom; }
    else {
      const left = paramsPanelLeft();
      if (left != null) right = Math.round(innerWidth - left + 12);
    }
    host.style.right = Math.max(0, Math.min(right, innerWidth - 60)) + "px";
    host.style.bottom = Math.max(0, Math.min(bottom, innerHeight - 40)) + "px";
  }
  const COPY_PREFS_KEY = "testbor_copy_prefs_v1"; // те же настройки, что у кнопки «Копировать задание» в попапе
  const editorLang = () => (new URLSearchParams(location.search).get("language") || "").toUpperCase();

  let host = null;
  function buildPanel() {
    host = document.createElement("div");
    host.id = "testbor-paste-panel";
    // Правый нижний угол; когда в редакторе открыта «Параметры шаблона» — вплотную левее неё (place()).
    // Можно перетащить за ⠿ — место запоминается; двойной клик по ⠿ — снова авто.
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483646";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; }
  .pills { display:flex; gap:6px; justify-content:flex-end; align-items:center; }
  .grip { cursor:grab; user-select:none; color:#1f5a30; background:rgba(255,255,255,.9); border:1px solid #cfd5dc; border-radius:6px; padding:4px 5px; font-size:14px; line-height:1; }
  .grip:active { cursor:grabbing; }
  .auto { display:block; text-align:right; margin-top:4px; font-size:11px; color:#333; background:rgba(255,255,255,.9); border-radius:6px; padding:1px 6px; }
  .pill { background:#1f5a30; color:#fff; border:0; border-radius:999px; padding:8px 14px; cursor:pointer; box-shadow:0 4px 14px rgba(0,0,0,.25); font-weight:600; }
  .panel { width:380px; max-height:80vh; overflow:auto; background:#fff; color:#1d2330; border:1px solid #cfd5dc; border-radius:10px; box-shadow:0 8px 28px rgba(0,0,0,.25); padding:12px; }
  .head { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; }
  .head b { font-weight:700; }
  .x { border:0; background:none; font-size:18px; cursor:pointer; color:#666; }
  textarea { width:100%; height:110px; border:1px solid #cfd5dc; border-radius:6px; padding:6px; font:12px/1.35 ui-monospace, monospace; resize:vertical; }
  .row { display:flex; gap:8px; align-items:center; margin-top:8px; flex-wrap:wrap; }
  select { border:1px solid #cfd5dc; border-radius:6px; padding:4px 6px; }
  .fields { margin-top:8px; display:flex; flex-wrap:wrap; gap:4px 10px; }
  .fields label { display:flex; gap:4px; align-items:center; cursor:pointer; }
  button.btn { border:1px solid #cfd5dc; background:#f7f8fa; border-radius:6px; padding:6px 10px; cursor:pointer; }
  button.primary { background:#dff1e5; border-color:#7fbf95; color:#1f5a30; font-weight:600; }
  button:disabled { opacity:.5; cursor:default; }
  .log { margin-top:8px; white-space:pre-wrap; font-size:12px; color:#333; max-height:160px; overflow:auto; }
  .err { color:#b42318; }
  .note { font-size:11px; color:#666; margin-top:6px; }
</style>
<div class="pills"><span class="grip" id="grip" title="Перетащить кнопки (место запоминается; двойной клик — снова авто: справа, левее «Параметров шаблона»)">⠿</span><button class="pill" id="copy" title="TestBor Inspector: скопировать задание (как «Копировать задание» в попапе, с теми же настройками)">📄 Копировать задание</button>
<button class="pill" id="open" title="TestBor Inspector: вставить переведённое задание в поля редактора">⤓ Вставить в редактор</button></div>
<label class="auto" title="Когда вы нажимаете «Превью», задание само копируется (вместе с превью)"><input type="checkbox" id="auto"> автокопия после превью</label>
<textarea id="lastCopy" hidden readonly></textarea>
<div class="panel" id="panel" hidden>
  <div class="head"><b>Вставить в редактор</b><button class="x" id="close" title="Свернуть">×</button></div>
  <textarea id="src" placeholder="Вставьте сюда копию «Код (HTML / JSON)» — один или несколько языков (### Заявление, ### Варианты, ### Объяснение, ### Параметры)"></textarea>
  <div class="row"><span>Язык из текста:</span><select id="lang"></select><span id="edlang" class="note"></span></div>
  <div class="fields" id="fields"></div>
  <div class="row"><label><input type="checkbox" id="yo"> «ё» → «е» при вставке</label></div>
  <div class="log" id="checks"></div>
  <div class="row">
    <button class="btn primary" id="go" disabled>Вставить отмеченное</button>
    <button class="btn" id="dump" title="Скопировать структуру открытого окна (без текста) — если панель не находит кнопки">Структура окна</button>
  </div>
  <div class="note">Расширение заполняет поля черновика. «Сохранить черновик» / «Отправить на утверждение» и «Сохранять» в параметрах нажимаете вы.</div>
  <div class="log" id="log"></div>
</div>`;
    document.documentElement.appendChild(host);
    const $ = (id) => root.getElementById(id);
    const els = { open: $("open"), panel: $("panel"), close: $("close"), src: $("src"), lang: $("lang"), edlang: $("edlang"),
      fields: $("fields"), go: $("go"), dump: $("dump"), log: $("log"),
      copy: $("copy"), lastCopy: $("lastCopy"), auto: $("auto"), yo: $("yo"), checks: $("checks") };
    els.yo.checked = localStorage.getItem(K_YO) !== "0";
    els.yo.addEventListener("change", () => { try { localStorage.setItem(K_YO, els.yo.checked ? "1" : "0"); } catch (e) { /* нет доступа */ } });
    // Копия задания прямо со страницы: тот же COPY_TASK, что в попапе. Последняя копия лежит ещё и в
    // скрытом #lastCopy (в открытом shadowRoot панели), host.dataset.copied — номер и длина: так копию
    // может забрать автоматизация в браузере, которой попап недоступен.
    // ---------- перетаскивание за ⠿ ----------
    const grip = $("grip");
    grip.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      grip.setPointerCapture(ev.pointerId);
      const r = host.getBoundingClientRect();
      const dx = r.right - ev.clientX, dy = r.bottom - ev.clientY;
      const move = (e) => {
        userPos = { right: Math.round(innerWidth - e.clientX - dx), bottom: Math.round(innerHeight - e.clientY - dy) };
        place();
      };
      const up = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        try { if (userPos) localStorage.setItem(K_POS, JSON.stringify(userPos)); } catch (e) { /* нет доступа */ }
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
    grip.addEventListener("dblclick", () => {
      userPos = null;
      try { localStorage.removeItem(K_POS); } catch (e) { /* нет доступа */ }
      place();
    });

    let copyBusy = false;
    async function copyFromPage(auto) {
      if (copyBusy) return;
      copyBusy = true;
      const label = "📄 Копировать задание";
      els.copy.disabled = true;
      els.copy.textContent = "Собираю…";
      try {
        let opts = { format: "code", photos: true, ggb: false }; // по умолчанию фото и GeoGebra — заглушки
        try {
          const p = (await chrome.storage.local.get(COPY_PREFS_KEY))[COPY_PREFS_KEY];
          if (p) opts = { format: p.format === "text" ? "text" : "code", theory: !!p.theory,
            photos: !p.media, ggb: !!p.media, langsOff: Array.isArray(p.langsOff) ? p.langsOff : [] };
        } catch (e) { /* настройки не обязательны */ }
        opts.preview = true; // превью — подсказка для ИИ, с кнопки на странице всегда вместе с ним
        const r = await chrome.runtime.sendMessage({ __testborInspector: true, cmd: "COPY_TASK",
          tab: { url: location.href, title: document.title }, opts });
        if (!r || !r.ok || !r.text) throw new Error((r && r.message) || "Задание не найдено. Обновите страницу (F5) и повторите.");
        els.lastCopy.value = r.text;
        const id = (location.pathname.match(/\/(?:builder\/[\w-]+|topic\/(?:remember|example))\/(\d+)/) || [])[1] || "?";
        host.dataset.copied = `${id}|${r.text.length}|${Date.now()}`;
        host.dataset.gaps = (r.gaps || []).join(", ");
        let ok = true;
        try { await navigator.clipboard.writeText(r.text); } catch (e) { ok = false; }
        const ggb = r.ggbDropped && r.ggbDropped.count ? " · без фото и GeoGebra" : "";
        const gaps = r.gaps && r.gaps.length ? ` · ⚠ ${r.gaps.join(", ")}` : "";
        els.copy.textContent = (auto ? "✓ После превью: " : "✓ ")
          + (ok ? `скопировано (${r.text.length.toLocaleString("ru-RU")} симв.)` : "собрал, но буфер недоступен") + ggb + gaps;
      } catch (e) {
        els.copy.textContent = `✗ ${e.message}`.slice(0, 90);
      }
      setTimeout(() => { els.copy.textContent = label; els.copy.disabled = false; copyBusy = false; }, 4000);
    }
    els.copy.addEventListener("click", () => copyFromPage(false));
    // Автокопия после превью: сайт отдал renderTemplate (вы нажали «Превью») — копируем задание уже с превью.
    els.auto.checked = localStorage.getItem(K_AUTO) !== "0";
    els.auto.addEventListener("change", () => { try { localStorage.setItem(K_AUTO, els.auto.checked ? "1" : "0"); } catch (e) { /* нет доступа */ } });
    let autoTimer = null;
    window.addEventListener("message", (event) => {
      if (event.source !== window || !els.auto.checked || !isTaskPage()) return;
      const d = event.data;
      if (!d || !d.__testborInspectorPage || d.kind !== "network" || !d.entry) return;
      const body = typeof d.entry.responseBody === "string" ? d.entry.responseBody : "";
      if (!/"renderTemplate"\s*:/.test(body)) return;
      // ответ ещё идёт в background — даём ему дойти; несколько превью подряд → одна копия
      clearTimeout(autoTimer);
      autoTimer = setTimeout(() => copyFromPage(true), 800);
    });
    let parsed = { langs: {}, order: [] };
    const log = (s, err) => { const d = document.createElement("div"); if (err) d.className = "err"; d.textContent = s; els.log.appendChild(d); els.log.scrollTop = 1e9; };

    function renderFields() {
      els.fields.textContent = "";
      const L = parsed.langs[els.lang.value];
      if (!L) { els.go.disabled = true; return; }
      const items = [];
      if (L.condition) items.push(["condition", "Заявление"]);
      (L.variants || []).forEach((v, i) => items.push([`variant${i + 1}`, `Вариант ${i + 1}`]));
      if (L.explanation) items.push(["explanation", "Объяснение"]);
      if (L.params) items.push(["params", `Параметры (${L.params.length})${L.paramsFrom ? ` — с вкладки ${L.paramsFrom}!` : ""}`]);
      for (const [key, title] of items) {
        const lab = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox"; cb.value = key; cb.checked = !(key === "params" && L.paramsFrom);
        lab.append(cb, " " + title);
        els.fields.appendChild(lab);
      }
      for (const e of L.errors) log(e, true);
      els.checks.textContent = "";
      for (const c of checkLang(L)) {
        const d = document.createElement("div");
        if (c.level === "err") {
          d.className = "err";
          const cb = els.fields.querySelector(`input[value="${c.key}"]`);
          if (cb) { cb.checked = false; cb.disabled = true; }
        }
        d.textContent = (c.level === "err" ? "⛔ " : "⚠ ") + c.text;
        els.checks.appendChild(d);
      }
      els.go.disabled = !items.length;
    }
    function reparse() {
      parsed = parsePaste(els.src.value);
      els.lang.textContent = "";
      for (const l of parsed.order) els.lang.appendChild(new Option(l === "?" ? "язык не указан" : l, l));
      const ed = editorLang();
      els.edlang.textContent = ed ? `редактор: ${ed}` : "";
      if (ed && parsed.order.includes(ed)) els.lang.value = ed;
      renderFields();
    }
    els.src.addEventListener("input", reparse);
    els.lang.addEventListener("change", renderFields);
    els.open.addEventListener("click", () => { els.panel.hidden = false; els.open.hidden = true; });
    els.close.addEventListener("click", () => { els.panel.hidden = true; els.open.hidden = !isEditPage(); });
    els.dump.addEventListener("click", async () => {
      const s = structure();
      try { await navigator.clipboard.writeText(s); log(`Структура скопирована (${s.length} симв.) — пришлите её.`); }
      catch (e) { log(s); }
    });
    els.go.addEventListener("click", async () => {
      const L0 = parsed.langs[els.lang.value];
      if (!L0) return;
      const L = els.yo.checked ? withoutYo(L0) : L0;
      const want = new Set([...els.fields.querySelectorAll("input:checked")].map((c) => c.value));
      const ed = editorLang();
      if (ed && els.lang.value !== "?" && ed !== els.lang.value
        && !confirm(`В тексте выбран язык ${els.lang.value}, а в редакторе открыт ${ed}. Вставить ${els.lang.value} в ${ed}?`)) return;
      if (want.has("params") && !confirm(`«Применить» в окне «Переменные в JSON» заменит все текущие параметры списком из ${L.params.length}. Продолжить?`)) want.delete("params");
      els.go.disabled = true;
      els.log.textContent = "";
      try {
        const fieldsWanted = [...want].filter((k) => k !== "params");
        if (fieldsWanted.length) {
          const n = await fillFields(L, want, log);
          log(`Полей вставлено: ${n}.`);
          answersReminder(L, want, log);
        }
        if (want.has("params")) await fillParams(L.params, log);
        log("Готово. Проверьте поля и нажмите «Сохранить черновик» (или «Отправить на утверждение»).");
      } catch (e) {
        log(`Остановился: ${e.message}`, true);
      } finally {
        els.go.disabled = false;
      }
    });
  }

  function sync() {
    const on = isTaskPage();
    if (on && !host) buildPanel();
    if (!host) return;
    host.style.display = on ? "" : "none";
    // «Вставить» — только в редакторе; «Копировать» — на любой странице задания.
    const r = host.shadowRoot, edit = isEditPage();
    const panel = r.getElementById("panel"), open = r.getElementById("open");
    if (!edit) { panel.hidden = true; open.hidden = true; }
    else if (panel.hidden) open.hidden = false;
    place();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", sync, { once: true }); else sync();
  setInterval(sync, 1000); // переходы внутри сайта (SPA)
  setInterval(place, 300); // панель «Параметры шаблона» открывается/закрывается — кнопки сдвигаются за ней
  addEventListener("resize", place);

  // для проверки разбора из консоли расширения
  window.__testborPasteParse = parsePaste;
})();
