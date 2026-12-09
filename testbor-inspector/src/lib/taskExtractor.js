// lib/taskExtractor.js
// Export for AI Review: turns GraphQL records already captured by the Inspector into one
// task JSON (normalized fields on top, original TestBor data kept). Pure function:
// no network, no chrome.* API, no DOM.
// READ-ONLY by construction — it only reads records it is given.
//
//   extractTask(records, currentTab) -> { task, summary }   or throws TaskExportError
//
// records    — entries in the pageHook format ({url, requestBody, responseBody, startTime, ...})
// currentTab — { id, url } of the active tab

import { htmlToText, variablesIn, audioIn } from "./htmlText.js";

export const SCHEMA_VERSION = "2.0";
export const GRAPHQL_PATH = "api.testbor.com/core/graphql";
// Known per-type keys; detection is generic (any array of objects with `language`), so new task
// types such as CLASSIFICATION (classificationProblems) work without a code change.
export const PROBLEM_KEYS = ["problems", "mcProblems", "mathProblems", "fibProblems", "classificationProblems"];

export function problemKeysOf(q) {
  return Object.keys(q).filter((k) => Array.isArray(q[k]) && q[k].some((p) => p && typeof p === "object" && "language" in p));
}

// Problem fields turned into normalized ones (everything else goes to other_fields).
const MAPPED_PROBLEM_KEYS = new Set(["id", "status", "content", "explanation", "variants", "language", "answers",
  "correctMatrix", "rows", "columns",
  "correctIndexes", "validResponses", "__typename"]);
// People data is not needed to check a task and is not exported.
const PEOPLE_KEYS = new Set(["audit", "approverDetails", "approverId"]);
const ANSWER_LINE_RE = /^\s*(Javob|Ответ|Answer|Cevap)\s*:?\s*([\s\S]*)$/i;

export const MESSAGES = {
  TASK_NOT_FOUND: "Задание не найдено. Откройте страницу задания и попробуйте ещё раз.",
  MULTIPLE_TASKS: "Не удалось однозначно определить задание. Откройте страницу задания и попробуйте ещё раз.",
  NO_TASK_DATA: "Нет GraphQL-ответа с данными задания. Обновите страницу задания (F5), дождитесь загрузки и нажмите Export for AI Review ещё раз.",
  NO_LANGUAGE_DATA: "В ответе TestBor нет ни одной языковой версии задания.",
  EXTRACTION_FAILED: "Не удалось собрать JSON задания."
};

export class TaskExportError extends Error {
  constructor(code, detail, cause) {
    super(MESSAGES[code] || code);
    this.name = "TaskExportError";
    this.code = code;
    this.detail = detail || null; // technical info for the console
    if (cause) this.cause = cause;
  }
}

// ---- records ---------------------------------------------------------------------------

function parseJson(x) {
  if (x == null) return null;
  if (typeof x !== "string") return x;
  try { return JSON.parse(x); } catch { return undefined; } // undefined = present but not parseable
}

/** One captured entry -> {operationName, operationType, variables, data, errors, time, entry} or null. */
export function parseRecord(entry) {
  if (!entry || typeof entry.url !== "string" || !entry.url.includes(GRAPHQL_PATH)) return null;
  const req = parseJson(entry.requestBody);
  if (!req || typeof req !== "object" || typeof req.query !== "string") return null;
  const m = req.query.match(/^\s*(query|mutation|subscription)\b/);
  const resp = parseJson(entry.responseBody);
  return {
    operationName: req.operationName || (entry.graphql && entry.graphql.operationName) || null,
    operationType: m ? m[1] : (entry.graphql && entry.graphql.operationType) || null,
    variables: req.variables || {},
    data: resp && typeof resp === "object" ? resp.data || null : null,
    errors: resp && typeof resp === "object" ? resp.errors || null : null,
    unparsedResponse: resp === undefined,
    time: entry.startTime || entry.endTime || 0,
    tabId: entry.tabId ?? null,
    entry
  };
}

