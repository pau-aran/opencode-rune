//! Pi Rune: the product name in the catalogs. The build reads `locales/`, kept identical to
//! upstream's, and writes a copy to `OUT_DIR/locales` with every message's "OpenCode" renamed by
//! [`RULES`], so no locale file differs from upstream and a sync brings new strings renamed.

use std::path::{Path, PathBuf};
use std::{fs, io};

/// `(key prefix, words in the message, what Pi Rune shows)`. At each place in a message the first
/// rule whose prefix starts the key and whose words are there wins. The rule of thumb:
/// - the app the user runs is **Pi Rune** (the default, last rule);
/// - the agent the user talks to and the server behind the app (the bridge) are **Pi**;
/// - OpenCode's own products (Desktop, Console, Go, Zen's Free models, the `opencode` provider),
///   its protocol (pairing, server versions) and its trademark keep **OpenCode**.
const RULES: &[(&str, &str, &str)] = &[
    // OpenCode's products, wherever they are named.
    ("", "OpenCode Console", "OpenCode Console"),
    ("", "OpenCode Go", "OpenCode Go"),
    ("", "OpenCode Free", "OpenCode Free"),
    ("", "OpenCode V2", "OpenCode V2"),
    ("", "OpenCode (Rune)", "Pi Rune"),
    ("", "an OpenCode server", "a Pi server"),
    ("rune.home.noServer.description", "OpenCode Desktop", "Pi Rune"),
    ("", "OpenCode Desktop", "OpenCode Desktop"),
    // The `opencode` provider, its sign-in and limits.
    ("command.provider.connect.description", "OpenCode", "OpenCode"),
    ("command.usage.", "OpenCode", "OpenCode"),
    ("dialog.model.unpaid.", "OpenCode", "OpenCode"),
    ("dialog.provider.opencode", "OpenCode", "OpenCode"),
    ("dialog.usageExceeded.", "OpenCode", "OpenCode"),
    ("provider.connect.console.", "OpenCode", "OpenCode"),
    ("provider.connect.opencode.", "OpenCode", "OpenCode"),
    ("provider.connect.remote.", "OpenCode", "OpenCode"),
    ("settings.extensions.console.", "OpenCode", "OpenCode"),
    ("ui.sessionTurn.goLimit.", "OpenCode", "OpenCode"),
    ("usage.", "OpenCode", "OpenCode"),
    // OpenCode's protocol and trademark.
    ("server.connect.", "OpenCode", "OpenCode"),
    ("server.row.incompatible", "OpenCode", "OpenCode"),
    ("session.error.incompatible.", "OpenCode", "OpenCode"),
    ("settings.about.trademark", "OpenCode", "OpenCode"),
    // Built-in plugins that run, pair with or reach real OpenCode servers.
    ("plugin.pairing.", "OpenCode", "OpenCode"),
    ("plugin.ssh.", "OpenCode", "OpenCode"),
    ("plugin.wsl.", "OpenCode", "OpenCode"),
    ("settings.about.website", "www.opencode.ai", "github.com/pau-aran/pi-rune"),
    // The agent and its server.
    ("dialog.mcp.signIn.", "OpenCode", "Pi"),
    ("dialog.provider.description", "OpenCode", "Pi"),
    ("error.chain.mcpFailed", "OpenCode", "Pi"),
    ("plugin.browser.site.local.", "OpenCode", "Pi"),
    ("plugin.details.mcp.signIn.", "OpenCode", "Pi"),
    ("plugin.details.setup.", "OpenCode", "Pi"),
    ("plugin.terminal.", "OpenCode", "Pi"),
    ("project.settings.extensions.empty.", "OpenCode", "Pi"),
    ("provider.connect.apiKey.", "OpenCode", "Pi"),
    ("provider.connect.chatgpt", "OpenCode", "Pi"),
    ("provider.connect.oauth.paste.", "OpenCode", "Pi"),
    ("rune.composer.needServer.", "OpenCode", "Pi"),
    ("rune.home.noServer.", "OpenCode", "Pi"),
    ("rune.send.disconnected", "OpenCode", "Pi"),
    ("rune.stop.unreachable", "OpenCode", "Pi"),
    ("rune.web.connect.", "OpenCode", "Pi"),
    ("settings.general.row.keepServiceRunning.", "OpenCode", "Pi"),
    ("tips.browse.", "OpenCode", "Pi"),
    ("voice.assistant", "OpenCode", "Pi"),
    // The app.
    ("", "OpenCode", "Pi Rune"),
];

/// Copies the catalogs in `src` to `out/locales` with the product renamed and returns the copy.
/// A file is written only when its text changes, so an unchanged catalog doesn't rebuild.
pub fn rename(src: &Path, out: &Path) -> io::Result<PathBuf> {
    println!("cargo:rerun-if-changed={}", src.display());
    let dst = out.join("locales");
    fs::create_dir_all(&dst)?;
    write_if_changed(&dst.join("locales.json"), &fs::read_to_string(src.join("locales.json"))?)?;
    for layer in fs::read_dir(src)? {
        let layer = layer?;
        if !layer.file_type()?.is_dir() {
            continue;
        }
        let into = dst.join(layer.file_name());
        fs::create_dir_all(&into)?;
        for file in fs::read_dir(layer.path())? {
            let file = file?;
            let mut messages: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&fs::read_to_string(file.path())?)?;
            for (key, value) in &mut messages {
                if let Some(text) = value.as_str() {
                    *value = rename_message(key, text).into();
                }
            }
            write_if_changed(&into.join(file.file_name()), &serde_json::to_string(&messages)?)?;
        }
    }
    Ok(dst)
}

pub fn rename_message(key: &str, text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        match RULES.iter().find(|(prefix, from, _)| key.starts_with(prefix) && rest.starts_with(from)) {
            Some(&(_, from, to)) => {
                out.push_str(to);
                rest = &rest[from.len()..];
            }
            None => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    out
}

fn write_if_changed(path: &Path, text: &str) -> io::Result<()> {
    if fs::read_to_string(path).is_ok_and(|old| old == text) {
        return Ok(());
    }
    fs::write(path, text)
}
