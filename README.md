# Border Radius Manager

GNOME Shell extension (GNOME 48) that rounds the corners of application windows.

## Features

- **Corner radius** and **corner smoothing** (squircle-like corners) for every window.
- **Border** drawn inside the window, in a custom color or the system accent color.
- **Padding** trimmed from every side, globally or per application (pick an app by clicking its window).
- libadwaita-style shadows, focused and unfocused. Maximized and fullscreen windows stay square.

## Credits

Inspired by [Rounded Window Corners Reborn](https://github.com/flexagoon/rounded-window-corners) by flexagoon, a fork of [Rounded Window Corners](https://github.com/yilozt/rounded-window-corners) by yilozt. Licensed under the GPL-3.0 (see COPYING).

## Install from source

```bash
git clone https://github.com/vidalwannabe/border-radius-manager.git \
  ~/.local/share/gnome-shell/extensions/border-radius-manager@vidalwannabe.github.io
glib-compile-schemas ~/.local/share/gnome-shell/extensions/border-radius-manager@vidalwannabe.github.io/schemas
```

Log out and back in, then enable it in Extensions or with:

```bash
gnome-extensions enable border-radius-manager@vidalwannabe.github.io
```
