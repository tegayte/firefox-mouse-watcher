# TestBor — рабочее окружение

Личный репозиторий: всё, что нужно, чтобы после переустановки Fedora
восстановить рабочее окружение одной командой `git clone`.

Два независимых компонента:

| Папка | Что это |
|---|---|
| [`testbor-inspector/`](testbor-inspector/) | Расширение **TestBor Inspector** для Firefox и Chrome: исследование TestBor и копирование заданий. |
| [`firefox/`](firefox/), [`watcher/`](watcher/), [`gnome-extension/`](gnome-extension/) | **Native Tab Switcher POC** и сопутствующее: Firefox-расширение, Native Messaging host, watcher и GNOME-расширение. Описание — в [`firefox/README.md`](firefox/README.md). |

```
.
├── testbor-inspector/
│   ├── src/                     # исходник расширения (один для обоих браузеров)
│   ├── manifest.firefox.json    # отличия только в манифесте
│   ├── manifest.chrome.json
│   ├── build.sh                 # собирает dist/*.zip
│   └── dist/                    # архивы сборок (в git не хранятся)
├── firefox/
│   ├── extension/               # Native Tab Switcher POC (manifest.json, background.js)
│   ├── native-host/             # nm_host.py, test_host.py, native-host-manifest.json
│   └── README.md                # документация POC
├── watcher/                     # watcher.py, start/stop-watcher.sh
├── gnome-extension/             # Mouse Jiggler (GNOME Shell)
├── install.sh / uninstall.sh    # установка/удаление watcher, native host, GNOME-расширения
└── README.md                    # этот файл
```

## Восстановление на чистой Fedora

```bash
sudo dnf install git python3 inotify-tools
git clone https://github.com/tegayte/firefox-mouse-watcher.git ~/testbor
cd ~/testbor
```

Дальше — по компонентам.

### TestBor Inspector

Зависимостей нет: только Firefox и/или Chrome. Исходник в
`testbor-inspector/src/`, манифесты для браузеров — рядом.

**Собрать архивы:**

```bash
./testbor-inspector/build.sh
```

Появятся `testbor-inspector/dist/testbor-inspector-firefox-v<версия>.zip`
и `…-chrome-v<версия>.zip`. Версия берётся из манифестов.

**Загрузить в Firefox (временно, до перезапуска):**

1. `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…**
2. Выбрать собранный `…-firefox-v*.zip`. Указывать папку `src/` напрямую
   нельзя: Firefox ищет в ней файл с именем `manifest.json`, а у нас
   манифесты лежат рядом с `src/` под именами `manifest.firefox.json` и
   `manifest.chrome.json`.

**Загрузить в Chrome:**

1. Распаковать `…-chrome-v*.zip` в любую папку.
2. `chrome://extensions` → включить **Developer mode** → **Load unpacked**
   → выбрать эту папку.

**Поставить в Firefox насовсем** (чтобы не перезагружать после каждого
запуска): подписать на [addons.mozilla.org](https://addons.mozilla.org/developers/)
как *unlisted*. Это бесплатно, нужен только аккаунт Mozilla. Загружается
`…-firefox-v*.zip`, на выходе — подписанный `.xpi`, который ставится как
обычное дополнение. ID расширения уже зафиксирован в манифесте
(`testbor-inspector@testbor.local`), менять не нужно.

**Как менять:** правки делаются в `src/`; если нужно поменять
разрешения или версию — в обоих `manifest.*.json` синхронно. Затем
`./testbor-inspector/build.sh` и перезагрузка расширения.

### Native Tab Switcher POC, watcher, GNOME-расширение

Устанавливаются одним скриптом из корня репозитория:

```bash
./install.sh
```

Он проверяет зависимости (`python3`, `inotifywait`), копирует watcher и
native host в `~/firefox-watcher/`, GNOME-расширение в
`~/.local/share/gnome-shell/extensions/`, и регистрирует Native Messaging
host в `~/.mozilla/native-messaging-hosts/`.

Отдельное расширение `firefox/extension` больше не нужно: Native Tab Switcher
встроен в TestBor Inspector (Firefox-сборка) и включается/выключается
переключателем **Native Tab Switcher** в попапе (по умолчанию выключен).
Пока он выключен, расширение не подключается к `nm_host.py`.
Подробности, устройство и отладка — в [`firefox/README.md`](firefox/README.md).

Удаление: `./uninstall.sh`.

## История версий TestBor Inspector

Хранится в git. Текущая версия — в `testbor-inspector/manifest.*.json`
(`"version"`). При выпуске новой: поднять версию в обоих манифестах,
закоммитить, при желании поставить тег:

```bash
git tag v0.8.0 && git push --tags
```
