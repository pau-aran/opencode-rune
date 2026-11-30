//! The fork's new-session mark: a static `π` in place of Desktop's wordmark
//! (`packages/app/src/pages/new-session/view.tsx:105-113`), drawn in the wordmark's block style,
//! inks and box (`egg::view::logo_at`, `letter_colors`) so it sits where the wordmark sat.

use rune::{El, el, row};

use crate::palette::Pal;

/// x, y, w, h in the wordmark's units (6 to a block, 42 tall); `true` for the lower half
/// between the legs, inked as the wordmark's counters are.
const RECTS: [(f32, f32, f32, f32, bool); 5] = [
    (0., 6., 36., 6., false),
    (6., 12., 6., 24., false),
    (24., 12., 6., 24., false),
    (30., 30., 6., 6., false),
    (12., 18., 12., 18., true),
];

/// The mark in the wordmark's box: 80% of up to 720 pt at 234:42, `max(3, round(box / 78))`
/// points to three units, as `egg::Geo::stage`. `width`: the panel's width last frame.
pub(super) fn pi_mark(p: &Pal, width: f32) -> El {
    let width = if width > 0.0 { width } else { 1280.0 };
    let span = 0.8 * (width - 48.0).min(720.0);
    let k = (span / 78.0).round().max(3.0) / 3.0;
    let (stem, weak) = crate::egg::view::letter_colors(p);
    let (stem, weak) = (stem.alpha(stem.a * 0.16), weak.alpha(weak.a * 0.16));
    let mut mark = el().key("pi-mark").size(36.0 * k, 42.0 * k).a11y_hidden();
    for (x, y, w, h, lower) in RECTS {
        mark = mark.child(el().absolute(x * k, y * k).size(w * k, h * k).fill(if lower { weak } else { stem }));
    }
    let boxed = row().key("wordmark-box").w(span).h(span * 42.0 / 234.0).justify_center().center_y().child(mark);
    row().key("wordmark-row").w_full().justify_center().child(boxed)
}
