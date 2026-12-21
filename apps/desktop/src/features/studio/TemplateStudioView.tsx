import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import type {
  FadeOutMode,
  OsuGrade,
  RenderContext,
  Template,
  TemplateLayer,
  TemplatePurpose
} from "@osu-render/contracts";
import type {
  AssetItem,
  StudioDesignImportResult,
  TemplateBundleInspectResult,
  TemplateSummary
} from "../../shared/ipc";
import {
  Check,
  Clock,
  Copy,
  FileDown,
  FileUp,
  FlaskConical,
  Loader2,
  Package,
  Plus,
  Save,
  Share2,
  Info,
  Trash2,
  X
} from "lucide-react";
import { LayerList } from "./LayerList";
import { InteractiveCanvas } from "./InteractiveCanvas";
import { PropertyInspector } from "./PropertyInspector";
import {
  createBlankTemplate,
  createDynamicSlotLayer,
  generateUniqueLayerId,
  type DynamicSlotKind
} from "./layerPresets";
import {
  applyMockPreset,
  DEFAULT_MOCK_CONTEXT,
  MOCK_COUNTRIES,
  MOCK_CUSTOM_MESSAGES,
  MOCK_GRADES,
  MOCK_MOD_COMBOS,
  MOCK_PRESETS,
  MOCK_USERNAMES
} from "./mockContext";

function slugifyId(name: string, fallback: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : fallback;
}

