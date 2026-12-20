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
    <div className="h-full overflow-y-auto bg-[#141619] p-6 text-[#E9E4DA]">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="border-b border-[rgba(233,228,218,0.08)] pb-4">
          <h1 className="text-[15px] font-semibold text-[#E9E4DA]">
            Ayarlar ve varlık yönetimi
          </h1>
          <p className="mt-1 text-xs text-[#6F6B64]">
            Render motoru bağımlılıkları, özel mod/grade/font/çerçeve dosyaları ve osu! dizin ayarları
          </p>
        </header>

        <DependencyHealthCard />
        <AssetGallerySection />
        <SettingsFormSection onSettingsSaved={onSettingsSaved} />
      </div>
    </div>
  );
}
