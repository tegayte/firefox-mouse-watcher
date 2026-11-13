// lib/compact.js
import { decodeMarker, formatTexts } from "./ggb.js";
// Компактная копия задания для проверки ИИ: чистый текст вместо полного JSON.
//  - UZ и RU отдельно: заявление, поля ответа ({{response}}, {{response1}} …), варианты, ключ ответа, объяснение;
//  - формулы линеаризуются в ⟦…⟧, переменные остаются {{a}};
//  - форматирование сохраняется в минимальном виде: **жирный**, _курсив_, списки, таблицы;
//  - картинки: [фото] (длинные ссылки не нужны), GeoGebra: [GeoGebra];
//  - параметры — по одной строке на параметр; ссылки-картинки в параметрах тоже [фото].
// Чистая функция: без сети, без chrome.*, без DOM.

import { parseHtml, mathLinear, tidyMath } from "./htmlText.js";

const PHOTO = "[фото]";
const GGB = "[GeoGebra]";

const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre"]);
const SKIP = new Set(["script", "style", "colgroup", "col", "video"]);

function norm(s) {
  return String(s || "").replace(/[\s ]+/g, " ").trim().toLowerCase();
}

function isTable(n) { return n.name === "table"; }

/** HTML -> lines of compact text. */
function convert(nodes, ctx) {
  const out = [];
  let buf = "";
  let lead = "";
  const lists = [];

  const flush = () => {
    let t = buf
      .replace(/[ \t ]+/g, " ")
      .replace(/⟧ ([.,;:!?])/g, "⟧$1")
      .replace(/\*\*([^*]*)\*\*/g, (m, inner) => {
        const t = inner.trim();
        if (!t) return inner;
        return `${inner.match(/^\s*/)[0]}**${t}**${inner.match(/\s*$/)[0]}`;
      })
      .replace(/(^|\s)_\s*_/g, "$1")
      .trim();
    buf = "";
    const l = lead;
    lead = "";
    if (t && t !== PHOTO) out.push(l + t);
    else if (t === PHOTO) out.push(l + t); // paragraph with a lone picture is still worth a line
  };

  const walk = (list) => {
    for (const c of list) {
      if (c.text !== undefined) { buf += c.text; continue; }
      const name = c.name;
      if (SKIP.has(name)) continue;
      if (name === "math") {
        const lin = tidyMath(mathLinear(c));
        buf += lin ? ` ⟦${lin}⟧ ` : " ";
        continue;
      }
      if (name === "img") {
        if (c.attrs["data-xml"] !== undefined || /geogebra/i.test(c.attrs.alt || "")) { ctx.ggb++; const gt = decodeMarker(c.attrs["data-xml"]); buf += gt ? ` [GeoGebra: ${formatTexts(gt)}] ` : ` ${GGB} `; }
        else { ctx.photos++; buf += ` ${c.attrs.alt ? `[фото: ${c.attrs.alt}]` : PHOTO} `; }
        continue;
      }
      if (name === "audio") {
        if (c.attrs["data-text"]) ctx.audio.push(c.attrs["data-text"]);
        continue;
      }
      if (name === "br") { flush(); continue; }
      if (name === "b" || name === "strong") { buf += "**"; walk(c.children); buf += "**"; continue; }
      if (name === "i" || name === "em") { buf += "_"; walk(c.children); buf += "_"; continue; }
      if (name === "u") { buf += "<u>"; walk(c.children); buf += "</u>"; continue; }
      if (name === "sup" || name === "sub") { buf += `<${name}>`; walk(c.children); buf += `</${name}>`; continue; }
      if (name === "ul" || name === "ol") {
        flush();
        lists.push({ ordered: name === "ol", n: 0 });
        walk(c.children);
        flush();
        lists.pop();
        continue;
      }
      if (name === "li") {
        flush();
        const L = lists[lists.length - 1] || { ordered: false, n: 0 };
        L.n += 1;
        lead = "  ".repeat(Math.max(0, lists.length - 1)) + (L.ordered ? `${L.n}. ` : "- ");
        walk(c.children);
        flush();
        continue;
      }
      if (isTable(c)) {
        flush();
        const rows = [];
        const collect = (n) => {
          for (const k of n.children) {
            if (k.name === "tr") rows.push(k);
            else if (k.children && ["tbody", "thead", "tfoot"].includes(k.name)) collect(k);
          }
        };
        collect(c);
        const cells = rows.map((r) => r.children.filter((k) => k.name === "td" || k.name === "th"));
        const cols = Math.max(0, ...cells.map((r) => r.length));
        for (const row of cells) {
          const cellLines = row.map((td) => convert(td.children, ctx));
          if (cols <= 1) { cellLines.forEach((ls) => out.push(...ls)); continue; }
          while (cellLines.length && !cellLines[cellLines.length - 1].length) cellLines.pop(); // пустые ячейки справа — шум
          if (!cellLines.length) continue;
          out.push("| " + cellLines.map((ls) => ls.join(" / ")).join(" | ") + " |");
        }
        continue;
      }
      if (BLOCK.has(name)) { flush(); walk(c.children); flush(); continue; }
      walk(c.children || []);
    }
  };
  walk(nodes);
  flush();
  return out;
}

