// lib/htmlText.js
// TestBor HTML (TinyMCE + MathType MathML) -> readable text. No DOM needed,
// so it runs the same in the extension and in `node --test`.
//
// Notation in the result:
//   {{a}}   template variable (from plain text or from MathML, both editor versions)
//   ⟦...⟧   a formula, linearised: ⟦{{a}}+{{b}}={{c}}⟧, column arithmetic «в столбик» -> ⟦A - a=g⟧
//   [img]   an image (URLs are returned separately)
// Nothing is rendered or substituted: the template stays a template.
//   [Геометрия: …]  picture of the new geometry editor: its texts and points (lib/geometry.js)
//   [рисунок: …]    rendered SVG from a preview: the texts drawn on it

import { decodeGeoMarker, decodeSvgMarker, formatScene, formatSvg } from "./geometry.js";

const VOID = new Set(["br", "img", "col", "hr", "input", "meta", "link", "source", "wbr", "area", "base", "mspace", "none", "mprescripts"]);
const BLOCK = new Set(["p", "td", "th", "li", "div", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "br", "blockquote", "pre"]);
const MO_MAP = { "·": "*", "⋅": "*", "×": "*", "∙": "*", "−": "-", "–": "-", "—": "-", "÷": ":", "∶": ":",
  "≤": "<=", "≥": ">=", "≠": "!=", "⁢": "", "⁡": "", "⁣": "" };

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", mdash: "—", ndash: "–",
  laquo: "«", raquo: "»", hellip: "…", times: "×", middot: "·", minus: "−", le: "≤", ge: "≥", ne: "≠",
  deg: "°", sup2: "²", sup3: "³", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", shy: "" };

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

// ---- tiny tolerant HTML/XML tree builder ------------------------------------------------

const TOKEN_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/\s*([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|[^<]+|</g;
const ATTR_RE = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

export function parseHtml(src) {
  const root = { name: "#root", attrs: {}, children: [] };
  const stack = [root];
  if (!src) return root;
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(src))) {
    const tok = m[0];
    const top = stack[stack.length - 1];
    if (tok.startsWith("<!--") || tok.startsWith("<![CDATA[")) continue;
    if (m[1]) { // closing tag: pop up to the matching element (tolerates bad nesting)
      const name = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === name) { stack.length = i; break; }
      }
      continue;
    }
    if (m[2]) {
      const name = m[2].toLowerCase();
      const attrs = {};
      let a;
      ATTR_RE.lastIndex = 0;
      while ((a = ATTR_RE.exec(m[3] || ""))) attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
      const node = { name, attrs, children: [] };
      top.children.push(node);
      if (!m[4] && !VOID.has(name)) stack.push(node);
      continue;
    }
    top.children.push({ text: decodeEntities(tok) });
  }
  return root;
}

function textOf(n) {
  if (n.text !== undefined) return n.text;
  return n.children.map(textOf).join("");
}

function kids(n) {
  return n.children.filter((c) => !(c.text !== undefined && !c.text.trim()));
}

// ---- MathML -> linear text ----------------------------------------------------------------

export function mathLinear(n) {
  if (n.text !== undefined) return n.text.trim();
  const k = kids(n);
  switch (n.name) {
    case "mfenced": {
      const open = n.attrs.open ?? "(", close = n.attrs.close ?? ")";
      return `${open}${k.map(mathLinear).join("")}${close}`;
    }
    case "mfrac": {
      if (k.length === 2) {
        const hasTable = (x) => x.name === "mtable" || (x.children || []).some(hasTable);
        if (hasTable(k[0])) { // column arithmetic: rows above the bar, result below
          const top = mathLinear(k[0]).replace(/ ; /g, " ");
          const bottom = mathLinear(k[1]).trim() || "?";
          return `${top}=${bottom}`;
        }
        return `(${mathLinear(k[0])})/(${mathLinear(k[1])})`;
      }
      break;
    }
    case "msup":
      if (k.length === 2) {
        const exp = mathLinear(k[1]);
        // «Yo'q» typed in the formula editor: the apostrophe becomes a superscript
        if (["'", "′", "’", "ʼ"].includes(exp)) return `${mathLinear(k[0])}'`;
        return `(${mathLinear(k[0])})^(${exp})`;
      }
      break;
    case "msub":
      if (k.length === 2) return `${mathLinear(k[0])}_${mathLinear(k[1])}`;
      break;
    case "msqrt":
      return `sqrt(${k.map(mathLinear).join("")})`;
    case "mroot":
      if (k.length === 2) return `root(${mathLinear(k[0])},${mathLinear(k[1])})`;
      break;
    case "mtable":
      return k.filter((r) => r.name === "mtr")
        .map((r) => kids(r).filter((c) => c.name === "mtd").map((td) => kids(td).map(mathLinear).join(" ")).filter(Boolean).join(" "))
        .filter(Boolean).join(" ; ");
    case "mo": {
      const t = textOf(n);
      return MO_MAP[t] ?? t;
    }
    case "mn": case "mi": case "mtext": case "ms":
      return textOf(n);
    case "mspace":
      return " ";
    default:
      break;
  }
  return k.map(mathLinear).join("");
}

export function tidyMath(s) {
  return s.replace(/\{\s*\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\s*\}/g, "{{$1}}").replace(/\s+/g, " ").trim();
}

// ---- HTML -> segments --------------------------------------------------------------------

export function htmlToText(src) {
  const root = parseHtml(src);
  const segments = [];
  const images = [];
  let buf = [];
  const flush = () => {
    const t = buf.join("").replace(/\s+/g, " ").replace(/⟧ ([.,;:!?])/g, "⟧$1").trim();
    buf = [];
    if (t && t !== "[img]") segments.push(t);
  };
  const walk = (n) => {
    for (const c of n.children) {
      if (c.text !== undefined) { buf.push(c.text); continue; }
      if (c.name === "math") {
        const lin = tidyMath(mathLinear(c));
        buf.push(lin ? ` ⟦${lin}⟧ ` : " ");
        continue;
      }
      if (c.name === "img") {
        const geo = decodeGeoMarker(c.attrs["data-geometry-scene"]);
        const svg = decodeSvgMarker(c.attrs.src);
        if (c.attrs.src && !svg && !/^\[/.test(c.attrs.src)) images.push(c.attrs.src);
        if (geo) buf.push(` [Геометрия: ${formatScene(geo)}] `);
        else if (svg) buf.push(` [рисунок: ${formatSvg(svg)}] `);
        else buf.push(" [img] ");
        continue;
      }
      if (c.name === "script" || c.name === "style" || c.name === "audio" || c.name === "video") continue;
      if (BLOCK.has(c.name)) { flush(); walk(c); flush(); } else walk(c);
    }
  };
  walk(root);
  flush();
  return { text: segments.join("\n"), segments, images };
}

/** TTS fragments: every <audio> with what it says (data-text), its language and voice. HTML is not changed. */
export function audioIn(src) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children || []) {
      if (c.name === "audio") {
        out.push({ tts_language: c.attrs["data-language"] ?? null, voice: c.attrs["data-voice"] ?? null,
          text: c.attrs["data-text"] ?? null });
      }
      if (c.children) walk(c);
    }
  };
  walk(parseHtml(src));
  return out;
}

export const VAR_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g;

export function variablesIn(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(VAR_RE)) if (m[1] !== "response") out.add(m[1]);
  return [...out];
}
