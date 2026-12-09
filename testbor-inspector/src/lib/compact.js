// lib/compact.js
import { decodeMarker, formatTexts } from "./ggb.js";
import { decodeGeoMarker, decodeSvgMarker, formatScene, formatSvg } from "./geometry.js";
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
        const geo = decodeGeoMarker(c.attrs["data-geometry-scene"]);
        const svg = decodeSvgMarker(c.attrs.src);
        if (geo) { ctx.geo++; buf += ` [Геометрия: ${formatScene(geo)}] `; continue; }
        if (svg) { ctx.geo++; buf += ` [рисунок: ${formatSvg(svg)}] `; continue; }
        if (c.attrs["data-xml"] !== undefined || c.attrs["data-geometry-scene"] !== undefined || /geogebra|geometry/i.test(c.attrs.alt || "")) { ctx.ggb++; const gt = decodeMarker(c.attrs["data-xml"]); buf += gt ? ` [GeoGebra: ${formatTexts(gt)}] ` : ` ${GGB} `; }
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
  const ctx = { photos: 0, ggb: 0, geo: 0, audio: [] };
  const lines = convert(parseHtml(html || "").children, ctx);
  const text = lines.join("\n");
  const visible = norm(text);
  const audioExtra = ctx.audio.filter((a) => a && !visible.includes(norm(a).replace(/\s+([.,;:!?])/g, "$1")) && !visible.includes(norm(a)));
  return { text, photos: ctx.photos, ggb: ctx.ggb, geo: ctx.geo, audioExtra };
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
  notes.geo += cond.geo + expl.geo + choices.reduce((s, c) => s + c.geo, 0);
  return L;
}

function langLabel(l) {
  return { uz: "UZ", ru: "RU", en: "EN" }[l] || String(l).toUpperCase();
}

// ---- языки и параметры ------------------------------------------------------------------

function versionOf(doc, l) {
  return l === "uz" || l === "ru" ? doc[l] : (doc.other_languages || {})[l];
}

/** Языки, которые есть у задания (или у страницы Remember/Example), в порядке UZ, RU, остальные. */
export function taskLanguages(doc) {
  if (doc.theory_page) {
    const th = doc.theory && doc.theory[doc.theory_page];
    const v = (th && th.versions) || {};
    return ["uz", "ru", ...Object.keys(v).filter((l) => l !== "uz" && l !== "ru")].filter((l) => v[l] && v[l].html);
  }
  return ["uz", "ru", ...Object.keys(doc.other_languages || {})].filter((l) => versionOf(doc, l));
}

/** opts.languages — список выбранных языков ("UZ"/"uz"); не задан — все языки задания. */
function selectedLangs(doc, opts) {
  const all = taskLanguages(doc);
  if (!Array.isArray(opts.languages)) {
    // Кнопка на странице передаёт языки, с которых в попапе сняты галочки.
    if (!Array.isArray(opts.langsOff) || !opts.langsOff.length) return all;
    const off = new Set(opts.langsOff.map((x) => String(x).toLowerCase()));
    const left = all.filter((l) => !off.has(l));
    return left.length ? left : all;
  }
  const want = new Set(opts.languages.map((x) => String(x).toLowerCase()));
  return all.filter((l) => want.has(l));
}

/**
 * Параметры для языка. TestBor отдаёт templateOptions на языке открытой вкладки редактора
 * (Accept-Language): у UZ/RU/EN бывают разные списки слов и даже разное число параметров.
 * -> { none } | { options, unknown? } | { options, fallbackFrom } — параметры языка не пойманы,
 *    взяты с другой вкладки (формулы и диапазоны те же, списки слов могут отличаться)
 */
function optionsFor(doc, lang) {
  const tpl = doc.template || {};
  const byLang = { ...(tpl.options_by_language || {}) };
  const all = tpl.options || [];
  if (!all.length && !Object.keys(byLang).length) return { none: true };
  const ctx = String((doc.parameters_context && doc.parameters_context.language_context) || "").slice(0, 2).toLowerCase();
  if (!Object.keys(byLang).length) byLang[ctx || "?"] = all;
  if (byLang[lang]) return { options: byLang[lang] };
  if (byLang["?"]) return { options: byLang["?"], unknown: true };
  const from = byLang[ctx] ? ctx : Object.keys(byLang)[0];
  return { options: byLang[from], fallbackFrom: from };
}

