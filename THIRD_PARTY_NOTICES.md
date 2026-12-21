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

## `ppy/osu-web` (Official Mod Icon SVGs)
- Upstream: `https://github.com/ppy/osu-web` (`public/images/badges/mods/*`)
- License: MIT License
- Usage: Official hexagon blank (`blanks/mod-icon.svg`) and mod glyphs rendered to `assets/mods/*.png` via `scripts/sync-osu-mods.ts`.

## R3D Multi-Mode Replay Renderers (Taiko, Catch, Mania)
Packaged separately under `resources/runtime/bin/py-renderers/` and invoked as external subprocesses alongside a standalone CPython 3.12 runtime:
- `osu-taiko-renderer`: `https://github.com/R3dWolfie/osu-taiko-renderer` — AGPL-3.0-or-later
- `osu-catch-renderer`: `https://github.com/R3dWolfie/osu-catch-renderer` — AGPL-3.0-or-later
- `osu-mania-renderer`: `https://github.com/R3dWolfie/osu-mania-renderer` — AGPL-3.0-or-later
- Full upstream `LICENSE` and `COPYRIGHT` files are preserved inside each bundled renderer directory.

## `python-build-standalone` / CPython 3.12
- Upstream: `https://github.com/astral-sh/python-build-standalone` (release `20261215`)
- License: Python Software Foundation License Version 2 (PSF-2.0)
- Bundled Python packages (`moderngl`, `osrparse`, `Pillow`, `numpy`, `soundfile`) retain their respective upstream licenses inside `site-packages`.

## Archivo Expanded (Akademi Presets Fallback Font)
- Upstream: `https://github.com/Omnibus-Type/Archivo` (`fonts/ttf/ArchivoExpanded-*.ttf`)
- License: SIL Open Font License 1.1 (OFL-1.1)
- Usage: Bundled under `assets/fonts/` as the open-source expanded neo-grotesque fallback for `HelveticaNeueLT Pro 53 Ex` in the Akademi thumbnail and HUD presets.
