import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { AlertCircle, ExternalLink, Image as ImageIcon, Layers, Loader2, RefreshCw } from "lucide-react";
import type { RenderContext, Template } from "@osu-render/contracts";
import type { ComposerPreviewResult, TemplateSummary } from "../../shared/ipc";

export interface LivePreviewPanelProps {
  context: RenderContext;
  hudTemplates: TemplateSummary[];
  thumbnailTemplates: TemplateSummary[];
  hudTemplateId: string;
  thumbnailTemplateId: string;
  hudTemplate: Template | null;
  thumbnailTemplate: Template | null;
  onSelectHudTemplate: (id: string) => void;
  onSelectThumbnailTemplate: (id: string) => void;
  onNavigateToStudio?: (templateId?: string) => void;
}

interface PreviewState {
  loading: boolean;
  result: ComposerPreviewResult | null;
  error: string | null;
}

const CHECKERBOARD_STYLE: CSSProperties = {
  backgroundColor: "#0E121B",
  backgroundImage:
    "linear-gradient(45deg, #171D2B 25%, transparent 25%), linear-gradient(-45deg, #171D2B 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #171D2B 75%), linear-gradient(-45deg, transparent 75%, #171D2B 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px"
};

export function LivePreviewPanel({
  context,
  hudTemplates,
  thumbnailTemplates,
  hudTemplateId,
  thumbnailTemplateId,
  hudTemplate,
  thumbnailTemplate,
  onSelectHudTemplate,
  onSelectThumbnailTemplate,
  onNavigateToStudio
}: LivePreviewPanelProps): ReactElement {
  const [hudPreview, setHudPreview] = useState<PreviewState>({
    loading: false,
    result: null,
    error: null
  });
  const [thumbPreview, setThumbPreview] = useState<PreviewState>({
    loading: false,
    result: null,
    error: null
  });
  const [refreshTick, setRefreshTick] = useState(0);

  const hudReqIdRef = useRef(0);
  const thumbReqIdRef = useRef(0);

  useEffect(() => {
    if (!hudTemplate || !window.osuStudio) return;
    const reqId = ++hudReqIdRef.current;

    const timer = window.setTimeout(() => {
      setHudPreview((prev) => ({ ...prev, loading: true, error: null }));
      window.osuStudio.composer
        .renderPreview({
          template: hudTemplate,
          context,
          format: "png"
        })
        .then((result) => {
          if (hudReqIdRef.current !== reqId) return;
          setHudPreview({ loading: false, result, error: null });
        })
        .catch((err: unknown) => {
          if (hudReqIdRef.current !== reqId) return;
          setHudPreview((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          }));
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
    };
  }, [hudTemplate, context, refreshTick]);

  useEffect(() => {
    if (!thumbnailTemplate || !window.osuStudio) return;
    const reqId = ++thumbReqIdRef.current;

    const timer = window.setTimeout(() => {
      setThumbPreview((prev) => ({ ...prev, loading: true, error: null }));
      window.osuStudio.composer
        .renderPreview({
          template: thumbnailTemplate,
          context,
          format: "png"
        })
        .then((result) => {
          if (thumbReqIdRef.current !== reqId) return;
          setThumbPreview({ loading: false, result, error: null });
        })
        .catch((err: unknown) => {
          if (thumbReqIdRef.current !== reqId) return;
          setThumbPreview((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          }));
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
    };
  }, [thumbnailTemplate, context, refreshTick]);

  return (
    <section className="rounded-xl border border-[#1F2937] bg-[#121722] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-[#FF66AA]" />
          <h2 className="text-sm font-semibold text-slate-100">Canlı Önizlemeler</h2>
          <span className="rounded bg-[#0B0E14] px-2 py-0.5 text-[11px] text-slate-400 border border-[#1F2937]">
            Gerçek Composer Çıktısı
          </span>
        </div>

        <button
          type="button"
          onClick={() => setRefreshTick((v) => v + 1)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F2937] bg-[#0B0E14] px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-[#374151] hover:text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Yenile
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Live HUD Preview */}
        <div className="flex flex-col rounded-xl border border-[#1F2937] bg-[#0B0E14] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1F2937] px-3 py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Layers className="h-3.5 w-3.5 shrink-0 text-[#FF66AA]" />
              <span className="text-xs font-semibold text-slate-100">HUD Overlay</span>
              {hudPreview.result && (
                <span className="rounded bg-[#121722] px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums border border-[#1F2937]">
                  {hudPreview.result.width}×{hudPreview.result.height} · {Math.round(hudPreview.result.renderTimeMs)} ms
                </span>
              )}
              {hudPreview.loading && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF66AA]" />
              )}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={hudTemplateId}
                onChange={(e) => onSelectHudTemplate(e.target.value)}
                aria-label="HUD Şablonu"
                className="h-7 max-w-[180px] rounded-lg border border-[#1F2937] bg-[#121722] px-2 text-xs text-slate-200 focus:border-[#FF66AA] focus:outline-none"
              >
                {hudTemplates.length === 0 ? (
                  <option value={hudTemplateId}>{hudTemplateId}</option>
                ) : (
                  hudTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))
                )}
              </select>

              {onNavigateToStudio && (
                <button
                  type="button"
                  onClick={() => onNavigateToStudio(hudTemplateId)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#1F2937] bg-[#121722] px-2 text-xs font-medium text-[#FF66AA] transition-colors hover:border-[#FF66AA]/50 hover:bg-[#FF66AA]/10"
                >
                  Studio'da Düzenle
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div
            style={CHECKERBOARD_STYLE}
            className="relative flex min-h-[210px] flex-1 items-center justify-center p-4"
          >
            {hudPreview.error ? (
              <div className="flex max-w-md items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>HUD önizleme hatası: {hudPreview.error}</span>
              </div>
            ) : hudPreview.result ? (
              <img
                src={hudPreview.result.dataUrl}
                alt="Canlı HUD Önizleme"
                className="max-h-[220px] max-w-full object-contain drop-shadow-[0_6px_20px_rgba(0,0,0,0.65)]"
              />
            ) : (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-[#FF66AA]" />
                HUD hazırlanıyor...
              </div>
            )}
          </div>
        </div>

        {/* Live Thumbnail Preview */}
        <div className="flex flex-col rounded-xl border border-[#1F2937] bg-[#0B0E14] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1F2937] px-3 py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[#FF66AA]" />
              <span className="text-xs font-semibold text-slate-100">Thumbnail (16:9)</span>
              {thumbPreview.result && (
                <span className="rounded bg-[#121722] px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums border border-[#1F2937]">
                  {thumbPreview.result.width}×{thumbPreview.result.height} · {Math.round(thumbPreview.result.renderTimeMs)} ms
                </span>
              )}
              {thumbPreview.loading && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF66AA]" />
              )}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={thumbnailTemplateId}
                onChange={(e) => onSelectThumbnailTemplate(e.target.value)}
                aria-label="Thumbnail Şablonu"
                className="h-7 max-w-[180px] rounded-lg border border-[#1F2937] bg-[#121722] px-2 text-xs text-slate-200 focus:border-[#FF66AA] focus:outline-none"
              >
                {thumbnailTemplates.length === 0 ? (
                  <option value={thumbnailTemplateId}>{thumbnailTemplateId}</option>
                ) : (
                  thumbnailTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))
                )}
              </select>

              {onNavigateToStudio && (
                <button
                  type="button"
                  onClick={() => onNavigateToStudio(thumbnailTemplateId)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#1F2937] bg-[#121722] px-2 text-xs font-medium text-[#FF66AA] transition-colors hover:border-[#FF66AA]/50 hover:bg-[#FF66AA]/10"
                >
                  Studio'da Düzenle
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="relative flex min-h-[210px] flex-1 items-center justify-center bg-[#090C12] p-3">
            {thumbPreview.error ? (
              <div className="flex max-w-md items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Thumbnail önizleme hatası: {thumbPreview.error}</span>
              </div>
            ) : thumbPreview.result ? (
              <img
                src={thumbPreview.result.dataUrl}
                alt="Canlı Thumbnail Önizleme"
                className="aspect-video max-h-[240px] w-auto max-w-full rounded-md border border-[#1F2937] object-contain shadow-lg"
              />
            ) : (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-[#FF66AA]" />
                Thumbnail hazırlanıyor...
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
