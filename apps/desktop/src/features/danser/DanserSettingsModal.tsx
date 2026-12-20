import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  RotateCcw,
  Save,
  Search,
  Sliders,
  X
} from "lucide-react";
import {
  countOverrideLeaves,
  deleteAtPath,
  getAtPath,
  hsvToHex,
  isHsvColor,
  isPlainObject,
  pruneMatchingOverrides,
  setAtPath,
  type JsonRecord
} from "./danser-helpers";

export interface DanserSettingsModalProps {
  open: boolean;
  profileKey: "solo" | "versus";
  profileLabel: string;
  onClose: () => void;
  onSaved?: (overrides: Record<string, unknown>) => void;
}

interface CategoryMeta {
  id: string;
  label: string;
  subtitle: string;
}

const CATEGORIES: CategoryMeta[] = [
  { id: "Gameplay", label: "Gameplay", subtitle: "PP sayacı, hit counter, strain graph, scoreboard" },
  { id: "Playfield", label: "Playfield", subtitle: "Arka plan dim, blur, bloom, üçgenler, logo" },
  { id: "Skin", label: "Skin", subtitle: "İmleç ölçeği, renkler, varsayılan skin" },
  { id: "Cursor", label: "Cursor", subtitle: "İz stili, glow, duman, boyut" },
  { id: "Objects", label: "Objects", subtitle: "Slider, combo sayıları, follow point, renk" },
  { id: "Audio", label: "Audio", subtitle: "Genel/müzik/hitsound sesleri, offset" },
  { id: "Recording", label: "Recording", subtitle: "Motion blur, FPS, encoder, kalite" },
  { id: "CursorDance", label: "CursorDance", subtitle: "Mover ayarları (danser otomasyonu)" },
  { id: "Knockout", label: "Knockout", subtitle: "Knockout modu seçenekleri" }
];

const HIDDEN_PATHS = new Set<string>([
  "General.OsuSongsDir",
  "General.OsuSkinsDir",
  "General.OsuReplaysDir",
  "Recording.OutputDir"
]);

const ENUM_OPTIONS: Record<string, string[]> = {
  Align: ["Left", "Center", "Right"],
  ValueAlign: ["Left", "Center", "Right"],
  ProgressBar: ["Pie", "BottomRight", "Bottom"],
  Encoder: [
    "h264_nvenc",
    "libx264",
    "libx265",
    "hevc_nvenc",
    "libsvtav1",
    "av1_nvenc",
    "h264_qsv",
    "h264_amf"
  ],
  AudioCodec: ["aac", "libmp3lame", "libopus", "flac"],
  PPVersion: ["latest", "2024", "2022", "2021"],
  RateControl: ["cq", "crf", "cbr", "vbr", "abr", "icq", "cqp"],
  Profile: ["baseline", "main", "high"],
  Container: ["mp4", "mkv", "webm"],
  SortBy: ["Score", "PP", "Combo", "Accuracy"],
  "ScoreBoard.Mode": ["Normal", "Mods", "Country"]
};

function getEnumOptions(path: readonly string[]): string[] | null {
  const leaf = path[path.length - 1] ?? "";
  if (path.length >= 2) {
    const pair = `${path[path.length - 2]}.${leaf}`;
    if (pair in ENUM_OPTIONS) return ENUM_OPTIONS[pair]!;
  }
  if (leaf in ENUM_OPTIONS) return ENUM_OPTIONS[leaf]!;
  return null;
}

function getSliderSpec(key: string): { min: number; max: number; step: number } | null {
  if (/opacity|dim|alpha|flashlightdim/i.test(key)) return { min: 0, max: 1, step: 0.01 };
  if (/volume/i.test(key)) return { min: 0, max: 1, step: 0.01 };
  if (/^blur$/i.test(key)) return { min: 0, max: 1, step: 0.01 };
  if (/^scale$|fontscale|trailscale|glowendscale/i.test(key)) return { min: 0.1, max: 3, step: 0.01 };
  return null;
}

