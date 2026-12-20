import { useMemo } from "react";
import type {
  BeatmapBgLayer,
  FlagLayer,
  GradeIconLayer,
  ImageLayer,
  ImageMask,
  LayerShadow,
  ModStripLayer,
  StaticPngLayer,
  TemplateLayer,
  TextLayer
} from "@osu-render/contracts";
import type { AssetItem } from "../../shared/ipc";
import { ImagePlus, Sliders } from "lucide-react";
import { LAYER_TYPE_LABELS } from "./layerPresets";

interface PropertyInspectorProps {
  layer: TemplateLayer | null;
  installedFonts: AssetItem[];
  onChangeLayer: (updated: TemplateLayer) => void;
  onRenameLayer: (oldId: string, newId: string) => void;
  onReplaceStaticPng: (layerId: string) => void;
}

const SYSTEM_FONTS = [
  "Segoe UI, Inter, Arial, sans-serif",
  "Inter, Segoe UI, sans-serif",
  "Arial, Helvetica, sans-serif",
  "Consolas, monospace",
  "Impact, Arial Black, sans-serif"
];

const DEFAULT_SHADOW: LayerShadow = {
  color: "rgba(0, 0, 0, 0.6)",
  blur: 10,
  offsetX: 0,
  offsetY: 4
};

function normalizeHexForPicker(value: string): string {
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return "#ffffff";
}