/** HTML -> {text, photos, ggb, audioExtra}. audioExtra: spoken text that is NOT in the visible text. */
export function htmlToCompact(html) {
  const ctx = { photos: 0, ggb: 0, audio: [] };
  const lines = convert(parseHtml(html || "").children, ctx);
  const text = lines.join("\n");
  const visible = norm(text);
  const audioExtra = ctx.audio.filter((a) => a && !visible.includes(norm(a).replace(/\s+([.,;:!?])/g, "$1")) && !visible.includes(norm(a)));
  return { text, photos: ctx.photos, ggb: ctx.ggb, audioExtra };
}

// ---- answers -----------------------------------------------------------------------------

/** \left\lbrace\left\lbrace m\right\rbrace\right\rbrace  ->  {{m}} */
export function latexToTemplate(s) {
  if (typeof s !== "string") return s;
  return s
    .replace(/\\left\\(?:lbrace|\{)\s*\\left\\(?:lbrace|\{)\s*([A-Za-z][\w-]*)\s*\\right\\(?:rbrace|\})\s*\\right\\(?:rbrace|\})/g, "{{$1}}")
    .replace(/\\left\\(?:lbrace|\{)\s*\\left\\(?:lbrace|\{)([^{}]*?)\\right\\(?:rbrace|\})\s*\\right\\(?:rbrace|\})/g, "{{$1}}");
}

function answersLine(key, choices) {
  if (!key) return null;
  const parts = [];
  if (Array.isArray(key.answers) && key.answers.length) {
    key.answers.forEach((a, i) => {
      let s = `${i + 1}) ${latexToTemplate(a.value)}`;
      if (a.evaluationMethod) s += ` [${a.evaluationMethod}]`;
      const alts = (a.alternatives || []).map((x) => latexToTemplate(x.value)).filter((x) => x != null && x !== "");
      if (alts.length) s += ` | альт.: ${alts.join(" ; ")}`;
      parts.push(s);
    });
  }
  if (Array.isArray(key.correct_indexes)) parts.push(`правильные варианты: ${key.correct_indexes.map((i) => i + 1).join(", ")}`);
  if (Array.isArray(key.valid_responses)) parts.push(`правильный порядок: ${key.valid_responses.map((i) => i + 1).join(" → ")}`);
  if (Array.isArray(key.correct_matrix)) parts.push(`матрица соответствия: ${JSON.stringify(key.correct_matrix)}`);
  return parts.length ? parts.join("\n") : null;
}

// ---- parameters --------------------------------------------------------------------------

const IMG_URL_RE = /^https?:\/\/\S+\.(png|jpe?g|gif|svg|webp|bmp)(\?\S*)?$/i;
const CDN_RE = /^https?:\/\/cdn\.testbor\.com\//i;

function stringList(list) {
  const items = [];
  for (const s of list) {
    const v = String(s);
    if (IMG_URL_RE.test(v) || CDN_RE.test(v)) {
      const last = items[items.length - 1];
      if (last && last.photo) last.n += 1; else items.push({ photo: true, n: 1 });
    } else items.push({ v });
  }
  return "[" + items.map((x) => (x.photo ? (x.n > 1 ? `фото×${x.n}` : "фото") : JSON.stringify(x.v))).join(",") + "]";
}