/** questionId from a TestBor task page URL: /dashboard/builder/<type>/<id>[/edit] (any locale prefix). */
export function questionIdFromUrl(url) {
  if (!url) return null;
  const m = String(url).match(/\/builder\/[\w-]+\/(\d+)(?:[/?#]|$)/);
  return m ? Number(m[1]) : null;
}

function urlPath(url) {
  try { return new URL(url).pathname; } catch { return ""; }
}

function questionOf(rec) {
  const q = rec.data && rec.data.getQuestion;
  return q && typeof q === "object" && q.id != null ? q : null;
}

function questionIdsIn(recs) {
  const ids = new Set();
  for (const r of recs) {
    const q = questionOf(r);
    if (q) ids.add(Number(q.id));
  }
  return ids;
}

/**
 * Decide which task to export. Never guesses between several tasks.
 * Returns {questionId, identifiedBy}.
 */
export function identifyTask(parsed, currentTab) {
  const urlId = questionIdFromUrl(currentTab && currentTab.url);
  const inTab = parsed.filter((r) => r.tabId == null || currentTab == null || currentTab.id == null || r.tabId === currentTab.id);
  const ids = questionIdsIn(inTab);
  if (urlId != null) {
    if (ids.has(urlId)) return { questionId: urlId, identifiedBy: "page_url" };
    const hadBroken = inTab.some((r) => r.unparsedResponse && Number(r.variables.questionId) === urlId);
    throw new TaskExportError(hadBroken ? "EXTRACTION_FAILED" : "NO_TASK_DATA",
      hadBroken ? `ответ для questionId=${urlId} не является корректным JSON (возможно, обрезан)` : `нет getQuestion для questionId=${urlId}`);
  }
  // URL of an unknown layout (e.g. admin.testbor.com): accept only if exactly one captured task id
  // literally appears in the URL path. Anything else would be a guess.
  const inUrl = [...ids].filter((id) => new RegExp(`(^|\\D)${id}(\\D|$)`).test(urlPath(currentTab && currentTab.url)));
  if (inUrl.length === 1) return { questionId: inUrl[0], identifiedBy: "number_in_page_url" };
  if (ids.size > 1 || inUrl.length > 1) {
    throw new TaskExportError("MULTIPLE_TASKS", `в данных задания: ${[...ids].join(", ")}; URL вкладки не указывает на одно из них`);
  }
  if (ids.size === 1) {
    throw new TaskExportError("TASK_NOT_FOUND", `в данных есть только задание ${[...ids][0]}, но открытая страница — не его страница`);
  }
  throw new TaskExportError("TASK_NOT_FOUND", `URL вкладки: ${currentTab && currentTab.url}`);
}

// ---- normalization -----------------------------------------------------------------------

function answerLine(segments) {
  for (let i = segments.length - 1; i >= 0; i--) {
    const m = segments[i].match(ANSWER_LINE_RE);
    if (m) {
      const rest = [m[2], ...segments.slice(i + 1)].join(" ").replace(/\s+/g, " ").trim();
      return rest || null;
    }
  }
  return null;
}

function answerKey(p, choices) {
  const key = {};
  if (Array.isArray(p.answers)) key.answers = p.answers; // [{value, evaluationMethod, alternatives}]
  if (Array.isArray(p.correctIndexes)) {
    key.correct_indexes = p.correctIndexes;
    key.correct_choices = p.correctIndexes.map((i) => (i >= 0 && i < choices.length ? choices[i] : null));
  }
  if (Array.isArray(p.correctMatrix)) { // CLASSIFICATION: rows × columns grid of variant indexes
    key.correct_matrix = p.correctMatrix;
    key.rows = p.rows ?? null;
    key.columns = p.columns ?? null;
  }
  if (Array.isArray(p.validResponses)) {
    key.valid_responses = p.validResponses;
    key.correct_sequence = p.validResponses.map((i) => (i >= 0 && i < choices.length ? choices[i] : null));
  }
  return Object.keys(key).length ? key : null;
}

function normalizeLanguage(p) {
  const cond = htmlToText(p.content);
  const expl = htmlToText(p.explanation);
  const rawVariants = Array.isArray(p.variants) ? p.variants : [];
  const choices = rawVariants.map((v) => {
    const r = htmlToText(v);
    return r.segments.join(" ") || (r.images.length ? "[img]" : ""); // picture-only choices (graphs)
  });
  const choiceImages = rawVariants.map((v) => htmlToText(v).images);
  const other = {};
  for (const [k, v] of Object.entries(p)) {
    if (!MAPPED_PROBLEM_KEYS.has(k) && !PEOPLE_KEYS.has(k)) other[k] = v;
  }
  return {
    problem_id: p.id ?? null,
    status: p.status ?? null,
    condition: cond.text,
    explanation: expl.text,
    choices,
    answer: answerLine(expl.segments),          // «Javob: …» exactly as written in the explanation
    answer_key: answerKey(p, choices),          // what TestBor stores as correct (not evaluated here)
    images: [...cond.images, ...expl.images],
    // TTS (<audio data-text>) is skipped by htmlToText, so what the student hears is listed here
    audio: [
      ...audioIn(p.content).map((a) => ({ where: "condition", ...a })),
      ...audioIn(p.explanation).map((a) => ({ where: "explanation", ...a })),
      ...rawVariants.flatMap((v, i) => audioIn(v).map((a) => ({ where: `choice ${i + 1}`, ...a })))
    ],
    choice_images: choiceImages.some((x) => x.length) ? choiceImages : [],
    variables_used: variablesIn([cond.text, expl.text, ...choices].join("\n")),
    condition_html: p.content ?? null,
    explanation_html: p.explanation ?? null,
    choices_html: rawVariants,
    other_fields: other
  };
}

function parametersOf(options) {
  const params = {};
  const duplicates = [];
  for (const o of options) {
    if (!o || o.name == null) continue;
    if (Object.prototype.hasOwnProperty.call(params, o.name)) duplicates.push(o.name);
    // every field TestBor sent is kept as is; optionType is the same value as `type`
    // (queries return `type`, the UpdateOptions mutation uses `optionType`)
    params[o.name] = { ...o, optionType: o.optionType ?? o.type ?? null };
  }
  return { params, duplicates };
}

const QUESTION_FIELDS_SKIP = new Set([...PROBLEM_KEYS, "templateOptions", ...PEOPLE_KEYS, "__typename"]);

// Personal data removed everywhere, including raw responses: who created / approved a task.
const PERSONAL_KEYS = new Set([...PEOPLE_KEYS, "createdUserDetails", "updatedUserDetails", "username", "managerId"]);

/** Deep copy without personal data. */
export function stripPersonal(value) {
  if (Array.isArray(value)) return value.map(stripPersonal);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!PERSONAL_KEYS.has(k)) out[k] = stripPersonal(v);
    return out;
  }
  return value;
}

// Embedded binaries are not task text: a GeoGebra applet (<img data-xml="…base64 .ggb…">) and the
// rendered picture (data:image/svg+xml;base64,…) weigh ~0.4 MB each and are repeated in every
// field that carries the HTML. Proven on 404471: 10.8 MB export, 99% of it these blobs.
// They are replaced by a short marker with the original size; CDN links (src) stay as they are.
const DATA_XML_RE = /(data-xml\s*=\s*)(["'])[A-Za-z0-9+/=\s]{200,}\2/g;
const DATA_URI_RE = /data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=]{200,}/g;

export function stripBlobs(value) {
  if (typeof value === "string") {
    if (value.length < 200) return value;
    return value
      .replace(DATA_XML_RE, (m, attr, q) => `${attr}${q}[ggb removed: ${m.length} chars]${q}`)
      .replace(DATA_URI_RE, (m, mime) => `[${mime} removed: ${m.length} chars]`);
  }
  if (Array.isArray(value)) return value.map(stripBlobs);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripBlobs(v);
    return out;
  }
  return value;
}

function acceptLanguage(rec) {
  const h = (rec && rec.entry && rec.entry.requestHeaders) || {};
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === "accept-language") return v;
  return null;
}

