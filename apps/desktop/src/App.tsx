import { Component, type ErrorInfo, type ReactNode, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Layers,
  LayoutDashboard,
  ListVideo,
  Scissors,
  Settings,
  Swords
} from "lucide-react";
import type { AppSettings, BootstrapStatus } from "@osu-render/contracts";
import osutrLogo from "./assets/osutr-logo.svg";
import type { DependenciesStatus, JobRecord } from "./shared/ipc";
import { DashboardView } from "./features/dashboard/DashboardView";
import { VersusView } from "./features/versus/VersusView";
import { ShortsEditorView } from "./features/shorts/ShortsEditorView";
import { QueuePanel } from "./features/queue/QueuePanel";
import { TemplateStudioView } from "./features/studio/TemplateStudioView";
import { SettingsView } from "./features/settings/SettingsView";
import { UltraSimpleView } from "./features/simple/UltraSimpleView";
import { DependencySetupModal } from "./features/setup/DependencySetupModal";
import { UpdateBanner } from "./components/UpdateBanner";

type TabId = "dashboard" | "versus" | "shorts" | "queue" | "studio" | "settings";

interface NavItem {
  id: TabId;
  label: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Tekli render", icon: LayoutDashboard },
  { id: "versus", label: "1v1 karşılaştırma", icon: Swords },
  { id: "shorts", label: "Shorts Editör", icon: Scissors },
  { id: "queue", label: "Kuyruk", icon: ListVideo },
  { id: "studio", label: "Template Studio", icon: Layers },
  { id: "settings", label: "Ayarlar", icon: Settings }
];

class TabErrorBoundary extends Component<
  { children: ReactNode; resetKey: string },
  { error: Error | null }