export function optionLine(o) {
  const type = o.type || o.optionType || "?";
  const parts = [];
  if (Array.isArray(o.intList) && o.intList.length) parts.push(type === "RANGE" ? `[${o.intList.join(",")}]` : o.intList.join(","));
  if (Array.isArray(o.doubleList) && o.doubleList.length) parts.push(type === "RANGE" ? `[${o.doubleList.join(",")}]` : o.doubleList.join(","));
  if (Array.isArray(o.stringList) && o.stringList.length) parts.push(stringList(o.stringList));
  if (o.latex) parts.push(o.latex);
  if (o.withSign) parts.push("withSign");
  if (o.separator) parts.push(`separator=${JSON.stringify(o.separator)}`);
  if (o.repeatingContent) parts.push(`repeat=${JSON.stringify(o.repeatingContent)}`);
  if (o.asInputKey) parts.push(`inputKey=${o.asInputKey}`);
  return `${o.name}: ${type}${parts.length ? " " + parts.join(" · ") : ""}`;
}

// ---- main --------------------------------------------------------------------------------

const RESPONSE_RE = /\{\{\s*(response\d*)\s*\}\}/g;
const VAR_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g;

function uniq(re, text, skip) {
  const s = new Set();
  for (const m of String(text).matchAll(re)) if (!skip || !skip(m[1])) s.add(m[1]);
  return [...s];
}

function languageBlock(label, v, notes) {
  const L = [];
  if (!v) { L.push(`## ${label} — в данных TestBor нет`); return L; }
  L.push(`## ${label}${v.status ? ` · ${v.status}` : ""}`);
  const cond = htmlToCompact(v.condition_html);
  const expl = htmlToCompact(v.explanation_html);
  const choiceHtml = Array.isArray(v.choices_html) ? v.choices_html : [];
  const choices = choiceHtml.map((h) => htmlToCompact(h));

  L.push("### Заявление");
  L.push(cond.text || "(пусто)");
  const fields = uniq(RESPONSE_RE, cond.text + "\n" + expl.text);
  if (fields.length) L.push(`Поля ответа: ${fields.map((f) => `{{${f}}}`).join(", ")}`);

  if (choices.length) {
    L.push("### Варианты");
    const right = new Set(v.answer_key && v.answer_key.correct_indexes || []);
    choices.forEach((c, i) => L.push(`${i + 1}. ${c.text.replace(/\n/g, " / ") || "(пусто)"}${right.has(i) ? " ✓" : ""}`));
  }
  const ans = answersLine(v.answer_key, v.choices);
  if (ans) { L.push("### Ключ ответа"); L.push(ans); }

  L.push("### Объяснение");
  L.push(expl.text || "(пусто)");

  if (v.caption) L.push(`Подпись: ${v.caption}`);

  const all = [cond.text, expl.text, ...choices.map((c) => c.text)].join("\n");
  const vars = uniq(VAR_RE, all, (n) => /^response\d*$/.test(n));
  if (vars.length) L.push(`Переменные в тексте: ${vars.map((x) => `{{${x}}}`).join(" ")}`);
  notes.photos += cond.photos + expl.photos + choices.reduce((s, c) => s + c.photos, 0);
  notes.ggb += cond.ggb + expl.ggb + choices.reduce((s, c) => s + c.ggb, 0);
  return L;
}

function langLabel(l) {
  return { uz: "UZ", ru: "RU", en: "EN" }[l] || String(l).toUpperCase();
}

/**
 * doc — результат extractTask (schema testbor-ai-review).
 * opts.preview — добавить превью (подставленный вариант), opts.theory — добавить Remember/Example.
 */
