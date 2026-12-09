// GeoGebra внутри задания: <img alt="geogebra" data-xml="…base64 ZIP…">. В архиве geogebra.xml; из него берём
// только тексты, которые нужно переводить (текстовые объекты и подписи). Сам base64 (мегабайты) в копию не идёт.
// Без внешних библиотек: ZIP разбираем вручную, распаковка — встроенный DecompressionStream.

const DATA_XML_RE = /(data-xml\s*=\s*\\?["'])([A-Za-z0-9+/=]{200,})/g;
const MARK = "GGBTEXTS:";

function b64ToBytes(b64) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw");
  const w = ds.writable.getWriter();
  w.write(bytes); w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

/** Достаёт файл из ZIP по имени (через центральный каталог — размеры в локальных заголовках бывают нулевыми). */
async function zipFile(u8, wanted) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) return null;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    if (name === wanted) {
      const ln = dv.getUint16(lho + 26, true), lx = dv.getUint16(lho + 28, true);
      const data = u8.subarray(lho + 30 + ln + lx, lho + 30 + ln + lx + csize);
      return method === 0 ? data : method === 8 ? inflateRaw(data) : null;
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}

const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, "&");

/** geogebra.xml -> [[метка, текст], ...] — текстовые объекты и подписи (caption). */
export function ggbTextsFromXml(xml) {
  const exps = new Map();
  for (const m of xml.matchAll(/<expression label="([^"]*)" exp="([^"]*)"/g)) exps.set(unxml(m[1]), unxml(m[2]));
  const out = [];
  for (const m of xml.matchAll(/<element type="(\w+)" label="([^"]*)"[^>]*>([\s\S]*?)<\/element>/g)) {
    const label = unxml(m[2]);
    if (m[1] === "text" && exps.has(label)) {
      let t = exps.get(label);
      if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
      out.push([label, t]);
    }
    const cap = m[3].match(/<caption val="([^"]*)"/);
    if (cap && unxml(cap[1])) out.push([`${label} (подпись)`, unxml(cap[1])]);
  }
  return out;
}

export async function ggbTexts(b64) {
  const u8 = b64ToBytes(b64);
  const f = await zipFile(u8, "geogebra.xml");
  if (!f) return null;
  return ggbTextsFromXml(new TextDecoder().decode(f));
}

export const encodeTexts = (pairs) => MARK + encodeURIComponent(JSON.stringify(pairs)).replace(/'/g, "%27");
export function decodeMarker(v) {
  if (typeof v !== "string" || !v.startsWith(MARK)) return null;
  try { return JSON.parse(decodeURIComponent(v.slice(MARK.length))); } catch { return null; }
}
export const formatTexts = (pairs) => (pairs.length ? pairs.map(([l, t]) => `${l} = ${t}`).join("; ") : "текстов нет");

/** В строке (тело ответа) заменяет base64 GeoGebra на короткий маркер с текстами. */
export async function replaceGgbBlobs(str, cache = new Map()) {
  if (typeof str !== "string" || !str.includes("data-xml")) return str;
  const found = [...str.matchAll(DATA_XML_RE)];
  if (!found.length) return str;
  const repl = new Map();
  for (const m of found) {
    const b64 = m[2];
    const key = `${b64.length}:${b64.slice(0, 80)}:${b64.slice(-80)}`;
    if (!cache.has(key)) {
      try { const t = await ggbTexts(b64); cache.set(key, t ? encodeTexts(t) : null); } catch { cache.set(key, null); }
    }
    repl.set(b64, cache.get(key));
  }
  return str.replace(DATA_XML_RE, (m, head, b64) => (repl.get(b64) ? head + repl.get(b64) : m));
}

// ---- галочка «+ GeoGebra» снята: рисунки не копируем ----
// Рисунок находится сам: <img> с data-xml (GeoGebra), data-geometry-scene (редактор геометрии TestBor,
// alt="Geometry") или alt="geogebra"/"Geometry". В таком теге base64 в data-xml, data-geometry-scene и
// src="data:…;base64,…" заменяется заглушкой; сам тег (alt, width, height, style) и весь HTML вокруг
// остаются — рамка задания та же, только без рисунка. Ссылки на CDN (src="https://…") не трогаются.
// Заглушку `[ggb removed]` узнаёт проверка «Вставить в редактор» и не даёт затереть ею настоящий рисунок.
export const GGB_PLACEHOLDER = "[ggb removed]";
const GGB_DATA_XML_RE = /(data-xml\s*=\s*\\?["'])(?:[A-Za-z0-9+/=]{200,}|GGBTEXTS:[^"'\\]*)/g;
const GEO_SCENE_RE = /(data-geometry-scene\s*=\s*\\?["'])(?:base64:[A-Za-z0-9+/=]{200,}|GEOTEXTS:[^"'\\]*)/g;
const IMG_TAG_RE = /<img\b[^>]*>/gi;
const IMG_DATA_URI_RE = /data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+|SVGTEXTS:[^"'\\]*/g;
const DRAWING_TAG_RE = /\b(data-xml|data-geometry-scene)\s*=|\balt\s*=\s*\\?["']?(geogebra|geometry)\b/i;

function dropGgbString(s, stat) {
  if (typeof s !== "string" || !/data-xml|data-geometry-scene|geogebra|geometry/i.test(s)) return s;
  const n0 = s.length;
  const out = s
    .replace(IMG_TAG_RE, (tag) => {
      if (!DRAWING_TAG_RE.test(tag)) return tag;
      stat.count++;
      return tag
        .replace(/(\b(?:data-xml|data-geometry-scene)\s*=\s*)(["'])[^"']*\2/gi, (m, head, q) => `${head}${q}${GGB_PLACEHOLDER}${q}`)
        .replace(IMG_DATA_URI_RE, GGB_PLACEHOLDER);
    })
    // data-xml / data-geometry-scene вне <img> или в экранированном JSON (\"…\") — тоже заглушка
    .replace(GGB_DATA_XML_RE, (m, head) => head + GGB_PLACEHOLDER)
    .replace(GEO_SCENE_RE, (m, head) => head + GGB_PLACEHOLDER);
  stat.chars += n0 - out.length;
  return out;
}

/** Глубокая копия значения (документ задания), в которой все рисунки GeoGebra заменены заглушкой. */
export function dropGgb(value, stat = { count: 0, chars: 0 }) {
  if (typeof value === "string") return dropGgbString(value, stat);
  if (Array.isArray(value)) return value.map((v) => dropGgb(v, stat));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = dropGgb(v, stat);
    return out;
  }
  return value;
}
