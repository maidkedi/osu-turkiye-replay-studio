import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from "react";
import type { RenderContext, Template, TemplateLayer } from "@osu-render/contracts";
import type { ComposerPreviewResult } from "../../shared/ipc";
import {
  Download,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw
} from "lucide-react";

interface InteractiveCanvasProps {
  template: Template;
  mockContext: RenderContext;
  selectedLayerId: string | null;
  onSelectLayer: (layerId: string) => void;
  onUpdateLayerBounds: (
    layerId: string,
    patch: { x?: number; y?: number; width?: number; height?: number }
  ) => void;
  onExportPng: () => void;
  exportingPng?: boolean;
}

interface DragState {
  mode: "move" | "resize";
  layerId: string;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  originW: number;
  originH: number;
  scaleX: number;
  scaleY: number;
}

const CHECKERBOARD_STYLE: CSSProperties = {
  backgroundColor: "#141824",
  backgroundImage:
    "linear-gradient(45deg, #1E2436 25%, transparent 25%), linear-gradient(-45deg, #1E2436 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1E2436 75%), linear-gradient(-45deg, transparent 75%, #1E2436 75%)",
  backgroundSize: "20px 20px",
  backgroundPosition: "0 0, 0 10px, 10px -10px, -10px 0px"
};

export function InteractiveCanvas({
  template,
  mockContext,
  selectedLayerId,
  onSelectLayer,
  onUpdateLayerBounds,
  onExportPng,
  exportingPng
}: InteractiveCanvasProps) {
  const [preview, setPreview] = useState<ComposerPreviewResult | null>(null);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showGuides, setShowGuides] = useState(true);
  const [renderTrigger, setRenderTrigger] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const dragRef = useRef<DragState | null>(null);

  // Debounced (~200ms) real composer render via IPC
  useEffect(() => {
    const seq = ++requestSeqRef.current;
    const timer = window.setTimeout(async () => {
      setRendering(true);
      setError(null);
      try {
        const result = await window.osuStudio.composer.renderPreview({
          template,
          context: mockContext,
          format: "png"
        });
        if (seq === requestSeqRef.current) {
          setPreview(result);
        }
      } catch (err) {
        if (seq === requestSeqRef.current) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setRendering(false);
        }
      }
    }, 200);

    return () => window.clearTimeout(timer);
  }, [template, mockContext, renderTrigger]);

  // Pointer drag / resize handling
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = (e.clientX - drag.startClientX) / drag.scaleX;
      const dy = (e.clientY - drag.startClientY) / drag.scaleY;
      if (drag.mode === "move") {
        onUpdateLayerBounds(drag.layerId, {
          x: Math.round(drag.originX + dx),
          y: Math.round(drag.originY + dy)
        });
      } else {
        onUpdateLayerBounds(drag.layerId, {
          width: Math.max(12, Math.round(drag.originW + dx)),
          height: Math.max(12, Math.round(drag.originH + dy))
        });
      }
    };

    const handlePointerUp = () => {
      dragRef.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [onUpdateLayerBounds]);

  const startDrag = (
    e: ReactPointerEvent,
    layer: TemplateLayer,
    mode: "move" | "resize"
  ) => {
    e.stopPropagation();
    e.preventDefault();
    onSelectLayer(layer.id);
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    dragRef.current = {
      mode,
      layerId: layer.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: layer.x,
      originY: layer.y,
      originW: layer.width,
      originH: layer.height,
      scaleX: rect.width / template.canvas.width,
      scaleY: rect.height / template.canvas.height
    };
  };

  const orderedVisibleLayers = useMemo(() => {
    return template.layers
      .filter((l) => l.visible)
      .slice()
      .sort((a, b) => a.zIndex - b.zIndex);
  }, [template.layers]);

  const isTransparentOverlay = template.purpose === "video_overlay";
  const aspectRatio = `${template.canvas.width} / ${template.canvas.height}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0B0E14]">
      {/* Canvas control bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1F2937] bg-[#0F141F] px-3 py-2">
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span className="font-mono text-slate-200 tabular-nums">
            {template.canvas.width} × {template.canvas.height}
          </span>
          <span className="rounded border border-[#1F2937] bg-[#121722] px-1.5 py-0.5 text-[11px] text-slate-300">
            {isTransparentOverlay ? "Şeffaf HUD Overlay" : "Thumbnail"}
          </span>
          {preview && (
            <span className="text-[11px] text-slate-400 tabular-nums">
              Önizleme: {Math.round(preview.renderTimeMs)} ms
            </span>
          )}
          {rendering && (
            <span className="flex items-center gap-1 text-[11px] text-[#FF66AA]">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Render ediliyor</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowGuides((v) => !v)}
            className={`flex items-center gap-1.5 rounded border px-2 py-1 text-xs font-medium transition-colors ${
              showGuides
                ? "border-[#FF66AA]/50 bg-[#FF66AA]/15 text-[#FF99C8]"
                : "border-[#1F2937] bg-[#121722] text-slate-300 hover:border-slate-600"
            }`}
          >
            {showGuides ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>{showGuides ? "Kılavuzları Gizle" : "Kılavuzları Göster"}</span>
          </button>

          <button
            type="button"
            onClick={() => setRenderTrigger((n) => n + 1)}
            title="Önizlemeyi Yenile"
            className="flex items-center gap-1 rounded border border-[#1F2937] bg-[#121722] px-2 py-1 text-xs text-slate-300 hover:border-slate-600 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={exportingPng}
            onClick={onExportPng}
            className="flex items-center gap-1.5 rounded border border-[#1F2937] bg-[#121722] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-slate-600 hover:bg-[#192132] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[#FF66AA]" />
            <span>{exportingPng ? "Kaydediliyor..." : "PNG Dışa Aktar"}</span>
          </button>
        </div>
      </div>

      {/* Stage area */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        {error && (
          <div className="absolute top-3 right-3 left-3 z-20 rounded-md border border-red-500/40 bg-red-950/90 px-3 py-2 text-xs text-red-200">
            Önizleme hatası: {error}
          </div>
        )}

        <div
          ref={stageRef}
          style={{
            aspectRatio,
            ...(isTransparentOverlay
              ? CHECKERBOARD_STYLE
              : { backgroundColor: "#080A10" })
          }}
          className="relative max-h-full w-full max-w-[920px] select-none overflow-hidden rounded border border-[#2B3548] shadow-2xl"
        >
          {preview ? (
            <img
              src={preview.dataUrl}
              alt={template.name ?? template.id}
              draggable={false}
              className="pointer-events-none block h-full w-full object-fill"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-slate-500">
              {rendering ? "Canlı önizleme oluşturuluyor..." : "Önizleme bekleniyor"}
            </div>
          )}

          {/* Interactive overlay bounding boxes */}
          {showGuides && (
            <div className="absolute inset-0">
              {orderedVisibleLayers.map((layer) => {
                const isSelected = layer.id === selectedLayerId;
                const leftPct = (layer.x / template.canvas.width) * 100;
                const topPct = (layer.y / template.canvas.height) * 100;
                const widthPct = (layer.width / template.canvas.width) * 100;
                const heightPct = (layer.height / template.canvas.height) * 100;

                return (
                  <div
                    key={layer.id}
                    onPointerDown={(e) => startDrag(e, layer, "move")}
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                      zIndex: isSelected ? 50 : Math.max(1, layer.zIndex + 10)
                    }}
                    className={`group absolute cursor-move transition-colors ${
                      isSelected
                        ? "border-2 border-[#FF66AA] bg-[#FF66AA]/10"
                        : "border border-dashed border-sky-400/35 hover:border-sky-300/80 hover:bg-sky-400/5"
                    }`}
                  >
                    <div
                      className={`pointer-events-none absolute -top-5 left-0 truncate rounded px-1 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                        isSelected
                          ? "bg-[#FF66AA] text-white"
                          : "hidden bg-[#0B0E14]/90 text-slate-200 group-hover:block"
                      }`}
                    >
                      {layer.id} ({Math.round(layer.x)}, {Math.round(layer.y)})
                    </div>

                    {isSelected && (
                      <div
                        title="Yeniden Boyutlandır"
                        onPointerDown={(e) => startDrag(e, layer, "resize")}
                        className="absolute -right-1.5 -bottom-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-white bg-[#FF66AA] shadow"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