export function compactTask(doc, opts = {}) {
  if (doc.theory_page) opts = { ...opts, theory: true, preview: false };
  const t = doc.task || {};
  const L = [];
  const notes = { photos: 0, ggb: 0 };
  L.push(doc.theory_page ? `# ${t.type} ${t.id}${t.topic ? ` · ${t.topic}` : ""}` : `# Задание ${t.id} · ${t.type || "?"}${t.level != null ? ` · уровень ${t.level}` : ""} · шаблон: ${t.is_template ? "да" : "нет"}`);
  if (t.topic && !doc.theory_page) L.push(`Тема: ${t.topic}${t.topic_id != null ? ` (id ${t.topic_id})` : ""}`);

  if (!doc.theory_page) {
  L.push(...languageBlock("UZ", doc.uz, notes));
  L.push(...languageBlock("RU", doc.ru, notes));
  }

  const tpl = doc.template || {};
  const byLang = tpl.options_by_language;
  if (byLang && Object.keys(byLang).length > 1) {
    for (const [lang, options] of Object.entries(byLang)) {
      L.push(`## Параметры (язык сайта: ${langLabel(lang)})`);
      L.push(...options.map(optionLine));
    }
  } else if ((tpl.options || []).length) {
    const lang = doc.parameters_context && doc.parameters_context.language_context;
    L.push(`## Параметры${lang ? ` (язык сайта: ${String(lang).slice(0, 2).toUpperCase()})` : ""}`);
    L.push(...tpl.options.map(optionLine));
  } else {
    if (!doc.theory_page) L.push("## Параметры: нет");
  }

  if (opts.preview && Array.isArray(doc.preview) && doc.preview.length) {
    for (const p of doc.preview) {
      L.push(`## Превью ${langLabel(p.language)} (подставленный вариант${p.possibly_stale ? ", возможно устарел" : ""})`);
      L.push(...languageBlock(`${langLabel(p.language)}-превью`, { ...p, status: null }, notes).slice(1));
    }
  }
  if (opts.theory && doc.theory) {
    for (const [kind, label] of [["remember", "Remember (правило)"], ["example", "Example (пример)"]]) {
      const th = doc.theory[kind];
      if (!th || !th.captured) continue;
      for (const lang of ["uz", "ru"]) {
        const ver = th.versions && th.versions[lang];
        if (!ver || !ver.html) continue;
        const c = htmlToCompact(ver.html);
        if (!c.text) continue;
        L.push(`## ${label} · ${langLabel(lang)}`);
        L.push(c.text);
        notes.photos += c.photos; notes.ggb += c.ggb;
      }
    }
  }
  if (notes.photos || notes.ggb) {
    L.push(`(картинки заменены маркерами: фото — ${notes.photos}, GeoGebra — ${notes.ggb}; ссылки не нужны)`);
  }
  return L.join("\n");
}

// ---- «код»: сырой HTML полей и JSON параметров, чтобы вставлять в ИИ как есть --------------------
// Каждое поле — отдельный блок ```html (в том виде, как хранит TestBor), ответы и параметры — ```json.
// Встроенные GeoGebra/base64 уже вырезаны в extractTask (иначе блок весил бы мегабайты).

const IMG_SRC_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])https?:\/\/[^"']*\2/gi;

const AUDIO_SRC_RE = /(<audio\b[^>]*?\bsrc\s*=\s*)(["'])https?:\/\/[^"']*\2/gi;

function photoHtml(html) {
  return String(html || "")
    .replace(IMG_SRC_RE, (m, head, q) => `${head}${q}[фото]${q}`)
    .replace(AUDIO_SRC_RE, (m, head, q) => `${head}${q}[аудио]${q}`);
}

function fence(lang, body) {
  return "```" + lang + "\n" + body + "\n```";
}

function cleanOption(o, photos) {
  const out = { name: o.name, type: o.type || o.optionType };
  for (const k of ["intList", "doubleList", "stringList"]) {
    if (Array.isArray(o[k]) && o[k].length) {
      let list = o[k];
      if (k === "stringList" && photos) {
        const mapped = [];
        for (const s of list) {
          const v = String(s);
          const isImg = IMG_URL_RE.test(v) || CDN_RE.test(v);
          const last = mapped[mapped.length - 1];
          if (isImg && last && last.photo) last.n += 1;
          else mapped.push(isImg ? { photo: true, n: 1 } : { v });
        }
        list = mapped.map((x) => (x.photo ? (x.n > 1 ? `[фото]×${x.n}` : "[фото]") : x.v));
      }
      out[k] = list;
    }
  }
  if (o.latex) out.latex = o.latex;
  if (o.withSign) out.withSign = true;
  if (o.separator) out.separator = o.separator;
  if (o.repeatingContent) out.repeatingContent = o.repeatingContent;
  if (o.asInputKey) out.asInputKey = o.asInputKey;
  return out;
}

function optionsJson(options, photos) {
  return "[\n" + options.map((o) => "  " + JSON.stringify(cleanOption(o, photos))).join(",\n") + "\n]";
}

/** data-xml="GGBTEXTS:…" -> data-xml="[ggb texts: метка = текст; …]" (читаемо для ИИ и человека) */
function ggbReadable(html) {
  return String(html || "").replace(/data-xml="(GGBTEXTS:[^"]*)"/g, (m, v) => {
    const t = decodeMarker(v);
    return t ? `data-xml="[ggb texts: ${formatTexts(t).replace(/"/g, "'")}]"` : m;
  });
}

