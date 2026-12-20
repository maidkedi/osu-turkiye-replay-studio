import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clapperboard,
  Layers,
  LayoutDashboard,
  ListVideo,
  Settings,
  Swords,
  AlertTriangle
} from "lucide-react";
import type { AppSettings, BootstrapStatus } from "@osu-render/contracts";
import type { JobRecord } from "./shared/ipc";
import { DashboardView } from "./features/dashboard/DashboardView";
import { VersusView } from "./features/versus/VersusView";
import { QueuePanel } from "./features/queue/QueuePanel";
import { TemplateStudioView } from "./features/studio/TemplateStudioView";
import { SettingsView } from "./features/settings/SettingsView";
import { UltraSimpleView } from "./features/simple/UltraSimpleView";

type TabId = "dashboard" | "versus" | "queue" | "studio" | "settings";

interface NavItem {
  id: TabId;
  label: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "versus", label: "1v1 Karşılaştırma", icon: Swords },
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
        <div className="m-6 rounded-xl border border-rose-500/40 bg-[#121722] p-6">
          <div className="flex items-center gap-2 text-rose-400">
            <AlertTriangle className="h-5 w-5" />
            <h2 className="text-base font-semibold">Görünüm yüklenirken hata oluştu</h2>
          </div>
          <p className="mt-2 font-mono text-xs text-slate-300">{this.state.error.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="mt-4 rounded-lg bg-[#FF66AA] px-3 py-1.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#ff7bb6]"
          >
            Yeniden Dene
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
  const [bootstrapStatus, setBootstrapStatus] = useState<BootstrapStatus | null>(null);
  const [activeJobCount, setActiveJobCount] = useState<number>(0);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);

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

  if (appSettings?.ultraSimpleMode) {
    return (
      <UltraSimpleView
        initialSettings={appSettings}
        onExit={handleExitUltraSimple}
        onSettingsChange={setAppSettings}
      />
    );
  }

  const nvencReady = Boolean(bootstrapStatus?.ffmpeg.nvencSmokeTestPassed);
  const engineReady = Boolean(bootstrapStatus?.ok);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0B0E14] text-slate-100">
      <aside className="flex w-56 shrink-0 flex-col border-r border-[#1F2937] bg-[#121722]">
        <div className="flex items-center gap-2.5 border-b border-[#1F2937] px-4 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FF66AA]/15 text-[#FF66AA]">
            <Clapperboard className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight text-white">
              osu! Replay Studio
            </div>
            <div className="text-[11px] text-slate-400">Render &amp; HUD Motoru</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2.5" aria-label="Ana menü">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-[#FF66AA]/15 text-[#FF66AA] ring-1 ring-[#FF66AA]/30"
                    : "text-slate-300 hover:bg-slate-800/60 hover:text-white"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === "queue" && activeJobCount > 0 && (
                  <span className="tabular-nums rounded-full bg-[#FF66AA] px-1.5 py-0.5 text-[10px] font-bold text-[#0B0E14]">
                    {activeJobCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#1F2937] p-3">
          <button
            type="button"
            onClick={() => setActiveTab("settings")}
            className="flex w-full flex-col gap-1.5 rounded-lg border border-[#1F2937] bg-[#0B0E14]/80 p-2.5 text-left transition-colors hover:border-slate-700"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">Sistem Durumu</span>
              {engineReady ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Hazır
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Kontrol
                </span>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Kodlayıcı</span>
              <span className="font-mono text-slate-200">
                {nvencReady ? "h264_nvenc" : "libx264"}
              </span>
            </div>
          </button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0B0E14]">
        <div className="h-full overflow-y-auto">
          <TabErrorBoundary resetKey={activeTab}>
            {activeTab === "dashboard" && (
              <DashboardView
                onNavigateToQueue={handleNavigateToQueue}
                onNavigateToStudio={handleNavigateToStudio}
              />
            )}
            {activeTab === "versus" && (
              <VersusView onNavigateToQueue={handleNavigateToQueue} />
            )}
            {activeTab === "queue" && <QueuePanel />}
            {activeTab === "studio" && (
              <TemplateStudioView initialTemplateId={studioTemplateId} />
            )}
            {activeTab === "settings" && (
              <SettingsView onSettingsSaved={(saved) => setAppSettings(saved)} />
            )}
          </TabErrorBoundary>
        </div>
      </main>
    </div>
  );
}

export default App;