> {
  constructor(props: { children: ReactNode; resetKey: string }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[TabErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="m-6 rounded-xl border border-[#E5484D]/30 bg-[#1B1F23] p-6">
          <div className="flex items-center gap-2 text-[#E5484D]">
            <AlertTriangle className="h-4 w-4" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold text-[#E9E4DA]">
              Görünüm yüklenirken hata oluştu
            </h2>
          </div>
          <p className="mt-2 font-mono text-xs text-[#A6A199]">{this.state.error.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="studio-btn-secondary mt-4 h-8 px-3 text-xs"
          >
            Yeniden dene
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");
  const [studioTemplateId, setStudioTemplateId] = useState<string | null>(null);
  const [shortsVideoPath, setShortsVideoPath] = useState<string | null>(null);
  const [bootstrapStatus, setBootstrapStatus] = useState<BootstrapStatus | null>(null);
  const [depsStatus, setDepsStatus] = useState<DependenciesStatus | null>(null);
  const [showDepsModal, setShowDepsModal] = useState(false);
  const [activeJobCount, setActiveJobCount] = useState<number>(0);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    const api = window.osuStudio;
    if (!api) return;

    void api.settings
      .get()
      .then((loaded) => setAppSettings(loaded))
      .catch(() => {});

    void api.bootstrap
      .getStatus()
      .then((status) => setBootstrapStatus(status))
      .catch(() => {});

    if (api.deps?.status) {
      void api.deps
        .status()
        .then((deps) => {
          setDepsStatus(deps);
          if (!deps.ready) {
            setShowDepsModal(true);
          }
        })
        .catch(() => {});
    }

    const updateActiveCount = (jobs: JobRecord[]) => {
      const active = jobs.filter(
        (j) => j.status !== "completed" && j.status !== "cancelled" && j.status !== "failed"
      ).length;
      setActiveJobCount(active);
    };

    void api.jobs
      .list()
      .then(updateActiveCount)
      .catch(() => {});

    const unsubscribe = api.jobs.onUpdate(() => {
      void api.jobs
        .list()
        .then(updateActiveCount)
        .catch(() => {});
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const handleNavigateToQueue = () => {
    setActiveTab("queue");
  };

  const handleNavigateToStudio = (templateId?: string) => {
    setStudioTemplateId(templateId ?? null);
    setActiveTab("studio");
  };

  const handleOpenShortsEditor = (videoPath?: string | null) => {
    if (videoPath) {
      setShortsVideoPath(videoPath);
    }
    setActiveTab("shorts");
  };

  const handleExitUltraSimple = async () => {
    if (!appSettings || !window.osuStudio?.settings?.save) {
      setAppSettings((prev) => (prev ? { ...prev, ultraSimpleMode: false } : prev));
      return;
    }
    try {
      const saved = await window.osuStudio.settings.save({
        ...appSettings,
        ultraSimpleMode: false
      });
      setAppSettings(saved);
      setActiveTab("dashboard");
    } catch {
      setAppSettings({ ...appSettings, ultraSimpleMode: false });
    }
  };

  const handleDepsCompleted = (updated: DependenciesStatus) => {
    setDepsStatus(updated);
    setShowDepsModal(false);
    void window.osuStudio?.bootstrap
      ?.getStatus()
      .then((status) => setBootstrapStatus(status))
      .catch(() => {});
    void window.osuStudio?.settings
      ?.get()
      .then((loaded) => setAppSettings(loaded))
      .catch(() => {});
  };

  if (appSettings?.ultraSimpleMode) {
    return (
      <>
        <UpdateBanner activeJobCount={activeJobCount} />
        <UltraSimpleView
          initialSettings={appSettings}
          onExit={handleExitUltraSimple}
          onSettingsChange={setAppSettings}
        />
        {showDepsModal && depsStatus && (
          <DependencySetupModal
            status={depsStatus}
            onCompleted={handleDepsCompleted}
            onClose={depsStatus.ready ? () => setShowDepsModal(false) : undefined}
          />
        )}
      </>
    );
  }

  const nvencReady = Boolean(bootstrapStatus?.ffmpeg.nvencSmokeTestPassed);
  const engineReady = Boolean(bootstrapStatus?.ok);
  // Renderlarla aynı kural: elle seçilen kodlayıcı kullanılır, "auto" ise ekran kartına bakılır.
  const encoderLabel =
    appSettings && appSettings.preferredEncoder !== "auto"
      ? appSettings.preferredEncoder
      : bootstrapStatus
        ? nvencReady
          ? "h264_nvenc"
          : "libx264"
        : "…";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#141619] text-[#E9E4DA]">
      <UpdateBanner activeJobCount={activeJobCount} />
      <aside className="flex w-56 shrink-0 flex-col border-r border-[rgba(233,228,218,0.08)] bg-[#101215]">
        <div className="flex h-14 items-center gap-3 border-b border-[rgba(233,228,218,0.08)] px-4">
          <img
            src={osutrLogo}
            alt="osu!türkiye"
            className="h-7 w-7 shrink-0 object-contain"
          />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[13px] font-semibold text-[#E9E4DA]">
              osu!türkiye
            </div>
            <div className="truncate text-[11px] text-[#6F6B64]">
              Replay Studio
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Ana menü">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={[
                  "relative flex h-9 w-full items-center justify-between rounded-lg px-3 text-left text-[13px] font-medium transition-colors duration-150",
                  isActive
                    ? "bg-[#1B1F23] text-[#E9E4DA]"
                    : "text-[#A6A199] hover:bg-[#1B1F23]/60 hover:text-[#E9E4DA]"
                ].join(" ")}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[#E41B42]"
                  />
                )}
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={isActive ? "h-4 w-4 shrink-0 text-[#E9E4DA]" : "h-4 w-4 shrink-0 text-[#6F6B64]"}
                    strokeWidth={1.5}
                  />
                  <span>{item.label}</span>
                </span>
                {item.id === "queue" && activeJobCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium tabular-nums text-[#E9E4DA]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#E41B42]" />
                    {activeJobCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[rgba(233,228,218,0.08)] p-3">
          <button
            type="button"
            onClick={() => setActiveTab("settings")}
            className="flex w-full flex-col gap-2 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 hover:bg-[#1B1F23]"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#A6A199]">Motor</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[#E9E4DA]">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: engineReady ? "#4CC38A" : "#E5A93B" }}
                />
                {engineReady ? "Hazır" : "Kontrol"}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#6F6B64]">Kodlayıcı</span>
              <span className="font-mono text-[#A6A199] tabular-nums">
                {encoderLabel}
              </span>
            </div>
          </button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#141619]">
        <div ref={mainScrollRef} className="h-full overflow-y-auto">
          <TabErrorBoundary resetKey={activeTab}>
            {activeTab === "dashboard" && (
              <DashboardView
                onNavigateToQueue={handleNavigateToQueue}
                onNavigateToStudio={handleNavigateToStudio}
              />
            )}
            {activeTab === "versus" && (
              <VersusView
                onNavigateToQueue={handleNavigateToQueue}
                onOpenShortsEditor={handleOpenShortsEditor}
              />
            )}
            {activeTab === "shorts" && (
              <ShortsEditorView initialVideoPath={shortsVideoPath} />
            )}
            {activeTab === "queue" && (
              <QueuePanel onOpenShortsEditor={(videoPath) => handleOpenShortsEditor(videoPath)} />
            )}
            {activeTab === "studio" && (
              <TemplateStudioView initialTemplateId={studioTemplateId} />
            )}
            {activeTab === "settings" && (
              <SettingsView onSettingsSaved={(saved) => setAppSettings(saved)} />
            )}
          </TabErrorBoundary>
        </div>
      </main>
      {showDepsModal && depsStatus && (
        <DependencySetupModal
          status={depsStatus}
          onCompleted={handleDepsCompleted}
          onClose={depsStatus.ready ? () => setShowDepsModal(false) : undefined}
        />
      )}
    </div>
  );
}

export default App;