function codeLanguage(label, v, opts, notes) {
  const L = [];
  if (!v) { L.push(`## ${label} — в данных TestBor нет`); return L; }
  const H = (html) => {
    const h0 = ggbReadable(html);
    const h = opts.photos ? photoHtml(h0) : h0;
    if (/\[ggb (removed|texts)/.test(h)) notes.ggb = true;
    return h;
  };
  L.push(`## ${label}${v.status ? ` · ${v.status}` : ""}`);
  L.push("### Заявление (HTML)");
  L.push(fence("html", H(v.condition_html) || "(пусто)"));
  const variants = Array.isArray(v.choices_html) ? v.choices_html : [];
  if (variants.length) {
    const right = new Set((v.answer_key && v.answer_key.correct_indexes) || []);
    L.push("### Варианты (HTML)");
    L.push(fence("html", variants.map((h, i) => `<!-- вариант ${i + 1}${right.has(i) ? " ✓" : ""} -->\n${H(h)}`).join("\n")));
  }
  if (v.answer_key) {
    L.push("### Ключ ответа (JSON)");
    L.push(fence("json", JSON.stringify(v.answer_key)));
  }
  L.push("### Объяснение (HTML)");
  L.push(fence("html", H(v.explanation_html) || "(пусто)"));
  if (v.caption) L.push(`Подпись: ${v.caption}`);
  return L;
}

export function codeTask(doc, opts = {}) {
  if (doc.theory_page) opts = { ...opts, theory: true, preview: false };
  const t = doc.task || {};
  const notes = { ggb: false };
  const L = [];
  L.push(doc.theory_page ? `# ${t.type} ${t.id}${t.topic ? ` · ${t.topic}` : ""}` : `# Задание ${t.id} · ${t.type || "?"}${t.level != null ? ` · уровень ${t.level}` : ""} · шаблон: ${t.is_template ? "да" : "нет"}`);
  if (t.topic && !doc.theory_page) L.push(`Тема: ${t.topic}${t.topic_id != null ? ` (id ${t.topic_id})` : ""}`);

  if (!doc.theory_page) {
  L.push(...codeLanguage("UZ", doc.uz, opts, notes));
  L.push(...codeLanguage("RU", doc.ru, opts, notes));
  }

  const tpl = doc.template || {};
  const byLang = tpl.options_by_language;
  if (byLang && Object.keys(byLang).length > 1) {
    for (const [lang, options] of Object.entries(byLang)) {
      L.push(`## Параметры (JSON, язык сайта: ${langLabel(lang)})`);
      L.push(fence("json", optionsJson(options, opts.photos)));
    }
  } else if ((tpl.options || []).length) {
    const lang = doc.parameters_context && doc.parameters_context.language_context;
    L.push(`## Параметры (JSON${lang ? `, язык сайта: ${String(lang).slice(0, 2).toUpperCase()}` : ""})`);
    L.push(fence("json", optionsJson(tpl.options, opts.photos)));
  } else {
    if (!doc.theory_page) L.push("## Параметры: нет");
  }

  if (opts.preview && Array.isArray(doc.preview) && doc.preview.length) {
    for (const p of doc.preview) {
      L.push(`## Превью ${langLabel(p.language)} (подставленный вариант${p.possibly_stale ? ", возможно устарел" : ""})`);
      L.push(...codeLanguage(`${langLabel(p.language)}-превью`, { ...p, status: null }, opts, notes).slice(1));
    }
  }
  if (opts.theory && doc.theory) {
    for (const [kind, label] of [["remember", "Remember (правило)"], ["example", "Example (пример)"]]) {
      const th = doc.theory[kind];
      if (!th || !th.captured) continue;
      for (const lang of ["uz", "ru"]) {
        const ver = th.versions && th.versions[lang];
        if (!ver || !ver.html) continue;
        L.push(`## ${label} · ${langLabel(lang)} (HTML)`);
        L.push(fence("html", opts.photos ? photoHtml(ggbReadable(ver.html)) : ggbReadable(ver.html)));
        if (/\[ggb (removed|texts)/.test(ver.html) || /GGBTEXTS:/.test(ver.html)) notes.ggb = true;
      }
    }
  }
  if (notes.ggb) {
    L.push("(В рисунках GeoGebra `data-xml` заменён списком текстов `[ggb texts: …]` — их тоже нужно переводить. Не вставляй такой HTML обратно целиком в задание с рисунком: переведи тексты и поправь их в редакторе GeoGebra вручную.)");
  }
  return L.join("\n");
}
