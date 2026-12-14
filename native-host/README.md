# Native Messaging host — переключение вкладок

Мост между watcher и расширением TestBor Inspector. По нему приходит
команда `{"command": "next_tab"}`, и Firefox переключается на следующую
вкладку текущего окна (после последней — на первую).

```
watcher.py / test_host.py
        │  unix-сокет /tmp/nm_tab_switcher.sock
        ▼
nm_host.py
        │  Native Messaging (stdin/stdout)
        ▼
TestBor Inspector, переключатель «Tabs» → следующая вкладка
```

| Файл | Что делает |
|---|---|
| `nm_host.py` | Сам хост. Его запускает Firefox, когда в попапе TestBor Inspector включают **Tabs**. Говорит с Firefox по протоколу Native Messaging и дополнительно слушает unix-сокет, чтобы команду можно было прислать снаружи. |
| `test_host.py` | Ручная проверка: шлёт `next_tab` в сокет и печатает ответ расширения. |
| `native-host-manifest.json` | Шаблон манифеста хоста. `install.sh` подставляет в него путь к `nm_host.py` и кладёт в `~/.mozilla/native-messaging-hosts/com.local.native_tab_switcher.json`. |

На Windows вместо unix-сокета хост слушает TCP `127.0.0.1:47613`, а
регистрируется через реестр (`install-windows.ps1`, см. корневой
[README](../README.md#windows)).

## Почему два скрипта

Firefox сам запускает хост и общается с ним только через его
stdin/stdout. Посторонний процесс не может писать в этот канал, поэтому
`nm_host.py` дополнительно открывает unix-сокет. В него пишут `watcher.py`
(при новом скриншоте Hubstaff) и `test_host.py` (руками).

## Установка

Делается из корня репозитория:

```bash
./install.sh
```

`nm_host.py` копируется в `~/firefox-watcher/native-host/`, манифест хоста
регистрируется в `~/.mozilla/native-messaging-hosts/`. В
`allowed_extensions` указан ID `testbor-inspector@testbor.local`; если
ID расширения когда-нибудь поменяется, менять нужно в обоих местах.

Flatpak-Firefox (версия 102 и новее) читает манифест из того же
`~/.mozilla/native-messaging-hosts/` через portal, отдельных шагов обычно
не нужно.

## Проверка

1. В попапе TestBor Inspector включить **Tabs**. Должно появиться
   «nm_host подключён».
2. Открыть несколько вкладок и запустить:

   ```bash
   python3 native-host/test_host.py
   ```

   Ожидаемый ответ:

   ```
   Sent command:    {"command": "next_tab"}
   Received response: {"status": "ok", "command": "next_tab", "from": 0, "to": 1, "total_tabs": 3}
   ```

## Если не работает

- `socket not found: /tmp/nm_tab_switcher.sock` — хост не запущен. Значит,
  расширение не загружено или **Tabs** выключен. Проверить:

  ```bash
  pgrep -af nm_host
  ```

- Лог хоста:

  ```bash
  tail -f /tmp/nm_host.log
  ```

- Лог расширения: `about:debugging#/runtime/this-firefox` → **Inspect** у
  TestBor Inspector, строки `[NativeTabSwitcher]`.
- Если под переключателем «нет связи с nm_host» — проверить, что
  `./install.sh` отработал без ошибок и что в
  `~/.mozilla/native-messaging-hosts/com.local.native_tab_switcher.json`
  правильный путь `path`.
