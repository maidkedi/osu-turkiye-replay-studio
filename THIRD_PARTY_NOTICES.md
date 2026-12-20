# Third-Party Notices

This repository vendors a WebAssembly build of the July 2026 osu! difficulty and performance calculation engine (`packages/osu-data/vendor/rosu-pp-202607/rosu_pp_202607.wasm`) compiled from the following MIT-licensed upstream projects:

## `rosu-pp` (July 2026 Rework — `pp-rework-202607`)
- Upstream: `MaxOhn/rosu-pp` 4.0.1 with the community July 2026 rework port (`Apeuriox/rosu-pp`, branch `pp-rework-202607`, commit `9a073d29611ef936b581a08d3c5b288ef5427301`)
- Cargo dependencies: `rosu-map` (MIT), `rosu-mods` (MIT)
- License: MIT License (full text preserved at `packages/osu-data/vendor/rosu-pp-202607/LICENSE`)
- Copyright (c) 2021 Max, Copyright (c) 2024 MaxOhn, Copyright (c) 2024 Badewanne3

## `ppy/osu` (Performance & Difficulty Formula Reference)
- Upstream: `ppy/osu` (`osu.Game.Rulesets.Osu/Difficulty/OsuPerformanceCalculator.cs`, July 2026 rework `20260706`)
- License: MIT License
- Copyright (c) ppy Pty Ltd <contact@ppy.sh>

All MIT license terms and copyright notices are preserved verbatim:

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Oyuncu kartı intro'su (Player card intro)

The animated player card (`assets/player-card/`, `packages/player-card`) uses the following third-party components. The card design, its mode icons and the default avatar are this project's own work.

| Component | Used for | License |
|---|---|---|
| `puppeteer-core` 24.x (Google) | Driving the headless browser from Node.js | Apache License 2.0 |
| `chrome-headless-shell` 148.0.7778.97 (Chrome for Testing, Chromium) | Drawing the HTML/CSS card frame by frame; downloaded by `pnpm bootstrap` into `bin/chrome`, shipped as a separate executable | BSD 3-Clause (Chromium) plus the third-party licenses listed in `bin/chrome/*/LICENSE.headless_shell`, which is shipped next to the executable |
| `flag-icons` 7.2.3 (Panayiotis Lipiridis) | Country flags (`assets/flags`) | MIT License |
| Metropolis (Chris Simpson) | Embedded font (`assets/fonts`) | SIL Open Font License 1.1 |
| Lucide icons (`clock`, `play`) | Stat icons inside the card | ISC License |

Not used: osu-web mode icons (AGPL-3.0) and Twemoji (CC-BY 4.0), which the prototype used, were replaced for this integration.