/** renderTemplate payload anywhere in `data` (dndQuestionTemplate / mathQuestionTemplate / ...). */
function renderOf(rec) {
  if (!rec.data || typeof rec.data !== "object") return null;
  for (const v of Object.values(rec.data)) {
    if (v && typeof v === "object" && v.renderTemplate && typeof v.renderTemplate === "object") return v.renderTemplate;
  }
  return null;
}

function iso(t) {
  return t ? new Date(t).toISOString() : null;
}

function rawOp(r, usedFor, withResponse = true) {
  const op = {
    operation_name: r.operationName,
    operation_type: r.operationType,
    used_for: usedFor,
    captured_at: iso(r.time),
    accept_language: acceptLanguage(r),
    variables: stripPersonal(r.variables),
    query: (parseJson(r.entry && r.entry.requestBody) || {}).query ?? null
  };
  if (withResponse) op.response = stripPersonal({ data: r.data, errors: r.errors });
  return op;
}

function collectImages(langs) {
  const out = [];
  for (const [lang, v] of Object.entries(langs)) {
    if (!v) continue;
    for (const url of v.images) out.push({ url, language: lang, where: "condition/explanation" });
    v.choice_images.forEach((urls, i) => urls.forEach((url) => out.push({ url, language: lang, where: `choice ${i + 1}` })));
  }
  return out;
}

