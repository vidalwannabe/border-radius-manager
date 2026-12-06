import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Inspector} from 'resource:///org/gnome/shell/ui/lookingGlass.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ShadowMaskEffect, WindowEffect} from './effects.js';

// Rounding cuts away the window's own shadow, so windows get libadwaita's
// shadow instead (window.csd and window.csd:backdrop in libadwaita 1.7).
// St draws a single box-shadow per actor, so each one is its own layer.
// The spreads are libadwaita's plus SHADOW_INSET.
const FOCUSED_SHADOW = [
    '0 2px 8px 4px rgba(0, 0, 0, 0.13)',
    '0 3px 20px 12px rgba(0, 0, 0, 0.09)',
    '0 6px 32px 18px rgba(0, 0, 0, 0.04)',
];
const UNFOCUSED_SHADOW = [
    '0 1px 3px 5px rgba(0, 0, 0, 0.09)',
    '0 2px 14px 7px rgba(0, 0, 0, 0.05)',
    '0 4px 28px 14px rgba(0, 0, 0, 0.03)',
];
// Room around the window for the largest shadow (blur + spread + offset).
const SHADOW_MARGIN = 64;
// The layers' black background stays this far inside the window, so it can't
// show through the window's antialiased edge.
const SHADOW_INSET = 2;
// The mask's hole stops this far inside the window, so the shadow continues
// under that edge instead of leaving it lighter.
const SHADOW_OVERLAP = 1;

const ROUNDED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

// Lets the preferences window pick an application by clicking its window.
const PICKER_PATH = '/org/gnome/shell/extensions/BorderRadiusManager';
const PICKER_IFACE = `<node>
  <interface name="org.gnome.Shell.Extensions.BorderRadiusManager">
    <method name="pick"/>
    <signal name="picked"><arg type="s"/></signal>
  </interface>
</node>`;

/**
 * Holds the shadow layers. Its paint volume is its allocation, so the mask
 * shader's texture doesn't grow with the layers' shadows.
 */
const ShadowActor = GObject.registerClass(class ShadowActor extends Clutter.Actor {
    vfunc_get_paint_volume(volume) {
        return volume.set_from_allocation(this);
    }
});

function shouldRound(win) {
    return !win.fullscreen &&
        !win.maximized_horizontally &&
        !win.maximized_vertically &&
        // Desktop Icons NG draws the desktop in a normal window.
        win.get_gtk_application_id() !== 'com.rastersoft.ding';
}

export default class BorderRadiusManager extends Extension {
    #settings = null;
    #config = null;
    #picker = null;
    // Window actor -> {win, target, effect, shadow, mask, layers, laterId, borderRadius}
    #windows = new Map();