function NumberInput({
  label,
  value,
  step = 1,
  min,
  max,
  onChange
}: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  onChange: (val: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-medium text-[#A6A199]">{label}</span>
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => {
          const parsed = Number(e.target.value);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
        className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] tabular-nums focus:border-[#E41B42] focus:outline-none"
      />
    </label>
  );
}

function ColorInput({
  label,
  value,
  onChange
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-medium text-[#A6A199]">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={normalizeHexForPicker(value)}
          onChange={(e) => onChange(e.target.value)}
          className="h-7 w-7 shrink-0 cursor-pointer rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] p-0.5"
        />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="min-w-0 flex-1 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
        />
      </div>
    </label>
  );
}

function ToggleRow({
  label,
  checked,
  onChange
}: {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between rounded border border-[rgba(233,228,218,0.08)] bg-[#141619]/60 px-2.5 py-1.5 text-xs text-[#E9E4DA]">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3.5 w-3.5 accent-[#E41B42]"
      />
    </label>
  );
}

function ShadowEditor({
  shadow,
  onChange
}: {
  shadow: LayerShadow | undefined;
  onChange: (next: LayerShadow | undefined) => void;
}) {
  return (
    <div className="space-y-2 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619]/50 p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold text-[#A6A199]">Gölge (Shadow)</span>
        <input
          type="checkbox"
          checked={Boolean(shadow)}
          onChange={(e) => onChange(e.target.checked ? { ...DEFAULT_SHADOW } : undefined)}
          className="h-3.5 w-3.5 accent-[#E41B42]"
        />
      </div>
      {shadow && (
        <div className="space-y-2">
          <ColorInput
            label="Gölge Rengi"
            value={shadow.color}
            onChange={(color) => onChange({ ...shadow, color })}
          />
          <div className="grid grid-cols-3 gap-1.5">
            <NumberInput
              label="Blur"
              min={0}
              value={shadow.blur}
              onChange={(blur) => onChange({ ...shadow, blur: Math.max(0, blur) })}
            />
            <NumberInput
              label="X"
              value={shadow.offsetX}
              onChange={(offsetX) => onChange({ ...shadow, offsetX })}
            />
            <NumberInput
              label="Y"
              value={shadow.offsetY}
              onChange={(offsetY) => onChange({ ...shadow, offsetY })}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function PropertyInspector({
  layer,
  installedFonts,
  onChangeLayer,
  onRenameLayer,
  onReplaceStaticPng
}: PropertyInspectorProps) {
  const fontOptions = useMemo(() => {
    const customNames = installedFonts.map((f) => f.stem);
    return Array.from(new Set([...customNames, ...SYSTEM_FONTS]));
  }, [installedFonts]);

  if (!layer) {
    return (
      <aside className="flex h-full w-80 shrink-0 flex-col border-l border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-4">
        <div className="mb-3 flex items-center gap-2">
          <Sliders className="h-4 w-4 text-[#E41B42]" />
          <h2 className="text-xs font-semibold tracking-wider text-[#E9E4DA] uppercase">
            Özellikler
          </h2>
        </div>
        <div className="flex flex-1 items-center justify-center rounded-md border border-dashed border-[rgba(233,228,218,0.08)] p-4 text-center text-xs text-[#6F6B64]">
          Düzenlemek için soldaki listeden veya tuvalden bir katman seçin.
        </div>
      </aside>
    );
  }

  const updateBase = (patch: Partial<TemplateLayer>) => {
    onChangeLayer({ ...layer, ...patch } as TemplateLayer);
  };

  const renderTypeSpecific = () => {
    switch (layer.type) {
      case "text": {
        const textLayer: TextLayer = layer;
        const updateText = (patch: Partial<TextLayer>) =>
          onChangeLayer({ ...textLayer, ...patch });

        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Metin Özellikleri
            </h3>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">
                Metin / Token (ör. {"{{player.username}}"})
              </span>
              <input
                type="text"
                value={textLayer.text}
                onChange={(e) => updateText({ text: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1.5 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Font Ailesi</span>
              <select
                value={fontOptions.includes(textLayer.fontFamily) ? textLayer.fontFamily : "__custom__"}
                onChange={(e) => {
                  if (e.target.value !== "__custom__") {
                    updateText({ fontFamily: e.target.value });
                  }
                }}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1.5 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                {installedFonts.length > 0 && (
                  <optgroup label="Yüklü Fontlar (assets/fonts)">
                    {installedFonts.map((f) => (
                      <option key={f.name} value={f.stem}>
                        {f.stem}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Sistem Fontları">
                  {SYSTEM_FONTS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </optgroup>
                {!fontOptions.includes(textLayer.fontFamily) && (
                  <option value="__custom__">Özel ({textLayer.fontFamily})</option>
                )}
              </select>
              <input
                type="text"
                value={textLayer.fontFamily}
                onChange={(e) => updateText({ fontFamily: e.target.value })}
                placeholder="Özel font ailesi..."
                className="mt-1 w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-[11px] text-[#A6A199] focus:border-[#E41B42] focus:outline-none"
              />
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <NumberInput
                label="Font Boyutu"
                min={6}
                value={textLayer.fontSize}
                onChange={(fontSize) => updateText({ fontSize: Math.max(6, fontSize) })}
              />
              <NumberInput
                label="Min Boyut"
                min={6}
                value={textLayer.minFontSize}
                onChange={(minFontSize) => updateText({ minFontSize: Math.max(6, minFontSize) })}
              />
              <NumberInput
                label="Max Genişlik"
                min={0}
                value={textLayer.maxWidth ?? 0}
                onChange={(val) => updateText({ maxWidth: val > 0 ? val : undefined })}
              />
            </div>

            <ColorInput
              label="Metin Rengi"
              value={textLayer.color}
              onChange={(color) => updateText({ color })}
            />

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[#A6A199]">Yatay Hiza</span>
                <select
                  value={textLayer.align}
                  onChange={(e) =>
                    updateText({ align: e.target.value as TextLayer["align"] })
                  }
                  className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                >
                  <option value="left">Sol</option>
                  <option value="center">Orta</option>
                  <option value="right">Sağ</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[#A6A199]">Dikey Hiza</span>
                <select
                  value={textLayer.verticalAlign}
                  onChange={(e) =>
                    updateText({
                      verticalAlign: e.target.value as TextLayer["verticalAlign"]
                    })
                  }
                  className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                >
                  <option value="top">Üst</option>
                  <option value="middle">Orta</option>
                  <option value="bottom">Alt</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <ToggleRow
                label="Kalın (Bold)"
                checked={textLayer.bold}
                onChange={(bold) => updateText({ bold })}
              />
              <ToggleRow
                label="İtalik"
                checked={textLayer.italic}
                onChange={(italic) => updateText({ italic })}
              />
              <ToggleRow
                label="Otomatik Küçült"
                checked={textLayer.autoShrink}
                onChange={(autoShrink) => updateText({ autoShrink })}
              />
              <ToggleRow
                label="Boşsa Gizle"
                checked={textLayer.hideIfEmpty}
                onChange={(hideIfEmpty) => updateText({ hideIfEmpty })}
              />
              <ToggleRow
                label="Büyük Harf"
                checked={textLayer.uppercase}
                onChange={(uppercase) => updateText({ uppercase })}
              />
            </div>

            {/* Background box */}
            <div className="space-y-2 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619]/50 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#A6A199]">Arka Plan Kutusu</span>
                <input
                  type="checkbox"
                  checked={Boolean(textLayer.background)}
                  onChange={(e) =>
                    updateText({
                      background: e.target.checked
                        ? {
                            color: "rgba(20, 24, 38, 0.9)",
                            gradientAngleDeg: 135,
                            borderColor: "rgba(255, 255, 255, 0.18)",
                            borderWidth: 1.5,
                            borderRadius: 8,
                            paddingX: 12,
                            paddingY: 6
                          }
                        : undefined
                    })
                  }
                  className="h-3.5 w-3.5 accent-[#E41B42]"
                />
              </div>
              {textLayer.background && (
                <div className="space-y-2">
                  <ColorInput
                    label="Dolgu Rengi"
                    value={textLayer.background.color}
                    onChange={(color) =>
                      updateText({ background: { ...textLayer.background!, color } })
                    }
                  />
                  <ColorInput
                    label="Gradyan Bitiş (opsiyonel)"
                    value={textLayer.background.gradientEndColor ?? ""}
                    onChange={(val) =>
                      updateText({
                        background: {
                          ...textLayer.background!,
                          gradientEndColor: val.trim() ? val : undefined
                        }
                      })
                    }
                  />
                  <ColorInput
                    label="Çerçeve Rengi"
                    value={textLayer.background.borderColor ?? ""}
                    onChange={(val) =>
                      updateText({
                        background: {
                          ...textLayer.background!,
                          borderColor: val.trim() ? val : undefined
                        }
                      })
                    }
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <NumberInput
                      label="Köşe Yarıçapı"
                      min={0}
                      value={textLayer.background.borderRadius}
                      onChange={(borderRadius) =>
                        updateText({
                          background: {
                            ...textLayer.background!,
                            borderRadius: Math.max(0, borderRadius)
                          }
                        })
                      }
                    />
                    <NumberInput
                      label="Çerçeve Kalınlık"
                      min={0}
                      step={0.5}
                      value={textLayer.background.borderWidth}
                      onChange={(borderWidth) =>
                        updateText({
                          background: {
                            ...textLayer.background!,
                            borderWidth: Math.max(0, borderWidth)
                          }
                        })
                      }
                    />
                    <NumberInput
                      label="Padding X"
                      min={0}
                      value={textLayer.background.paddingX}
                      onChange={(paddingX) =>
                        updateText({
                          background: {
                            ...textLayer.background!,
                            paddingX: Math.max(0, paddingX)
                          }
                        })
                      }
                    />
                    <NumberInput
                      label="Padding Y"
                      min={0}
                      value={textLayer.background.paddingY}
                      onChange={(paddingY) =>
                        updateText({
                          background: {
                            ...textLayer.background!,
                            paddingY: Math.max(0, paddingY)
                          }
                        })
                      }
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Stroke */}
            <div className="space-y-2 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619]/50 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#A6A199]">Dış Çizgi (Stroke)</span>
                <input
                  type="checkbox"
                  checked={Boolean(textLayer.stroke)}
                  onChange={(e) =>
                    updateText({
                      stroke: e.target.checked
                        ? { color: "rgba(0, 0, 0, 0.75)", width: 3 }
                        : undefined
                    })
                  }
                  className="h-3.5 w-3.5 accent-[#E41B42]"
                />
              </div>
              {textLayer.stroke && (
                <div className="space-y-2">
                  <ColorInput
                    label="Stroke Rengi"
                    value={textLayer.stroke.color}
                    onChange={(color) =>
                      updateText({ stroke: { ...textLayer.stroke!, color } })
                    }
                  />
                  <NumberInput
                    label="Stroke Kalınlığı"
                    min={0}
                    step={0.5}
                    value={textLayer.stroke.width}
                    onChange={(width) =>
                      updateText({ stroke: { ...textLayer.stroke!, width: Math.max(0, width) } })
                    }
                  />
                </div>
              )}
            </div>

            <ShadowEditor
              shadow={textLayer.shadow}
              onChange={(shadow) => updateText({ shadow })}
            />
          </div>
        );
      }

      case "beatmap_bg": {
        const bgLayer: BeatmapBgLayer = layer;
        const updateBg = (patch: Partial<BeatmapBgLayer>) =>
          onChangeLayer({ ...bgLayer, ...patch });
        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Beatmap Arka Planı
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Kaynak (src)</span>
              <input
                type="text"
                value={bgLayer.src}
                onChange={(e) => updateBg({ src: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              <NumberInput
                label="Blur (px)"
                min={0}
                value={bgLayer.blurPx}
                onChange={(blurPx) => updateBg({ blurPx: Math.max(0, blurPx) })}
              />
              <NumberInput
                label="Karartma"
                min={0}
                max={1}
                step={0.05}
                value={bgLayer.dim}
                onChange={(dim) => updateBg({ dim: Math.min(1, Math.max(0, dim)) })}
              />
              <NumberInput
                label="Vinyet"
                min={0}
                max={1}
                step={0.05}
                value={bgLayer.vignette}
                onChange={(vignette) =>
                  updateBg({ vignette: Math.min(1, Math.max(0, vignette)) })
                }
              />
            </div>
            <ColorInput
              label="Yedek Renk (Fallback)"
              value={bgLayer.fallbackColor}
              onChange={(fallbackColor) => updateBg({ fallbackColor })}
            />
          </div>
        );
      }

      case "static_png": {
        const pngLayer: StaticPngLayer = layer;
        const updatePng = (patch: Partial<StaticPngLayer>) =>
          onChangeLayer({ ...pngLayer, ...patch });
        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Şeffaf PNG Katmanı
            </h3>
            <button
              type="button"
              onClick={() => onReplaceStaticPng(pngLayer.id)}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[#E41B42]/50 bg-[#E41B42]/15 px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] hover:bg-[#E41B42]/25"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              <span>PNG Değiştir</span>
            </button>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Dosya Yolu (src)</span>
              <input
                type="text"
                value={pngLayer.src}
                onChange={(e) => updatePng({ src: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-[11px] text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Sığdırma (Fit)</span>
              <select
                value={pngLayer.fit}
                onChange={(e) =>
                  updatePng({ fit: e.target.value as StaticPngLayer["fit"] })
                }
                className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                <option value="fill">Fill (Esnet)</option>
                <option value="contain">Contain (Sığdır)</option>
                <option value="cover">Cover (Kapla)</option>
              </select>
            </label>
            <ToggleRow
              label="Opsiyonel (Dosya yoksa atla)"
              checked={pngLayer.optional}
              onChange={(optional) => updatePng({ optional })}
            />
          </div>
        );
      }

      case "image": {
        const imgLayer: ImageLayer = layer;
        const updateImg = (patch: Partial<ImageLayer>) =>
          onChangeLayer({ ...imgLayer, ...patch });
        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Görsel / Avatar Katmanı
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Kaynak (src)</span>
              <input
                type="text"
                value={imgLayer.src}
                onChange={(e) => updateImg({ src: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[#A6A199]">Maske</span>
                <select
                  value={imgLayer.mask}
                  onChange={(e) => updateImg({ mask: e.target.value as ImageMask })}
                  className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                >
                  <option value="rect">Dikdörtgen</option>
                  <option value="rounded">Yuvarlatılmış</option>
                  <option value="circle">Daire</option>
                  <option value="parallelogram">Paralelkenar</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[#A6A199]">Sığdırma</span>
                <select
                  value={imgLayer.fit}
                  onChange={(e) =>
                    updateImg({ fit: e.target.value as ImageLayer["fit"] })
                  }
                  className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                >
                  <option value="cover">Cover</option>
                  <option value="contain">Contain</option>
                  <option value="fill">Fill</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <NumberInput
                label="Köşe Yarıçapı"
                min={0}
                value={imgLayer.borderRadius}
                onChange={(borderRadius) =>
                  updateImg({ borderRadius: Math.max(0, borderRadius) })
                }
              />
              <NumberInput
                label="Çerçeve Kalınlık"
                min={0}
                step={0.5}
                value={imgLayer.borderWidth}
                onChange={(borderWidth) =>
                  updateImg({ borderWidth: Math.max(0, borderWidth) })
                }
              />
            </div>
            <ColorInput
              label="Çerçeve Rengi"
              value={imgLayer.borderColor ?? ""}
              onChange={(val) =>
                updateImg({ borderColor: val.trim() ? val : undefined })
              }
            />
            <ColorInput
              label="Yedek Renk"
              value={imgLayer.fallbackColor}
              onChange={(fallbackColor) => updateImg({ fallbackColor })}
            />
            <ShadowEditor
              shadow={imgLayer.shadow}
              onChange={(shadow) => updateImg({ shadow })}
            />
          </div>
        );
      }

      case "flag": {
        const flagLayer: FlagLayer = layer;
        const updateFlag = (patch: Partial<FlagLayer>) =>
          onChangeLayer({ ...flagLayer, ...patch });
        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Bayrak Katmanı
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Ülke Kodu</span>
              <input
                type="text"
                value={flagLayer.countryCode}
                onChange={(e) => updateFlag({ countryCode: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[#A6A199]">Maske</span>
                <select
                  value={flagLayer.mask}
                  onChange={(e) => updateFlag({ mask: e.target.value as ImageMask })}
                  className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                >
                  <option value="rect">Dikdörtgen</option>
                  <option value="rounded">Yuvarlatılmış</option>
                  <option value="circle">Daire</option>
                  <option value="parallelogram">Paralelkenar</option>
                </select>
              </label>
              <NumberInput
                label="Köşe Yarıçapı"
                min={0}
                value={flagLayer.borderRadius}
                onChange={(borderRadius) =>
                  updateFlag({ borderRadius: Math.max(0, borderRadius) })
                }
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <NumberInput
                label="Çerçeve Kalınlık"
                min={0}
                step={0.5}
                value={flagLayer.borderWidth}
                onChange={(borderWidth) =>
                  updateFlag({ borderWidth: Math.max(0, borderWidth) })
                }
              />
              <ColorInput
                label="Çerçeve Rengi"
                value={flagLayer.borderColor ?? ""}
                onChange={(val) =>
                  updateFlag({ borderColor: val.trim() ? val : undefined })
                }
              />
            </div>
            <ShadowEditor
              shadow={flagLayer.shadow}
              onChange={(shadow) => updateFlag({ shadow })}
            />
          </div>
        );
      }

      case "mod_strip": {
        const modLayer: ModStripLayer = layer;
        const updateMods = (patch: Partial<ModStripLayer>) =>
          onChangeLayer({ ...modLayer, ...patch });
        const modsText = Array.isArray(modLayer.mods)
          ? modLayer.mods.join(",")
          : modLayer.mods;

        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Mod Şeridi
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Mod Kaynağı</span>
              <input
                type="text"
                value={modsText}
                onChange={(e) => updateMods({ mods: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              <NumberInput
                label="İkon G"
                min={8}
                value={modLayer.iconWidth}
                onChange={(iconWidth) =>
                  updateMods({ iconWidth: Math.max(8, iconWidth) })
                }
              />
              <NumberInput
                label="İkon Y"
                min={8}
                value={modLayer.iconHeight}
                onChange={(iconHeight) =>
                  updateMods({ iconHeight: Math.max(8, iconHeight) })
                }
              />
              <NumberInput
                label="Boşluk"
                value={modLayer.gap}
                onChange={(gap) => updateMods({ gap })}
              />
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Hizalama</span>
              <select
                value={modLayer.align}
                onChange={(e) =>
                  updateMods({ align: e.target.value as ModStripLayer["align"] })
                }
                className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                <option value="left">Sol</option>
                <option value="center">Orta</option>
                <option value="right">Sağ</option>
              </select>
            </label>
            <ToggleRow
              label="NoMod Gizle"
              checked={modLayer.hideNoMod}
              onChange={(hideNoMod) => updateMods({ hideNoMod })}
            />
            <ShadowEditor
              shadow={modLayer.shadow}
              onChange={(shadow) => updateMods({ shadow })}
            />
          </div>
        );
      }

      case "grade_icon": {
        const gradeLayer: GradeIconLayer = layer;
        const updateGrade = (patch: Partial<GradeIconLayer>) =>
          onChangeLayer({ ...gradeLayer, ...patch });
        return (
          <div className="space-y-3 border-t border-[rgba(233,228,218,0.08)] pt-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
              Grade İkonu
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Grade Kaynağı</span>
              <input
                type="text"
                value={gradeLayer.grade}
                onChange={(e) => updateGrade({ grade: e.target.value })}
                className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[#A6A199]">Sığdırma</span>
              <select
                value={gradeLayer.fit}
                onChange={(e) =>
                  updateGrade({ fit: e.target.value as GradeIconLayer["fit"] })
                }
                className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
              >
                <option value="contain">Contain (Orantılı)</option>
                <option value="fill">Fill (Esnet)</option>
              </select>
            </label>
            <ShadowEditor
              shadow={gradeLayer.shadow}
              onChange={(shadow) => updateGrade({ shadow })}
            />
          </div>
        );
      }
    }
  };

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-[rgba(233,228,218,0.08)] bg-[#1B1F23]">
      <div className="flex items-center justify-between border-b border-[rgba(233,228,218,0.08)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-[#E41B42]" />
          <h2 className="text-xs font-semibold tracking-wider text-[#E9E4DA] uppercase">
            Özellikler
          </h2>
        </div>
        <span className="rounded bg-[#141619] px-1.5 py-0.5 text-[10px] font-medium text-[#A6A199]">
          {LAYER_TYPE_LABELS[layer.type]}
        </span>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {/* Base Layer Fields */}
        <div className="space-y-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium text-[#A6A199]">Katman ID</span>
            <input
              type="text"
              value={layer.id}
              onChange={(e) => {
                const next = e.target.value.trim();
                if (next && next !== layer.id) {
                  onRenameLayer(layer.id, next);
                }
              }}
              className="w-full rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <ToggleRow
              label="Görünür"
              checked={layer.visible}
              onChange={(visible) => updateBase({ visible })}
            />
            <NumberInput
              label="zIndex"
              value={layer.zIndex}
              onChange={(zIndex) => updateBase({ zIndex: Math.round(zIndex) })}
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <NumberInput
              label="X (px)"
              value={layer.x}
              onChange={(x) => updateBase({ x })}
            />
            <NumberInput
              label="Y (px)"
              value={layer.y}
              onChange={(y) => updateBase({ y })}
            />
            <NumberInput
              label="Genişlik (px)"
              min={0}
              value={layer.width}
              onChange={(width) => updateBase({ width: Math.max(0, width) })}
            />
            <NumberInput
              label="Yükseklik (px)"
              min={0}
              value={layer.height}
              onChange={(height) => updateBase({ height: Math.max(0, height) })}
            />
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumberInput
              label="Eğim (skewX)"
              value={layer.skewX}
              onChange={(skewX) => updateBase({ skewX })}
            />
            <NumberInput
              label="Dönüş (°)"
              value={layer.rotation}
              onChange={(rotation) => updateBase({ rotation })}
            />
            <NumberInput
              label="Opaklık"
              min={0}
              max={1}
              step={0.05}
              value={layer.opacity}
              onChange={(opacity) =>
                updateBase({ opacity: Math.min(1, Math.max(0, opacity)) })
              }
            />
          </div>
        </div>

        {renderTypeSpecific()}
      </div>
    </aside>
  );
}
