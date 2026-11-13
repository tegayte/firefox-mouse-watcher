# TestBor Inspector

Расширение для Firefox и Chrome. В TestBor ничего не отправляет и никуда не
передаёт данные.

- **Копировать задание** — собирает данные открытого задания (поля,
  ответ, параметры) в формате «Код (HTML / JSON)» или «Текст».
- **Запись сессии** — пишет сетевые запросы, действия и снимки страниц и
  выгружает их архивом.
- **Tabs** (только Firefox) — переключение на следующую вкладку по команде
  watcher через [`native-host/`](../native-host/). По умолчанию выключено.

## Готовые сборки

Лежат в [`builds/`](builds/), отдельно для каждого браузера:

| Браузер | Файл |
|---|---|
| Firefox | `builds/testbor-inspector-firefox-v<версия>.zip` |
| Chrome | `builds/testbor-inspector-chrome-v<версия>.zip` |

### Firefox

1. Открыть `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** → выбрать `testbor-inspector-firefox-v*.zip`.
3. Чтобы работало переключение вкладок, включить **Tabs** в попапе. Под
   переключателем должно появиться «nm_host подключён». Для этого сначала
   нужно один раз запустить `./install.sh` из корня репозитория.

Временное расширение пропадает после перезапуска Firefox. Чтобы поставить
насовсем, архив подписывают на
[addons.mozilla.org](https://addons.mozilla.org/developers/) как *unlisted*
(бесплатно, нужен аккаунт Mozilla): на выходе получается `.xpi`, который
ставится как обычное дополнение. ID расширения уже зафиксирован:
`testbor-inspector@testbor.local`.

### Chrome

1. Распаковать `testbor-inspector-chrome-v*.zip` в любую папку.
2. `chrome://extensions` → включить **Developer mode** → **Load unpacked** →
   выбрать эту папку.

В Chrome нет переключателя **Tabs**: Native Messaging хост настроен только
для Firefox.

## Устройство

```
testbor-inspector/
├── builds/        # готовые zip для Firefox и Chrome (хранятся в git)
├── manifests/
│   ├── firefox.json
│   └── chrome.json
├── src/           # общий исходник для обоих браузеров
│   ├── background.js
│   ├── content/   # скрипты, которые работают на странице TestBor
│   ├── lib/       # извлечение задания, отчёты, tabSwitcher.js (Tabs)
│   ├── popup/     # попап расширения
│   └── icons/
└── build.sh
```

Код один и тот же, браузеры отличаются только манифестом: Firefox получает
`background.scripts` и разрешение `nativeMessaging`, Chrome —
`background.service_worker`. Поэтому манифесты лежат отдельно, а
`build.sh` при сборке кладёт нужный из них в архив под именем
`manifest.json`. По этой же причине папку `src/` нельзя загрузить в браузер
напрямую — нужно загружать архив из `builds/`.

## Как внести изменения и выпустить версию

1. Поправить код в `src/`.
2. Поднять `"version"` в **обоих** файлах `manifests/*.json`. Разрешения
   при необходимости тоже меняются в обоих.
3. Собрать:

   ```bash
   ./testbor-inspector/build.sh
   ```

   Старые архивы в `builds/` заменятся новыми.
4. Закоммитить исходники вместе с новыми архивами из `builds/`.
