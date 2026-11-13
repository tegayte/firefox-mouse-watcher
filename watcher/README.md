# Watcher

`watcher.py` следит за скриншотами Hubstaff и его логом:

- записывает каждый новый скриншот в `~/.local/share/hubstaff-watcher/events.jsonl`;
- считает интервалы между скриншотами и предсказывает следующий, показывает
  уведомление;
- при новом скриншоте отправляет `next_tab` в
  [`native-host/`](../native-host/), и Firefox переключает вкладку (если в
  TestBor Inspector включён **Tabs**).

Нужен `inotifywait` (`sudo dnf install inotify-tools`).

## Запуск

Обычно watcher запускает и останавливает GNOME-расширение
[Mouse Jiggler](../gnome-extension/). Руками — из установленной копии:

```bash
~/firefox-watcher/start-watcher.sh   # запустить (второй экземпляр не стартует)
~/firefox-watcher/stop-watcher.sh    # остановить
```

## Команды

```bash
python3 ~/firefox-watcher/watcher.py --stats      # статистика интервалов
python3 ~/firefox-watcher/watcher.py --dump       # валидные интервалы
python3 ~/firefox-watcher/watcher.py --sessions   # сессии Hubstaff
python3 ~/firefox-watcher/watcher.py --manual     # добавить тестовое событие
```

Файлы здесь — исходники; `install.sh` копирует их в `~/firefox-watcher/`.
После правок нужно снова запустить `./install.sh`.
