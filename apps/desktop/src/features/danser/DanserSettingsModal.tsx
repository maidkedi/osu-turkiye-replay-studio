import { useCallback, useEffect, useId, useMemo, useRef, useState, type JSX } from "react";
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
  VERSUS_CONFIG_FILES,
  VERSUS_SHARED_SETTINGS,
  resolveVersusProfile,
  withVersusProfile,
  type DanserProfiles,
  type VersusLayout,
  type VersusSide
} from "@osu-render/contracts";
import { danserDefaults, matchPreset, presetOverrides } from "./danser-defaults";
import { versusSideLabel } from "../versus/versus-helpers";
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
  /** Solo, or the 1v1 layout whose two player profiles are edited. */
  target: "solo" | VersusLayout;
  profileLabel: string;
  onClose: () => void;
  onSaved?: (profiles: DanserProfiles) => void;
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
  "ScoreBoard.Mode": ["Normal", "Country", "Friends", "Team"]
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
  target,
  profileLabel,
  onClose,
  onSaved
}: DanserSettingsModalProps): JSX.Element | null {
  // Both players' edits are kept until saved, so switching between them loses nothing. Solo uses "left".
  const [side, setSide] = useState<VersusSide>("left");
  const [drafts, setDrafts] = useState<Record<VersusSide, JsonRecord>>({ left: {}, right: {} });
  const overrides = drafts[side];
  const baseConfig = danserDefaults(target, side);
  const setOverrides = useCallback(
    (update: (current: JsonRecord) => JsonRecord) =>
      setDrafts((prev) => ({ ...prev, [side]: update(prev[side]) })),
    [side]
  );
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
    window.osuStudio.settings
      .get()
      .then((settings) => {
        if (cancelled) return;
        const profiles = settings.danserProfiles;
        setSide("left");
        setDrafts(
          target === "solo"
            ? { left: profiles?.solo ?? {}, right: {} }
            : {
                left: resolveVersusProfile(profiles, target, "left"),
                right: resolveVersusProfile(profiles, target, "right")
              }
        );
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
  }, [open, target]);

  const allLeavesByCategory = useMemo(() => {
    const map = new Map<string, LeafEntry[]>();
    for (const cat of CATEGORIES) {
      const section = baseConfig[cat.id];
      if (!isPlainObject(section)) continue;
      const leaves: LeafEntry[] = [];
      collectLeaves(section, [cat.id], leaves);
      map.set(
        cat.id,
        // Timing always comes from the first player; showing it for the second would do nothing.
        side === "right"
          ? leaves.filter((l) => !VERSUS_SHARED_SETTINGS.some(([s, key]) => l.path[0] === s && l.path[1] === key))
          : leaves
      );
    }
    return map;
  }, [baseConfig, side]);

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
        return pruneMatchingOverrides(updated, baseConfig);
      });
    },
    [baseConfig, setOverrides]
  );

  const handleFieldReset = useCallback((path: string[]) => {
    setSavedFlash(false);
    setOverrides((prev) => deleteAtPath(prev, path));
  }, [setOverrides]);

  const handleResetAll = useCallback(() => {
    setSavedFlash(false);
    setOverrides(() => ({}));
  }, [setOverrides]);

  const handlePreset = useCallback(
    (source: string) => {
      if (target === "solo" || (source !== "left" && source !== "right")) return;
      setSavedFlash(false);
      setOverrides(() => presetOverrides(target, side, source));
    },
    [setOverrides, side, target]
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const clean = (s: VersusSide) => pruneMatchingOverrides(drafts[s], danserDefaults(target, s));
      const next = { left: clean("left"), right: clean("right") };
      const settings = await window.osuStudio.settings.get();
      const nextProfiles: DanserProfiles =
        target === "solo"
          ? { versus: {}, ...settings.danserProfiles, solo: next.left }
          : withVersusProfile(
              withVersusProfile(settings.danserProfiles, target, "left", next.left),
              target,
              "right",
              next.right
            );
      await window.osuStudio.settings.save({
        ...settings,
        danserProfiles: nextProfiles
      });
      setDrafts(next);
      setSavedFlash(true);
      onSaved?.(nextProfiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [drafts, onSaved, target]);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  const isVersus = target !== "solo";

  const isOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>): boolean => {
    const rect = e.currentTarget.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onPointerDown={(e) => {
        pressedOutsideRef.current = isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isOutsideDialog(e)) {
          onClose();
        }
        pressedOutsideRef.current = false;
      }}
      className="m-auto h-[86vh] w-[calc(100vw-2rem)] max-w-5xl overflow-hidden rounded-2xl border border-[rgba(233,228,218,0.12)] bg-[#141619] p-0 text-[#E9E4DA] shadow-2xl open:flex open:flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(233,228,218,0.08)] bg-[#101215] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <Sliders className="h-4 w-4 shrink-0 text-[#A6A199]" strokeWidth={1.5} />
              <h1 id={titleId} className="truncate text-sm font-semibold text-[#E9E4DA]">
                Danser ayarları · {profileLabel}
              </h1>
              <span className="font-mono text-[11px] tabular-nums text-[#A6A199]">
                {totalModified} özel
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[#6F6B64]">
              {isVersus
                ? "1v1 profili · Her oyuncunun kendi varsayılan ayar dosyası vardır"
                : "Tekli render profili · Orijinal config/Render.json değiştirilmez"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={totalModified === 0 || saving}
              onClick={handleResetAll}
              className="studio-btn-secondary h-8 px-3 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />
              <span>Tümünü sıfırla</span>
            </button>
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void handleSave()}
              className="studio-btn-primary h-8 px-4 text-xs"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedFlash ? (
                <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
              ) : (
                <Save className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              <span>{savedFlash ? "Kaydedildi" : "Kaydet"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="studio-btn-ghost h-8 w-8 p-0"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        </header>

        {/* Search Strip */}
        <div className="space-y-2.5 border-b border-[rgba(233,228,218,0.08)] bg-[#141619] px-5 py-2.5">
          {target !== "solo" && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215] p-0.5">
                {(["left", "right"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={side === option}
                    onClick={() => setSide(option)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      side === option ? "bg-[#E41B42] text-[#FAF8F5]" : "text-[#A6A199] hover:text-[#E9E4DA]"
                    }`}
                  >
                    {versusSideLabel(target, option)}
                  </button>
                ))}
              </div>
              {side === "right" && (
                <span className="text-[10px] text-[#6F6B64]">
                  Giriş, bitiş ve sonuç ekranı süreleri diğer oyuncudan alınır; yoksa iki video kayar.
                </span>
              )}
            </div>
          )}
          {target !== "solo" && (
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-2 text-xs text-[#A6A199]">
                <span>Hazır ayar</span>
                <select
                  data-testid="danser-preset"
                  value={matchPreset(target, side, overrides)}
                  disabled={loading || saving}
                  onChange={(e) => handlePreset(e.target.value)}
                  className="h-8 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#101215] px-2.5 text-xs text-[#E9E4DA] focus:border-[rgba(233,228,218,0.28)] focus:outline-none"
                >
                  {(["left", "right"] as const).map((source) => (
                    <option key={source} value={source}>
                      {VERSUS_CONFIG_FILES[target][source].replace(".json", "")}
                      {source === side ? " (varsayılan)" : ""}
                    </option>
                  ))}
                  {matchPreset(target, side, overrides) === "custom" && <option value="custom">Özel</option>}
                </select>
              </label>
              <span className="text-[10px] text-[#6F6B64]">
                Seçilen, bu oyuncunun tüm ayarlarının yerine geçer; skin aynı kalır. Kaydet'e basana kadar kaydedilmez.
              </span>
            </div>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6F6B64]" strokeWidth={1.5} />
            <input
              type="text"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Ayar ara (PPCounter, HitCounter, Dim, MotionBlur, Cursor, Volume)"
              className="studio-input h-8.5 pl-9 pr-8"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6F6B64] hover:text-[#E9E4DA]"
                aria-label="Aramayı temizle"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Sidebar */}
          {!searchQuery.trim() && (
            <aside className="w-56 shrink-0 space-y-1 overflow-y-auto border-r border-[rgba(233,228,218,0.08)] bg-[#101215] p-2.5">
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
                        ? "bg-[#23292E]/80 text-white"
                        : "text-[#A6A199] hover:bg-[#23292E]/40 hover:text-[#E9E4DA]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">{cat.label}</span>
                      {modCount > 0 && (
                        <span
                          className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold"
                          style={{ backgroundColor: "rgba(228,27,66,0.16)", color: "#E41B42" }}
                        >
                          {modCount}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-[#6F6B64]">{cat.subtitle}</div>
                  </button>
                );
              })}
            </aside>
          )}

          {/* Field List */}
          <div className="min-w-0 flex-1 overflow-y-auto p-4 space-y-2">
            {loading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-[#A6A199]">
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: "#A6A199" }} />
                <span>Danser ayarları yükleniyor...</span>
              </div>
            ) : error ? (
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 text-rose-400" />
                <span>{error}</span>
              </div>
            ) : visibleLeaves.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-xs text-[#6F6B64]">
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
                        ? "border-[rgba(233,228,218,0.22)] bg-[#23292E]"
                        : "border-[rgba(233,228,218,0.08)] bg-[#101215]/70"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {isModified && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: "#E41B42" }}
                          />
                        )}
                        <span className="truncate font-mono text-xs font-medium text-[#E9E4DA]">
                          {searchQuery.trim() ? leaf.dotPath : leaf.label}
                        </span>
                      </div>
                      {isModified && (
                        <div className="mt-0.5 font-mono text-[10px] text-[#6F6B64]">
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
                            currentVal ? "bg-emerald-500" : "bg-[#23292E]"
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
                          className="h-8 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 text-xs text-[#E9E4DA] focus:border-[rgba(233,228,218,0.28)] focus:outline-none"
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
                            <label key={ch} className="flex items-center gap-1 text-[10px] text-[#A6A199]">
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
                                className="w-16 accent-[#E41B42]"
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
                              className="w-24 accent-[#E41B42]"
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
                            className="h-8 w-24 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 font-mono text-xs text-[#E9E4DA] focus:border-[rgba(233,228,218,0.28)] focus:outline-none"
                          />
                        </div>
                      ) : typeof currentVal === "string" ? (
                        <input
                          type="text"
                          value={currentVal}
                          onChange={(e) => handleFieldChange(leaf.path, e.target.value)}
                          className="h-8 w-44 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 text-xs text-[#E9E4DA] focus:border-[rgba(233,228,218,0.28)] focus:outline-none"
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
                          className="w-60 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] p-1.5 font-mono text-[10px] text-[#E9E4DA] focus:border-[rgba(233,228,218,0.28)] focus:outline-none"
                        />
                      )}

                      {isModified && (
                        <button
                          type="button"
                          onClick={() => handleFieldReset(leaf.path)}
                          title="Varsayılana döndür"
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] text-[#A6A199] hover:text-white"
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
    </dialog>
  );
}
