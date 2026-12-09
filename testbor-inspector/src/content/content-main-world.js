// content/content-main-world.js
// Выполняется в MAIN world (в контексте самой страницы), т.к. это единственный
// надёжный способ прочитать тело fetch/XHR ответа — chrome.webRequest в MV3
// такой возможности не даёт ни для одного типа расширений.
//
// MAIN world не имеет доступа к chrome.runtime, поэтому все данные уходят
// через window.postMessage в isolated world (content-isolated.js), который
// уже пересылает их в background.
(function () {
  if (window.__testborInspectorInstalled) return;
  window.__testborInspectorInstalled = true;

  const MAX_BODY_CHARS = 200000;
  // Ответы TestBor с данными задания сохраняются целиком до этого предела: getQuestion с
  // картинками GeoGebra (img data-xml, base64) бывает больше 200 000 символов (383560, 51924),
  // и обрезанный JSON нельзя экспортировать. Должен быть меньше бюджета буфера в background.js
  // (TASK_BUFFER_BUDGET_BYTES), иначе ответ не переживёт выгрузку service worker.
  const TASK_BODY_MAX_CHARS = 3000000;
  // Те же ключи, что в isTaskRelevantEntry (lib/taskExtractor.js); MAIN world не импортирует модули.
  const TASK_DATA_RE = /"(getQuestion|getTopic|renderTemplate|getRemember|getExample)"\s*:/;
  const SENSITIVE_KEY_PATTERN =
    /token|authorization|auth|cookie|session|password|secret|api[_-]?key|jwt|bearer/i;
  const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

  function redactText(text) {
    if (typeof text !== "string" || !text) return text;
    let out = text.replace(
      /"([^"]*)"\s*:\s*"([^"]*)"/g,
      (m, k, v) => (SENSITIVE_KEY_PATTERN.test(k) ? `"${k}":"[REDACTED]"` : m)
    );
    out = out.replace(JWT_PATTERN, "[REDACTED_JWT]");
    return out;
  }

  function redactHeadersObj(h) {
    const out = {};
    for (const k in h) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? "[REDACTED]" : h[k];
    }
    return out;
  }

  function headersInitToObject(headersInit) {
    const out = {};
    if (!headersInit) return out;
    try {
      if (headersInit instanceof Headers) {
        headersInit.forEach((v, k) => (out[k] = v));
      } else if (Array.isArray(headersInit)) {
        headersInit.forEach(([k, v]) => (out[k] = v));
      } else {
        Object.assign(out, headersInit);
      }
    } catch (e) {
      /* ignore */
    }
    return out;
  }

  function isTaskResponse(url, text) {
    return typeof url === "string" && url.includes("api.testbor.com/core/graphql") && TASK_DATA_RE.test(text.slice(0, 2000));
  }

  // Встроенные картинки вырезаются ДО обрезки по длине: GeoGebra (img data-xml="…base64 .ggb…") и
  // отрисованный рисунок (data:image/svg+xml;base64,…) — не текст задания. На 386754 превью весит
  // 3,3 МБ (два SVG по 1,65 МБ), не помещалось в TASK_BODY_MAX_CHARS, обрезалось и переставало быть
  // JSON — экспорт падал. Ссылки на CDN (src) остаются. Та же замена — stripBlobs в lib/taskExtractor.js.
  const DATA_XML_RE = /(data-xml\s*=\s*\\?["'])[A-Za-z0-9+/=]{200,}/g;
  const DATA_URI_RE = /data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=]{200,}/g;

  function stripBlobs(text) {
    if (typeof text !== "string" || text.length < 200) return text;
    return text
      .replace(DATA_XML_RE, (m, head) => `${head}[ggb removed: ${m.length - head.length} chars]`)
      .replace(DATA_URI_RE, (m, mime) => `[${mime} removed: ${m.length} chars]`);
  }

  // GeoGebra: перед вырезанием base64 достаём тексты для перевода из geogebra.xml внутри архива и кладём их
  // в data-xml как «GGBTEXTS:…» (короткий маркер). Копия lib/ggb.js (здесь нет модулей).
  const GGB_RE = /(data-xml\s*=\\?["'])([A-Za-z0-9+/=]{200,})/g;
  const ggbCache = new Map();
  function ggbBytes(b64) { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  async function ggbInflate(bytes) {
    const ds = new DecompressionStream("deflate-raw"); const w = ds.writable.getWriter(); w.write(bytes); w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }
  async function ggbZipFile(u8, wanted) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) return null;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      if (name === wanted) {
        const ln = dv.getUint16(lho + 26, true), lx = dv.getUint16(lho + 28, true);
        const data = u8.subarray(lho + 30 + ln + lx, lho + 30 + ln + lx + csize);
        return method === 0 ? data : method === 8 ? ggbInflate(data) : null;
      }
      p += 46 + nlen + xlen + clen;
    }
    return null;
  }
  const ggbUnxml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, "&");
  function ggbTextsFromXml(xml) {
    const exps = new Map();
    for (const m of xml.matchAll(/<expression label="([^"]*)" exp="([^"]*)"/g)) exps.set(ggbUnxml(m[1]), ggbUnxml(m[2]));
    const out = [];
    for (const m of xml.matchAll(/<element type="(\w+)" label="([^"]*)"[^>]*>([\s\S]*?)<\/element>/g)) {
      const label = ggbUnxml(m[2]);
      if (m[1] === "text" && exps.has(label)) {
        let t = exps.get(label);
        if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
        out.push([label, t]);
      }
      const cap = m[3].match(/<caption val="([^"]*)"/);
      if (cap && ggbUnxml(cap[1])) out.push([label + " (подпись)", ggbUnxml(cap[1])]);
    }
    return out;
  }
  async function ggbReplace(text) {
    if (typeof text !== "string" || !text.includes("data-xml") || typeof DecompressionStream === "undefined") return text;
    const found = [...text.matchAll(GGB_RE)];
    if (!found.length) return text;
    const repl = new Map();
    for (const m of found) {
      const b64 = m[2];
      const key = b64.length + ":" + b64.slice(0, 80) + ":" + b64.slice(-80);
      if (!ggbCache.has(key)) {
        try {
          const f = await ggbZipFile(ggbBytes(b64), "geogebra.xml");
          ggbCache.set(key, f ? "GGBTEXTS:" + encodeURIComponent(JSON.stringify(ggbTextsFromXml(new TextDecoder().decode(f)))).replace(/'/g, "%27") : null);
        } catch (e) { ggbCache.set(key, null); }
      }
      repl.set(b64, ggbCache.get(key));
    }
    return text.replace(GGB_RE, (m, head, b64) => (repl.get(b64) ? head + repl.get(b64) : m));
  }

  function truncate(text, url) {
    if (typeof text !== "string") return text;
    const max = isTaskResponse(url, text) ? TASK_BODY_MAX_CHARS : MAX_BODY_CHARS;
    return text.length > max ? text.slice(0, max) + "...[truncated]" : text;
  }

  // Тело ответа для журнала. Ответ с данными задания сохраняется КАК ЕСТЬ (сцены нового
  // геометрического редактора, SVG превью, base64-картинки) — из него собирается «HTML 1:1».
  // Лёгкую версию для ИИ (тексты вместо base64) делает background: lib/geometry.js → liteBody.
  // Только если такой ответ не помещается в TASK_BODY_MAX_CHARS, вырезаем встроенное, как раньше.
  async function captureBody(text, url) {
    if (typeof text !== "string") return text;
    if (isTaskResponse(url, text) && text.length <= TASK_BODY_MAX_CHARS) return redactText(text);
    return truncate(redactText(stripBlobs(await ggbReplace(text))), url);
  }


  // ---- v0.2: нормализация URL и описание тел запросов ----
  function resolveUrl(input) {
    try {
      if (typeof input === "string") return new URL(input, location.href).href;
      if (typeof URL !== "undefined" && input instanceof URL) return input.href;
      if (input && input.url) return new URL(input.url, location.href).href;
    } catch (e) {
      /* fallthrough */
    }
    return typeof input === "string" ? input : null;
  }

  // Описание тела без содержимого файлов: для FormData — только имена полей,
  // имена/тип/размер файлов; для текста — сам текст (после redact).
  function describeBody(body) {
    if (body == null) return null;
    try {
      if (typeof body === "string") return truncate(redactText(stripBlobs(body)), null);
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        const fields = [];
        body.forEach((v, k) => {
          if (typeof File !== "undefined" && v instanceof File) {
            fields.push({ field: k, file: { name: v.name, type: v.type, size: v.size } });
          } else if (typeof Blob !== "undefined" && v instanceof Blob) {
            fields.push({ field: k, blob: { type: v.type, size: v.size } });
          } else {
            fields.push({ field: k, value: SENSITIVE_KEY_PATTERN.test(k) ? "[REDACTED]" : redactText(String(v)).slice(0, 500) });
          }
        });
        return { __type: "FormData", fields };
      }
      if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return truncate(redactText(stripBlobs(body.toString())), null);
      if (typeof Blob !== "undefined" && body instanceof Blob) return { __type: "Blob", type: body.type, size: body.size };
      if (body instanceof ArrayBuffer) return { __type: "ArrayBuffer", size: body.byteLength };
    } catch (e) {
      return "[error describing body]";
    }
    return "[non-text body, не захвачено]";
  }

  // GraphQL: вытащить operationName/тип из тела, чтобы группировать единый /graphql по операциям
  function graphqlInfo(bodyText) {
    if (typeof bodyText !== "string" || bodyText.charCodeAt(0) !== 123) return null;
    try {
      const j = JSON.parse(bodyText);
      const q = typeof j.query === "string" ? j.query : "";
      const m = q.match(/^\s*(query|mutation|subscription)\s+(\w+)?/);
      if (!q && !j.operationName) return null;
      return { operationName: j.operationName || (m && m[2]) || null, operationType: (m && m[1]) || null };
    } catch (e) {
      return null;
    }
  }

  function post(kind, entry) {
    try {
      window.postMessage({ __testborInspectorPage: true, kind, entry }, window.location.origin);
    } catch (e) {
      /* если postMessage упал — просто теряем это событие, не роняем страницу */
    }
  }

  // ---------------- параметры шаблона на всех языках ----------------
  // templateOptions приходят на языке заголовка Accept-Language. Страница задания грузит getQuestion
  // только на языке интерфейса сайта (ru), а параметры UZ/EN сайт запрашивает (GetTemplateOptions)
  // лишь когда в редакторе открывают «Параметры» на вкладке этого языка. Поэтому, увидев getQuestion
  // с templateOptions, сами делаем тот же запрос, что и сайт, для UZ и RU (и других языков задания, кроме EN)
  // с теми же заголовками авторизации. Запрос идёт через перехваченный fetch — ответ попадает в буфер
  // как обычный. Только чтение; каждый язык каждого задания — один раз за загрузку страницы.
  const TEMPLATE_OPTIONS_QUERY = `
  query GetTemplateOptions($questionId: BigInteger!) {
    getQuestion(questionId: $questionId) {
      templateOptions {
        doubleList
        stringList
        withSign
        id
        intList
        latex
        name
        repeatingContent
        type
        separator
        asInputKey
      }
    }
  }
`;
  const optionsRequested = new Set(); // "questionId|LANG"
  function prefetchTemplateOptions(url, init, reqBody, responseBody) {
    if (!/"getQuestion"\s*:/.test(responseBody) || !/"templateOptions"\s*:\s*\[/.test(responseBody)) return;
    if (typeof reqBody !== "string") return;
    let req;
    try { req = JSON.parse(reqBody); } catch (e) { return; }
    const qid = req && req.variables && req.variables.questionId;
    if (qid == null || !/^\d+$/.test(String(qid))) return;
    const headers = headersInitToObject(init && init.headers);
    let own = "";
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "accept-language") { own = String(headers[k]).slice(0, 2).toUpperCase(); delete headers[k]; }
    }
    if (own) optionsRequested.add(`${qid}|${own}`);
    const langs = new Set(["UZ", "RU"]);
    for (const m of responseBody.matchAll(/"language"\s*:\s*"([A-Za-z]{2})"/g)) langs.add(m[1].toUpperCase());
    langs.delete("EN"); // английский не нужен — его параметры не запрашиваем
    const todo = [...langs].filter((l) => !optionsRequested.has(`${qid}|${l}`));
    if (!todo.length) return;
    todo.forEach((l) => optionsRequested.add(`${qid}|${l}`));
    setTimeout(async () => {
      for (const lang of todo) {
        try {
          await window.fetch(url, {
            method: "POST",
            credentials: (init && init.credentials) || "same-origin",
            headers: { ...headers, "content-type": "application/json", "accept-language": lang },
            body: JSON.stringify({ query: TEMPLATE_OPTIONS_QUERY, variables: { questionId: Number(qid) }, operationName: "GetTemplateOptions" })
          });
        } catch (e) {
          optionsRequested.delete(`${qid}|${lang}`); // сеть упала — попробуем при следующем getQuestion
        }
      }
    }, 500);
  }

  // ---------------- fetch ----------------
  const originalFetch = window.fetch;
  window.fetch = async function (input, init) {
    const startTime = Date.now();
    const url = resolveUrl(input);
    const method = (init && init.method) || (input && input.method) || "GET";
    let reqBody = null;
    try {
      if (init && init.body != null) reqBody = describeBody(init.body);
      else if (input && typeof Request !== "undefined" && input instanceof Request && method !== "GET" && method !== "HEAD") {
        reqBody = describeBody(await input.clone().text());
      }
    } catch (e) {
      reqBody = "[error reading request body]";
    }

    let response;
    try {
      response = await originalFetch.apply(this, arguments);
    } catch (err) {
      post("network", {
        api: "fetch",
        url,
        method,
        requestHeaders: redactHeadersObj(headersInitToObject(init && init.headers)),
        requestBody: reqBody,
        graphql: graphqlInfo(reqBody),
        error: String(err),
        startTime,
        endTime: Date.now()
      });
      throw err;
    }

    let responseBody = null;
    try {
      const clone = response.clone();
      const ct = clone.headers.get("content-type") || "";
      if (/json|text|graphql|xml/i.test(ct)) {
        responseBody = await captureBody(await clone.text(), url);
      } else {
        responseBody = `[binary, content-type=${ct}, тело не захвачено]`;
      }
    } catch (e) {
      responseBody = `[не удалось прочитать тело ответа: ${e}]`;
    }

    try {
      if (typeof responseBody === "string" && response.ok) prefetchTemplateOptions(url, init, reqBody, responseBody);
    } catch (e) {
      /* дозапрос параметров — не критично */
    }

    post("network", {
      api: "fetch",
      url,
      method,
      requestHeaders: redactHeadersObj(headersInitToObject(init && init.headers)),
      requestBody: reqBody,
        graphql: graphqlInfo(reqBody),
      status: response.status,
      statusText: response.statusText,
      responseHeaders: redactHeadersObj(headersInitToObject(response.headers)),
      responseBody,
      startTime,
      endTime: Date.now()
    });

    return response;
  };

  // ---------------- XMLHttpRequest ----------------
  const OrigOpen = XMLHttpRequest.prototype.open;
  const OrigSend = XMLHttpRequest.prototype.send;
  const OrigSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__testbor = { method, url: resolveUrl(url), headers: {}, startTime: null };
    return OrigOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__testbor) this.__testbor.headers[name] = value;
    return OrigSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function (body) {
    if (this.__testbor) {
      this.__testbor.startTime = Date.now();
      this.__testbor.requestBody = describeBody(body);
    }
    this.addEventListener("loadend", async () => {
      const ctx = this.__testbor || {};
      let responseBody = null;
      try {
        const ct = this.getResponseHeader("content-type") || "";
        if (/json|text|graphql|xml/i.test(ct)) {
          responseBody = await captureBody(this.responseText, ctx.url);
        } else {
          responseBody = `[binary/unknown, content-type=${ct}, тело не захвачено]`;
        }
      } catch (e) {
        responseBody = `[не удалось прочитать тело ответа: ${e}]`;
      }
      let responseHeaders = {};
      try {
        this.getAllResponseHeaders()
          .trim()
          .split(/[\r\n]+/)
          .forEach((line) => {
            const idx = line.indexOf(":");
            if (idx > -1) responseHeaders[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
          });
      } catch (e) {
        /* ignore */
      }
      post("network", {
        api: "xhr",
        url: ctx.url,
        method: ctx.method,
        requestHeaders: redactHeadersObj(ctx.headers || {}),
        requestBody: ctx.requestBody || null,
        graphql: graphqlInfo(ctx.requestBody),
        status: this.status,
        statusText: this.statusText,
        responseHeaders: redactHeadersObj(responseHeaders),
        responseBody,
        startTime: ctx.startTime,
        endTime: Date.now()
      });
    });
    return OrigSend.call(this, body);
  };

  // ---------------- буфер обмена (v0.4.3) ----------------
  // Кнопки «Копировать» на сайте пишут в буфер без сетевого запроса. Только наблюдаем: исходный
  // вызов выполняется как обычно, мы лишь отправляем копию текста в журнал.
  function postClipboard(source, text) {
    try {
      if (typeof text !== "string" || !text) return;
      post("clipboard", { source, at: Date.now(), url: location.href, length: text.length,
        text: truncate(redactText(stripBlobs(text)), null) });
    } catch (e) { /* ignore */ }
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      const origWriteText = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = function (text) {
        postClipboard("clipboard.writeText", text);
        return origWriteText(text);
      };
    }
    if (navigator.clipboard && navigator.clipboard.write) {
      const origWrite = navigator.clipboard.write.bind(navigator.clipboard);
      navigator.clipboard.write = function (items) {
        try {
          for (const item of items || []) {
            for (const type of item.types || []) {
              if (/^text\//.test(type)) item.getType(type).then((b) => b.text()).then((t) => postClipboard("clipboard.write:" + type, t)).catch(() => {});
            }
          }
        } catch (e) { /* ignore */ }
        return origWrite(items);
      };
    }
    // старый способ: execCommand('copy') / Ctrl+C — берём выделенный текст
    document.addEventListener("copy", () => {
      try {
        const sel = String(window.getSelection && window.getSelection());
        if (sel) postClipboard("copy-event(selection)", sel);
      } catch (e) { /* ignore */ }
    }, true);
  } catch (e) { /* ignore */ }

  // ---------------- history.pushState / replaceState ----------------
  ["pushState", "replaceState"].forEach((fnName) => {
    const orig = history[fnName];
    history[fnName] = function (state, title, url) {
      post("history", { method: fnName, url: url ? String(url) : location.href, at: Date.now() });
      return orig.apply(this, arguments);
    };
  });
  window.addEventListener("popstate", () => {
    post("history", { method: "popstate", url: location.href, at: Date.now() });
  });

  // ---------------- ответ на проверку «перехват работает?» (popup → isolated → сюда) ----------------
  window.addEventListener("message", (event) => {
    if (event.source === window && event.data && event.data.__testborInspectorPing) post("pong", { at: Date.now() });
  });

  // ---------------- сигнал наличия Next.js / React ----------------
  post("env", {
    hasNextData: !!window.__NEXT_DATA__,
    hasReact: !!(window.React || document.querySelector("#__next")),
    href: location.href
  });
})();
