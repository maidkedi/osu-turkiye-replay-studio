import { useEffect, useState, type FormEvent } from "react";
import type { AppSettings } from "@osu-render/contracts";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  Loader2,
  Save,
  AlertTriangle
} from "lucide-react";

type PathKey =
  | "osuSongsDir"
  | "osuSkinsDir"
  | "osuReplaysDir"
  | "outputDir"
  | "cacheDir";

const PATH_FIELDS: { key: PathKey; label: string; placeholder: string }[] = [
  {
    key: "osuSongsDir",
    label: "osu! Songs Klasörü",
    placeholder: "C:\\Users\\...\\osu!\\Songs"
  },
  {
    key: "osuSkinsDir",
    label: "osu! Skins Klasörü",
    placeholder: "C:\\Users\\...\\osu!\\Skins"
  },
  {
    key: "osuReplaysDir",
    label: "osu! Replays Klasörü",
    placeholder: "C:\\Users\\...\\osu!\\Replays"
  },
  {
    key: "outputDir",
    label: "Çıktı Klasörü (OutputDir)",
    placeholder: "...\\workspace\\output"
  },
  {
    key: "cacheDir",
    label: "Önbellek Klasörü (CacheDir)",
    placeholder: "...\\workspace\\cache"
  }
];

export interface SettingsFormSectionProps {
  onSettingsSaved?: (settings: AppSettings) => void;
}

