# osu!türkiye Replay Studio

osu! replay videoları, **osu!türkiye HUD**, **YouTube Thumbnail** ve **1v1 Karşılaştırma** içerikleri üretmek için masaüstü uygulaması.

## Kurulum (Son Kullanıcı)

### Windows
1. Sağdaki **Releases** bölümünden `OsuTurkiyeReplayStudio-Setup-1.0.0.exe` dosyasını indirip çalıştırın.
2. Yönetici izni gerekmez (kullanıcı klasörüne kurulur) ve masaüstü kısayolu otomatik oluşur.
3. Ek kurulum gerekmez: **danser-go**, **FFmpeg / FFprobe**, **rosu-pp-202607 (WASM)**, **Metropolis** fontları, bayraklar, mod/grade ikonları ve osu!türkiye şablonları paket içindedir.
4. NVIDIA ekran kartı varsa otomatik `h264_nvenc`, yoksa `libx264` (CPU) kodlayıcı kullanılır.
5. osu! kuruluysa `%LOCALAPPDATA%\osu!` dizini otomatik bulunur; değilse harita mirror'lardan indirilir veya elle `.osz` bırakılabilir.

### Linux (x64)
- **AppImage (`OsuTurkiyeReplayStudio-1.0.0-linux-x86_64.AppImage`):**
  ```bash
  chmod +x OsuTurkiyeReplayStudio-1.0.0-linux-x86_64.AppImage
  ./OsuTurkiyeReplayStudio-1.0.0-linux-x86_64.AppImage
  ```
  > Ubuntu 24.04 AppArmor sandbox hatası olursa `--no-sandbox` ekleyin; FUSE kurulu değilse `.tar.gz` sürümünü kullanın.
- **Taşınabilir `.tar.gz` (`OsuTurkiyeReplayStudio-1.0.0-linux-x64.tar.gz`):**
  ```bash
  tar -xzf OsuTurkiyeReplayStudio-1.0.0-linux-x64.tar.gz
  cd OsuTurkiyeReplayStudio-*
  ./run.sh
  ```
- **Paket içeriği:** Linux x64 **danser-cli** + **libbass\*.so** + `assets.dpak`, statik **ffmpeg / ffprobe** (`libx264` varsayılan kodlayıcı), **rosu-pp-202607 (WASM)**, **sharp** / **@napi-rs/canvas** ve tüm şablon/font/bayrak/ikonlar dahildir.
- **Kalıcı veri dizini:** `~/.local/share/OsuTurkiyeReplayStudio` (ayarlar, şablonlar, çıktılar ve yazılabilir `danser-runtime`).

> İsteğe bağlı: Yalnızca Template Studio'da ham `.cdr` dosyasını otomatik SVG'ye dönüştürme özelliği sistemde Inkscape veya LibreOffice arar. Normal render, thumbnail, `.osutpl` ve `.fig` için ek araç gerekmez.

## Özellikler

- **Temmuz 2026 PP Rework (`rosu-pp-202607`):** Çevrimdışı WASM PP & Star Rating motoru; Stable/Classic vs osu! lazer otomatik ayrımı ve elle `Auto / Stable / Lazer` seçimi.
- **Tekli Render (Dashboard):** `.osr` bırakınca `osu!.db` / `Songs` taraması + mirror yedeği + osu! API v2 profil & rank çekimi, canlı `osu!türkiye HUD` ve `osu!türkiye Thumbnail` önizleme.
- **1v1 Karşılaştırma:** `1v1 overlay.cdr` tabanlı tam `4:3` çift replay kaydı (`PPCounter`, `HitCounter`, `StrainGraph` otomatik `4:3` konumlanır), `Sol / Sağ / Müzik Ortak + Stereo Hitsound` ses modu, `osu! API` `playstyle` ekipman rozetleri, arka plan seçici (`design_kit`) ve Figma tabanlı `1280×720` VS Thumbnail.
- **Aşırı Basit Mod:** `.osutpl` / `Tekli / 1v1` hızlı render akışı, sadece yükleme çubuğu ve ETA.
- **Sekme Bazlı Danser Ayarları GUI:** Tekli ve 1v1 sekmeleri için ayrı, aramalı, kategori bazlı `danser-go` ayar editörü (orijinal `config/Render.json` dosyası değiştirilmez).
- **Template Studio:** Şeffaf PNG/SVG/PDF/CDR/FIG içe aktarma ve taşınabilir `.osutpl` paketleri.

## Geliştirici Komutları

```bash
pnpm install
pnpm bootstrap
pnpm dev:desktop
pnpm typecheck
pnpm test
pnpm package:win      # release/win-unpacked/OsuReplayStudio.exe
pnpm package:setup    # release/OsuTurkiyeReplayStudio-Setup-1.0.0.exe (NSIS)
```