    enable() {
        this.#settings = this.getSettings();
        this.#loadConfig();
        const reload = () => {
            this.#loadConfig();
            for (const data of this.#windows.values())
                this.#refresh(data);
        };
        this.#settings.connectObject('changed', reload, this);
        // Emitted when the system accent color changes, among others.
        St.ThemeContext.get_for_stage(global.stage).connectObject('changed', reload, this);

        this.#picker = Gio.DBusExportedObject.wrapJSObject(PICKER_IFACE, {
            pick: () => this.#pick(),
        });
        this.#picker.export(Gio.DBus.session, PICKER_PATH);

        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this.#start();
            }, this);
        } else {
            this.#start();
        }
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        this.#settings.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        for (const [actor, data] of this.#windows)
            this.#removeWindow(actor, data);
        this.#windows.clear();
        // Windows still waiting for their surface.
        for (const actor of global.get_window_actors())
            actor.disconnectObject(this);
        this.#picker.unexport();
        this.#picker = null;
        this.#settings = null;
        this.#config = null;
    }

    #start() {
        for (const actor of global.get_window_actors())
            this.#addWindow(actor);
        global.display.connectObject('window-created', (_display, win) => {
            const actor = win.get_compositor_private();
            if (actor)
                this.#addWindow(actor);
        }, this);
        // Some windows have no actor yet when they're created, but every
        // window has one when it's mapped.
        global.window_manager.connectObject('map', (_wm, actor) => this.#addWindow(actor), this);
    }

    #loadConfig() {
        const settings = this.#settings;
        let borderColor = settings.get_value('border-color').deepUnpack();
        if (settings.get_boolean('border-accent')) {
            const [accent] = St.ThemeContext.get_for_stage(global.stage).get_accent_color();
            borderColor = [accent.red / 255, accent.green / 255, accent.blue / 255, 1];
        }
        this.#config = {
            radius: settings.get_uint('corner-radius'),
            smoothing: settings.get_double('corner-smoothing'),
            borderWidth: settings.get_int('border-width'),
            borderColor,
            padding: settings.get_value('padding').deepUnpack(),
            customPadding: settings.get_value('custom-padding').deepUnpack(),
        };
    }

    #addWindow(actor) {
        const win = actor.metaWindow;
        if (this.#windows.has(actor) || !ROUNDED_TYPES.includes(win.get_window_type()))
            return;

        // XWayland windows can get their surface after the window is created.
        if (!actor.get_first_child()) {
            actor.connectObject('notify::first-child', () => {
                actor.disconnectObject(this);
                this.#addWindow(actor);
            }, this);
            return;
        }

        // The effect goes on the surface so the shadow, a sibling below it,
        // isn't clipped. Being inside the window actor, the shadow moves,
        // stacks and animates with it, and shows up in every clone of the
        // window (overview, Alt+Tab, workspace thumbnails and switching).
        const target = actor.get_last_child();
        const effect = new WindowEffect(() => {
            const {x1, y1, width, height, radius, exponent, border} = this.#geometry(win);
            const x = x1 - target.x;
            const y = y1 - target.y;
            return {
                bounds: [x, y, x + width, y + height],
                radius: [radius],
                exponent: [exponent],
                borderWidth: [border],
                borderColor: this.#config.borderColor,
            };
        });
        target.add_effect(effect);

        const shadow = new ShadowActor();
        const mask = new ShadowMaskEffect(() => {
            const {width, height, radius, exponent, scale} = this.#geometry(win);
            const margin = SHADOW_MARGIN * scale;
            const overlap = SHADOW_OVERLAP * scale;
            const start = margin + overlap;
            return {
                bounds: [start, start, margin + width - overlap, margin + height - overlap],
                radius: [Math.max(radius - overlap, 0)],
                exponent: [exponent],
            };
        });
        shadow.add_effect(mask);
        const layers = FOCUSED_SHADOW.map(() => new St.Widget());
        for (const layer of layers)
            shadow.add_child(layer);
        actor.insert_child_below(shadow, null);

        const data = {win, target, effect, shadow, mask, layers, laterId: 0, borderRadius: null};
        this.#windows.set(actor, data);

        const refresh = () => this.#refresh(data);
        // Tracked by the actor: disconnected automatically when it's destroyed.
        win.connectObject(
            'size-changed', refresh,
            'notify::fullscreen', refresh,
            'notify::maximized-horizontally', refresh,
            'notify::maximized-vertically', refresh,
            'notify::appears-focused', refresh,
            'notify::wm-class', refresh,
            actor);
        // The surface can change size after the window does.
        target.connectObject('notify::allocation', refresh, actor);
        actor.connectObject('destroy', () => {
            this.#cancelShadowUpdate(data);
            this.#windows.delete(actor);
        }, this);
        refresh();
    }

    #removeWindow(actor, data) {
        const {win, target, effect, shadow} = data;
        this.#cancelShadowUpdate(data);
        win.disconnectObject(actor);
        target.disconnectObject(actor);
        actor.disconnectObject(this);
        target.remove_effect(effect);
        shadow.destroy();
        if ('shadow_mode' in actor)
            actor.shadow_mode = Meta.ShadowMode.AUTO;
    }

    /**
     * Visible part of a window relative to its actor, in actor pixels.
     *
     * @returns {{x1, y1, width, height, radius, exponent, border, scale}}
     *   where exponent shapes the corners (see effects.js) and border is the
     *   width of the painted border.
     */
    #geometry(win) {
        const {radius, smoothing, borderWidth, padding, customPadding} = this.#config;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [top, right, bottom, left] = customPadding[win.get_wm_class_instance()] ?? padding;

        const buffer = win.get_buffer_rect();
        const frame = win.get_frame_rect();
        const width = Math.max(frame.width - (left + right) * scale, 0);
        const height = Math.max(frame.height - (top + bottom) * scale, 0);

        // A squircle looks smaller than a circle of the same radius, so
        // smoother corners also get a larger radius. Corners that would
        // overflow the window are made rounder instead.
        let exponent = 2 + smoothing * 10;
        let r = radius * scale * exponent / 2;
        const maxRadius = Math.min(width, height) / 2;
        if (r > maxRadius) {
            exponent = Math.max(exponent * maxRadius / r, 2);
            r = maxRadius;
        }

        return {
            x1: frame.x - buffer.x + left * scale,
            y1: frame.y - buffer.y + top * scale,
            width,
            height,
            radius: r,
            exponent,
            border: borderWidth * scale,
            scale,
        };
    }

    #refresh(data) {
        const {win, effect, shadow} = data;
        const actor = win.get_compositor_private();
        const rounded = shouldRound(win);
        effect.enabled = rounded;
        effect.queue_repaint();
        shadow.visible = rounded;
        // Mutter draws its own square shadow around X11 windows.
        if (actor && 'shadow_mode' in actor)
            actor.shadow_mode = rounded ? Meta.ShadowMode.FORCED_OFF : Meta.ShadowMode.AUTO;

        // Moving the shadow can't happen while the surface is being laid
        // out, so it waits for the next frame.
        if (rounded && !data.laterId) {
            data.laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                data.laterId = 0;
                this.#updateShadow(data);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    #cancelShadowUpdate(data) {
        if (data.laterId)
            global.compositor.get_laters().remove(data.laterId);
        data.laterId = 0;
    }

    #updateShadow(data) {
        const {win, shadow, mask, layers} = data;
        const {x1, y1, width, height, radius, exponent, scale} = this.#geometry(win);

        const margin = SHADOW_MARGIN * scale;
        shadow.set_position(x1 - margin, y1 - margin);
        shadow.set_size(width + 2 * margin, height + 2 * margin);

        // St only draws circular corners. This circle reaches as far into the
        // corner as the window's squircle, so the shadow follows its shape.
        const inset = radius * (1 - 2 ** (-1 / exponent));
        const shadowRadius = inset / (1 - Math.SQRT1_2);

        // Only focus changes fade, like in libadwaita. St fades the whole
        // layer, so fading to a new radius would show the old black corners
        // outside the mask.
        const borderRadius = `${Math.max(shadowRadius / scale - SHADOW_INSET, 0)}px`;
        const transition = borderRadius === data.borderRadius ? 'transition-duration: 200ms;' : '';
        data.borderRadius = borderRadius;

        const layerInset = SHADOW_INSET * scale;
        const boxShadows = win.appears_focused ? FOCUSED_SHADOW : UNFOCUSED_SHADOW;
        layers.forEach((layer, i) => {
            layer.set_position(margin + layerInset, margin + layerInset);
            layer.set_size(Math.max(width - 2 * layerInset, 0), Math.max(height - 2 * layerInset, 0));
            // St scales CSS pixels by itself. The background only gives the
            // shadow its shape; the mask removes it.
            layer.style = `background-color: black;
                border-radius: ${borderRadius};
                box-shadow: ${boxShadows[i]};
                ${transition}`;
        });
        mask.queue_repaint();
    }

    #pick() {
        const lookingGlass = Main.createLookingGlass();
        const inspector = new Inspector(lookingGlass);
        inspector.connect('target', (_inspector, target) => {
            for (const effect of target.get_effects()) {
                if (effect.toString().includes('lookingGlass_RedBorderEffect'))
                    target.remove_effect(effect);
            }
            let actor = target;
            while (actor && !(actor instanceof Meta.WindowActor))
                actor = actor.get_parent();
            const wmClass = actor?.metaWindow?.get_wm_class_instance() ?? '';
            this.#picker?.emit_signal('picked', new GLib.Variant('(s)', [wmClass]));
        });
        inspector.connect('closed', () => lookingGlass.close());
    }
}