function checklist(doc) {
  const langOk = (k) => doc[k] != null;
  const items = [];
  items.push(langOk("uz") ? { item: "UZ", status: "ok", text: "UZ" } : { item: "UZ", status: "warn", text: "UZ отсутствует" });
  items.push(langOk("ru") ? { item: "RU", status: "ok", text: "RU" } : { item: "RU", status: "warn", text: "RU отсутствует" });
  const n = doc.template.options.length;
  // параметры приходят на языке вкладки редактора: у UZ/RU/EN они свои
  const ctx = String((doc.parameters_context && doc.parameters_context.language_context) || "").slice(0, 2).toLowerCase();
  const paramLangs = Object.keys(doc.template.options_by_language || (ctx ? { [ctx]: 1 } : {}));
  const taskLangs = ["uz", "ru", ...Object.keys(doc.other_languages || {})].filter((l) => (l === "uz" || l === "ru" ? doc[l] : doc.other_languages[l]));
  const noParams = n ? taskLangs.filter((l) => !paramLangs.includes(l)) : [];
  items.push({ item: "Parameters", status: noParams.length ? "warn" : "ok",
    text: !n ? "Parameters: нет"
      : `Parameters: ${n} · пойманы для ${paramLangs.map((l) => l.toUpperCase()).join(", ") || "?"}` +
        (noParams.length ? ` · нет для ${noParams.map((l) => l.toUpperCase()).join(", ")} — откройте редактор на этих вкладках (…/edit?language=UZ)` : "") });
  items.push(doc.task.is_template === false
    ? { item: "Template", status: "ok", text: "Template: задание не шаблонное" }
    : { item: "Template", status: "ok", text: `Template: ${n ? "options сохранены" : "без параметров"}` });
  const keys = ["uz", "ru"].map((k) => doc[k]).filter(Boolean);
  const hasKey = keys.some((v) => v.answer_key);
  const hasLine = keys.some((v) => v.answer);
  items.push(hasKey
    ? { item: "Answers", status: hasLine ? "ok" : "warn", text: hasLine ? "Answers" : "Answers: ключ есть, строки «Javob/Ответ» в объяснении нет" }
    : { item: "Answers", status: "warn", text: "Answers: ключа ответа нет" });
  items.push({ item: "Images", status: "ok", text: doc.images.length ? `Images: ${doc.images.length} (только ссылки — приложите скриншот, если рисунок важен)` : "Images: нет" });
  const th = [["remember", "Remember"], ["example", "Example"]].filter(([k]) => doc.theory[k]);
  if (!th.length) items.push({ item: "Theory", status: "ok", text: "Theory: у задания нет remember/example" });
  for (const [k, label] of th) {
    const t = doc.theory[k];
    items.push(t.captured
      ? { item: label, status: "ok", text: `${label}: ${t.languages_with_text.map((l) => l.toUpperCase()).join(", ") || "текст пустой"}` }
      : { item: label, status: "warn", text: k === "remember"
        ? `${label}: не пойман — откройте его страницу в теме (…/topic/remember/<id>) или дайте неправильный ответ в предпросмотре, затем повторите экспорт`
        : `${label}: не пойман — обновите страницу задания (F5) и повторите` });
  }
  const stale = doc.preview.some((p) => p.possibly_stale);
  items.push(doc.preview.length
    ? { item: "Preview", status: stale ? "warn" : "ok", text: `Preview: ${doc.preview.map((p) => p.language.toUpperCase()).join(", ")}${stale ? " (задание менялось после превью)" : ""}` }
    : { item: "Preview", status: "warn", text: "Preview не пойман — откройте «Шаблон вопроса» / предпросмотр и повторите" });
  return items;
}


// ---- theory: «remember» (правило/теория) and «example» (разобранный пример) --------------
// getQuestion gives only {id, name} of the linked remember/example; their text comes in separate
// queries the page makes itself (GetRemember / GetExample, content: [{key: "UZ", value: html}, ...]).
// Matched by id only (ids are global), so a response captured on the preview page still counts.

