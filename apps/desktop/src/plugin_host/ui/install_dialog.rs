//! The confirmations Settings › Plugins' install and uninstall ask for (`runtime::install`), drawn
//! as the automations delete confirmation is (`surfaces/automations/delete_dialog.rs`).

use opencode_i18n::t;
use opencode_ui::palette::{Elevate as _, Pal, kit};
use opencode_ui::widgets::{BODY, DialogSize, Fit, button, dialog_window, sized_modal};
use rune::{Cx, El, TextStyle, Tx, col, row, spacer, text};
use rune_kit::ButtonVariant;

use crate::App;
use crate::plugin_host::runtime::install::{Event, INSTALL, State, dispatch};

pub const OVERLAY_ID: &str = "plugin.install";

const DIALOG_TITLE: TextStyle = TextStyle::new(15.0, 530.0).lh(20.0).tracking(-0.13);

pub fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let (title, body, confirm) = match s.kernel.slots.get(&INSTALL) {
        State::ConfirmReplace(c) => (
            t!("rune.plugins.replace.title"),
            t!("rune.plugins.replace.body", name = c.name, id = c.id),
            t!("rune.plugins.replace.button"),
        ),
        State::ConfirmUninstall { name, dir, .. } => (
            t!("rune.plugins.uninstall.title"),
            t!("rune.plugins.uninstall.body", name = name, path = dir.display()),
            t!("rune.plugins.uninstall"),
        ),
        _ => return Vec::new(),
    };
    let k = kit(p);
    let cancel = button(t!("common.cancel"), ButtonVariant::Ghost)
        .on_press_tx(|s: &mut App, tx: &mut Tx| dispatch(s, Event::Cancel, tx))
        .build(k)
        .key("plugin-install-cancel")
        .autofocus();
    let confirm = button(confirm, ButtonVariant::Danger)
        .on_press_tx(|s: &mut App, tx: &mut Tx| dispatch(s, Event::Confirm, tx))
        .build(k)
        .key("plugin-install-confirm");
    let card = col()
        .key("plugin-install-card")
        .role("dialog")
        .label_static(title)
        .radius(6.0)
        .fill(p.layer1)
        .elevate(p.overlay)
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| dispatch(s, Event::Cancel, tx))
        .child(
            col()
                .key("plugin-install-header")
                .w_full()
                .padding(16.0)
                .gap(4.0)
                .child(text(title).font(DIALOG_TITLE).color(p.text))
                .child(text(body).font(BODY).color(p.muted).wrap().w_full()),
        )
        .child(row().key("plugin-install-footer").w_full().padding(16.0).gap(8.0).child(spacer()).child(cancel).child(confirm));
    sized_modal("plugin-install-dialog", p, DialogSize::Normal, Fit::Content, dialog_window(cx, *s.zoom), card)
}

/// Esc (`OverlayStack`): the confirmation is answered No.
pub fn dismiss(s: &mut App, tx: &mut Tx) {
    dispatch(s, Event::Cancel, tx);
}