export function TemplateStudioView({
  initialTemplateId
}: {
  initialTemplateId?: string | null;
}): JSX.Element {
  const [summaries, setSummaries] = useState<TemplateSummary[]>([]);
  const [template, setTemplate] = useState<Template | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [installedFonts, setInstalledFonts] = useState<AssetItem[]>([]);
  const [mockContext, setMockContext] = useState<RenderContext>(DEFAULT_MOCK_CONTEXT);

  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyPngImport, setBusyPngImport] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    tone: "ok" | "error" | "info";
    text: string;
  } | null>(null);

  // Dialog states (Electron-safe, no window.prompt)
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [newPurpose, setNewPurpose] = useState<TemplatePurpose>("video_overlay");
  const [newName, setNewName] = useState("");

  const [dupModalOpen, setDupModalOpen] = useState(false);
  const [dupName, setDupName] = useState("");

  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [showTimelineBar, setShowTimelineBar] = useState(false);

  // Design import & .osutpl bundle sharing states
  const [designModalOpen, setDesignModalOpen] = useState(false);
  const [busyDesignImport, setBusyDesignImport] = useState(false);
  const [flattenSvg, setFlattenSvg] = useState(false);
  const [figmaUrl, setFigmaUrl] = useState("");
  const [figmaTokenOnce, setFigmaTokenOnce] = useState("");
  const [figmaPurpose, setFigmaPurpose] = useState<TemplatePurpose>("thumbnail");
  const [conversionNotice, setConversionNotice] = useState<
    Extract<StudioDesignImportResult, { status: "needs_conversion" }> | null
  >(null);

  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareAuthor, setShareAuthor] = useState("");
  const [shareVersion, setShareVersion] = useState("1.0.0");
  const [shareDescription, setShareDescription] = useState("");
  const [busyBundle, setBusyBundle] = useState(false);

  const [inspectBundle, setInspectBundle] = useState<TemplateBundleInspectResult | null>(null);
  const [bundleConflictMode, setBundleConflictMode] = useState<"clone" | "overwrite">("clone");

  const flashBanner = useCallback(
    (tone: "ok" | "error" | "info", text: string) => {
      setStatusBanner({ tone, text });
    },
    []
  );

  const loadRequestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadTemplateById = useCallback(
    async (id: string) => {
      const requestId = ++loadRequestIdRef.current;
      setLoading(true);
      try {
        const loaded = await window.osuStudio.templates.get(id);
        if (!mountedRef.current || loadRequestIdRef.current !== requestId) return;
        setTemplate(loaded);
        setSelectedLayerId(loaded.layers[0]?.id ?? null);
        setDirty(false);
      } catch (err) {
        if (!mountedRef.current || loadRequestIdRef.current !== requestId) return;
        flashBanner(
          "error",
          `Şablon yüklenemedi: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        if (mountedRef.current && loadRequestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [flashBanner]
  );

  const refreshSummariesAndFonts = useCallback(async () => {
    const [list, fonts] = await Promise.all([
      window.osuStudio.templates.list(),
      window.osuStudio.assets.list("fonts").catch(() => [] as AssetItem[])
    ]);
    setSummaries(list);
    setInstalledFonts(fonts);
    return list;
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const list = await refreshSummariesAndFonts();
        if (!active) return;
        const targetId =
          (initialTemplateId && list.some((s) => s.id === initialTemplateId)
            ? initialTemplateId
            : null) ??
          list.find((s) => s.id === "hud_default")?.id ??
          list[0]?.id;

        if (targetId) {
          await loadTemplateById(targetId);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (!active) return;
        flashBanner(
          "error",
          `Stüdyo başlatılamadı: ${err instanceof Error ? err.message : String(err)}`
        );
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [initialTemplateId, loadTemplateById, refreshSummariesAndFonts, flashBanner]);

  const activeSummary = useMemo(
    () => summaries.find((s) => s.id === template?.id) ?? null,
    [summaries, template?.id]
  );

  const selectedLayer = useMemo(
    () => template?.layers.find((l) => l.id === selectedLayerId) ?? null,
    [template, selectedLayerId]
  );

  const mutateTemplate = useCallback((updater: (prev: Template) => Template) => {
    setTemplate((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      if (next === prev) return prev;
      setDirty(true);
      return next;
    });
  }, []);

  const handleSave = async () => {
    if (!template) return;
    setSaving(true);
    try {
      await window.osuStudio.templates.save(template);
      await refreshSummariesAndFonts();
      setDirty(false);
      flashBanner("ok", `"${template.name ?? template.id}" kaydedildi.`);
    } catch (err) {
      flashBanner(
        "error",
        `Kaydetme hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCreateTemplate = async () => {
    const trimmedName = newName.trim() || (newPurpose === "video_overlay" ? "Özel HUD" : "Özel Thumbnail");
    const baseId = slugifyId(trimmedName, newPurpose === "video_overlay" ? "custom_hud" : "custom_thumb");
    const existingIds = new Set(summaries.map((s) => s.id));
    let finalId = baseId;
    let idx = 2;
    while (existingIds.has(finalId)) {
      finalId = `${baseId}_${idx++}`;
    }

    const created = createBlankTemplate(newPurpose, finalId, trimmedName);
    setSaving(true);
    try {
      await window.osuStudio.templates.save(created);
      await refreshSummariesAndFonts();
      setTemplate(created);
      setSelectedLayerId(created.layers[0]?.id ?? null);
      setDirty(false);
      setNewModalOpen(false);
      setNewName("");
      flashBanner("ok", `Yeni şablon "${trimmedName}" oluşturuldu.`);
    } catch (err) {
      flashBanner(
        "error",
        `Şablon oluşturulamadı: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicateTemplate = async () => {
    if (!template) return;
    const trimmedName = dupName.trim() || `${template.name ?? template.id} Kopya`;
    const baseId = slugifyId(trimmedName, `${template.id}_copy`);
    const existingIds = new Set(summaries.map((s) => s.id));
    let finalId = baseId;
    let idx = 2;
    while (existingIds.has(finalId)) {
      finalId = `${baseId}_${idx++}`;
    }

    setSaving(true);
    try {
      await window.osuStudio.templates.duplicate(template.id, finalId, trimmedName);
      await refreshSummariesAndFonts();
      await loadTemplateById(finalId);
      setDupModalOpen(false);
      setDupName("");
      flashBanner("ok", `Şablon "${trimmedName}" olarak kopyalandı.`);
    } catch (err) {
      flashBanner(
        "error",
        `Kopyalama hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    setSaving(true);
    try {
      await window.osuStudio.templates.delete(id);
      const list = await refreshSummariesAndFonts();
      setDeleteConfirmId(null);
      const fallback = list.find((s) => s.id === "hud_default")?.id ?? list[0]?.id;
      if (fallback) {
        await loadTemplateById(fallback);
      } else {
        setTemplate(null);
      }
      flashBanner("info", `Şablon "${id}" silindi.`);
    } catch (err) {
      flashBanner(
        "error",
        `Silme hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleImportJson = async () => {
    try {
      const imported = await window.osuStudio.templates.importJson();
      if (!imported) return;
      await refreshSummariesAndFonts();
      setTemplate(imported);
      setSelectedLayerId(imported.layers[0]?.id ?? null);
      setDirty(false);
      flashBanner("ok", `JSON içe aktarıldı: ${imported.name ?? imported.id}`);
    } catch (err) {
      flashBanner(
        "error",
        `JSON içe aktarma hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleExportJson = async () => {
    if (!template) return;
    try {
      const res = await window.osuStudio.templates.exportJson(template);
      if (res?.filePath) {
        flashBanner("ok", `JSON dışa aktarıldı: ${res.filePath}`);
      }
    } catch (err) {
      flashBanner(
        "error",
        `JSON dışa aktarma hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleExportPng = async () => {
    if (!template) return;
    setExportingPng(true);
    try {
      const res = await window.osuStudio.composer.exportImage({
        template,
        context: mockContext,
        format: "png"
      });
      flashBanner("ok", `PNG kaydedildi (${res.width}×${res.height}): ${res.filePath}`);
    } catch (err) {
      flashBanner(
        "error",
        `PNG dışa aktarma hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setExportingPng(false);
    }
  };

  const handleImportDesignFromFile = async () => {
    if (!template) return;
    setBusyDesignImport(true);
    try {
      const maxZ = template.layers.reduce((max, l) => Math.max(max, l.zIndex), 0);
      const res = await window.osuStudio.studio.importDesignFile({
        baseZIndex: maxZ + 1,
        existingLayerIds: template.layers.map((l) => l.id),
        flattenSvg
      });
      if (!res) return;

      if (res.status === "needs_conversion") {
        setConversionNotice(res);
        setDesignModalOpen(false);
        return;
      }

      mutateTemplate((prev) => ({
        ...prev,
        canvas: res.suggestedCanvas && prev.layers.length === 0 ? res.suggestedCanvas : prev.canvas,
        layers: [...prev.layers, ...res.layers]
      }));
      if (res.layers[0]) {
        setSelectedLayerId(res.layers[0].id);
      }
      setDesignModalOpen(false);
      const warnSuffix = res.warnings.length > 0 ? ` — ${res.warnings[0]}` : "";
      flashBanner(
        res.warnings.length > 0 ? "info" : "ok",
        `Tasarım içe aktarıldı (${res.kind.toUpperCase()}): ${res.layers.length} katman, ${res.mappedSlots} otomatik osu! alanı eşlendi${warnSuffix}`
      );
    } catch (err) {
      flashBanner(
        "error",
        `Tasarım içe aktarma hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyDesignImport(false);
    }
  };

  const handleImportEmbeddedPreview = async () => {
    if (!template || !conversionNotice?.embeddedPreview) return;
    setBusyDesignImport(true);
    try {
      const maxZ = template.layers.reduce((max, l) => Math.max(max, l.zIndex), 0);
      const layer = await window.osuStudio.studio.importEmbeddedPreview({
        sourceFilePath: conversionNotice.embeddedPreview.filePath,
        zIndex: maxZ + 1,
        existingLayerIds: template.layers.map((l) => l.id)
      });
      mutateTemplate((prev) => ({ ...prev, layers: [...prev.layers, layer] }));
      setSelectedLayerId(layer.id);
      setConversionNotice(null);
      flashBanner("info", "Gömülü önizleme geçici görsel katman olarak eklendi.");
    } catch (err) {
      flashBanner(
        "error",
        `Önizleme eklenemedi: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyDesignImport(false);
    }
  };

  const handleImportFigmaUrl = async () => {
    if (!figmaUrl.trim()) {
      flashBanner("error", "Lütfen geçerli bir Figma frame URL'si girin.");
      return;
    }
    setBusyDesignImport(true);
    try {
      const res = await window.osuStudio.studio.importFigmaUrl({
        url: figmaUrl.trim(),
        accessToken: figmaTokenOnce.trim() || undefined,
        purpose: figmaPurpose
      });
      setTemplate(res.template);
      setSelectedLayerId(res.template.layers[0]?.id ?? null);
      setDirty(true);
      setDesignModalOpen(false);
      setFigmaTokenOnce("");
      const warnText = res.warnings.length > 0 ? ` (${res.warnings.length} uyarı)` : "";
      flashBanner(
        "ok",
        `Figma şablonu alındı: ${res.template.layers.length} katman, ${res.mappedSlots} otomatik slot, ${res.exportedSvgs} vektör${warnText}. Kaydetmeyi unutmayın.`
      );
    } catch (err) {
      flashBanner(
        "error",
        `Figma içe aktarma hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyDesignImport(false);
    }
  };

  const handleExportBundle = async () => {
    if (!template) return;
    setBusyBundle(true);
    try {
      const res = await window.osuStudio.templates.exportBundle({
        template,
        context: mockContext,
        author: shareAuthor,
        version: shareVersion,
        description: shareDescription
      });
      if (!res) return;
      setShareModalOpen(false);
      flashBanner(
        "ok",
        `Paylaşım paketi kaydedildi (${res.assetCount} asset, ${Math.round(res.bytes / 1024)} KB): ${res.filePath}`
      );
    } catch (err) {
      flashBanner(
        "error",
        `Paket dışa aktarma hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyBundle(false);
    }
  };

  const handleOpenBundleInspect = async () => {
    setBusyBundle(true);
    try {
      const info = await window.osuStudio.templates.inspectBundle();
      if (!info) return;
      setInspectBundle(info);
      setBundleConflictMode("clone");
    } catch (err) {
      flashBanner(
        "error",
        `Paket okunamadı: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyBundle(false);
    }
  };

  const handleConfirmImportBundle = async () => {
    if (!inspectBundle) return;
    setBusyBundle(true);
    try {
      const res = await window.osuStudio.templates.importBundle({
        bundlePath: inspectBundle.bundlePath,
        conflictMode: inspectBundle.isBuiltInConflict ? "clone" : bundleConflictMode
      });
      await refreshSummariesAndFonts();
      setTemplate(res.template);
      setSelectedLayerId(res.template.layers[0]?.id ?? null);
      setDirty(false);
      setInspectBundle(null);
      flashBanner(
        "ok",
        `.osutpl paketi yüklendi: ${res.template.name ?? res.template.id} (${res.importedAssets} yeni asset${res.clonedFromConflict ? ", çakışma nedeniyle klonlandı" : ""}).`
      );
    } catch (err) {
      flashBanner(
        "error",
        `Paket yükleme hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyBundle(false);
    }
  };

  // Layer operations
  const handleAddSlot = (kind: DynamicSlotKind) => {
    if (!template) return;
    const newLayer = createDynamicSlotLayer(kind, template);
    mutateTemplate((prev) => ({
      ...prev,
      layers: [...prev.layers, newLayer]
    }));
    setSelectedLayerId(newLayer.id);
  };

  const handleAddCustomPng = async () => {
    if (!template) return;
    setBusyPngImport(true);
    try {
      const imported = await window.osuStudio.assets.importCustomPng();
      if (!imported) return;
      const newLayer = createDynamicSlotLayer("static_png", template, imported.relativePath);
      mutateTemplate((prev) => ({
        ...prev,
        layers: [...prev.layers, newLayer]
      }));
      setSelectedLayerId(newLayer.id);
      flashBanner("ok", `Şeffaf PNG eklendi: ${imported.relativePath}`);
    } catch (err) {
      flashBanner(
        "error",
        `PNG yükleme hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyPngImport(false);
    }
  };

  const handleReplaceStaticPng = async (layerId: string) => {
    setBusyPngImport(true);
    try {
      const imported = await window.osuStudio.assets.importCustomPng();
      if (!imported) return;
      mutateTemplate((prev) => ({
        ...prev,
        layers: prev.layers.map((l) =>
          l.id === layerId && l.type === "static_png"
            ? { ...l, src: imported.relativePath }
            : l
        )
      }));
      flashBanner("ok", `PNG güncellendi: ${imported.relativePath}`);
    } catch (err) {
      flashBanner(
        "error",
        `PNG değiştirme hatası: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyPngImport(false);
    }
  };

  const handleToggleVisibility = (layerId: string) => {
    mutateTemplate((prev) => ({
      ...prev,
      layers: prev.layers.map((l) =>
        l.id === layerId ? { ...l, visible: !l.visible } : l
      )
    }));
  };

  const handleMoveLayerZ = (layerId: string, direction: "up" | "down") => {
    mutateTemplate((prev) => {
      // Sorted highest zIndex first (same order as LayerList)
      const ordered = prev.layers
        .map((layer, index) => ({ layer, index }))
        .sort((a, b) =>
          b.layer.zIndex !== a.layer.zIndex
            ? b.layer.zIndex - a.layer.zIndex
            : b.index - a.index
        )
        .map((entry) => entry.layer);

      const pos = ordered.findIndex((l) => l.id === layerId);
      if (pos < 0) return prev;
      const targetPos = direction === "up" ? pos - 1 : pos + 1;
      if (targetPos < 0 || targetPos >= ordered.length) return prev;

      const current = ordered[pos];
      const neighbor = ordered[targetPos];

      let nextCurrentZ = neighbor.zIndex;
      let nextNeighborZ = current.zIndex;
      if (current.zIndex === neighbor.zIndex) {
        nextCurrentZ = direction === "up" ? current.zIndex + 1 : current.zIndex - 1;
        nextNeighborZ = neighbor.zIndex;
      }

      return {
        ...prev,
        layers: prev.layers.map((l) => {
          if (l.id === current.id) return { ...l, zIndex: nextCurrentZ };
          if (l.id === neighbor.id) return { ...l, zIndex: nextNeighborZ };
          return l;
        })
      };
    });
  };

  const handleDeleteLayer = (layerId: string) => {
    mutateTemplate((prev) => ({
      ...prev,
      layers: prev.layers.filter((l) => l.id !== layerId)
    }));
    if (selectedLayerId === layerId) {
      setSelectedLayerId(null);
    }
  };

  const handleDuplicateLayer = (layerId: string) => {
    if (!template) return;
    const source = template.layers.find((l) => l.id === layerId);
    if (!source) return;
    const copyId = generateUniqueLayerId(`${source.id}_copy`, template.layers);
    const cloned: TemplateLayer = {
      ...structuredClone(source),
      id: copyId,
      x: source.x + 16,
      y: source.y + 16,
      zIndex: source.zIndex + 1
    };
    mutateTemplate((prev) => ({
      ...prev,
      layers: [...prev.layers, cloned]
    }));
    setSelectedLayerId(copyId);
  };

  const handleChangeLayer = useCallback(
    (updated: TemplateLayer) => {
      mutateTemplate((prev) => ({
        ...prev,
        layers: prev.layers.map((l) => (l.id === updated.id ? updated : l))
      }));
    },
    [mutateTemplate]
  );

  const handleRenameLayer = useCallback(
    (oldId: string, newId: string) => {
      if (!template) return;
      if (oldId === newId) return;
      if (template.layers.some((l) => l.id === newId)) return;
      mutateTemplate((prev) => ({
        ...prev,
        layers: prev.layers.map((l) =>
          l.id === oldId ? { ...l, id: newId } : l
        )
      }));
      setSelectedLayerId(newId);
    },
    [mutateTemplate, template]
  );

  const handleUpdateLayerBounds = useCallback(
    (
      layerId: string,
      patch: { x?: number; y?: number; width?: number; height?: number }
    ) => {
      mutateTemplate((prev) => ({
        ...prev,
        layers: prev.layers.map((l) =>
          l.id === layerId ? { ...l, ...patch } : l
        )
      }));
    },
    [mutateTemplate]
  );

  const isLongUsername = mockContext.player.username === MOCK_USERNAMES.long;
  const isLongMessage = mockContext.custom.message.length > 25;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#141619] text-[#E9E4DA]">
      {/* Top Template Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Şablon Seç"
            value={template?.id ?? ""}
            onChange={(e) => {
              if (!e.target.value) return;
              if (
                dirty &&
                !saving &&
                !window.confirm("Kaydedilmemiş değişiklikler kaybolacak. Devam edilsin mi?")
              ) {
                return;
              }
              void loadTemplateById(e.target.value);
            }}
            className="min-w-56 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
          >
            {summaries.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.purpose === "video_overlay" ? "HUD" : "Thumbnail"})
                {s.builtIn ? " [Varsayılan]" : ""}
              </option>
            ))}
          </select>

          {dirty && (
            <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
              Kaydedilmedi
            </span>
          )}

          {/* Quick Canvas Dimensions */}
          {template && (
            <div className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-xs">
              <span className="text-[10px] text-[#6F6B64]">Tuval:</span>
              <input
                type="number"
                min={64}
                max={3840}
                value={template.canvas.width}
                onChange={(e) => {
                  const width = Math.max(64, Math.round(Number(e.target.value) || 64));
                  mutateTemplate((prev) => ({
                    ...prev,
                    canvas: { ...prev.canvas, width }
                  }));
                }}
                className="w-14 bg-transparent text-right font-mono text-xs text-[#E9E4DA] tabular-nums focus:outline-none"
              />
              <span className="text-[#6F6B64]">×</span>
              <input
                type="number"
                min={64}
                max={2160}
                value={template.canvas.height}
                onChange={(e) => {
                  const height = Math.max(64, Math.round(Number(e.target.value) || 64));
                  mutateTemplate((prev) => ({
                    ...prev,
                    canvas: { ...prev.canvas, height }
                  }));
                }}
                className="w-14 bg-transparent font-mono text-xs text-[#E9E4DA] tabular-nums focus:outline-none"
              />
            </div>
          )}

          {template && template.purpose === "video_overlay" && (
            <button
              type="button"
              onClick={() => setShowTimelineBar((v) => !v)}
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                showTimelineBar
                  ? "border-[#E41B42]/50 bg-[#E41B42]/15 text-[#E9E4DA]"
                  : "border-[rgba(233,228,218,0.08)] bg-[#141619] text-[#A6A199] hover:border-[rgba(233,228,218,0.22)]"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span className="tabular-nums">
                Zamanlama ({template.timeline.fadeInStart}s / {template.timeline.resultsBeforeEndOffset}s)
              </span>
            </button>
          )}
        </div>

        {/* Template Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setNewPurpose("video_overlay");
              setNewName("");
              setNewModalOpen(true);
              setDupModalOpen(false);
            }}
            className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] hover:border-[rgba(233,228,218,0.22)]"
          >
            <Plus className="h-3.5 w-3.5 text-[#E41B42]" />
            <span>Yeni Şablon</span>
          </button>

          <button
            type="button"
            disabled={!template}
            onClick={() => {
              if (!template) return;
              setDupName(`${template.name ?? template.id} Kopya`);
              setDupModalOpen(true);
              setNewModalOpen(false);
            }}
            className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] hover:border-[rgba(233,228,218,0.22)] disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>Kopyala</span>
          </button>

          <button
            type="button"
            disabled={!template || saving}
            onClick={handleSave}
            className="flex items-center gap-1 rounded-md bg-[#E41B42] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C81639] disabled:opacity-40"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>Kaydet</span>
          </button>

          {template && activeSummary && !activeSummary.builtIn && (
            <button
              type="button"
              onClick={() => setDeleteConfirmId(template.id)}
              className="flex items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Sil</span>
            </button>
          )}

          <div className="mx-1 h-5 w-px bg-[rgba(233,228,218,0.08)]" />

          <button
            type="button"
            disabled={!template}
            onClick={() => {
              setDesignModalOpen((v) => !v);
              setShareModalOpen(false);
              setConversionNotice(null);
            }}
            className="flex items-center gap-1 rounded-md border border-[#E41B42]/40 bg-[#E41B42]/10 px-2.5 py-1.5 text-xs font-medium text-[#E9E4DA] hover:bg-[#E41B42]/20 disabled:opacity-40"
          >
            <Info className="h-3.5 w-3.5" />
            <span>Tasarım İçe Aktar</span>
          </button>

          <button
            type="button"
            disabled={busyBundle}
            onClick={handleOpenBundleInspect}
            className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA] disabled:opacity-40"
          >
            <Package className="h-3.5 w-3.5 text-[#A6A199]" />
            <span>Paket Aç</span>
          </button>

          <button
            type="button"
            disabled={!template || busyBundle}
            onClick={() => {
              setShareModalOpen((v) => !v);
              setDesignModalOpen(false);
            }}
            className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA] disabled:opacity-40"
          >
            <Share2 className="h-3.5 w-3.5 text-emerald-400" />
            <span>Paylaş (.osutpl)</span>
          </button>

          <div className="mx-1 h-5 w-px bg-[rgba(233,228,218,0.08)]" />

          <button
            type="button"
            onClick={handleImportJson}
            className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA]"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>JSON İçe Aktar</span>
          </button>

          <button
            type="button"
            disabled={!template}
            onClick={handleExportJson}
            className="flex items-center gap-1 rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1.5 text-xs text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA] disabled:opacity-40"
          >
            <FileDown className="h-3.5 w-3.5" />
            <span>JSON Dışa Aktar</span>
          </button>
        </div>
      </header>

      {/* Collapsible Timeline Summary Quick Controls */}
      {showTimelineBar && template && template.purpose === "video_overlay" && (
        <div className="flex flex-wrap items-center gap-3 border-b border-[rgba(233,228,218,0.08)] bg-[#0F141F] px-4 py-2 text-xs">
          <span className="font-semibold text-[#A6A199]">HUD Zamanlama:</span>
          <label className="flex items-center gap-1.5">
            <span className="text-[#A6A199]">Giriş (sn)</span>
            <input
              type="number"
              step={0.1}
              min={0}
              value={template.timeline.fadeInStart}
              onChange={(e) =>
                mutateTemplate((prev) => ({
                  ...prev,
                  timeline: {
                    ...prev.timeline,
                    fadeInStart: Math.max(0, Number(e.target.value) || 0)
                  }
                }))
              }
              className="w-16 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-1.5 py-0.5 text-[#E9E4DA] tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-[#A6A199]">Fade-In (sn)</span>
            <input
              type="number"
              step={0.05}
              min={0}
              value={template.timeline.fadeInDuration}
              onChange={(e) =>
                mutateTemplate((prev) => ({
                  ...prev,
                  timeline: {
                    ...prev.timeline,
                    fadeInDuration: Math.max(0, Number(e.target.value) || 0)
                  }
                }))
              }
              className="w-16 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-1.5 py-0.5 text-[#E9E4DA] tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-[#A6A199]">Çıkış Modu</span>
            <select
              value={template.timeline.fadeOutMode}
              onChange={(e) =>
                mutateTemplate((prev) => ({
                  ...prev,
                  timeline: {
                    ...prev.timeline,
                    fadeOutMode: e.target.value as FadeOutMode
                  }
                }))
              }
              className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-0.5 text-[#E9E4DA]"
            >
              <option value="before_results">Sonuç Ekranından Önce</option>
              <option value="before_end">Video Bitmeden Önce</option>
              <option value="none">Çıkış Yok</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-[#A6A199]">Sonuç Öncesi Pay (sn)</span>
            <input
              type="number"
              step={0.1}
              min={0}
              value={template.timeline.resultsBeforeEndOffset}
              onChange={(e) =>
                mutateTemplate((prev) => ({
                  ...prev,
                  timeline: {
                    ...prev.timeline,
                    resultsBeforeEndOffset: Math.max(0, Number(e.target.value) || 0)
                  }
                }))
              }
              className="w-16 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-1.5 py-0.5 text-[#E9E4DA] tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-[#A6A199]">Fade-Out (sn)</span>
            <input
              type="number"
              step={0.05}
              min={0}
              value={template.timeline.fadeOutDuration}
              onChange={(e) =>
                mutateTemplate((prev) => ({
                  ...prev,
                  timeline: {
                    ...prev.timeline,
                    fadeOutDuration: Math.max(0, Number(e.target.value) || 0)
                  }
                }))
              }
              className="w-16 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-1.5 py-0.5 text-[#E9E4DA] tabular-nums"
            />
          </label>
        </div>
      )}

      {/* Inline Creation / Duplication / Delete Confirmation Bars */}
      {designModalOpen && (
        <div className="flex flex-col gap-3 border-b border-[#E41B42]/40 bg-[#141A29] px-4 py-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#E9E4DA]">
              Tasarım İçe Aktar (SVG / PDF / PNG / Figma URL / CorelDRAW .cdr)
            </span>
            <button
              type="button"
              onClick={() => setDesignModalOpen(false)}
              className="rounded border border-[rgba(233,228,218,0.08)] p-1 text-[#A6A199] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="flex flex-col gap-2 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
              <div className="font-medium text-[#E9E4DA]">Dosyadan İçe Aktar</div>
              <p className="text-[11px] text-[#A6A199]">
                SVG dosyaları native vektör olarak saklanır ve katman adına göre osu! placeholder&apos;ları otomatik eşlenir. Ham .cdr/.fig dosyaları için dönüştürme rehberi ve gömülü önizleme çıkarılır.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="flex items-center gap-1.5 text-[11px] text-[#A6A199]">
                  <input
                    type="checkbox"
                    checked={flattenSvg}
                    onChange={(e) => setFlattenSvg(e.target.checked)}
                    className="accent-[#E41B42]"
                  />
                  <span>SVG&apos;yi tek katman olarak ekle</span>
                </label>
                <button
                  type="button"
                  disabled={busyDesignImport}
                  onClick={handleImportDesignFromFile}
                  className="flex items-center gap-1.5 rounded-md bg-[#E41B42] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#C81639] disabled:opacity-40"
                >
                  {busyDesignImport ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileUp className="h-3.5 w-3.5" />}
                  <span>Dosya Seç</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2 rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#141619] p-3">
              <div className="font-medium text-[#E9E4DA]">Figma Frame URL&apos;den Çek (API)</div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="url"
                  value={figmaUrl}
                  onChange={(e) => setFigmaUrl(e.target.value)}
                  placeholder="https://www.figma.com/design/..."
                  className="min-w-0 flex-1 rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-2 py-1 text-xs text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                />
                <select
                  value={figmaPurpose}
                  onChange={(e) => setFigmaPurpose(e.target.value as TemplatePurpose)}
                  className="rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-2 py-1 text-xs text-[#E9E4DA]"
                >
                  <option value="thumbnail">Thumbnail</option>
                  <option value="video_overlay">HUD Overlay</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  value={figmaTokenOnce}
                  onChange={(e) => setFigmaTokenOnce(e.target.value)}
                  placeholder="Tek seferlik token (Ayarlar'da kayıtlıysa boş bırakın)"
                  className="min-w-0 flex-1 rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-2 py-1 font-mono text-[11px] text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busyDesignImport}
                  onClick={handleImportFigmaUrl}
                  className="flex items-center gap-1.5 rounded-md border border-[rgba(233,228,218,0.14)] bg-[#23292E] px-3 py-1.5 text-xs font-medium text-[#A6A199] hover:bg-[#23292E] disabled:opacity-40"
                >
                  {busyDesignImport ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Info className="h-3.5 w-3.5" />}
                  <span>Katmanları Çek</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {conversionNotice && (
        <div className="flex flex-wrap items-start gap-4 border-b border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-100">
          {conversionNotice.embeddedPreview && (
            <img
              src={conversionNotice.embeddedPreview.dataUrl}
              alt="Gömülü önizleme"
              className="h-24 w-40 rounded border border-amber-500/30 bg-[#141619] object-contain"
            />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-semibold text-amber-300">{conversionNotice.title}</div>
            <p className="text-[11px] text-amber-100/90">{conversionNotice.message}</p>
            <ul className="list-inside list-disc space-y-0.5 text-[11px] text-amber-200/85">
              {conversionNotice.steps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ul>
            <div className="flex items-center gap-2 pt-1.5">
              {conversionNotice.embeddedPreview && (
                <button
                  type="button"
                  disabled={busyDesignImport}
                  onClick={handleImportEmbeddedPreview}
                  className="rounded-md bg-amber-500/25 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/35"
                >
                  Gömülü Önizlemeyi Geçici Katman Olarak Ekle
                </button>
              )}
              <button
                type="button"
                onClick={() => setConversionNotice(null)}
                className="rounded-md border border-amber-500/30 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-500/10"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {shareModalOpen && template && (
        <div className="flex flex-wrap items-center gap-2 border-b border-emerald-500/40 bg-[#101F1D] px-4 py-2.5 text-xs">
          <span className="font-semibold text-emerald-300">Paylaşılabilir Paket (.osutpl):</span>
          <input
            type="text"
            value={shareAuthor}
            onChange={(e) => setShareAuthor(e.target.value)}
            placeholder="Yazar"
            className="w-32 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-[#E9E4DA]"
          />
          <input
            type="text"
            value={shareVersion}
            onChange={(e) => setShareVersion(e.target.value)}
            placeholder="Sürüm (1.0.0)"
            className="w-24 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 font-mono text-[#E9E4DA]"
          />
          <input
            type="text"
            value={shareDescription}
            onChange={(e) => setShareDescription(e.target.value)}
            placeholder="Kısa açıklama (opsiyonel)"
            className="w-56 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-[#E9E4DA]"
          />
          <button
            type="button"
            disabled={busyBundle}
            onClick={handleExportBundle}
            className="flex items-center gap-1 rounded border border-[rgba(233,228,218,0.16)] bg-[#23292E] px-3 py-1 font-medium text-[#E9E4DA] hover:border-[rgba(233,228,218,0.28)] disabled:opacity-40"
          >
            {busyBundle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Share2 className="h-3.5 w-3.5" />}
            <span>.osutpl Kaydet</span>
          </button>
          <button
            type="button"
            onClick={() => setShareModalOpen(false)}
            className="rounded border border-[rgba(233,228,218,0.08)] px-2 py-1 text-[#A6A199] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {inspectBundle && (
        <div className="flex flex-wrap items-start gap-4 border-b border-[rgba(233,228,218,0.14)] bg-[#101829] px-4 py-3 text-xs text-[#E9E4DA]">
          {inspectBundle.previewDataUrl && (
            <img
              src={inspectBundle.previewDataUrl}
              alt="Paket önizleme"
              className="h-24 w-40 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] object-contain"
            />
          )}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="font-semibold text-[#A6A199]">
              {inspectBundle.manifest.name}{" "}
              <span className="font-mono text-[11px] text-[#A6A199]">
                v{inspectBundle.manifest.version}
              </span>
            </div>
            <div className="text-[11px] text-[#A6A199]">
              Yazar: {inspectBundle.manifest.author || "Bilinmiyor"} ·{" "}
              {Object.keys(inspectBundle.manifest.assets).length} gömülü asset ·{" "}
              {inspectBundle.manifest.purpose === "video_overlay" ? "HUD" : "Thumbnail"}
            </div>
            {inspectBundle.manifest.description && (
              <p className="text-[11px] text-[#A6A199]">{inspectBundle.manifest.description}</p>
            )}
            {inspectBundle.conflict && (
              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-amber-300">
                <span>
                  {inspectBundle.isBuiltInConflict
                    ? `Varsayılan şablon (${inspectBundle.manifest.templateId}) korunuyor; "${inspectBundle.suggestedId}" olarak klonlanacak.`
                    : `"${inspectBundle.manifest.templateId}" zaten mevcut:`}
                </span>
                {!inspectBundle.isBuiltInConflict && (
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1">
                      <input
                        type="radio"
                        checked={bundleConflictMode === "clone"}
                        onChange={() => setBundleConflictMode("clone")}
                        className="accent-[#E41B42]"
                      />
                      <span>Klonla ({inspectBundle.suggestedId})</span>
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="radio"
                        checked={bundleConflictMode === "overwrite"}
                        onChange={() => setBundleConflictMode("overwrite")}
                        className="accent-[#E41B42]"
                      />
                      <span>Üzerine Yaz</span>
                    </label>
                  </div>
                )}
              </div>
            )}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busyBundle}
                onClick={handleConfirmImportBundle}
                className="flex items-center gap-1 rounded bg-[#E41B42] px-3 py-1 text-xs font-medium text-[#E9E4DA] hover:bg-[#c81639] disabled:opacity-40"
              >
                {busyBundle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                <span>İçe Aktar</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectBundle(null)}
                className="rounded border border-[rgba(233,228,218,0.08)] px-2.5 py-1 text-xs text-[#A6A199] hover:text-white"
              >
                İptal
              </button>
            </div>
          </div>
        </div>
      )}

      {newModalOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#E41B42]/40 bg-[#171E2E] px-4 py-2 text-xs">
          <span className="font-semibold text-[#E9E4DA]">Yeni Şablon:</span>
          <select
            value={newPurpose}
            onChange={(e) => setNewPurpose(e.target.value as TemplatePurpose)}
            className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-1 text-[#E9E4DA]"
          >
            <option value="video_overlay">Video HUD Overlay (680×240)</option>
            <option value="thumbnail">YouTube Thumbnail (1280×720)</option>
          </select>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Şablon adı (ör. Minimal HUD)"
            className="w-56 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1 text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
          />
          <button
            type="button"
            onClick={handleCreateTemplate}
            className="flex items-center gap-1 rounded bg-[#E41B42] px-2.5 py-1 font-medium text-white hover:bg-[#C81639]"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Oluştur</span>
          </button>
          <button
            type="button"
            onClick={() => setNewModalOpen(false)}
            className="rounded border border-[rgba(233,228,218,0.08)] px-2 py-1 text-[#A6A199] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {dupModalOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#E41B42]/40 bg-[#171E2E] px-4 py-2 text-xs">
          <span className="font-semibold text-[#E9E4DA]">Şablonu Kopyala:</span>
          <input
            type="text"
            value={dupName}
            onChange={(e) => setDupName(e.target.value)}
            placeholder="Yeni şablon adı"
            className="w-64 rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1 text-[#E9E4DA] focus:border-[#E41B42] focus:outline-none"
          />
          <button
            type="button"
            onClick={handleDuplicateTemplate}
            className="flex items-center gap-1 rounded bg-[#E41B42] px-2.5 py-1 font-medium text-white hover:bg-[#C81639]"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Kopyala</span>
          </button>
          <button
            type="button"
            onClick={() => setDupModalOpen(false)}
            className="rounded border border-[rgba(233,228,218,0.08)] px-2 py-1 text-[#A6A199] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {deleteConfirmId && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-red-500/40 bg-red-950/50 px-4 py-2 text-xs">
          <span className="text-red-200">
            <strong>{deleteConfirmId}</strong> özel şablonunu kalıcı olarak silmek istiyor musunuz?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleDeleteTemplate(deleteConfirmId)}
              className="rounded bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-500"
            >
              Evet, Sil
            </button>
            <button
              type="button"
              onClick={() => setDeleteConfirmId(null)}
              className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2.5 py-1 text-[#A6A199] hover:text-white"
            >
              İptal
            </button>
          </div>
        </div>
      )}

      {/* Status Notification Banner */}
      {statusBanner && (
        <div
          className={`flex items-center justify-between border-b px-4 py-1.5 text-xs ${
            statusBanner.tone === "error"
              ? "border-red-500/30 bg-red-950/60 text-red-200"
              : statusBanner.tone === "ok"
                ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-200"
                : "border-[rgba(233,228,218,0.14)] bg-[#23292E] text-[#A6A199]"
          }`}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="ml-2 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Column Studio Workspace */}
      {loading || !template ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[#A6A199]">
          <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
          <span>Şablon stüdyosu yükleniyor...</span>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <LayerList
            layers={template.layers}
            selectedLayerId={selectedLayerId}
            onSelectLayer={setSelectedLayerId}
            onToggleVisibility={handleToggleVisibility}
            onMoveLayerZ={handleMoveLayerZ}
            onDeleteLayer={handleDeleteLayer}
            onDuplicateLayer={handleDuplicateLayer}
            onAddSlot={handleAddSlot}
            onAddCustomPng={handleAddCustomPng}
            busyPngImport={busyPngImport}
          />

          <div className="flex min-w-0 flex-1 flex-col">
            <InteractiveCanvas
              template={template}
              mockContext={mockContext}
              selectedLayerId={selectedLayerId}
              onSelectLayer={setSelectedLayerId}
              onUpdateLayerBounds={handleUpdateLayerBounds}
              onExportPng={handleExportPng}
              exportingPng={exportingPng}
            />

            {/* Mock Data Stress-Test Switcher */}
            <section className="border-t border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-3 py-2.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <FlaskConical className="h-3.5 w-3.5 text-[#E41B42]" />
                  <span className="text-[11px] font-semibold tracking-wider text-[#A6A199] uppercase">
                    Örnek Veri Stres Testi
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {MOCK_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      title={preset.description}
                      onClick={() => setMockContext((prev) => applyMockPreset(prev, preset))}
                      className="rounded border border-[rgba(233,228,218,0.08)] bg-[#141619] px-2 py-0.5 text-[11px] text-[#A6A199] hover:border-[#E41B42]/60 hover:text-white"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
                {/* Username short vs very long */}
                <div className="flex items-center gap-1">
                  <span className="text-[#6F6B64]">Nick:</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMockContext((prev) => ({
                        ...prev,
                        player: { ...prev.player, username: MOCK_USERNAMES.short }
                      }))
                    }
                    className={`rounded px-1.5 py-0.5 ${
                      mockContext.player.username === MOCK_USERNAMES.short
                        ? "bg-[#E41B42] text-white"
                        : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                    }`}
                  >
                    Kısa
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMockContext((prev) => ({
                        ...prev,
                        player: { ...prev.player, username: MOCK_USERNAMES.long }
                      }))
                    }
                    className={`rounded px-1.5 py-0.5 ${
                      isLongUsername
                        ? "bg-[#E41B42] text-white"
                        : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                    }`}
                  >
                    Çok Uzun
                  </button>
                </div>

                {/* Country flag */}
                <div className="flex items-center gap-1">
                  <span className="text-[#6F6B64]">Bayrak:</span>
                  {MOCK_COUNTRIES.map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() =>
                        setMockContext((prev) => ({
                          ...prev,
                          player: { ...prev.player, countryCode: code }
                        }))
                      }
                      className={`rounded px-1.5 py-0.5 font-mono ${
                        mockContext.player.countryCode === code
                          ? "bg-[#E41B42] text-white"
                          : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                      }`}
                    >
                      {code}
                    </button>
                  ))}
                </div>

                {/* Mod combos */}
                <div className="flex items-center gap-1">
                  <span className="text-[#6F6B64]">Mod:</span>
                  {MOCK_MOD_COMBOS.map((combo) => {
                    const active =
                      mockContext.score.mods.join(",") === combo.mods.join(",");
                    return (
                      <button
                        key={combo.id}
                        type="button"
                        onClick={() =>
                          setMockContext((prev) => ({
                            ...prev,
                            score: { ...prev.score, mods: [...combo.mods] }
                          }))
                        }
                        className={`rounded px-1.5 py-0.5 font-mono ${
                          active
                            ? "bg-[#E41B42] text-white"
                            : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                        }`}
                      >
                        {combo.label}
                      </button>
                    );
                  })}
                </div>

                {/* Grades */}
                <div className="flex items-center gap-1">
                  <span className="text-[#6F6B64]">Grade:</span>
                  {MOCK_GRADES.map((grade: OsuGrade) => (
                    <button
                      key={grade}
                      type="button"
                      onClick={() =>
                        setMockContext((prev) => ({
                          ...prev,
                          score: { ...prev.score, grade }
                        }))
                      }
                      className={`rounded px-1.5 py-0.5 font-mono ${
                        mockContext.score.grade === grade
                          ? "bg-[#E41B42] text-white"
                          : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                      }`}
                    >
                      {grade}
                    </button>
                  ))}
                </div>

                {/* Custom message */}
                <div className="flex items-center gap-1">
                  <span className="text-[#6F6B64]">Mesaj:</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMockContext((prev) => ({
                        ...prev,
                        custom: { ...prev.custom, message: MOCK_CUSTOM_MESSAGES.empty }
                      }))
                    }
                    className={`rounded px-1.5 py-0.5 ${
                      mockContext.custom.message === ""
                        ? "bg-[#E41B42] text-white"
                        : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                    }`}
                  >
                    Boş
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMockContext((prev) => ({
                        ...prev,
                        custom: { ...prev.custom, message: MOCK_CUSTOM_MESSAGES.long }
                      }))
                    }
                    className={`rounded px-1.5 py-0.5 ${
                      isLongMessage
                        ? "bg-[#E41B42] text-white"
                        : "bg-[#141619] text-[#A6A199] hover:bg-[#1C2436]"
                    }`}
                  >
                    Uzun Mesaj
                  </button>
                </div>
              </div>
            </section>
          </div>

          <PropertyInspector
            layer={selectedLayer}
            installedFonts={installedFonts}
            onChangeLayer={handleChangeLayer}
            onRenameLayer={handleRenameLayer}
            onReplaceStaticPng={handleReplaceStaticPng}
          />
        </div>
      )}
    </div>
  );
}
