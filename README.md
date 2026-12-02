# TestBor — рабочее окружение

Всё, что нужно, чтобы после переустановки Fedora восстановить рабочее
окружение: расширение для браузера, watcher, Native Messaging host и
GNOME-расширение.

## Что здесь лежит

| Папка | Что это |
|---|---|
| [`testbor-inspector/`](testbor-inspector/) | Расширение **TestBor Inspector** для Firefox и Chrome: копирование заданий TestBor, запись сессии и переключатель вкладок **Tabs**. Готовые сборки — в [`testbor-inspector/builds/`](testbor-inspector/builds/). |
| [`native-host/`](native-host/) | Native Messaging host `nm_host.py`: мост между watcher и расширением, через который приходит команда «следующая вкладка». |
| [`watcher/`](watcher/) | `watcher.py`: следит за скриншотами и логом Hubstaff, ведёт статистику и при новом скриншоте переключает вкладку Firefox. |
| [`gnome-extension/`](gnome-extension/) | **Mouse Jiggler** — переключатель в быстрых настройках GNOME, который шевелит курсор и запускает/останавливает watcher. |
| [`google-sheets/`](google-sheets/) | Apps Script для Google Таблицы: сам входит в TestBor и пишет статистику задач и Remember по классам. |

```
.
├── testbor-inspector/
│   ├── builds/                  # готовые архивы для Firefox и Chrome
│   ├── manifests/               # firefox.json, chrome.json
│   ├── src/                     # общий исходник расширения
│   └── build.sh                 # пересобирает builds/
├── native-host/                 # nm_host.py, test_host.py, шаблон манифеста хоста
├── watcher/                     # watcher.py, start/stop-watcher.sh
├── gnome-extension/             # Mouse Jiggler (GNOME Shell 50)
├── google-sheets/               # Apps Script: статистика TestBor в Google Таблицу
├── install.sh                   # ставит watcher, native host и GNOME-расширение
└── uninstall.sh                 # удаляет всё, что поставил install.sh
```

## Как всё связано

```
Hubstaff делает скриншот
        │
        ▼
watcher.py ──(unix-сокет /tmp/nm_tab_switcher.sock)──► nm_host.py
                                                          │ Native Messaging
                                                          ▼
                                              TestBor Inspector (Firefox)
                                              переключатель «Tabs» включён
                                                          │
                                                          ▼
                                              следующая вкладка
```

Mouse Jiggler в GNOME запускает и останавливает watcher. Firefox сам
запускает `nm_host.py`, когда в попапе TestBor Inspector включают **Tabs**,
и завершает его, когда выключают.

## Установка на чистой Fedora

1. Зависимости и репозиторий:

   ```bash
   sudo dnf install git python3 inotify-tools
   git clone https://github.com/tegayte/firefox-mouse-watcher.git ~/testbor
   cd ~/testbor
   ```

2. Watcher, native host и GNOME-расширение — одной командой:

   ```bash
   ./install.sh
   ```

   Скрипт копирует watcher и `nm_host.py` в `~/firefox-watcher/`,
   GNOME-расширение — в `~/.local/share/gnome-shell/extensions/mouse-jiggler@murod/`
   и регистрирует хост в `~/.mozilla/native-messaging-hosts/`.

3. GNOME-расширение: выйти из сеанса и войти снова, затем включить
   **Mouse Jiggler** в приложении «Расширения».

4. TestBor Inspector — загрузить готовую сборку из
   [`testbor-inspector/builds/`](testbor-inspector/builds/) (подробно — в
   [`testbor-inspector/README.md`](testbor-inspector/README.md)). В Firefox
   после загрузки открыть попап и включить **Tabs**.

5. Проверить, что переключение вкладок работает:

   ```bash
   python3 native-host/test_host.py
   ```

Удалить всё, кроме расширения в браузере: `./uninstall.sh`.

## Версии

Версия TestBor Inspector — в `testbor-inspector/manifests/*.json`
(`"version"`), история изменений — в git. Как выпустить новую версию,
описано в [`testbor-inspector/README.md`](testbor-inspector/README.md).
