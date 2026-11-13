// content/content-assist.js
// Помощник для окна «Параметры шаблона»: когда там открыт параметр типа IF_ELSE, расширение
// само нажимает «+» нужное число раз и заполняет поля if / else шаблоном склонения
// (1 мяч / 2 мяча / 5 мячей, исключение 11–14).
//
// ВАЖНО. Это единственное место, где расширение что-то делает на странице, и делает ровно это:
//  - вводит текст в поля IF_ELSE и нажимает «+» внутри этого же блока;
//  - не нажимает «Сохранять» и вообще никакие другие кнопки, не отправляет запросов;
//  - без явной кнопки ⚡ не трогает поля, если в них уже что-то написано.
// Поля ищутся «по смыслу» (метки if / else, поля между ними, кнопка перед else), а не по
// классам: у сайта классы вида m_811560b9 меняются при каждой сборке.

(function () {
  if (window.__testborAssistInstalled || window !== window.top) return;
  window.__testborAssistInstalled = true;

  const PREFS_KEY = "testbor_ifelse_prefs_v1";
  const prefs = { auto: true, varName: "c", forms: ["", "", ""] }; // forms: [1 …, 2–4 …, 5+ …]

  // ---------- шаблон: единая формула склонения для целых чисел (проверена на SymPy, 0…1000) ----------
  function declension(v, f) {
    return {
      rows: [
        [`((${v}%100)>10)&((${v}%100)<15)`, f[2]],
        [`Eq(${v}%10,1)`, f[0]],
        [`((${v}%10)>1)&((${v}%10)<5)`, f[1]]
      ],
      other: f[2]
    };
  }

  // ---------- поиск полей ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVisible = (el) => !!(el.offsetParent || (el.getClientRects && el.getClientRects().length));
  const follows = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); // b идёт после a

  function leaves(root, text) {
    const out = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.children.length === 0 && n.textContent.trim().toLowerCase() === text) out.push(n);
    }
    return out;
  }

  function inputsIn(root) {
    return [...root.querySelectorAll("input")].filter(
      (i) => !["hidden", "checkbox", "radio", "button", "submit", "file"].includes(i.type) && !i.readOnly && !i.disabled && isVisible(i)
    );
  }

  function findPanel() {
    for (const elseLabel of leaves(document.body, "else").filter(isVisible)) {
      let root = elseLabel.parentElement;
      for (let i = 0; i < 10 && root && root !== document.body; i++, root = root.parentElement) {
        const ifLabel = leaves(root, "if").find(isVisible);
        if (!ifLabel) continue;
        const after = inputsIn(root).filter((inp) => follows(ifLabel, inp));
        const elseInput = after.find((inp) => follows(elseLabel, inp));
        const rowInputs = after.filter((inp) => follows(inp, elseLabel));
        if (!elseInput || rowInputs.length < 2) continue;
        const between = [...root.querySelectorAll("button")].filter((b) => follows(ifLabel, b) && follows(b, elseLabel));
        return { root, ifLabel, elseLabel, rowInputs, elseInput, plus: between[between.length - 1] || null };
      }
    }
    return null;
  }

  // ---------- запись значения так, чтобы страница (React) увидела изменение ----------
  const nativeSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  function setValue(input, value) {
    nativeSet.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // ---------- заполнение ----------
  let busy = false;

  async function ensureRows(need) {
    for (let guard = 0; guard < need + 3; guard++) {
      const p = findPanel();
      if (!p) return null;
      if (p.rowInputs.length >= need * 2) return p;
      if (!p.plus) return p; // кнопки «+» не нашли — отдадим как есть, вызывающий скажет об этом
      const before = p.rowInputs.length;
      p.plus.click(); // единственная кнопка, которую мы нажимаем: «+» внутри блока if/else
      for (let t = 0; t < 30; t++) {
        await sleep(50);
        const q = findPanel();
        if (q && q.rowInputs.length > before) break;
      }
    }
    return findPanel();
  }

  async function fill(overwrite) {
    if (busy) return;
    busy = true;
    try {
      const first = findPanel();
      if (!first) return toast("Не вижу блока if / else.");
      const spec = declension(prefs.varName || "c", prefs.forms);
      const filled = [...first.rowInputs, first.elseInput].some((i) => i.value.trim());
      if (filled && !overwrite) return toast("Поля уже заполнены — не трогаю. Нажмите ⚡, чтобы заменить.");

      const p = await ensureRows(spec.rows.length);
      if (!p || p.rowInputs.length < spec.rows.length * 2) {
        return toast("Не получилось добавить строки if (кнопка «+» не найдена). Снимите структуру — см. popup.");
      }
      spec.rows.forEach(([cond, val], i) => {
        setValue(p.rowInputs[i * 2], cond);
        setValue(p.rowInputs[i * 2 + 1], val || "");
      });
      // лишние строки сверх шаблона (если были) очищаем только при явной замене
      if (overwrite) for (let i = spec.rows.length * 2; i < p.rowInputs.length; i++) setValue(p.rowInputs[i], "");
      setValue(p.elseInput, spec.other || "");
      const empty = [prefs.forms[0], prefs.forms[1], prefs.forms[2]].some((x) => !x);
      toast(empty ? "Условия вставлены. Впишите слова и нажмите ⚡ ещё раз." : "Шаблон вставлен. Проверьте и нажмите «Сохранять».");
    } finally {
      busy = false;
    }
  }

  // ---------- маленькая панель рядом с окном (Shadow DOM, чтобы стили сайта не мешали) ----------
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;z-index:2147483647;display:none;";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      .box{font:12px/1.3 -apple-system,Segoe UI,Roboto,sans-serif;background:#fff;border:1px solid #cfd5dc;border-radius:10px;
           box-shadow:0 4px 18px rgba(0,0,0,.18);padding:8px;width:210px;color:#222}
      .t{font-weight:600;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center}
      label{display:block;margin-top:4px;color:#555;font-size:11px}
      input[type=text]{width:100%;box-sizing:border-box;padding:4px 6px;border:1px solid #cfd5dc;border-radius:6px;font-size:12px}
      button{width:100%;margin-top:8px;padding:7px;border:1px solid #7cb98a;background:#e9f7ec;border-radius:6px;font-weight:600;cursor:pointer}
      .auto{display:flex;align-items:center;gap:4px;margin:0;font-size:11px;color:#555}
      .msg{margin-top:6px;font-size:11px;color:#2d6a3a;min-height:13px}
    </style>
    <div class="box">
      <div class="t"><span>⚡ Склонение</span><label class="auto"><input type="checkbox" id="auto"> авто</label></div>
      <label>Имя переменной<input type="text" id="v" spellcheck="false"></label>
      <label>1 …<input type="text" id="f0" placeholder="мяч" spellcheck="false"></label>
      <label>2–4 …<input type="text" id="f1" placeholder="мяча" spellcheck="false"></label>
      <label>5+ и 11–14 …<input type="text" id="f2" placeholder="мячей" spellcheck="false"></label>
      <button id="go">⚡ Вставить</button>
      <div class="msg" id="msg"></div>
    </div>`;
  const $ = (id) => shadow.getElementById(id);

  function toast(text) {
    $("msg").textContent = text;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => ($("msg").textContent = ""), 6000);
  }

  function readUi() {
    prefs.varName = $("v").value.trim() || "c";
    prefs.forms = [$("f0").value.trim(), $("f1").value.trim(), $("f2").value.trim()];
    prefs.auto = $("auto").checked;
  }
  function writeUi() {
    $("v").value = prefs.varName;
    [0, 1, 2].forEach((i) => ($("f" + i).value = prefs.forms[i] || ""));
    $("auto").checked = !!prefs.auto;
  }
  function savePrefs() {
    try { chrome.storage.local.set({ [PREFS_KEY]: { ...prefs } }).catch(() => {}); } catch (e) { /* ignore */ }
  }

  ["v", "f0", "f1", "f2"].forEach((id) => {
    $(id).addEventListener("input", () => { readUi(); savePrefs(); });
    $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); readUi(); savePrefs(); fill(true); } });
  });
  $("auto").addEventListener("change", () => { readUi(); savePrefs(); });
  $("go").addEventListener("click", () => { readUi(); savePrefs(); fill(true); }); // явное нажатие — можно заменить

  // ---------- слежение за страницей ----------
  const autoDone = new WeakSet();

  function place(p) {
    const r = p.root.getBoundingClientRect();
    const w = 226;
    let left = r.left - w - 12;
    if (left < 8) left = Math.min(window.innerWidth - w - 8, r.left + 8);
    host.style.left = `${Math.max(8, left)}px`;
    host.style.top = `${Math.max(8, Math.min(r.top + 60, window.innerHeight - 340))}px`;
  }

  function scan() {
    if (busy) return;
    const p = findPanel();
    if (!p) { host.style.display = "none"; return; }
    if (!host.isConnected) document.documentElement.appendChild(host);
    host.style.display = "block";
    place(p);
    const empty = [...p.rowInputs, p.elseInput].every((i) => !i.value.trim());
    if (prefs.auto && empty && !autoDone.has(p.root)) {
      autoDone.add(p.root);
      fill(false); // авто-режим: только в пустой блок
    }
  }

  let timer = null;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(scan, 350); };
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("resize", schedule);

  try {
    chrome.storage.local.get(PREFS_KEY).then((got) => {
      const s = got && got[PREFS_KEY];
      if (s) {
        prefs.auto = s.auto !== false;
        prefs.varName = s.varName || "c";
        prefs.forms = Array.isArray(s.forms) ? [s.forms[0] || "", s.forms[1] || "", s.forms[2] || ""] : prefs.forms;
      }
      writeUi();
    }).catch(() => writeUi());
  } catch (e) { writeUi(); }

  // ---------- диагностика: скелет окна (без введённых значений) для отладки поиска полей ----------
  function skeleton(el, depth, budget) {
    if (budget.n <= 0 || depth > 14) return "";
    budget.n -= 1;
    const pad = "  ".repeat(depth);
    const attrs = [];
    for (const a of ["id", "role", "type", "placeholder", "aria-label", "aria-haspopup", "data-testid"]) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v) attrs.push(`${a}="${String(v).slice(0, 40)}"`);
    }
    if (el.readOnly) attrs.push("readonly");
    if (el.disabled) attrs.push("disabled");
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter((c) => /mantine/i.test(c)).slice(0, 3).join(".") : "";
    let line = `${pad}<${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${attrs.length ? " " + attrs.join(" ") : ""}>`;
    const kids = [...el.children];
    if (!kids.length && el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") {
      const t = (el.textContent || "").trim().slice(0, 40);
      if (t) line += ` «${t}»`;
    }
    return line + "\n" + kids.map((k) => skeleton(k, depth + 1, budget)).join("");
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.__testborInspector || msg.cmd !== "DUMP_STRUCTURE") return;
    const p = findPanel();
    let root = p ? p.root : null;
    for (let i = 0; root && i < 4 && root.parentElement && root.parentElement !== document.body; i++) root = root.parentElement;
    root = root || document.querySelector('[role="dialog"]');
    sendResponse({ ok: !!root, found: !!p, text: root ? skeleton(root, 0, { n: 500 }) : "" });
  });
})();
