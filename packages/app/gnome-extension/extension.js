// JakWatcher window jump: a D-Bus method on GNOME Shell's own connection that raises the window of a session.
// On Wayland an app cannot raise another app's window (GNOME shows "<app> is ready" instead); the shell can.
//
//   gdbus call --session --dest org.gnome.Shell --object-path /me/tabtab/JakWatcher \
//     --method me.tabtab.JakWatcher.Focus "[pid, parent pid, ...]" "['project', 'parent-dir', ...]"
//
// Returns "ok" or "none". It only raises windows; it never returns window titles or other data.
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const IFACE = `<node>
  <interface name="me.tabtab.JakWatcher">
    <method name="Focus">
      <arg type="ai" direction="in" name="pids"/>
      <arg type="as" direction="in" name="names"/>
      <arg type="s" direction="out" name="result"/>
    </method>
    <method name="Version">
      <arg type="u" direction="out" name="version"/>
    </method>
  </interface>
</node>`;

const VERSION = 1;

/**
 * How well a window title names the session's folder: names[0] is the folder, then its parents (an editor may have
 * the parent open). A whole " - "-separated title segment beats a substring.
 */
function titleScore(title, names) {
    if (!title || !names.length)
        return 0;
    const segments = title.split(/\s+[-—–|]\s+/).map(s => s.trim().replace(/^[●•*]\s*/, ''));
    if (segments.includes(names[0]))
        return 3;
    if (names.slice(1).some(n => segments.includes(n)))
        return 2;
    return title.includes(names[0]) ? 1 : 0;
}

class Service {
    Version() {
        return VERSION;
    }

    Focus(pids, names) {
        const wanted = new Set(pids);
        // Most recently used first: on a tie the window the user saw last wins (strict ">" keeps the first).
        const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
        let best = null;
        let bestScore = 0;
        for (const w of windows) {
            // Owned by the session's process chain (its terminal, or the editor running it) is the strong signal;
            // the title picks between several windows of one process (one VS Code, many folders).
            const score = (wanted.has(w.get_pid()) ? 8 : 0) + titleScore(w.get_title() ?? '', names);
            if (score > bestScore) {
                best = w;
                bestScore = score;
            }
        }
        // Without a process match, only the folder name as a whole title segment is trusted (a browser tab may
        // mention it too).
        if (!best || bestScore < 3)
            return 'none';
        Main.activateWindow(best);
        return 'ok';
    }
}

export default class JakWatcherExtension extends Extension {
    enable() {
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, new Service());
        this._dbus.export(Gio.DBus.session, '/me/tabtab/JakWatcher');
    }

    disable() {
        this._dbus?.unexport();
        this._dbus = null;
    }
}