// Английский не нужен: версии, параметры, превью и теория EN не попадают ни в экспорт, ни в копию.
export const DROPPED_LANGS = new Set(["en"]);
const keptLang = (l) => !DROPPED_LANGS.has(String(l || "").slice(0, 2).toLowerCase());

const THEORY_KINDS = [
  { kind: "remember", field: "remember", dataKey: "getRemember" },
  { kind: "example", field: "example", dataKey: "getExample" }
];

function theoryVersions(obj) {
  const approvals = {};
  for (const a of Array.isArray(obj.approvals) ? obj.approvals : []) {
    if (a && a.key && a.value) approvals[String(a.key).toLowerCase()] = { status: a.value.status ?? null, approved_at: a.value.approvedAt ?? null };
  }
  const versions = {};
  for (const c of Array.isArray(obj.content) ? obj.content : []) {
    if (!c || !c.key) continue;
    const lang = String(c.key).toLowerCase();
    if (!keptLang(lang)) continue;
    const t = htmlToText(c.value);
    versions[lang] = {
      text: t.text,
      images: t.images,
      html: c.value ?? null,
      ...(approvals[lang] ? approvals[lang] : {})
    };
  }
  return versions;
}

/** -> { theory: {remember, example}, recs: [captured records] } */
function theoryOf(parsed, q) {
  const out = {};
  const recs = [];
  for (const { kind, field, dataKey } of THEORY_KINDS) {
    const ref = q[field] && typeof q[field] === "object" && q[field].id != null ? q[field] : null;
    if (!ref) { out[kind] = null; continue; }
    const rec = parsed.filter((r) => r.data && r.data[dataKey] && Number(r.data[dataKey].id) === Number(ref.id))
      .sort((a, b) => a.time - b.time).pop();
    if (!rec) {
      out[kind] = { id: ref.id, name: ref.name ?? null, captured: false, versions: {}, languages_with_text: [] };
      continue;
    }
    const obj = rec.data[dataKey];
    const versions = theoryVersions(obj);
    out[kind] = {
      id: obj.id,
      name: obj.name ?? ref.name ?? null,
      ...(obj.topicId != null ? { topic_id: obj.topicId } : {}),
      captured: true,
      captured_at: iso(rec.time),
      source_operation: rec.operationName,
      languages_with_text: Object.entries(versions).filter(([, v]) => v.text || v.images.length).map(([k]) => k),
      versions
    };
    recs.push({ kind, rec });
  }
  return { theory: out, recs };
}


