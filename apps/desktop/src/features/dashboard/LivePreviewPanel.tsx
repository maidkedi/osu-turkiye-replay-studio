import { useEffect, useRef, useState, type ReactElement } from "react";
import { AlertCircle, ExternalLink, Loader2, RefreshCw } from "lucide-react";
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
    <section className="flex flex-col gap-6">
      {/* Stage header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-medium text-[#E9E4DA]">Canlı önizleme</h2>
          <span className="font-mono text-[11px] text-[#6F6B64]">Composer</span>
        </div>

        <button
          type="button"
          onClick={() => setRefreshTick((v) => v + 1)}
          className="studio-btn-ghost h-7 px-2.5 text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
          Yenile
        </button>
      </div>

      {/* Primary monitor: 16:9 Thumbnail */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-xs font-medium text-[#A6A199]">Thumbnail 16:9</span>
            {thumbPreview.result && (
              <span className="font-mono text-[11px] tabular-nums text-[#6F6B64]">
                {thumbPreview.result.width}×{thumbPreview.result.height} · {Math.round(thumbPreview.result.renderTimeMs)} ms
              </span>
            )}
            {thumbPreview.loading && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <select
              value={thumbnailTemplateId}
              onChange={(e) => onSelectThumbnailTemplate(e.target.value)}
              aria-label="Thumbnail şablonu"
              className="studio-select h-7 max-w-[200px] bg-[#1B1F23]"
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
                className="studio-btn-ghost h-7 px-2 text-xs"
                title="Studio'da düzenle"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>

        <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-[rgba(233,228,218,0.08)] bg-[#101215]">
          {thumbPreview.error ? (
            <div className="m-4 flex max-w-md items-start gap-2 rounded-lg border border-[#E5484D]/30 bg-[#E5484D]/10 px-3 py-2 text-xs text-[#E9E4DA]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5484D]" strokeWidth={1.5} />
              <span>Thumbnail hatası: {thumbPreview.error}</span>
            </div>
          ) : thumbPreview.result ? (
            <img
              src={thumbPreview.result.dataUrl}
              alt="Canlı thumbnail önizleme"
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#6F6B64]">
              <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
              Hazırlanıyor
            </div>
          )}
        </div>
      </div>

      {/* Secondary monitor: transparent HUD overlay */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-xs font-medium text-[#A6A199]">HUD overlay</span>
            {hudPreview.result && (
              <span className="font-mono text-[11px] tabular-nums text-[#6F6B64]">
                {hudPreview.result.width}×{hudPreview.result.height} · {Math.round(hudPreview.result.renderTimeMs)} ms
              </span>
            )}
            {hudPreview.loading && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E41B42]" />
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <select
              value={hudTemplateId}
              onChange={(e) => onSelectHudTemplate(e.target.value)}
              aria-label="HUD şablonu"
              className="studio-select h-7 max-w-[200px] bg-[#1B1F23]"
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
                className="studio-btn-ghost h-7 px-2 text-xs"
                title="Studio'da düzenle"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>

        <div className="checkerboard-bg relative flex min-h-[196px] w-full items-center justify-center overflow-hidden rounded-xl border border-[rgba(233,228,218,0.08)] p-5">
          {hudPreview.error ? (
            <div className="flex max-w-md items-start gap-2 rounded-lg border border-[#E5484D]/30 bg-[#1B1F23] px-3 py-2 text-xs text-[#E9E4DA]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5484D]" strokeWidth={1.5} />
              <span>HUD hatası: {hudPreview.error}</span>
            </div>
          ) : hudPreview.result ? (
            <img
              src={hudPreview.result.dataUrl}
              alt="Canlı HUD önizleme"
              className="max-h-[200px] max-w-full object-contain"
            />
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#6F6B64]">
              <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
              Hazırlanıyor
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
