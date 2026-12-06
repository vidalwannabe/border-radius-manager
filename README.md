# Border Radius Manager

GNOME Shell extension (GNOME 48) that rounds the corners of application windows.

## Features

- **Corner radius** and **corner smoothing** for squircle-like corners.
- **Border** drawn inside the window, with its own width and color, or the system accent color.
- **Padding** trimmed from every side of windows, and per-application paddings: type a WM_CLASS or click a window to pick it.
- **Shadows** like libadwaita's, focused and unfocused.
- Maximized and fullscreen windows keep square corners.

## Credits and license

Inspired by [Rounded Window Corners Reborn](https://github.com/flexagoon/rounded-window-corners) by flexagoon, a fork of [Rounded Window Corners](https://github.com/yilozt/rounded-window-corners) by yilozt. Licensed under the GPL-3.0 (see COPYING).

## Install from source

```bash
git clone https://github.com/vidalwannabe/border-radius-manager.git ~/.local/share/gnome-shell/extensions/border-radius-manager@vidalwannabe.github.io
glib-compile-schemas ~/.local/share/gnome-shell/extensions/border-radius-manager@vidalwannabe.github.io/schemas
```

Log out and back in, then enable it in Extensions or with:

```bash
gnome-extensions enable border-radius-manager@vidalwannabe.github.io
```
