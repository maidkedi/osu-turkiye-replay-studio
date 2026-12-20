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
  backgroundColor: "#141619",
  backgroundImage:
    "linear-gradient(45deg, #1B1F23 25%, transparent 25%), linear-gradient(-45deg, #1B1F23 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1B1F23 75%), linear-gradient(-45deg, transparent 75%, #1B1F23 75%)",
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
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const dragRef = useRef<DragState | null>(null);

  // Clear stale preview when switching templates so aspect ratio never mismatches
  useEffect(() => {
    setPreview(null);
  }, [template.id]);

  // Measure outer viewport box to lock uniform aspect-ratio stage dimensions
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      // Subtract p-6 padding (24px each side = 48px)
      const width = Math.max(0, rect.width - 48);
      const height = Math.max(0, rect.height - 48);
      setViewportSize({ width, height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  const stageDimensions = useMemo(() => {
    if (!viewportSize || viewportSize.width <= 0 || viewportSize.height <= 0) {
      return null;
    }
    const maxW = Math.min(Math.max(120, viewportSize.width), 920);
    const maxH = Math.max(120, viewportSize.height);
    const scale = Math.min(maxW / template.canvas.width, maxH / template.canvas.height);
    return {
      width: Math.max(1, Math.round(template.canvas.width * scale)),
      height: Math.max(1, Math.round(template.canvas.height * scale))
    };
  }, [viewportSize, template.canvas.width, template.canvas.height]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#141619]">
      {/* Canvas control bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(233,228,218,0.08)] bg-[#101215] px-3 py-2">
        <div className="flex items-center gap-3 text-xs text-[#A6A199]">
          <span className="font-mono text-[#E9E4DA] tabular-nums">
            {template.canvas.width} × {template.canvas.height}
          </span>
          <span className="rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-1.5 py-0.5 text-[11px] text-[#A6A199]">
            {isTransparentOverlay ? "Şeffaf HUD Overlay" : "Thumbnail"}
          </span>
          {preview && (
            <span className="text-[11px] text-[#A6A199] tabular-nums">
              Önizleme: {Math.round(preview.renderTimeMs)} ms
            </span>
          )}
          {rendering && (
            <span className="flex items-center gap-1 text-[11px] text-[#E41B42]">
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
                ? "border-[#E41B42]/50 bg-[#E41B42]/15 text-[#E9E4DA]"
                : "border-[rgba(233,228,218,0.08)] bg-[#1B1F23] text-[#A6A199] hover:border-[rgba(233,228,218,0.22)]"
            }`}
          >
            {showGuides ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>{showGuides ? "Kılavuzları Gizle" : "Kılavuzları Göster"}</span>
          </button>

          <button
            type="button"
            onClick={() => setRenderTrigger((n) => n + 1)}
            title="Önizlemeyi Yenile"
            className="flex items-center gap-1 rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-2 py-1 text-xs text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={exportingPng}
            onClick={onExportPng}
            className="flex items-center gap-1.5 rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-2.5 py-1 text-xs font-medium text-[#E9E4DA] hover:border-[rgba(233,228,218,0.22)] hover:bg-[#23292E] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[#E41B42]" />
            <span>{exportingPng ? "Kaydediliyor..." : "PNG Dışa Aktar"}</span>
          </button>
        </div>
      </div>

      {/* Stage area */}
      <div
        ref={viewportRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
      >
        {error && (
          <div className="absolute top-3 right-3 left-3 z-20 rounded-md border border-red-500/40 bg-red-950/90 px-3 py-2 text-xs text-red-200">
            Önizleme hatası: {error}
          </div>
        )}

        <div
          ref={stageRef}
          style={{
            ...(stageDimensions
              ? { width: stageDimensions.width, height: stageDimensions.height }
              : { aspectRatio, maxWidth: 920, width: "100%" }),
            ...(isTransparentOverlay
              ? CHECKERBOARD_STYLE
              : { backgroundColor: "#101215" })
          }}
          className="relative shrink-0 select-none overflow-hidden rounded border border-[rgba(233,228,218,0.12)] shadow-2xl"
        >
          {preview ? (
            <img
              src={preview.dataUrl}
              alt={template.name ?? template.id}
              draggable={false}
              className="pointer-events-none block h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-[#6F6B64]">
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
                        ? "border-2 border-[#E41B42] bg-[#E41B42]/10"
                        : "border border-dashed border-[rgba(233,228,218,0.14)] hover:border-[rgba(233,228,218,0.14)] hover:bg-[#23292E]"
                    }`}
                  >
                    <div
                      className={`pointer-events-none absolute -top-5 left-0 truncate rounded px-1 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                        isSelected
                          ? "bg-[#E41B42] text-white"
                          : "hidden bg-[#141619]/90 text-[#E9E4DA] group-hover:block"
                      }`}
                    >
                      {layer.id} ({Math.round(layer.x)}, {Math.round(layer.y)})
                    </div>

                    {isSelected && (
                      <div
                        title="Yeniden Boyutlandır"
                        onPointerDown={(e) => startDrag(e, layer, "resize")}
                        className="absolute -right-1.5 -bottom-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-white bg-[#E41B42] shadow"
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
