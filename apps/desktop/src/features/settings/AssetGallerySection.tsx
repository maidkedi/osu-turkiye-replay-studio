import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { AssetCategory, AssetItem } from "../../shared/ipc";
import {
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Type
} from "lucide-react";

const TABS: { category: AssetCategory; label: string; hint: string }[] = [
  { category: "mods", label: "Mod İkonları", hint: "assets/mods" },
  { category: "grades", label: "Grade İkonları", hint: "assets/grades" },
  { category: "fonts", label: "Fontlar", hint: "assets/fonts" },
  { category: "frames", label: "Çerçeveler / PNG", hint: "assets/frames" }
];

const CHECKER_THUMB_STYLE: CSSProperties = {
  backgroundColor: "#141619",
  backgroundImage:
    "linear-gradient(45deg, #1B1F23 25%, transparent 25%), linear-gradient(-45deg, #1B1F23 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1B1F23 75%), linear-gradient(-45deg, transparent 75%, #1B1F23 75%)",
  backgroundSize: "12px 12px",
  backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0px"
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AssetGallerySection() {
  const [activeTab, setActiveTab] = useState<AssetCategory>("mods");
  const [items, setItems] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [cacheBust, setCacheBust] = useState(0);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const requestIdRef = useRef(0);

  const loadAssets = useCallback(async (category: AssetCategory) => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setMessage(null);
    try {
      const list = await window.osuStudio.assets.list(category);
      if (requestIdRef.current !== requestId) return;
      setItems(list);
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAssets(activeTab);
  }, [activeTab, loadAssets]);

  const handleAddFile = async () => {
    setBusyAction(true);
    setMessage(null);
    try {
      const added = await window.osuStudio.assets.importFile(activeTab);
      if (added) {
        setCacheBust((n) => n + 1);
        await loadAssets(activeTab);
        setMessage({ tone: "ok", text: `"${added.name}" eklendi.` });
      }
    } catch (err) {
      setMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleReplaceFile = async (item: AssetItem) => {
    setBusyAction(true);
    setMessage(null);
    try {
      const replaced = await window.osuStudio.assets.importFile(
        activeTab,
        undefined,
        item.name
      );
      if (replaced) {
        setCacheBust((n) => n + 1);
        await loadAssets(activeTab);
        setMessage({ tone: "ok", text: `"${item.name}" güncellendi.` });
      }
    } catch (err) {
      setMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteFile = async (item: AssetItem) => {
    setBusyAction(true);
    setMessage(null);
    try {
      await window.osuStudio.assets.deleteFile(activeTab, item.name);
      await loadAssets(activeTab);
      setMessage({ tone: "ok", text: `"${item.name}" silindi.` });
    } catch (err) {
      setMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <section className="rounded-lg border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">
            Varlık Paketi Galerisi
          </h2>
          <p className="mt-0.5 text-xs text-[#A6A199]">
            Mod, grade, font ve şeffaf PNG çerçeve dosyalarını görsel olarak yönetin.
          </p>
        </div>

        <button
          type="button"
          disabled={busyAction}
          onClick={handleAddFile}
          className="flex items-center gap-1.5 rounded-md border border-[#E41B42]/50 bg-[#E41B42]/15 px-3 py-1.5 text-xs font-medium text-[#E9E4DA] transition-colors hover:bg-[#E41B42]/25 disabled:opacity-50"
        >
          {busyAction ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          <span>PNG / Font Ekle</span>
        </button>
      </div>

      {/* Category Sub-Tabs */}
      <div className="mb-4 flex flex-wrap gap-1.5 border-b border-[rgba(233,228,218,0.08)] pb-3">
        {TABS.map((tab) => {
          const active = tab.category === activeTab;
          return (
            <button
              key={tab.category}
              type="button"
              onClick={() => setActiveTab(tab.category)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "bg-[#E41B42] text-white"
                  : "border border-[rgba(233,228,218,0.08)] bg-[#141619] text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA]"
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`font-mono text-[10px] ${
                  active ? "text-[#E9E4DA]/80" : "text-[#6F6B64]"
                }`}
              >
                {tab.hint}
              </span>
            </button>
          );
        })}
      </div>

      {message && (
        <div
          className={`mb-3 rounded-md border px-3 py-2 text-xs ${
            message.tone === "error"
              ? "border-red-500/30 bg-red-950/50 text-red-200"
              : "border-emerald-500/30 bg-emerald-950/40 text-emerald-200"
          }`}
        >
          {message.text}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-[#A6A199]">
          <Loader2 className="h-4 w-4 animate-spin text-[#E41B42]" />
          <span>Varlıklar yükleniyor...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-md border border-dashed border-[rgba(233,228,218,0.08)] p-8 text-center text-xs text-[#6F6B64]">
          Bu kategoride henüz dosya yok. Sağ üstteki &quot;PNG / Font Ekle&quot; butonuyla ekleyebilirsiniz.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {items.map((item) => {
            const imgSrc = `${item.assetUrl}${item.assetUrl.includes("?") ? "&" : "?"}v=${cacheBust}`;
            return (
              <div
                key={item.name}
                className="flex flex-col overflow-hidden rounded-md border border-[rgba(233,228,218,0.08)] bg-[#141619]"
              >
                {activeTab === "fonts" ? (
                  <div className="flex h-24 flex-col items-center justify-center border-b border-[rgba(233,228,218,0.08)] bg-[#0F141F] p-2 text-center">
                    <Type className="mb-1 h-4 w-4 text-[#E41B42]" />
                    <div className="text-base font-bold tracking-tight text-white">
                      Aa Bb 99.4%
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-[#A6A199]">
                      {item.stem}
                    </div>
                  </div>
                ) : (
                  <div
                    style={CHECKER_THUMB_STYLE}
                    className="flex h-24 items-center justify-center border-b border-[rgba(233,228,218,0.08)] p-2"
                  >
                    <img
                      src={imgSrc}
                      alt={item.name}
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                )}

                <div className="flex flex-1 flex-col justify-between p-2">
                  <div>
                    <div
                      className="truncate text-xs font-medium text-[#E9E4DA]"
                      title={item.name}
                    >
                      {item.name}
                    </div>
                    <div className="mt-0.5 text-[10px] text-[#6F6B64] tabular-nums">
                      {formatBytes(item.sizeBytes)}
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleReplaceFile(item)}
                      className="flex flex-1 items-center justify-center gap-1 rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] px-2 py-1 text-[11px] text-[#A6A199] hover:border-[rgba(233,228,218,0.22)] hover:text-[#E9E4DA] disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Değiştir</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction}
                      title="Sil"
                      onClick={() => handleDeleteFile(item)}
                      className="rounded border border-[rgba(233,228,218,0.08)] bg-[#1B1F23] p-1 text-[#A6A199] hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-300 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
