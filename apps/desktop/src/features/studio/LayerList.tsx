import { useMemo, useState } from "react";
import type { TemplateLayer } from "@osu-render/contracts";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Flag,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Plus,
  Shield,
  Info,
  Trash2,
  Type
} from "lucide-react";
import {
  DYNAMIC_SLOT_OPTIONS,
  LAYER_TYPE_LABELS,
  type DynamicSlotKind
} from "./layerPresets";

interface LayerListProps {
  layers: TemplateLayer[];
  selectedLayerId: string | null;
  onSelectLayer: (layerId: string) => void;
  onToggleVisibility: (layerId: string) => void;
  onMoveLayerZ: (layerId: string, direction: "up" | "down") => void;
  onDeleteLayer: (layerId: string) => void;
  onDuplicateLayer: (layerId: string) => void;
  onAddSlot: (kind: DynamicSlotKind) => void;
  onAddCustomPng: () => void;
  busyPngImport?: boolean;
}

function LayerTypeIcon({ type }: { type: TemplateLayer["type"] }) {
  switch (type) {
    case "text":
      return <Type className="h-3.5 w-3.5 text-[#A6A199]" />;
    case "static_png":
      return <ImagePlus className="h-3.5 w-3.5 text-[#E41B42]" />;
    case "beatmap_bg":
      return <ImageIcon className="h-3.5 w-3.5 text-[#A6A199]" strokeWidth={1.5} />;
    case "image":
      return <ImageIcon className="h-3.5 w-3.5 text-emerald-400" />;
    case "flag":
      return <Flag className="h-3.5 w-3.5 text-amber-400" />;
    case "mod_strip":
      return <Info className="h-3.5 w-3.5 text-fuchsia-400" />;
    case "grade_icon":
      return <Shield className="h-3.5 w-3.5 text-yellow-400" />;
  }
}

export function LayerList({
  layers,
  selectedLayerId,
  onSelectLayer,
  onToggleVisibility,
  onMoveLayerZ,
  onDeleteLayer,
  onDuplicateLayer,
  onAddSlot,
  onAddCustomPng,
  busyPngImport
}: LayerListProps) {
  const [slotMenuOpen, setSlotMenuOpen] = useState(false);

  const sortedLayers = useMemo(() => {
    return layers
      .map((layer, index) => ({ layer, index }))
      .sort((a, b) => {
        if (b.layer.zIndex !== a.layer.zIndex) {
          return b.layer.zIndex - a.layer.zIndex;
        }
        return b.index - a.index;
      })
      .map((entry) => entry.layer);
  }, [layers]);

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-[rgba(233,228,218,0.08)] bg-[#1B1F23]">
      <div className="border-b border-[rgba(233,228,218,0.08)] p-3">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[#E41B42]" />
            <h2 className="text-xs font-semibold tracking-wider text-[#E9E4DA] uppercase">
              Katmanlar
            </h2>
          </div>
          <span className="rounded bg-[#141619] px-1.5 py-0.5 text-[11px] font-medium text-[#A6A199] tabular-nums">
            {layers.length}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            disabled={busyPngImport}
            onClick={onAddCustomPng}
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[#E41B42]/50 bg-[#E41B42]/15 px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] transition-colors hover:bg-[#E41B42]/25 disabled:opacity-50"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span>{busyPngImport ? "PNG Yükleniyor..." : "Şeffaf PNG Katmanı Ekle"}</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setSlotMenuOpen((v) => !v)}
              className="flex w-full items-center justify-between rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] transition-colors hover:border-[rgba(233,228,218,0.22)]"
            >
              <span className="flex items-center gap-1.5">
                <Plus className="h-3.5 w-3.5 text-[#A6A199]" />
                <span>Dinamik Slot Ekle</span>
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[#A6A199] transition-transform ${
                  slotMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {slotMenuOpen && (
              <div className="absolute right-0 left-0 z-30 mt-1 max-h-72 overflow-y-auto rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] p-1 shadow-xl">
                {DYNAMIC_SLOT_OPTIONS.map((slot) => (
                  <button
                    key={slot.kind}
                    type="button"
                    onClick={() => {
                      setSlotMenuOpen(false);
                      if (slot.kind === "static_png") {
                        onAddCustomPng();
                      } else {
                        onAddSlot(slot.kind);
                      }
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs text-[#E9E4DA] transition-colors hover:bg-[#1B2333]"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <LayerTypeIcon type={slot.layerType} />
                      <span className="truncate font-medium">{slot.label}</span>
                    </span>
                    <span className="ml-2 shrink-0 font-mono text-[10px] text-[#6F6B64]">
                      {slot.tokenHint}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {sortedLayers.length === 0 ? (
          <div className="rounded-md border border-dashed border-[rgba(233,228,218,0.08)] p-4 text-center text-xs text-[#6F6B64]">
            Henüz katman yok. Yukarıdan şeffaf PNG veya dinamik slot ekleyin.
          </div>
        ) : (
          sortedLayers.map((layer, idx) => {
            const isSelected = layer.id === selectedLayerId;
            return (
              <div
                key={layer.id}
                onClick={() => onSelectLayer(layer.id)}
                className={`group flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 transition-colors ${
                  isSelected
                    ? "border-[#E41B42] bg-[#E41B42]/12 text-white"
                    : "border-transparent bg-[#141619]/70 text-[#A6A199] hover:border-[rgba(233,228,218,0.08)] hover:bg-[#171E2C]"
                }`}
              >
                <button
                  type="button"
                  title={layer.visible ? "Katmanı Gizle" : "Katmanı Göster"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleVisibility(layer.id);
                  }}
                  className="shrink-0 rounded p-0.5 text-[#A6A199] hover:bg-[rgba(233,228,218,0.08)] hover:text-white"
                >
                  {layer.visible ? (
                    <Eye className="h-3.5 w-3.5" />
                  ) : (
                    <EyeOff className="h-3.5 w-3.5 text-[#6F6B64]" />
                  )}
                </button>

                <LayerTypeIcon type={layer.type} />

                <div className="min-w-0 flex-1">
                  <div
                    className={`truncate text-xs font-medium ${
                      layer.visible ? "" : "text-[#6F6B64] line-through"
                    }`}
                  >
                    {layer.id}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] text-[#6F6B64] tabular-nums">
                    <span>{LAYER_TYPE_LABELS[layer.type]}</span>
                    <span>•</span>
                    <span>z:{layer.zIndex}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                  <button
                    type="button"
                    title="Yukarı Taşı (Öne Getir)"
                    disabled={idx === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveLayerZ(layer.id, "up");
                    }}
                    className="rounded p-0.5 text-[#A6A199] hover:bg-[rgba(233,228,218,0.08)] hover:text-white disabled:opacity-25"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="Aşağı Taşı (Arkaya Gönder)"
                    disabled={idx === sortedLayers.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveLayerZ(layer.id, "down");
                    }}
                    className="rounded p-0.5 text-[#A6A199] hover:bg-[rgba(233,228,218,0.08)] hover:text-white disabled:opacity-25"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="Katmanı Çoğalt"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDuplicateLayer(layer.id);
                    }}
                    className="rounded p-0.5 text-[#A6A199] hover:bg-[rgba(233,228,218,0.08)] hover:text-white"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="Katmanı Sil"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteLayer(layer.id);
                    }}
                    className="rounded p-0.5 text-[#A6A199] hover:bg-red-500/20 hover:text-red-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