/** Страница Remember/Example в теме (…/topic/remember/<id>) — отдельный документ, не задание. */
export function theoryPageFromUrl(url) {
  const m = String(url || "").match(/\/topic\/(remember|example)\/(\d+)(?:[/?#]|$)/);
  return m ? { kind: m[1], id: Number(m[2]) } : null;
}

function extractTheoryPage(parsed, currentTab, page, now, options) {
  const dataKey = page.kind === "remember" ? "getRemember" : "getExample";
  const inTab = (r) => r.tabId == null || !currentTab || currentTab.id == null || r.tabId === currentTab.id;
  const rec = parsed.filter((r) => inTab(r) && r.data && r.data[dataKey] && Number(r.data[dataKey].id) === page.id)
    .sort((a, b) => a.time - b.time).pop();
  if (!rec) {
    throw new TaskExportError("NO_TASK_DATA",
      `нет ${dataKey} для id=${page.id}: обновите страницу (F5), чтобы расширение поймало загрузку`);
  }
  const obj = rec.data[dataKey];
  const versions = theoryVersions(obj);
  const label = page.kind === "remember" ? "Remember" : "Example";
  const th = {
    id: obj.id, name: obj.name ?? null, captured: true, captured_at: iso(rec.time),
    source_operation: rec.operationName,
    languages_with_text: Object.entries(versions).filter(([, v]) => v.text || v.images.length).map(([k]) => k),
    versions
  };
  const warnings = [];
  const checklist = ["uz", "ru"].map((l) => versions[l] && versions[l].html
    ? { item: l.toUpperCase(), status: "ok", text: `${l.toUpperCase()}: есть` }
    : { item: l.toUpperCase(), status: "warn", text: `${l.toUpperCase()}: пусто` });
  const doc = {
    schema: "testbor-theory",
    schema_version: SCHEMA_VERSION,
    task: { id: obj.id, type: label, topic: obj.name ?? null, topic_id: obj.topicId ?? null, is_template: false },
    uz: null, ru: null, other_languages: {},
    template: { options: [] },
    theory: { remember: null, example: null, [page.kind]: th },
    theory_page: page.kind,
    meta: { exported_at: now, exporter: options.exporter || "TestBor Inspector",
      page_url: currentTab ? currentTab.url ?? null : null, identified_by: "theory_page_url", warnings, checklist }
  };
  const slim = options.keepBlobs ? doc : stripBlobs(doc);
  return { task: slim, summary: {
    questionId: obj.id, kind: label, languages: Object.keys(versions).filter((k) => versions[k].html).map((k) => k.toUpperCase()),
    parameters: 0, choices: 0, checklist, warnings } };
}

export function extractTask(records, currentTab, options = {}) {
  const now = options.now || new Date().toISOString();
  let parsed;
  try {
    parsed = (records || []).map(parseRecord).filter(Boolean);
  } catch (e) {
    throw new TaskExportError("EXTRACTION_FAILED", String(e), e);
  }
  const theoryPage = theoryPageFromUrl(currentTab && currentTab.url);
  if (theoryPage) return extractTheoryPage(parsed, currentTab, theoryPage, now, options);
  const { questionId, identifiedBy } = identifyTask(parsed, currentTab);
  const inTab = (r) => r.tabId == null || !currentTab || currentTab.id == null || r.tabId === currentTab.id;

  try {
    // newest getQuestion for this question wins
    const qRecs = parsed.filter((r) => inTab(r) && questionOf(r) && Number(questionOf(r).id) === questionId)
      .sort((a, b) => a.time - b.time);
    const src = qRecs[qRecs.length - 1];
    const q = questionOf(src);

    const problems = [];
    for (const k of problemKeysOf(q)) problems.push(...q[k].filter((p) => p && typeof p === "object"));
    if (!problems.length) throw new TaskExportError("NO_LANGUAGE_DATA", `questionId=${questionId}`);

    const languages = {};
    for (const p of problems) {
      const lang = String(p.language || "").toLowerCase();
      if (lang && keptLang(lang)) languages[lang] = stripPersonal(normalizeLanguage(p));
    }

    const optionsRaw = Array.isArray(q.templateOptions) ? q.templateOptions : [];
    const { params, duplicates } = parametersOf(optionsRaw);

    const topicRec = parsed.filter((r) => r.data && r.data.getTopic && Number(r.data.getTopic.id) === Number(q.topicId))
      .sort((a, b) => a.time - b.time).pop();
    const topic = topicRec ? topicRec.data.getTopic : null;

    // templateOptions come with the language of the site UI (Accept-Language of the request):
    // if the same task was opened in two UI languages, keep the newest options of each.
    const optsByLang = {};
    for (const r of parsed.filter(inTab).sort((a, b) => a.time - b.time)) {
      const gq = r.data && r.data.getQuestion;
      if (!gq || !Array.isArray(gq.templateOptions)) continue;
      if ((gq.id != null ? Number(gq.id) : Number(r.variables.questionId)) !== questionId) continue;
      const lang = String(acceptLanguage(r) || "?").slice(0, 2).toLowerCase();
      if (keptLang(lang)) optsByLang[lang] = gq.templateOptions;
    }

    const { theory, recs: theoryRecs } = theoryOf(parsed, q);

    const questionFields = {};
    const problemKeys = new Set(problemKeysOf(q));
    for (const [k, v] of Object.entries(q)) if (!QUESTION_FIELDS_SKIP.has(k) && !problemKeys.has(k)) questionFields[k] = v;

    // previews TestBor already generated for this page (renderTemplate): newest per language
    const related = parsed.filter((r) => inTab(r) && r !== src && r !== topicRec && Number(r.variables.questionId) === questionId);
    const renders = related.filter((r) => renderOf(r)).sort((a, b) => a.time - b.time);
    const lastRender = {};
    for (const r of renders) {
      const lang = String(r.variables.language || renderOf(r).language || "?").toLowerCase();
      if (keptLang(lang)) lastRender[lang] = r;
    }
    const mutationsAfter = (t) => related.some((r) => r.operationType === "mutation" && r.time > t && !r.errors);
    const preview = Object.entries(lastRender).map(([lang, r]) => {
      const n = stripPersonal(normalizeLanguage(renderOf(r)));
      delete n.status; // renderTemplate reports DRAFT even for approved versions — not meaningful
      delete n.problem_id;
      return { language: lang, captured_at: iso(r.time), possibly_stale: mutationsAfter(r.time), ...n };
    });

    const warnings = [];
    if (!languages.uz) warnings.push("Нет узбекской версии задания (UZ) в данных TestBor.");
    if (!languages.ru) warnings.push("Нет русской версии задания (RU) в данных TestBor.");
    if (duplicates.length) warnings.push(`Повторяющиеся имена параметров: ${duplicates.join(", ")} — полный список в template.options.`);
    if (qRecs.length > 1) warnings.push(`getQuestion для этого задания получен ${qRecs.length} раз; использован последний.`);
    if (preview.some((p) => p.possibly_stale)) warnings.push("После превью задание сохранялось — превью может не соответствовать текущему шаблону.");

    const { uz = null, ru = null, ...others } = languages;
    const doc = {
      schema: "testbor-ai-review",
      schema_version: SCHEMA_VERSION,
      task: {
        id: questionId,
        type: q.type ?? null,
        topic: q.topicName ?? null,
        topic_id: q.topicId ?? null,
        source_id: topic && topic.sourceId != null ? topic.sourceId : null,
        level: q.level ?? null,
        title: q.title ?? null,
        is_template: q.template ?? null,
        fields: stripPersonal(questionFields)
      },
      uz,
      ru,
      other_languages: others,
      parameters: params,
      parameters_context: {
        scope: "question",
        note: "templateOptions приходят на уровне задания, а не языковой версии",
        language_context: acceptLanguage(src),
        source_operation: src.operationName,
        captured_at: iso(src.time)
      },
      template: {
        is_template: q.template ?? null,
        options: optionsRaw,
        ...(Object.keys(optsByLang).length > 1 ? { options_by_language: optsByLang } : {}),
        variables_used: Object.fromEntries(Object.entries(languages).map(([k, v]) => [k, v.variables_used]))
      },
      images: collectImages(languages),
      preview,
      theory: stripPersonal(theory),
      raw: {
        note: "Исходные GraphQL-операции без персональных данных (audit, approver, username).",
        graphql_operations: [
          rawOp(src, "question"),
          ...(topicRec ? [rawOp(topicRec, "topic")] : []),
          ...Object.values(lastRender).map((r) => rawOp(r, "preview")),
          ...theoryRecs.map(({ kind, rec }) => rawOp(rec, kind)),
          ...related.filter((r) => !renderOf(r)).map((r) => rawOp(r, "related"))
        ]
      },
      meta: {
        exported_at: now,
        exporter: options.exporter || "TestBor Inspector",
        page_url: currentTab ? currentTab.url ?? null : null,
        identified_by: identifiedBy,
        notation: { variable: "{{name}}", formula: "⟦...⟧ (линейная запись MathML)", image: "[img]",
          answer_field: "{{response}}" },
        warnings
      }
    };
    doc.meta.checklist = checklist(doc);
    const slim = options.keepBlobs ? doc : stripBlobs(doc); // keepBlobs: «HTML 1:1», ничего не вырезаем
    return { task: slim, summary: summarize(slim) };
  } catch (e) {
    if (e instanceof TaskExportError) throw e;
    throw new TaskExportError("EXTRACTION_FAILED", String(e && e.stack || e), e);
  }
}

export function summarize(doc) {
  const langs = ["uz", "ru", ...Object.keys(doc.other_languages)].filter((k) => (doc[k] ?? doc.other_languages[k]) != null)
    .map((k) => k.toUpperCase());
  const versions = [doc.uz, doc.ru, ...Object.values(doc.other_languages)].filter(Boolean);
  return {
    questionId: doc.task.id,
    languages: langs,
    parameters: doc.template.options.length,
    choices: Math.max(0, ...versions.map((v) => v.choices.length)),
    checklist: doc.meta.checklist,
    warnings: doc.meta.warnings
  };
}

export function downloadFileName(doc) {
  const id = doc && doc.task && doc.task.id;
  return id != null ? `testbor_${id}.json` : "testbor_task.json";
}

/** Keep only captured entries that can matter for the export (for the small always-on buffer). */
export function isTaskRelevantEntry(entry) {
  if (!entry || typeof entry.url !== "string" || !entry.url.includes(GRAPHQL_PATH)) return false;
  const body = typeof entry.responseBody === "string" ? entry.responseBody : "";
  return /"(getQuestion|getTopic|renderTemplate|getRemember|getExample)"\s*:/.test(body);
}
