// lib/redact.js
// Общая логика маскирования чувствительных данных.
// Используется background.js (как ES-модуль). Контент-скрипты дублируют
// упрощённую версию этой логики локально, т.к. content_scripts в MV3
// не поддерживают импорт ES-модулей в MAIN world без сборщика.

export const SENSITIVE_KEY_PATTERN =
  /token|authorization|auth|cookie|session|password|secret|api[_-]?key|jwt|bearer/i;

// Похоже на JWT: xxxxx.yyyyy.zzzzz (base64url частями)
export const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

export function isSensitiveKey(key) {
  if (!key) return false;
  return SENSITIVE_KEY_PATTERN.test(String(key));
}

export function redactHeaders(headersObj) {
  if (!headersObj) return headersObj;
  const out = {};
  for (const [k, v] of Object.entries(headersObj)) {
    out[k] = isSensitiveKey(k) ? "[REDACTED]" : v;
  }
  return out;
}

// Грубая маскировка JSON/текстовых тел запросов/ответов:
// - значения ключей, похожих на чувствительные
// - любые JWT-подобные строки, даже если ключ не распознан
export function redactBodyText(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  try {
    out = out.replace(
      /"([^"]*)"\s*:\s*"([^"]*)"/g,
      (match, key, val) => (isSensitiveKey(key) ? `"${key}":"[REDACTED]"` : match)
    );
  } catch (e) {
    // если regex по какой-то причине не сработал — не роняем сбор данных
  }
  out = out.replace(JWT_PATTERN, "[REDACTED_JWT]");
  return out;
}

// Встроенные бинарники (GeoGebra data-xml, data:...;base64) — не текст задания; одно сохранение
// с такой картинкой весит 2–3 МБ, и дамп раздувается до десятков МБ.
const DATA_XML_RE = /(data-xml\s*=\s*\\?["'])[A-Za-z0-9+/=]{200,}/g;
const DATA_URI_RE = /data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=]{200,}/g;
export function stripBlobs(text) {
  if (typeof text !== "string" || text.length < 200) return text;
  return text
    .replace(DATA_XML_RE, (m, head) => `${head}[ggb removed: ${m.length - head.length} chars]`)
    .replace(DATA_URI_RE, (m, mime) => `[${mime} removed: ${m.length} chars]`);
}

export function redactCookieMeta(cookie) {
  // Значение cookie никогда не сохраняем, только метаданные.
  return {
    name: cookie.name,
    domain: cookie.domain,
    path: cookie.path,
    secure: !!cookie.secure,
    httpOnly: !!cookie.httpOnly,
    sameSite: cookie.sameSite || null,
    value: "[REDACTED]"
  };
}
