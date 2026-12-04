//! Settings › Plugins: Open plugins folder, Install from folder… and Install from Git link…, each plugin with where it
//! runs from, its state, Update (one installed from a Git link), Uninstall (an installed one), Inspect, Reload and its switch, then the settings
//! rows each running plugin registered, under its name.

use opencode_i18n::t;
use rune::{El, Tx, col, row, text};

use crate::App;
use crate::palette::Pal;
use crate::plugin_host::icons::intern;
use crate::plugin_host::runtime::git_link;
use crate::plugin_host::runtime::install::{self, Event};
use crate::plugin_host::{Life, Plugin, Tier, dormant, reload, toggle};
use crate::view::UI_MED;

/// Settings › Plugins, including install actions when the folder scan is complete.
pub fn settings_section(s: &App, p: &Pal) -> Option<El> {
    let plugins = &s.plugins.list;
    let install_ready = install::plugin_folders_ready(s);
    if plugins.is_empty() && !install_ready {
        return None;
    }
    let titles: Vec<String> = plugins.iter().map(|lp| format!("{} {}", lp.manifest.name, lp.manifest.version)).collect();
    let rows = plugins.iter().zip(&titles).map(|(lp, title)| (format!("plugin-{}", lp.manifest.id), title.as_str(), status(lp), controls(p, lp)));
    let list = (!plugins.is_empty()).then(|| crate::settings::settings_card(p, "plugins-list", rows));
    let own = (0..plugins.len()).filter_map(|i| plugin_rows(s, p, i));
    let actions = row()
        .key("plugins-actions")
        .w_full()
        .gap(12.0)
        // The official Extensions header wraps its actions (packages/app/src/settings/providers/extensions.tsx).
        .flex_wrap()
        .justify_end()
        .child(action(p, "plugins-open-folder", t!("rune.plugins.openFolder")).on_press(|_: &mut App| install::open_folder()))
        .child(action(p, "plugins-install", t!("rune.plugins.install")).on_press_tx(|app: &mut App, tx: &mut Tx| install::dispatch(app, Event::Install, tx)))
        .child(action(p, "plugins-install-link", t!("rune.plugins.installLink")).on_press_tx(|app: &mut App, tx: &mut Tx| install::dispatch(app, Event::InstallLink, tx)));
    let content = col().w_full().gap(16.0).children(install_ready.then_some(actions)).children(list);
    Some(col().key("plugins-settings").w_full().gap(32.0).child(crate::settings::section(p, "Plugins", content)).children(own))
}

fn status(lp: &Plugin) -> String {
    let mut meta = format!("{} · JS {} · {}", lp.tier.label(), lp.manifest.contract, lp.life.label());
    let mem = lp.memory_bytes();
    if mem > 0 {
        meta.push_str(" · ");
        meta.push_str(&format_memory(mem));
    }
    let mut parts = vec![meta];
    parts.extend(lp.manifest.description.clone().filter(|d| !d.is_empty()));
    parts.extend(lp.life.why().map(str::to_owned));
    parts.push(lp.origin.describe());
    parts.join("\n")
}

fn format_memory(bytes: usize) -> String {
    let kb = (bytes as f64 / 1024.0).round() as u64;
    if kb >= 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{} KB", kb.max(1))
    }
}

fn controls(p: &Pal, lp: &Plugin) -> El {
    let id = lp.manifest.id.clone();
    let switchable = matches!(lp.life, Life::Running(_) | Life::Reloading(_) | Life::Disabled | Life::Errored { .. } | Life::AwaitingTrust | Life::Dormant);
    let toggle = switchable.then(|| {
        let id = id.clone();
        crate::settings::switch(p, &format!("plugin-switch-{id}"), lp.life.listed()).on_press_tx(move |app: &mut App, tx: &mut Tx| toggle(app, &id, tx))
    });
    let uninstall = lp.origin.dir().filter(|_| lp.tier == Tier::User).map(|dir| {
        let (id, name, dir) = (id.clone(), lp.manifest.name.clone(), dir.to_path_buf());
        action(p, &format!("plugin-uninstall-{id}"), t!("rune.plugins.uninstall"))
            .on_press_tx(move |app: &mut App, tx: &mut Tx| install::dispatch(app, Event::Uninstall { id: id.clone(), name: name.clone(), dir: dir.clone() }, tx))
    });
    let update = lp.origin.dir().filter(|dir| lp.tier == Tier::User && git_link::linked(dir)).map(|dir| {
        let (id, name, dir) = (id.clone(), lp.manifest.name.clone(), dir.to_path_buf());
        action(p, &format!("plugin-update-{id}"), t!("rune.plugins.update"))
            .on_press_tx(move |app: &mut App, tx: &mut Tx| install::dispatch(app, Event::Update { id: id.clone(), name: name.clone(), dir: dir.clone() }, tx))
    });
    let inspect = {
        let id = id.clone();
        action(p, &format!("plugin-inspect-{id}"), t!("rune.plugins.inspect")).on_press_tx(move |app: &mut App, tx: &mut Tx| {
            super::inspector::open(app, id.clone(), tx);
        })
    };
    let reload = matches!(lp.life, Life::Running(_) | Life::Errored { .. } | Life::Dormant).then(|| {
        action(p, &format!("plugin-reload-{id}"), t!("rune.plugins.reload"))
            .on_press_tx(move |app: &mut App, tx: &mut Tx| {
                tx.instant();
                // A dormant one starts: what Reload gives a running one, its files' current setup.
                if dormant::wake(app, &id, dormant::Why::Use) {
                    return;
                }
                if let Some(i) = app.plugins.find(&id) {
                    reload(app, i, None);
                }
            })
    });
    // Keep Rune's Inspect/Reload/switch group together (plugin_host/ui/view.rs upstream);
    // Pi Rune's install controls get their own line instead of squeezing the description.
    let lifecycle = row().gap(8.0).center_y().child(inspect).children(reload).children(toggle);
    col().gap(8.0).items_end().child(lifecycle)
        .children(uninstall.map(|uninstall| row().gap(8.0).center_y().children(update).child(uninstall)))
}

/// A bordered text button, as Reload is.
fn action(p: &Pal, key: &str, label: &str) -> El {
    row()
        .key(key.to_owned())
        .role("button")
        .label(label.to_owned())
        .h(28.0)
        .px(10.0)
        .center()
        .radius(6.0)
        .border(0.5, p.border)
        .hover(p.hover)
        .press(p.pressed)
        .child(text(label.to_owned()).font(UI_MED).color(p.text))
}

/// The settings rows plugin `i` registered, under its name.
fn plugin_rows(s: &App, p: &Pal, i: usize) -> Option<El> {
    let lp = &s.plugins.list[i];
    if !lp.running() {
        return None;
    }
    let rows = super::surfaces::setting_rows(s, p, i);
    if rows.is_empty() {
        return None;
    }
    let card = crate::settings::settings_card(p, &format!("plugin-{}-settings", lp.manifest.id), rows.iter().map(|(k, t, d, c)| (k.clone(), t.as_str(), d.clone(), c.clone())));
    Some(crate::settings::section(p, intern(&lp.manifest.name), card))
}