function fallbackNote(lang, from) {
  const L = langLabel(lang), F = langLabel(from);
  return `(Параметры ${L} не пойманы — ниже параметры с вкладки ${F}: формулы и диапазоны те же, но списки слов ` +
    `(STRING_LIST, IF_ELSE) могут отличаться. Настоящие ${L}: откройте редактор задания на вкладке ${L} (…/edit?language=${L}) и повторите копирование.)`;
}

function previewsFor(doc, lang, opts) {
  return opts.preview && Array.isArray(doc.preview) ? doc.preview.filter((p) => String(p.language).toLowerCase() === lang) : [];
}

function theoryFor(doc, lang, opts) {
  const out = [];
  if (!opts.theory || !doc.theory) return out;
  for (const [kind, label] of [["remember", "Remember (правило)"], ["example", "Example (пример)"]]) {
    const th = doc.theory[kind];
    const ver = th && th.captured && th.versions && th.versions[lang];
    if (ver && ver.html) out.push({ label, html: ver.html });
  }
  return out;
}

function header(doc) {
  const t = doc.task || {};
  const L = [doc.theory_page ? `# ${t.type} ${t.id}${t.topic ? ` · ${t.topic}` : ""}` : `# Задание ${t.id} · ${t.type || "?"}${t.level != null ? ` · уровень ${t.level}` : ""} · шаблон: ${t.is_template ? "да" : "нет"}`];
  if (t.topic && !doc.theory_page) L.push(`Тема: ${t.topic}${t.topic_id != null ? ` (id ${t.topic_id})` : ""}`);
  return L;
}

/**
 * Текстовая копия. doc — результат extractTask (лёгкая версия: тексты вместо base64).
 * Каждый выбранный язык — один полный блок: поля, параметры этого языка, превью и теория этого языка.
 * opts: languages, preview, theory.
 */
export function compactTask(doc, opts = {}) {
  if (doc.theory_page) opts = { ...opts, theory: true, preview: false };
  const L = header(doc);
  const notes = { photos: 0, ggb: 0, geo: 0 };
  const langs = selectedLangs(doc, opts);
  if (!langs.length) L.push("(не выбран ни один язык)");
  for (const lang of langs) {
    const label = langLabel(lang);
    if (!doc.theory_page) {
      L.push(...languageBlock(label, versionOf(doc, lang), notes));
      const p = optionsFor(doc, lang);
      if (p.none) L.push(`### Параметры ${label}: нет`);
      else {
        L.push(`### Параметры ${label}${p.unknown ? " (язык не определён)" : p.fallbackFrom ? ` (с вкладки ${langLabel(p.fallbackFrom)})` : ""}`);
        if (p.fallbackFrom) L.push(fallbackNote(lang, p.fallbackFrom));
        L.push(...p.options.map(optionLine));
      }
      for (const pr of previewsFor(doc, lang, opts)) {
        L.push(`### Превью ${label} (подставленный вариант${pr.possibly_stale ? ", возможно устарел" : ""})`);
        L.push(...languageBlock(`${label}-превью`, { ...pr, status: null }, notes).slice(1).map((x) => x.replace(/^### /, "#### ")));
      }
    }
    for (const th of theoryFor(doc, lang, opts)) {
      const c = htmlToCompact(th.html);
      if (!c.text) continue;
      L.push(`### ${th.label} · ${label}`);
      L.push(c.text);
      notes.photos += c.photos; notes.ggb += c.ggb; notes.geo += c.geo;
    }
  }
  if (notes.photos || notes.ggb || notes.geo) {
    L.push(`(картинки заменены маркерами: фото — ${notes.photos}, GeoGebra — ${notes.ggb}, геометрия/рисунки — ${notes.geo}; ссылки не нужны)`);
  }
  if (notes.geo) {
    L.push("([Геометрия: …] — тексты и точки рисунка из редактора геометрии, их тоже нужно проверять и переводить; [рисунок: …] — что написано на отрисованной картинке превью.)");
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
  // формат окна «Переменные в JSON» в редакторе TestBor: ключ optionType — такой JSON вставляется туда как есть
  const out = { name: o.name, optionType: o.optionType || o.type };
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

/**
 * Маркеры -> читаемо для ИИ и человека:
 *  data-xml="GGBTEXTS:…"            -> data-xml="[ggb texts: метка = текст; …]"
 *  data-geometry-scene="GEOTEXTS:…" -> data-geometry-scene="[geometry: matn1 = {{a}}; точки: A, B]"
 *  src="SVGTEXTS:…"                 -> src="[svg texts: …]"
 */
function ggbReadable(html) {
  const q = (s) => s.replace(/"/g, "'");
  return String(html || "")
    .replace(/data-xml="(GGBTEXTS:[^"]*)"/g, (m, v) => {
      const t = decodeMarker(v);
      return t ? `data-xml="[ggb texts: ${q(formatTexts(t))}]"` : m;
    })
    .replace(/data-geometry-scene="(GEOTEXTS:[^"]*)"/g, (m, v) => {
      const t = decodeGeoMarker(v);
      return t ? `data-geometry-scene="[geometry: ${q(formatScene(t))}]"` : m;
    })
    .replace(/src="(SVGTEXTS:[^"]*)"/g, (m, v) => {
      const t = decodeSvgMarker(v);
      return t ? `src="[svg texts: ${q(formatSvg(t))}]"` : m;
    });
}

