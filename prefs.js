/** @file Preferences window: General and Custom tabs. */
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const BUS_NAME = 'org.gnome.Shell';
const PICKER_PATH = '/org/gnome/shell/extensions/BorderRadiusManager';
const PICKER_IFACE = 'org.gnome.Shell.Extensions.BorderRadiusManager';
// Display order, with each side's index in the stored (top, right, bottom, left) tuple.
const SIDES = [['Top', 0], ['Right', 1], ['Left', 3], ['Bottom', 2]];

export default class BorderRadiusManagerPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const general = generalPage(settings);
        // The window opens just tall enough to show the General tab
        // without scrolling.
        findChild(general, Gtk.ScrolledWindow).propagate_natural_height = true;
        window.set_default_size(600, -1);
        window.add(general);
        window.add(customPage(settings));
    }
}

function findChild(widget, type) {
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const found = child instanceof type ? child : findChild(child, type);
        if (found)
            return found;
    }
    return null;
}

function spinRow(title, min, max) {
    const row = Adw.SpinRow.new_with_range(min, max, 1);
    row.title = title;
    return row;
}

/**
 * Add one spin row per side.
 *
 * @param add - Adds a row to its container.
 * @param get - Returns the current [top, right, bottom, left] paddings.
 * @param set - Stores new paddings.
 */
function addPaddingRows(add, get, set) {
    const values = get();
    SIDES.forEach(([side, i]) => {
        const row = spinRow(side, 0, 100);
        row.value = values[i];
        row.connect('notify::value', () => {
            const paddings = get();
            paddings[i] = row.value;
            set(paddings);
        });
        add(row);
    });
}

function generalPage(settings) {
    const page = new Adw.PreferencesPage({
        title: 'General',
        icon_name: 'preferences-system-symbolic',
    });

    const corners = new Adw.PreferencesGroup({title: 'Corners'});
    const radius = spinRow('Corner radius', 0, 64);
    settings.bind('corner-radius', radius, 'value', Gio.SettingsBindFlags.DEFAULT);
    corners.add(radius);

    const smoothing = Adw.SpinRow.new_with_range(0, 1, 0.05);
    smoothing.set({title: 'Corner smoothing', digits: 2});
    settings.bind('corner-smoothing', smoothing, 'value', Gio.SettingsBindFlags.DEFAULT);
    corners.add(smoothing);

    // One value for every side; the Custom tab can set each side per app.
    const padding = spinRow('Paddings', 0, 100);
    padding.value = settings.get_value('padding').deepUnpack()[0];
    padding.connect('notify::value', () => {
        const value = padding.value;
        settings.set_value('padding', new GLib.Variant('(uuuu)', [value, value, value, value]));
    });
    corners.add(padding);
    page.add(corners);

    const border = new Adw.PreferencesGroup({title: 'Border'});
    const width = spinRow('Border width', 0, 40);
    settings.bind('border-width', width, 'value', Gio.SettingsBindFlags.DEFAULT);
    border.add(width);

    const accent = new Adw.SwitchRow({title: 'Use accent color'});
    settings.bind('border-accent', accent, 'active', Gio.SettingsBindFlags.DEFAULT);
    border.add(accent);

    const [red, green, blue, alpha] = settings.get_value('border-color').deepUnpack();
    const color = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({with_alpha: true}),
        rgba: new Gdk.RGBA({red, green, blue, alpha}),
        valign: Gtk.Align.CENTER,
    });
    color.connect('notify::rgba', () => {
        const {red: r, green: g, blue: b, alpha: a} = color.rgba;
        settings.set_value('border-color', new GLib.Variant('(dddd)', [r, g, b, a]));
    });
    const colorRow = new Adw.ActionRow({title: 'Border color', activatable_widget: color});
    colorRow.add_suffix(color);
    border.add(colorRow);

    // The chosen color is ignored while the accent color is in use.
    accent.bind_property('active', colorRow, 'sensitive', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.INVERT_BOOLEAN);
    page.add(border);

    return page;
}

function customPage(settings) {
    const page = new Adw.PreferencesPage({
        title: 'Custom',
        icon_name: 'applications-system-symbolic',
    });

    const add = new Gtk.Button({
        icon_name: 'list-add-symbolic',
        tooltip_text: 'Click a window to add its application',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    const group = new Adw.PreferencesGroup({
        title: 'Applications',
        description: 'Per-application paddings. Everything else follows the General tab.',
        header_suffix: add,
    });
    page.add(group);

    const getAll = () => settings.get_value('custom-padding').deepUnpack();
    const setAll = all => settings.set_value('custom-padding', new GLib.Variant('a{s(uuuu)}', all));
    // New apps start with the general paddings.
    const addApp = wmClass => {
        const all = getAll();
        if (wmClass && !(wmClass in all))
            setAll({...all, [wmClass]: settings.get_value('padding').deepUnpack()});
    };

    const entry = new Adw.EntryRow({
        title: 'Application WM_CLASS (or click + to pick a window)',
        show_apply_button: true,
    });
    const addTyped = () => {
        addApp(entry.text.trim());
        entry.text = '';
    };
    entry.connect('apply', addTyped);
    entry.connect('entry-activated', addTyped);
    group.add(entry);

    let rows = [];
    let shown = null;
    // Rebuild only when apps are added or removed, so editing a padding
    // doesn't collapse its row.
    const rebuild = () => {
        const names = Object.keys(getAll()).sort();
        if (names.join('\n') === shown)
            return;
        shown = names.join('\n');

        for (const row of rows)
            group.remove(row);
        rows = names.map(name => {
            const row = new Adw.ExpanderRow({title: name});
            addPaddingRows(
                padding => row.add_row(padding),
                () => getAll()[name],
                values => setAll({...getAll(), [name]: values}));

            const remove = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                tooltip_text: 'Remove',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            remove.connect('clicked', () => {
                const all = getAll();
                delete all[name];
                setAll(all);
            });
            row.add_suffix(remove);

            group.add(row);
            return row;
        });
    };
    settings.connect('changed::custom-padding', rebuild);
    rebuild();

    add.connect('clicked', () => pickWindow(addApp, () => {
        // The picker runs in GNOME Shell, so it needs the extension enabled.
        page.get_root()?.add_toast(new Adw.Toast({
            title: 'Enable the extension to pick a window',
        }));
    }));

    return page;
}

/**
 * Let the user click a window and pass its WM_CLASS instance to callback.
 * onError is called if GNOME Shell doesn't answer.
 */
function pickWindow(callback, onError) {
    const bus = Gio.DBus.session;
    const id = bus.signal_subscribe(BUS_NAME, PICKER_IFACE, 'picked', PICKER_PATH, null,
        Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, params) => {
            bus.signal_unsubscribe(id);
            callback(params.deepUnpack()[0]);
        });
    bus.call(BUS_NAME, PICKER_PATH, PICKER_IFACE, 'pick', null, null,
        Gio.DBusCallFlags.NO_AUTO_START, -1, null, (_bus, result) => {
            try {
                bus.call_finish(result);
            } catch {
                bus.signal_unsubscribe(id);
                onError();
            }
        });
}
