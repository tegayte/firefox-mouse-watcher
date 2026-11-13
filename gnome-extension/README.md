# Mouse Jiggler (GNOME Shell)

Переключатель **Mouse Jiggler** в быстрых настройках GNOME (GNOME Shell 50–51).

Когда включён:

- раз в 1,1–1,3 секунды сдвигает курсор на несколько пикселей;
- запускает [watcher](../watcher/) (`~/firefox-watcher/start-watcher.sh`).

Когда выключен — останавливает watcher (`stop-watcher.sh`).

## Установка

Из корня репозитория:

```bash
./install.sh
```

Расширение копируется в
`~/.local/share/gnome-shell/extensions/mouse-jiggler@murod/`. Затем нужно
выйти из сеанса и войти снова и включить расширение в приложении
«Расширения» или командой:

```bash
gnome-extensions enable mouse-jiggler@murod
```

Лог расширения:

```bash
journalctl -f -o cat /usr/bin/gnome-shell | grep mouse-jiggler
```
