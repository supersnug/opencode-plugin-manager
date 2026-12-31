# OPM Manager

In a managed `opm` terminal, press **Ctrl+Space** or open the command palette (normally **Ctrl+P**) and select **Open OPM Manager**. The Manager grows and fades into a centered window about 80% as wide and 70% as tall as the terminal. On small terminals it uses a single border and fades in without growing. With `animations: false` it opens immediately. Use the palette if your terminal or multiplexer intercepts the shortcut.

Set `OPM_MANAGER_KEY` when starting the terminal to use another available key (for example, `OPM_MANAGER_KEY=f8 opm`), or set `OPM_MANAGER_KEY=none` for palette-only access. This does not change OpenCode's `cli.json`.

The Overview shows the active loader directory, managed service PID and uptime, your current session, and the foreground session reported by each connected terminal. Terminal IDs identify connections, not sessions or addresses. Press **r** to refresh, **Page Up/Down** or **Home/End** to scroll, and **Esc** to return to the same session and unsent draft.

Use **↑/↓** to select an action and **Enter** to run it. The selected action scrolls into view if necessary. When no actions are available, **↑/↓** scrolls instead. Tab and Shift+Tab do not change the selection.

With terminal mouse capture enabled (`"mouse": true` in `cli.json`), hover highlights an action, a single left click selects it, and a double-click in the same spot runs it. Use the wheel to scroll the Overview. Wait for the opening animation to finish before clicking. Keyboard controls still work with mouse capture off.

**Restart TUI** and **Reload config** both start a fresh terminal runtime, reread `cli.json`, and run the terminal loader again to reapply terminal patches. They restore the foreground session and its editable draft without submitting it. They do not apply individual patches, restart the matching service, or reload its patches or configuration. The draft stays in memory, not on disk. If startup fails after the old interface closes, the draft may be lost.

**Restart service** and **Stop service** warn that active work and other terminals can be affected. Both default to **Cancel**. Press **→** then **Enter** to confirm, **←** to select Cancel again, or **Esc** to dismiss the warning. With the mouse, double-clicking the action only opens the warning; a separate single click on its Cancel or confirmation button applies that choice. Stopping the service also exits this TUI to the shell. Service actions may be hidden if the warning will not fit. The Manager is not available in stock `opencode`.
