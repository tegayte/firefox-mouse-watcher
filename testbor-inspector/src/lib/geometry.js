// lib/geometry.js
// Новый геометрический редактор TestBor (вместо GeoGebra):
//   <img src="https://cdn.testbor.com/…" alt="Geometry" data-geometry-scene="base64:<JSON сцены>">
// В JSON — объекты (text с content, точки, отрезки, прямые, image с подложкой webp в base64).
// Превью (renderTemplate) отдаёт рисунок уже отрисованным: <img src="data:image/svg+xml;base64,…">.
//
// Для копии «для ИИ» тяжёлое содержимое заменяется коротким маркером со списком текстов
// (их нужно переводить и проверять), для копии «HTML 1:1» не трогается ничего.
// Чистые функции + liteBody (async из-за распаковки GeoGebra). Без chrome.* и DOM.

import { replaceGgbBlobs } from "./ggb.js";

export const GEO_MARK = "GEOTEXTS:";
export const SVG_MARK = "SVGTEXTS:";

function b64ToUtf8(b64) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(u);
}

/** "base64:…" или голый base64 -> объект сцены, либо null. */
export function decodeScene(value) {
  if (typeof value !== "string") return null;
  const b64 = value.startsWith("base64:") ? value.slice(7) : value;
  try { return JSON.parse(b64ToUtf8(b64)); } catch { return null; }
}

const POINT_TYPES = /point/;

/**
 * Сцена -> { texts: [[id, текст]], points: [id], objects: {тип: число}, images: число }.
 * Подписи точек — это их id (A, B, C); скрытые служебные объекты (оси) пропускаются.
 */
export function sceneSummary(scene) {
  const out = { texts: [], points: [], objects: {}, images: 0 };
  const objs = scene && scene.model && Array.isArray(scene.model.objects) ? scene.model.objects : [];
  for (const o of objs) {
    const d = (o && o.def) || {};
    const type = d.type || "?";
    if (o.hidden) continue;
    out.objects[type] = (out.objects[type] || 0) + 1;
    if (type === "text" && typeof d.content === "string" && d.content.trim()) out.texts.push([o.id, d.content.trim()]);
    else if (type === "image") out.images++;
    else if (POINT_TYPES.test(type) && o.id) out.points.push(o.id);
    if (typeof o.label === "string" && o.label.trim()) out.texts.push([`${o.id} (подпись)`, o.label.trim()]);
    if (typeof d.label === "string" && d.label.trim()) out.texts.push([`${o.id} (подпись)`, d.label.trim()]);
  }
  return out;
}

export function formatScene(s) {
  if (!s) return "сцена не прочитана";
  const parts = [];
  if (s.texts.length) parts.push(s.texts.map(([id, t]) => `${id} = ${t}`).join("; "));
  if (s.points.length) parts.push(`точки: ${s.points.join(", ")}`);
  if (s.images) parts.push(s.images === 1 ? "картинка-подложка" : `картинок-подложек: ${s.images}`);
  return parts.length ? parts.join(" · ") : "без текстов";
}

// ---- SVG (отрисованный рисунок в превью) -------------------------------------------------

const XML_ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return XML_ENT[e.toLowerCase()] ?? m;
});

/**
 * Тексты из SVG: <text>/<tspan>, текст внутри <foreignObject>, и формулы MathJax-SVG
 * (у глифов есть data-c — код символа в hex; одна формула = один <g data-mml-node="math">).
 */
export function svgTexts(svg) {
  if (typeof svg !== "string") return [];
  const out = [];
  for (const m of svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)) {
    const t = unxml(m[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (t) out.push(t);
  }
  for (const m of svg.matchAll(/<foreignObject\b[^>]*>([\s\S]*?)<\/foreignObject>/gi)) {
    const t = unxml(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (t) out.push(t);
  }
  const mathParts = svg.split(/<g\b[^>]*data-mml-node="math"[^>]*>/i).slice(1);
  for (const part of mathParts) {
    const chars = [...part.matchAll(/data-c="([0-9A-Fa-f]+)"/g)].map((m) => {
      const cp = parseInt(m[1], 16);
      // математические курсивные буквы MathJax (U+1D44E…) -> обычные латинские
      if (cp >= 0x1d434 && cp <= 0x1d467) return String.fromCharCode((cp - 0x1d434 < 26 ? 65 : 71) + (cp - 0x1d434));
      return String.fromCodePoint(cp);
    }).join("");
    if (chars.trim()) out.push(chars.trim());
  }
  return out;
}

// ---- маркеры ----------------------------------------------------------------------------

const enc = (mark, obj) => mark + encodeURIComponent(JSON.stringify(obj)).replace(/'/g, "%27");
function dec(mark, v) {
  if (typeof v !== "string" || !v.startsWith(mark)) return null;
  try { return JSON.parse(decodeURIComponent(v.slice(mark.length))); } catch { return null; }
}
export const decodeGeoMarker = (v) => dec(GEO_MARK, v);
export const decodeSvgMarker = (v) => dec(SVG_MARK, v);
export const formatSvg = (texts) => (texts && texts.length ? texts.join("; ") : "текстов нет");

// В теле ответа (JSON-строка) кавычки атрибутов экранированы: data-geometry-scene=\"base64:…\"
const SCENE_RE = /(data-geometry-scene\s*=\s*\\?["'])base64:([A-Za-z0-9+/=]+)/g;
const SVG_URI_RE = /data:image\/svg\+xml;base64,([A-Za-z0-9+/=]{100,})/g;

/** Сжимает строку (тело ответа или HTML): сцены и SVG -> маркеры с текстами. */
export function liteGeometry(str) {
  if (typeof str !== "string") return str;
  let out = str;
  if (out.includes("data-geometry-scene")) {
    out = out.replace(SCENE_RE, (m, head, b64) => {
      const scene = decodeScene(b64);
      return head + enc(GEO_MARK, scene ? sceneSummary(scene) : null);
    });
  }
  if (out.includes("data:image/svg+xml;base64,")) {
    out = out.replace(SVG_URI_RE, (m, b64) => {
      let texts = [];
      try { texts = svgTexts(b64ToUtf8(b64)); } catch { /* не SVG — просто маркер */ }
      return enc(SVG_MARK, texts);
    });
  }
  return out;
}

/** Полная «лёгкая» версия тела ответа: GeoGebra (legacy) + геометрия + SVG. */
export async function liteBody(str, ggbCache) {
  if (typeof str !== "string") return str;
  return liteGeometry(await replaceGgbBlobs(str, ggbCache));
}
