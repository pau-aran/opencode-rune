//! The fork's new-session mark: pi.dev's logo (`https://pi.dev/logo-auto.svg`) in place of
//! Desktop's wordmark (`packages/app/src/pages/new-session/view.tsx:105-113`), in the wordmark's
//! box so it sits where the wordmark sat.

use rune::{El, el, row};

/// The logo's blocks on its 4x4 grid: x, y, w, h in cells, and the block's colour: the SVG's
/// `#F09082`, `#4D9ABF` and `#F1BE58` mixed 40% toward white, the same in light and dark.
const RECTS: [(f32, f32, f32, f32, &str); 5] = [
    (0., 0., 3., 1., "#F6BCB4"),
    (2., 1., 1., 1., "#F6BCB4"),
    (0., 1., 1., 3., "#94C2D9"),
    (1., 2., 1., 1., "#94C2D9"),
    (3., 2., 1., 2., "#F7D89B"),
];

/// The logo, 70% as tall as the wordmark's box (80% of up to 720 pt at 234:42), centred in it.
/// `width`: the panel's width last frame.
pub(super) fn pi_mark(width: f32) -> El {
    let width = if width > 0.0 { width } else { 1280.0 };
    let span = 0.8 * (width - 48.0).min(720.0);
    let box_h = (span * 42.0 / 234.0).round();
    let side = (0.7 * box_h).round();
    let cell = side / 4.0;
    let mut mark = el().key("pi-mark").size(side, side).a11y_hidden();
    for (x, y, w, h, color) in RECTS {
        let fill = rune::color::hex(color).unwrap_or(rune::Color::BLACK);
        mark = mark.child(el().absolute(x * cell, y * cell).size(w * cell, h * cell).fill(fill));
    }
    let boxed = row().key("wordmark-box").w(span).h(box_h).justify_center().center_y().child(mark);
    row().key("wordmark-row").w_full().justify_center().child(boxed)
}