function codeLanguage(label, v, opts, notes) {
  const L = [];
  if (!v) { L.push(`## ${label} — в данных TestBor нет`); return L; }
  const H = (html) => {
    const h0 = ggbReadable(html);
    const h = opts.photos ? photoHtml(h0) : h0;
    if (/\[ggb (removed:|texts)/.test(h)) notes.ggb = true;
    if (/\[(geometry|svg texts):/.test(h)) notes.geo = true;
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

/**
 * Копия «Код (HTML / JSON)». doc — extractTask(…, { keepBlobs: true }): HTML полей ровно как в TestBor
 * (сцены геометрии, SVG, base64 не вырезаны). Каждый выбранный язык — один полный блок.
 * opts: languages, preview, theory, photos (ссылки картинок → [фото]).
 */
/**
 * Инструкция для ИИ: перевести выбранные языки задания на язык `to` и вернуть ответ строго по блокам —
 * такой ответ вставляется кнопкой «⤓ Вставить в редактор» и читается глазами (каждое поле — свой блок).
 */
export function translatePrompt(doc, opts) {
  const to = String(opts.translateTo).toUpperCase();
  const src = selectedLangs(doc, opts).map(langLabel).filter((l) => l !== to);
  const from = src.length ? src.join(" и ") : "исходного языка";
  const nVar = Math.max(0, ...selectedLangs(doc, opts).map((l) => ((versionOf(doc, l) || {}).choices_html || []).length));
  const fence = "```";
  const variants = nVar
    ? ["### Варианты (HTML)", fence + "html", ...Array.from({ length: nVar }, (_, i) => `<!-- вариант ${i + 1} -->\n…`), fence]
    : [];
  return [
    `ЗАДАЧА: переведи задание ниже с ${from} на ${to}.`,
    "",
    "Правила:",
    "- Переводи только текст для ученика. HTML-теги, атрибуты (style, width, mathcolor…), MathML, переменные вида {{a}}, src картинок, data-geometry-scene, data-latex — оставь байт в байт.",
    "- Формулы (<math>…</math>) не переводи, кроме слов внутри <mtext>/<mi> вроде единиц (км → km).",
    `- Параметры: переведи только слова в stringList (имена, единицы, формы слов в IF_ELSE — согласуй склонение с языком ${to}); name, optionType, intList, latex и условия IF_ELSE не меняй. Если параметр со словами в тексте ${to} не нужен — оставь как есть.`,
    "- Ничего не сокращай, не объединяй и не добавляй. Порядок вариантов не меняй.",
    "",
    "ФОРМАТ ОТВЕТА — строго так, каждый блок отдельно, без текста между блоками:",
    "",
    `## ${to}`,
    "### Заявление (HTML)",
    fence + "html", "…", fence,
    ...variants,
    "### Объяснение (HTML)",
    fence + "html", "…", fence,
    `### Параметры ${to} (JSON)`,
    fence + "json", "[ … ]", fence,
    "### Замечания",
    "(здесь — что вызвало сомнения; если всё ясно, напиши «нет»)",
    "",
    "=== ЗАДАНИЕ ===",
    ""
  ].join("\n");
}

/**
 * Чего не хватает в копии: параметры языка не пойманы (взяты с другой вкладки), нет превью языка.
 * -> ["нет превью RU", "параметры UZ с вкладки RU", …] — показывается на кнопке и в попапе.
 */
export function copyGaps(doc, opts = {}) {
  const gaps = [];
  if (doc.theory_page) return gaps;
  for (const lang of selectedLangs(doc, opts)) {
    const label = langLabel(lang);
    const p = optionsFor(doc, lang);
    if (p.fallbackFrom) gaps.push(`параметры ${label} с вкладки ${langLabel(p.fallbackFrom)}`);
    if (doc.task && doc.task.is_template && opts.preview && !previewsFor(doc, lang, opts).length) gaps.push(`нет превью ${label}`);
  }
  return gaps;
}

export function codeTask(doc, opts = {}) {
  if (doc.theory_page) opts = { ...opts, theory: true, preview: false };
  const notes = { ggb: false, geo: false };
  const L = opts.translateTo && !doc.theory_page ? [translatePrompt(doc, opts), ...header(doc)] : header(doc);
  const H = (html) => (opts.photos ? photoHtml(ggbReadable(html)) : ggbReadable(html));
  const langs = selectedLangs(doc, opts);
  if (!langs.length) L.push("(не выбран ни один язык)");
  for (const lang of langs) {
    const label = langLabel(lang);
    if (!doc.theory_page) {
      L.push(...codeLanguage(label, versionOf(doc, lang), opts, notes));
      const p = optionsFor(doc, lang);
      if (p.none) L.push(`### Параметры ${label}: нет`);
      else {
        L.push(`### Параметры ${label} (JSON${p.unknown ? ", язык не определён" : p.fallbackFrom ? `, с вкладки ${langLabel(p.fallbackFrom)}` : ""})`);
        if (p.fallbackFrom) L.push(fallbackNote(lang, p.fallbackFrom));
        L.push(fence("json", optionsJson(p.options, opts.photos)));
      }
      for (const pr of previewsFor(doc, lang, opts)) {
        L.push(`### Превью ${label} (подставленный вариант${pr.possibly_stale ? ", возможно устарел" : ""})`);
        L.push(...codeLanguage(`${label}-превью`, { ...pr, status: null }, opts, notes).slice(1).map((x) => x.replace(/^### /, "#### ")));
      }
    }
    for (const th of theoryFor(doc, lang, opts)) {
      L.push(`### ${th.label} · ${label} (HTML)`);
      L.push(fence("html", H(th.html)));
      if (/\[ggb (removed:|texts)/.test(th.html) || /GGBTEXTS:/.test(th.html)) notes.ggb = true;
      if (/GEOTEXTS:|SVGTEXTS:/.test(th.html)) notes.geo = true;
    }
  }
  if (notes.ggb) {
    L.push("(В рисунках GeoGebra `data-xml` заменён списком текстов `[ggb texts: …]` — их тоже нужно переводить.)");
  }
  const ggbOff = (L.join("\n").match(/<img\b[^>]*\[ggb removed\][^>]*>/g) || []).length;
  if (ggbOff) {
    L.push(`(Рисунки GeoGebra/геометрии не скопированы: ${ggbOff} шт. — вместо base64 в src / data-geometry-scene / data-xml заглушка \`[ggb removed]\`, тег <img> с размерами и остальной HTML на месте. ` +
      "Эти теги не переводить и не трогать. Нужны сами рисунки — отметьте «+ GeoGebra» и скопируйте заново.)");
  }
  if (notes.geo) {
    L.push("(В рисунках `data-geometry-scene` / `src` заменены списком текстов `[geometry: …]` / `[svg texts: …]`.)");
  }
  return L.join("\n");
}