interface LeafEntry {
  path: string[];
  dotPath: string;
  label: string;
  baseValue: unknown;
}

function collectLeaves(
  obj: JsonRecord,
  prefix: string[],
  out: LeafEntry[]
): void {
  for (const [key, value] of Object.entries(obj)) {
    const p = [...prefix, key];
    const dotPath = p.join(".");
    if (HIDDEN_PATHS.has(dotPath)) continue;
    if (isPlainObject(value) && !isHsvColor(value)) {
      collectLeaves(value, p, out);
    } else {
      out.push({ path: p, dotPath, label: p.slice(1).join(" › "), baseValue: value });
    }
  }
}

export function DanserSettingsModal({
  open,
  profileKey,
  profileLabel,
  onClose,
  onSaved
}: DanserSettingsModalProps): JSX.Element | null {
  const [baseConfig, setBaseConfig] = useState<JsonRecord | null>(null);
  const [overrides, setOverrides] = useState<JsonRecord>({});
  const [activeCategory, setActiveCategory] = useState<string>("Gameplay");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSavedFlash(false);
    Promise.all([
      window.osuStudio.danser.getBaseConfig(),
      window.osuStudio.settings.get()
    ])
      .then(([base, settings]) => {
        if (cancelled) return;
        setBaseConfig(base ?? {});
        const savedProfile = settings.danserProfiles?.[profileKey];
        setOverrides(isPlainObject(savedProfile) ? (savedProfile as JsonRecord) : {});
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, profileKey]);

  const allLeavesByCategory = useMemo(() => {
    const map = new Map<string, LeafEntry[]>();
    if (!baseConfig) return map;
    for (const cat of CATEGORIES) {
      const section = baseConfig[cat.id];
      if (!isPlainObject(section)) continue;
      const leaves: LeafEntry[] = [];
      collectLeaves(section, [cat.id], leaves);
      map.set(cat.id, leaves);
    }
    return map;
  }, [baseConfig]);

  const visibleLeaves = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return allLeavesByCategory.get(activeCategory) ?? [];
    }
    const matches: LeafEntry[] = [];
    for (const cat of CATEGORIES) {
      const list = allLeavesByCategory.get(cat.id) ?? [];
      for (const leaf of list) {
        if (
          leaf.dotPath.toLowerCase().includes(q) ||
          leaf.label.toLowerCase().includes(q) ||
          cat.subtitle.toLowerCase().includes(q)
        ) {
          matches.push(leaf);
        }
      }
    }
    return matches;
  }, [activeCategory, allLeavesByCategory, searchQuery]);

  const totalModified = useMemo(() => countOverrideLeaves(overrides), [overrides]);

  const categoryModifiedCount = useCallback(
    (catId: string) => countOverrideLeaves(overrides[catId]),
    [overrides]
  );

  const handleFieldChange = useCallback(
    (path: string[], nextVal: unknown) => {
      setSavedFlash(false);
      setOverrides((prev) => {
        const updated = setAtPath(prev, path, nextVal);
        return baseConfig ? pruneMatchingOverrides(updated, baseConfig) : updated;
      });
    },
    [baseConfig]
  );

  const handleFieldReset = useCallback((path: string[]) => {
    setSavedFlash(false);
    setOverrides((prev) => deleteAtPath(prev, path));
  }, []);

  const handleResetAll = useCallback(() => {
    setSavedFlash(false);
    setOverrides({});
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const cleanDiff = baseConfig
        ? pruneMatchingOverrides(overrides, baseConfig)
        : overrides;
      const settings = await window.osuStudio.settings.get();
      const nextProfiles = {
        solo: settings.danserProfiles?.solo ?? {},
        versus: settings.danserProfiles?.versus ?? {},
        [profileKey]: cleanDiff
      };
      await window.osuStudio.settings.save({
        ...settings,
        danserProfiles: nextProfiles
      });
      setOverrides(cleanDiff);
      setSavedFlash(true);
      onSaved?.(cleanDiff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [baseConfig, onSaved, overrides, profileKey]);

  if (!open) return null;

  const isVersus = profileKey === "versus";
  const accent = isVersus ? "#E41B42" : "#FF66AA";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Danser Ayarları — ${profileLabel}`}
    >
      <div className="flex h-[86vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#243044] bg-[#0E131D] shadow-2xl">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1F2937] bg-[#121722] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sliders className="h-4.5 w-4.5 shrink-0" style={{ color: accent }} />
              <h2 className="truncate text-sm font-bold text-white">
                Danser Ayarları — {profileLabel}
              </h2>
              <span
                className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: `${accent}22`,
                  color: accent,
                  border: `1px solid ${accent}44`
                }}
              >
                {totalModified} özel ayar
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {isVersus
                ? "1v1 modu için ayrı profil. PPCounter, HitCounter ve StrainGraph elle değiştirilmezse otomatik 4:3 sağ kenara hizalanır."
                : "Tekli render için ayrı profil. Orijinal config/Render.json dosyası asla değiştirilmez."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={totalModified === 0 || saving}
              onClick={handleResetAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Tümünü Sıfırla</span>
            </button>
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold text-white transition-colors disabled:opacity-50"
              style={{ backgroundColor: accent }}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedFlash ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{savedFlash ? "Kaydedildi" : "Kaydet"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="rounded-lg border border-[#1F2937] bg-[#0B0E14] p-1.5 text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Search Strip */}
        <div className="border-b border-[#1F2937] bg-[#101520] px-5 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Ayar ara... (örn: PPCounter, HitCounter, Dim, MotionBlur, Cursor, Volume)"
              className="h-8.5 w-full rounded-lg border border-[#1F2937] bg-[#0B0E14] pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                aria-label="Aramayı temizle"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Sidebar */}
          {!searchQuery.trim() && (
            <aside className="w-56 shrink-0 overflow-y-auto border-r border-[#1F2937] bg-[#111622] p-2.5 space-y-1">
              {CATEGORIES.filter((cat) => allLeavesByCategory.has(cat.id)).map((cat) => {
                const modCount = categoryModifiedCount(cat.id);
                const active = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategory(cat.id)}
                    className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                      active
                        ? "bg-slate-800/80 text-white"
                        : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">{cat.label}</span>
                      {modCount > 0 && (
                        <span
                          className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold"
                          style={{ backgroundColor: `${accent}28`, color: accent }}
                        >
                          {modCount}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-slate-500">{cat.subtitle}</div>
                  </button>
                );
              })}
            </aside>
          )}

          {/* Field List */}
          <div className="min-w-0 flex-1 overflow-y-auto p-4 space-y-2">
            {loading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: accent }} />
                <span>Danser ayarları yükleniyor...</span>
              </div>
            ) : error ? (
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 text-rose-400" />
                <span>{error}</span>
              </div>
            ) : visibleLeaves.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-xs text-slate-500">
                Eşleşen ayar bulunamadı.
              </div>
            ) : (
              visibleLeaves.map((leaf) => {
                const overrideVal = getAtPath(overrides, leaf.path);
                const isModified = overrideVal !== undefined;
                const currentVal = isModified ? overrideVal : leaf.baseValue;
                const enumOpts = getEnumOptions(leaf.path);
                const leafKey = leaf.path[leaf.path.length - 1] ?? "";
                const sliderSpec = getSliderSpec(leafKey);

                return (
                  <div
                    key={leaf.dotPath}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 transition-colors ${
                      isModified
                        ? "border-slate-600/80 bg-[#161D2B]"
                        : "border-[#1F2937] bg-[#111622]/70"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {isModified && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: accent }}
                          />
                        )}
                        <span className="truncate font-mono text-xs font-medium text-slate-200">
                          {searchQuery.trim() ? leaf.dotPath : leaf.label}
                        </span>
                      </div>
                      {isModified && (
                        <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                          Varsayılan: {JSON.stringify(leaf.baseValue)}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {typeof currentVal === "boolean" ? (
                        <button
                          type="button"
                          onClick={() => handleFieldChange(leaf.path, !currentVal)}
                          className={`relative h-6 w-11 rounded-full transition-colors ${
                            currentVal ? "bg-emerald-500" : "bg-slate-700"
                          }`}
                          aria-pressed={currentVal}
                        >
                          <span
                            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                              currentVal ? "left-5.5" : "left-0.5"
                            }`}
                          />
                        </button>
                      ) : enumOpts ? (
                        <select
                          value={String(currentVal ?? "")}
                          onChange={(e) => handleFieldChange(leaf.path, e.target.value)}
                          className="h-8 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-100 focus:border-slate-500 focus:outline-none"
                        >
                          {enumOpts.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : isHsvColor(currentVal) ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="h-6 w-6 rounded border border-white/20"
                            style={{
                              backgroundColor: hsvToHex(
                                currentVal.Hue,
                                currentVal.Saturation,
                                currentVal.Value
                              )
                            }}
                            title={`H:${Math.round(currentVal.Hue)} S:${currentVal.Saturation.toFixed(2)} V:${currentVal.Value.toFixed(2)}`}
                          />
                          {(["Hue", "Saturation", "Value"] as const).map((ch) => (
                            <label key={ch} className="flex items-center gap-1 text-[10px] text-slate-400">
                              <span>{ch[0]}</span>
                              <input
                                type="range"
                                min={0}
                                max={ch === "Hue" ? 360 : 1}
                                step={ch === "Hue" ? 1 : 0.01}
                                value={currentVal[ch]}
                                onChange={(e) =>
                                  handleFieldChange(leaf.path, {
                                    ...currentVal,
                                    [ch]: Number(e.target.value)
                                  })
                                }
                                className="w-16 accent-rose-500"
                              />
                            </label>
                          ))}
                        </div>
                      ) : typeof currentVal === "number" ? (
                        <div className="flex items-center gap-2">
                          {sliderSpec && (
                            <input
                              type="range"
                              min={sliderSpec.min}
                              max={sliderSpec.max}
                              step={sliderSpec.step}
                              value={currentVal}
                              onChange={(e) =>
                                handleFieldChange(leaf.path, Number(e.target.value))
                              }
                              className="w-24 accent-rose-500"
                            />
                          )}
                          <input
                            type="number"
                            step={sliderSpec?.step ?? "any"}
                            value={currentVal}
                            onChange={(e) => {
                              const n = Number(e.target.value);
                              if (Number.isFinite(n)) handleFieldChange(leaf.path, n);
                            }}
                            className="h-8 w-24 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2 font-mono text-xs text-slate-100 focus:border-slate-500 focus:outline-none"
                          />
                        </div>
                      ) : typeof currentVal === "string" ? (
                        <input
                          type="text"
                          value={currentVal}
                          onChange={(e) => handleFieldChange(leaf.path, e.target.value)}
                          className="h-8 w-44 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 text-xs text-slate-100 focus:border-slate-500 focus:outline-none"
                        />
                      ) : (
                        <textarea
                          rows={2}
                          defaultValue={JSON.stringify(currentVal)}
                          onBlur={(e) => {
                            try {
                              const parsed = JSON.parse(e.target.value);
                              handleFieldChange(leaf.path, parsed);
                            } catch {
                              // keep previous value on invalid JSON
                            }
                          }}
                          className="w-60 rounded-lg border border-[#1F2937] bg-[#0B0E14] p-1.5 font-mono text-[10px] text-slate-200 focus:border-slate-500 focus:outline-none"
                        />
                      )}

                      {isModified && (
                        <button
                          type="button"
                          onClick={() => handleFieldReset(leaf.path)}
                          title="Varsayılana döndür"
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#1F2937] bg-[#0B0E14] text-slate-400 hover:text-white"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
