//! Pi Rune's mark: pi.dev's logo (`https://pi.dev/logo.svg`), drawn as vector rects the way
//! upstream draws OpenCode's (`opencode_feature_egg::view::logo_at`), so it is crisp at any zoom.
//! Fork-owned: the app icon draws the same geometry (`apps/desktop/assets/icon/pi_art.py`).

use rune::{Color, El, el};

/// The logo's three paths on its 4 by 4 grid, split into rects: x, y, w, h in cells, and which
/// path fills it.
const RECTS: [(f32, f32, f32, f32, usize); 5] = [(0., 0., 3., 1., 0), (2., 1., 1., 1., 0), (0., 1., 1., 3., 1), (1., 2., 1., 1., 1), (3., 2., 1., 2., 2)];

/// The paths' own colours (`#F09082`, `#4D9ABF`, `#F1BE58`), the same on pi.dev's light and dark
/// pages.
pub fn brand() -> [Color; 3] {
    ["#F09082", "#4D9ABF", "#F1BE58"].map(|h| rune::color::hex(h).unwrap_or(Color::BLACK))
}

/// The logo with its paths filled by `fills`, `side` points square, rounded down to whole-point
/// cells so the paths meet on pixel edges. One colour for all three is pi.dev's favicon
/// (`https://pi.dev/favicon.svg`).
pub fn pi_mark(side: f32, fills: [Color; 3]) -> El {
    let cell = (side / 4.0).floor().max(1.0);
    // A picture: right to left doesn't mirror it.
    let mut mark = el().size(4.0 * cell, 4.0 * cell).dir(rune::Direction::Ltr).a11y_hidden();
    for (x, y, w, h, path) in RECTS {
        mark = mark.child(el().absolute(x * cell, y * cell).size(w * cell, h * cell).fill(fills[path]));
    }
    mark
}