export function SettingsFormSection({ onSettingsSaved }: SettingsFormSectionProps = {}) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [showFigmaToken, setShowFigmaToken] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const loaded = await window.osuStudio.settings.get();
        if (active) setSettings(loaded);
      } catch (err) {
        if (active) {
          setFeedback({
            tone: "error",
            text: `Ayarlar okunamadı: ${err instanceof Error ? err.message : String(err)}`
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const pickDirectory = async (key: PathKey, label: string) => {
    if (!settings) return;
    const selected = await window.osuStudio.dialog.openDirectory({
      title: `${label} Seç`,
      defaultPath: settings[key]
    });
    if (selected) {
      setSettings({ ...settings, [key]: selected });
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;

    // Validate required directories
    for (const field of PATH_FIELDS) {
      if (!settings[field.key].trim()) {
        setFeedback({
          tone: "error",
          text: `${field.label} boş bırakılamaz.`
        });
        return;
      }
    }

    setSaving(true);
    setFeedback(null);
    try {
      const normalized: AppSettings = {
        ...settings,
        osuSongsDir: settings.osuSongsDir.trim(),
        osuSkinsDir: settings.osuSkinsDir.trim(),
        osuReplaysDir: settings.osuReplaysDir.trim(),
        outputDir: settings.outputDir.trim(),
        cacheDir: settings.cacheDir.trim(),
        osuApi: {
          clientId: settings.osuApi.clientId?.trim() || null,
          clientSecret: settings.osuApi.clientSecret?.trim() || null
        }
      };
      const saved = await window.osuStudio.settings.save(normalized);
      setSettings(saved);
      onSettingsSaved?.(saved);
      setFeedback({ tone: "ok", text: "Ayarlar başarıyla kaydedildi." });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: `Kaydetme hatası: ${err instanceof Error ? err.message : String(err)}`
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading || !settings) {
    return (
      <section className="rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-5">
        <div className="flex items-center gap-2 text-xs text-[#A6A199]">
          <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
          <span>Ayarlar yükleniyor...</span>
        </div>
      </section>
    );
  }

  return (
    <form
      onSubmit={handleSave}
      className="space-y-6 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-5"
    >
      <div>
        <h2 className="text-sm font-semibold text-white">
          Klasör Yolları, Kodlayıcı ve osu! API v2
        </h2>
        <p className="mt-0.5 text-xs text-[#A6A199]">
          danser-go ve FFmpeg tarafından kullanılacak yerel klasörleri ve API kimlik bilgilerini yapılandırın.
        </p>
      </div>

      {/* Directory Paths */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {PATH_FIELDS.map((field) => (
          <div key={field.key} className="flex flex-col gap-1">
            <label className="text-xs font-medium text-[#A6A199]">
              {field.label}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={settings[field.key]}
                placeholder={field.placeholder}
                onChange={(e) =>
                  setSettings({ ...settings, [field.key]: e.target.value })
                }
                className="min-w-0 flex-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => pickDirectory(field.key, field.label)}
                className="flex shrink-0 items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[#E41B42]" />
                <span>Seç</span>
              </button>
            </div>
          </div>
        ))}

        {/* Preferred Encoder */}
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-[#A6A199]">
            Tercih Edilen Video Kodlayıcı
          </label>
          <select
            value={settings.preferredEncoder}
            onChange={(e) =>
              setSettings({
                ...settings,
                preferredEncoder: e.target.value as AppSettings["preferredEncoder"]
              })
            }
            className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
          >
            <option value="auto">Otomatik (NVENC varsa GPU, yoksa x264)</option>
            <option value="h264_nvenc">h264_nvenc (NVIDIA RTX GPU)</option>
            <option value="libx264">libx264 (CPU Yazılım Kodlama)</option>
          </select>
        </div>
      </div>

      {/* osu! API v2 Credentials */}
      <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold tracking-wider text-[#E9E4DA] uppercase">
              osu! API v2 Kimlik Bilgileri
            </h3>
            <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#A6A199]">
              <Info className="h-3.5 w-3.5 shrink-0 text-[#A6A199]" />
              <span>
                Avatar, ülke bayrağı ve global/ülke sıralaması çekmek için osu.ppy.sh hesap ayarlarından OAuth Client oluşturun. Boş bırakılırsa çevrimdışı modda çalışır.
              </span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-[#A6A199]">Client ID</span>
            <input
              type="text"
              value={settings.osuApi.clientId ?? ""}
              placeholder="Örn. 12345"
              onChange={(e) =>
                setSettings({
                  ...settings,
                  osuApi: { ...settings.osuApi, clientId: e.target.value || null }
                })
              }
              className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-[#A6A199]">Client Secret</span>
            <div className="flex items-center gap-1.5">
              <input
                type={showSecret ? "text" : "password"}
                value={settings.osuApi.clientSecret ?? ""}
                placeholder="••••••••••••••••••••"
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    osuApi: {
                      ...settings.osuApi,
                      clientSecret: e.target.value || null
                    }
                  })
                }
                className="min-w-0 flex-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
              <button
                type="button"
                title={showSecret ? "Gizle" : "Göster"}
                onClick={() => setShowSecret((v) => !v)}
                className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-1.5 text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA]"
              >
                {showSecret ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </label>
        </div>
      </div>

      {/* Figma API Token (Optional) */}
      <div className="space-y-3 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-4">
        <div>
          <h3 className="text-sm font-semibold text-[#E9E4DA]">
            Figma API Entegrasyonu (İsteğe Bağlı)
          </h3>
          <p className="mt-1 flex items-start gap-1.5 text-[11px] text-[#A6A199]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E41B42]" />
            <span>
              Template Studio&apos;da Figma frame URL&apos;sinden otomatik katman çekmek için Personal Access Token girin. Bu anahtar yalnızca yerel ayarlarda tutulur ve paylaşılan <code className="font-mono">.osutpl</code> paketlerine ASLA dahil edilmez.
            </span>
          </p>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-[#A6A199]">Personal Access Token</span>
          <div className="flex items-center gap-1.5">
            <input
              type={showFigmaToken ? "text" : "password"}
              value={settings.figma?.accessToken ?? ""}
              placeholder="figd_..."
              onChange={(e) =>
                setSettings({
                  ...settings,
                  figma: { accessToken: e.target.value || null }
                })
              }
              className="min-w-0 flex-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
            />
            <button
              type="button"
              title={showFigmaToken ? "Gizle" : "Göster"}
              onClick={() => setShowFigmaToken((v) => !v)}
              className="rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-1.5 text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA]"
            >
              {showFigmaToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </label>
      </div>

      {/* Ultra Simple Mode Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[#E9E4DA]">Aşırı Basit Mod</h3>
          <p className="text-[11px] text-[#A6A199]">
            Açıldığında uygulama her açılışta sade modda başlar: yalnızca HUD .osutpl, Thumbnail .osutpl, Replay (.osr), Skin ve Başla butonu + altta ETA / yükleme çubuğu gösterilir. Sol üstteki &quot;Moddan Çık&quot; ile normal arayüze dönülebilir.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={Boolean(settings.ultraSimpleMode)}
          aria-label="Aşırı Basit Mod"
          onClick={() =>
            setSettings({
              ...settings,
              ultraSimpleMode: !settings.ultraSimpleMode
            })
          }
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            settings.ultraSimpleMode
              ? "border-[#E41B42] bg-[#E41B42]"
              : "border-[rgba(233,228,218,0.16)] bg-[#141619]"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              settings.ultraSimpleMode ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      </div>

      {/* Feedback & Save Button */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(233,228,218,0.08)] pt-4">
        <div className="min-h-5 text-xs">
          {feedback && (
            <span
              className={`inline-flex items-center gap-1.5 ${
                feedback.tone === "ok" ? "text-emerald-300" : "text-red-300"
              }`}
            >
              {feedback.tone === "ok" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <AlertTriangle className="h-4 w-4" />
              )}
              <span>{feedback.text}</span>
            </span>
          )}
        </div>

        <button
          type="submit"
          disabled={saving}
          className="flex items-center gap-1.5 rounded-md bg-[#E41B42] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C81639] disabled:opacity-50"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          <span>{saving ? "Kaydediliyor..." : "Ayarları Kaydet"}</span>
        </button>
      </div>
    </form>
  );
}
