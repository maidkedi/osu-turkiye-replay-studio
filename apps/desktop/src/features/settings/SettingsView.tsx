import type { JSX } from "react";
import type { AppSettings } from "@osu-render/contracts";
import { DependencyHealthCard } from "./DependencyHealthCard";
import { AssetGallerySection } from "./AssetGallerySection";
import { SettingsFormSection } from "./SettingsFormSection";

export interface SettingsViewProps {
  onSettingsSaved?: (settings: AppSettings) => void;
}

export function SettingsView({ onSettingsSaved }: SettingsViewProps = {}): JSX.Element {
  return (
    <div className="h-full overflow-y-auto bg-[#0B0E14] p-6 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="border-b border-[#1F2937] pb-4">
          <h1 className="text-lg font-semibold tracking-tight text-white">
            Ayarlar ve Varlık Yönetimi
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Render motoru bağımlılıklarını doğrulayın, özel mod/grade/font/çerçeve dosyalarını düzenleyin ve osu! yollarını yapılandırın.
          </p>
        </header>

        <DependencyHealthCard />
        <AssetGallerySection />
        <SettingsFormSection onSettingsSaved={onSettingsSaved} />
      </div>
    </div>
  );
}
