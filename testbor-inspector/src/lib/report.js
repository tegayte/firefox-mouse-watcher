// lib/report.js
// Эвристический генератор architecture-report.json на основе собранных данных.
// Это ПЕРВОЕ приближение — цель не "точно определить архитектуру", а дать
// быструю карту для дальнейшего ручного разбора network.json / responses/*.json.

const FRAMEWORK_HINTS = [
  { test: (s) => /_next\/static\//.test(s), label: "Next.js (обнаружены пути /_next/static/)" },
  { test: (s) => /__NEXT_DATA__/.test(s), label: "Next.js (window.__NEXT_DATA__)" },
  { test: (s) => /react-dom|react\.development|react\.production/.test(s), label: "React" },
  { test: (s) => /vue(\.runtime)?\.(esm|global)/.test(s), label: "Vue" },
  { test: (s) => /tinymce/i.test(s), label: "TinyMCE" },
  { test: (s) => /wiris|mathtype/i.test(s), label: "WIRIS / MathType" },
  { test: (s) => /katex/i.test(s), label: "KaTeX" },
  { test: (s) => /mathjax/i.test(s), label: "MathJax" },
  { test: (s) => /graphql/i.test(s), label: "GraphQL" }
];

function detectFrameworks(webRequestLog, pageHookLog, scripts) {
  const found = new Set();
  const haystacks = [];
  (scripts || []).forEach((s) => haystacks.push(s.src || ""));
  (webRequestLog || []).forEach((r) => haystacks.push(r.url || ""));
  (pageHookLog || []).forEach((r) => haystacks.push(r.url || ""));
  if (scripts && scripts.some((s) => s.hasNextData)) haystacks.push("__NEXT_DATA__");

  for (const h of haystacks) {
    for (const hint of FRAMEWORK_HINTS) {
      if (hint.test(h)) found.add(hint.label);
    }
  }
  return Array.from(found);
}

function groupEndpoints(webRequestLog, pageHookLog) {
  const all = [
    ...(webRequestLog || []).map((r) => ({ ...r, source: "webRequest" })),
    ...(pageHookLog || []).map((r) => ({ ...r, source: "pageHook" }))
  ];
  const byPath = new Map();
  for (const r of all) {
    let path = r.url;
    try {
      const u = new URL(r.url);
      path = u.pathname;
    } catch (e) {
      // оставляем как есть
    }
    let gqlOp = null;
    try {
      const b = typeof r.requestBody === "string" ? JSON.parse(r.requestBody) : null;
      gqlOp = (r.graphql && r.graphql.operationName) || (b && b.operationName) || null;
    } catch (e) {
      gqlOp = r.graphql && r.graphql.operationName;
    }
    if (gqlOp) path = `${path} :: ${gqlOp}`;
    const key = `${r.method || "GET"} ${path}`;
    if (!byPath.has(key)) {
      byPath.set(key, {
        method: r.method || "GET",
        path,
        count: 0,
        statuses: new Set(),
        sampleUrl: r.url,
        hasRequestBody: false,
        hasResponseBody: false
      });
    }
    const entry = byPath.get(key);
    entry.count += 1;
    if (r.status) entry.statuses.add(r.status);
    if (r.requestBody) entry.hasRequestBody = true;
    if (r.responseBody) entry.hasResponseBody = true;
  }
  return Array.from(byPath.values()).map((e) => ({
    ...e,
    statuses: Array.from(e.statuses)
  }));
}

function detectEntities(pageHookLog) {
  const KEYWORDS = [
    "dataSource", "data_source", "subject", "category", "topic", "task",
    "question", "template", "parameter", "language", "answer", "option",
    "explanation", "example", "preview", "inputKey", "input_key"
  ];
  const found = new Set();
  for (const r of pageHookLog || []) {
    const blob = `${r.requestBody || ""} ${r.responseBody || ""}`;
    for (const kw of KEYWORDS) {
      if (blob.toLowerCase().includes(kw.toLowerCase())) found.add(kw);
    }
  }
  return Array.from(found);
}

function detectDomains(webRequestLog, pageHookLog) {
  const domains = new Set();
  [...(webRequestLog || []), ...(pageHookLog || [])].forEach((r) => {
    try {
      domains.add(new URL(r.url).origin);
    } catch (e) {
      /* ignore */
    }
  });
  return Array.from(domains);
}

export function buildArchitectureReport(data) {
  const { webRequestLog, pageHookLog, scripts, actions, pages, storageSnapshots, notes } = data;

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalWebRequestEntries: (webRequestLog || []).length,
      totalPageHookEntries: (pageHookLog || []).length,
      totalActions: (actions || []).length,
      totalPageSnapshots: (pages || []).length
    },
    detectedDomains: detectDomains(webRequestLog, pageHookLog),
    detectedFrameworksAndLibs: detectFrameworks(webRequestLog, pageHookLog, scripts),
    detectedEntities: detectEntities(pageHookLog),
    endpoints: groupEndpoints(webRequestLog, pageHookLog).sort((a, b) => b.count - a.count),
    storageKeysSeen: (storageSnapshots || []).flatMap((s) =>
      [
        ...(s.localStorage || []).map((k) => `localStorage:${k.key}`),
        ...(s.sessionStorage || []).map((k) => `sessionStorage:${k.key}`),
        ...(s.indexedDB || []).map((db) => `indexedDB:${db.name}`)
      ]
    ),
    limitationsAndNotes: [
      "Response body для запросов, инициированных НЕ через fetch/XHR (например обычные <img>, <link>, редиректы верхнего уровня), не захватывается — MV3 webRequest API не даёт доступа к телу ответа.",
      "httpOnly cookie и их значения принципиально не читаются ни из webRequest, ни из document.cookie — это ограничение браузера, не наше решение.",
      "Для IndexedDB сохраняются только имена баз/хранилищ, не содержимое записей.",
      "Source map определяются только по заголовкам ответа (SourceMap/X-SourceMap), активный запрос *.map не выполняется, чтобы не плодить лишний трафик.",
      "Сопоставление webRequest-записи и pageHook-записи (с телом) — эвристическое, по URL+методу+близости времени, а не по общему id (Chrome его не даёт).",
      ...(notes || [])
    ]
  };
}
