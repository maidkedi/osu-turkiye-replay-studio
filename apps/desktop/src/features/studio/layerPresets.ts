import type {
  Template,
  TemplateLayer,
  TemplatePurpose
} from "@osu-render/contracts";

export type DynamicSlotKind =
  | "avatar"
  | "username"
  | "globalRank"
  | "countryFlag"
  | "countryRank"
  | "starRating"
  | "pp"
  | "accuracy"
  | "combo"
  | "mods"
  | "grade"
  | "customMessage"
  | "beatmapBg"
  | "static_png";

export interface DynamicSlotOption {
  kind: DynamicSlotKind;
  label: string;
  tokenHint: string;
  layerType: TemplateLayer["type"];
}

export const DYNAMIC_SLOT_OPTIONS: DynamicSlotOption[] = [
  { kind: "avatar", label: "Oyuncu Avatarı", tokenHint: "{{player.avatarPath}}", layerType: "image" },
  { kind: "username", label: "Kullanıcı Adı", tokenHint: "{{player.username}}", layerType: "text" },
  { kind: "globalRank", label: "Global Sıralama", tokenHint: "#{{player.globalRank}}", layerType: "text" },
  { kind: "countryFlag", label: "Ülke Bayrağı", tokenHint: "{{player.countryCode}}", layerType: "flag" },
  { kind: "countryRank", label: "Ülke Sıralaması", tokenHint: "#{{player.countryRank}}", layerType: "text" },
  { kind: "starRating", label: "Star Rating", tokenHint: "★ {{beatmap.starRating}}", layerType: "text" },
  { kind: "pp", label: "PP Değeri", tokenHint: "{{score.pp}}pp", layerType: "text" },
  { kind: "accuracy", label: "Accuracy", tokenHint: "{{score.accuracy}}%", layerType: "text" },
  { kind: "combo", label: "Max Combo", tokenHint: "{{score.maxCombo}}x", layerType: "text" },
  { kind: "mods", label: "Mod Şeridi", tokenHint: "{{score.mods}}", layerType: "mod_strip" },
  { kind: "grade", label: "Grade İkonu", tokenHint: "{{score.grade}}", layerType: "grade_icon" },
  { kind: "customMessage", label: "Özel Mesaj", tokenHint: "{{custom.message}}", layerType: "text" },
  { kind: "beatmapBg", label: "Beatmap Arka Planı", tokenHint: "{{beatmap.backgroundPath}}", layerType: "beatmap_bg" },
  { kind: "static_png", label: "Şeffaf PNG Katmanı", tokenHint: "static_png", layerType: "static_png" }
];

export const LAYER_TYPE_LABELS: Record<TemplateLayer["type"], string> = {
  static_png: "PNG",
  beatmap_bg: "Arka Plan",
  image: "Görsel",
  flag: "Bayrak",
  text: "Metin",
  mod_strip: "Modlar",
  grade_icon: "Grade"
};

export function generateUniqueLayerId(base: string, existingLayers: TemplateLayer[]): string {
  const existing = new Set(existingLayers.map((l) => l.id));
  if (!existing.has(base)) return base;
  let counter = 2;
  while (existing.has(`${base}_${counter}`)) {
    counter += 1;
  }
  return `${base}_${counter}`;
}

export function nextTopZIndex(layers: TemplateLayer[]): number {
  if (layers.length === 0) return 1;
  return Math.max(...layers.map((l) => l.zIndex)) + 1;
}

export function createDynamicSlotLayer(
  kind: DynamicSlotKind,
  template: Template,
  customSrc?: string
): TemplateLayer {
  const zIndex = kind === "beatmapBg" ? 0 : nextTopZIndex(template.layers);
  const cw = template.canvas.width;
  const ch = template.canvas.height;
  const isHud = template.purpose === "video_overlay";
  const fontFamily = "Segoe UI, Inter, Arial, sans-serif";

  switch (kind) {
    case "avatar":
      return {
        id: generateUniqueLayerId("player_avatar", template.layers),
        type: "image",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.06),
        y: Math.round(ch * 0.12),
        width: isHud ? 120 : 128,
        height: isHud ? 120 : 128,
        skewX: isHud ? -12 : 0,
        rotation: 0,
        src: "{{player.avatarPath}}",
        mask: isHud ? "parallelogram" : "circle",
        borderRadius: isHud ? 10 : 64,
        fit: "cover",
        borderColor: "#FF66AA",
        borderWidth: 3,
        fallbackColor: "#232738",
        fallbackText: "osu!"
      };

    case "username":
      return {
        id: generateUniqueLayerId("username", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.28),
        y: Math.round(ch * 0.14),
        width: isHud ? 260 : 520,
        height: isHud ? 48 : 68,
        skewX: 0,
        rotation: 0,
        text: "{{player.username}}",
        fontFamily,
        fontSize: isHud ? 26 : 48,
        minFontSize: 13,
        color: "#FFFFFF",
        bold: true,
        italic: false,
        align: "left",
        verticalAlign: "middle",
        maxWidth: isHud ? 240 : 500,
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false
      };

    case "globalRank":
      return {
        id: generateUniqueLayerId("global_rank", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.68),
        y: Math.round(ch * 0.14),
        width: isHud ? 148 : 220,
        height: isHud ? 46 : 56,
        skewX: -12,
        rotation: 0,
        text: "#{{player.globalRank}}",
        fontFamily,
        fontSize: isHud ? 22 : 30,
        minFontSize: 12,
        color: "#FFFFFF",
        bold: true,
        italic: true,
        align: "center",
        verticalAlign: "middle",
        maxWidth: isHud ? 132 : 200,
        autoShrink: true,
        hideIfEmpty: true,
        uppercase: false,
        background: {
          color: "#FF66AA",
          gradientEndColor: "#C93B84",
          gradientAngleDeg: 135,
          borderColor: "#FFA3CE",
          borderWidth: 1.5,
          borderRadius: 8,
          paddingX: 10,
          paddingY: 6
        }
      };

    case "countryFlag":
      return {
        id: generateUniqueLayerId("country_flag", template.layers),
        type: "flag",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.28),
        y: Math.round(ch * 0.42),
        width: 56,
        height: 40,
        skewX: 0,
        rotation: 0,
        countryCode: "{{player.countryCode}}",
        mask: "rounded",
        borderRadius: 6,
        borderColor: "rgba(255, 255, 255, 0.4)",
        borderWidth: 1.5
      };

    case "countryRank":
      return {
        id: generateUniqueLayerId("country_rank", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.38),
        y: Math.round(ch * 0.42),
        width: isHud ? 160 : 210,
        height: isHud ? 42 : 52,
        skewX: 0,
        rotation: 0,
        text: "#{{player.countryRank}}",
        fontFamily,
        fontSize: isHud ? 20 : 28,
        minFontSize: 12,
        color: "#E5ECFF",
        bold: true,
        italic: false,
        align: "left",
        verticalAlign: "middle",
        maxWidth: isHud ? 140 : 190,
        autoShrink: true,
        hideIfEmpty: true,
        uppercase: false
      };

    case "starRating":
      return {
        id: generateUniqueLayerId("star_rating", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.06),
        y: Math.round(ch * 0.72),
        width: isHud ? 136 : 240,
        height: isHud ? 42 : 60,
        skewX: -12,
        rotation: 0,
        text: "★ {{beatmap.starRating}}",
        fontFamily,
        fontSize: isHud ? 22 : 34,
        minFontSize: 14,
        color: "#FFD966",
        bold: true,
        italic: false,
        align: "center",
        verticalAlign: "middle",
        maxWidth: isHud ? 120 : 220,
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false,
        background: {
          color: "rgba(18, 22, 36, 0.90)",
          gradientAngleDeg: 135,
          borderColor: "rgba(255, 217, 102, 0.65)",
          borderWidth: 2,
          borderRadius: 10,
          paddingX: 12,
          paddingY: 6
        }
      };

    case "pp":
      return {
        id: generateUniqueLayerId("score_pp", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.28),
        y: Math.round(ch * 0.72),
        width: isHud ? 150 : 250,
        height: isHud ? 44 : 62,
        skewX: -12,
        rotation: 0,
        text: "{{score.pp}}pp",
        fontFamily,
        fontSize: isHud ? 24 : 36,
        minFontSize: 14,
        color: "#FF7AC3",
        bold: true,
        italic: true,
        align: "center",
        verticalAlign: "middle",
        maxWidth: isHud ? 134 : 230,
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false,
        background: {
          color: "rgba(18, 22, 36, 0.90)",
          gradientAngleDeg: 135,
          borderColor: "rgba(255, 102, 170, 0.75)",
          borderWidth: 2,
          borderRadius: 10,
          paddingX: 12,
          paddingY: 6
        }
      };

    case "accuracy":
      return {
        id: generateUniqueLayerId("score_accuracy", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.52),
        y: Math.round(ch * 0.72),
        width: isHud ? 140 : 240,
        height: isHud ? 44 : 62,
        skewX: -12,
        rotation: 0,
        text: "{{score.accuracy}}%",
        fontFamily,
        fontSize: isHud ? 22 : 34,
        minFontSize: 14,
        color: "#8CF2C2",
        bold: true,
        italic: true,
        align: "center",
        verticalAlign: "middle",
        maxWidth: isHud ? 124 : 220,
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false,
        background: {
          color: "rgba(18, 22, 36, 0.90)",
          gradientAngleDeg: 135,
          borderColor: "rgba(140, 242, 194, 0.65)",
          borderWidth: 2,
          borderRadius: 10,
          paddingX: 12,
          paddingY: 6
        }
      };

    case "combo":
      return {
        id: generateUniqueLayerId("score_combo", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.74),
        y: Math.round(ch * 0.72),
        width: isHud ? 140 : 240,
        height: isHud ? 44 : 62,
        skewX: -12,
        rotation: 0,
        text: "{{score.maxCombo}}x",
        fontFamily,
        fontSize: isHud ? 22 : 34,
        minFontSize: 14,
        color: "#8CE1FF",
        bold: true,
        italic: true,
        align: "center",
        verticalAlign: "middle",
        maxWidth: isHud ? 124 : 220,
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false,
        background: {
          color: "rgba(18, 22, 36, 0.90)",
          gradientAngleDeg: 135,
          borderColor: "rgba(140, 225, 255, 0.65)",
          borderWidth: 2,
          borderRadius: 10,
          paddingX: 12,
          paddingY: 6
        }
      };

    case "mods":
      return {
        id: generateUniqueLayerId("mods_row", template.layers),
        type: "mod_strip",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.08),
        y: Math.round(ch * 0.58),
        width: isHud ? 280 : 440,
        height: isHud ? 44 : 58,
        skewX: 0,
        rotation: 0,
        mods: "{{score.mods}}",
        iconWidth: isHud ? 56 : 76,
        iconHeight: isHud ? 40 : 54,
        gap: 6,
        align: "left",
        hideNoMod: true
      };

    case "grade":
      return {
        id: generateUniqueLayerId("grade_emblem", template.layers),
        type: "grade_icon",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.72),
        y: Math.round(ch * 0.18),
        width: isHud ? 110 : 240,
        height: isHud ? 110 : 240,
        skewX: 0,
        rotation: 0,
        grade: "{{score.grade}}",
        fit: "contain"
      };

    case "customMessage":
      return {
        id: generateUniqueLayerId("custom_message", template.layers),
        type: "text",
        zIndex,
        visible: true,
        opacity: 1,
        x: Math.round(cw * 0.15),
        y: Math.round(ch * 0.68),
        width: Math.round(cw * 0.7),
        height: isHud ? 44 : 58,
        skewX: -10,
        rotation: 0,
        text: "{{custom.message}}",
        fontFamily,
        fontSize: isHud ? 22 : 32,
        minFontSize: 14,
        color: "#FFFFFF",
        bold: true,
        italic: true,
        align: "center",
        verticalAlign: "middle",
        maxWidth: Math.round(cw * 0.64),
        autoShrink: true,
        hideIfEmpty: true,
        uppercase: false,
        background: {
          color: "rgba(255, 92, 168, 0.92)",
          gradientEndColor: "rgba(182, 46, 128, 0.92)",
          gradientAngleDeg: 135,
          borderColor: "#FFC2DF",
          borderWidth: 2,
          borderRadius: 12,
          paddingX: 20,
          paddingY: 8
        }
      };

    case "beatmapBg":
      return {
        id: generateUniqueLayerId("beatmap_bg", template.layers),
        type: "beatmap_bg",
        zIndex,
        visible: true,
        opacity: 1,
        x: 0,
        y: 0,
        width: cw,
        height: ch,
        skewX: 0,
        rotation: 0,
        src: "{{beatmap.backgroundPath}}",
        blurPx: 14,
        dim: 0.45,
        vignette: 0.5,
        fallbackColor: "#141726"
      };

    case "static_png":
      return {
        id: generateUniqueLayerId("custom_png", template.layers),
        type: "static_png",
        zIndex,
        visible: true,
        opacity: 1,
        x: 0,
        y: 0,
        width: cw,
        height: ch,
        skewX: 0,
        rotation: 0,
        src: customSrc ?? "assets/frames/hud_placeholder.png",
        fit: "contain",
        optional: false
      };
  }
}

export function createBlankTemplate(purpose: TemplatePurpose, id: string, name: string): Template {
  if (purpose === "video_overlay") {
    return {
      id,
      name,
      purpose: "video_overlay",
      canvas: { width: 680, height: 240 },
      referenceResolution: { width: 2560, height: 1440 },
      placement: {
        anchor: "top-left",
        offsetX: 28,
        offsetY: 24,
        scaleWithVideo: true
      },
      timeline: {
        fadeInStart: 2.0,
        fadeInDuration: 0.45,
        fadeOutMode: "before_results",
        resultsBeforeEndOffset: 1.0,
        fadeOutDuration: 0.45
      },
      layers: [
        {
          id: "player_avatar",
          type: "image",
          zIndex: 2,
          visible: true,
          opacity: 1,
          x: 36,
          y: 28,
          width: 120,
          height: 120,
          skewX: -14,
          rotation: 0,
          src: "{{player.avatarPath}}",
          mask: "parallelogram",
          borderRadius: 10,
          fit: "cover",
          borderColor: "#FF66AA",
          borderWidth: 3,
          fallbackColor: "#25293C",
          fallbackText: "osu!"
        },
        {
          id: "username",
          type: "text",
          zIndex: 3,
          visible: true,
          opacity: 1,
          x: 184,
          y: 36,
          width: 310,
          height: 52,
          skewX: -14,
          rotation: 0,
          text: "{{player.username}}",
          fontFamily: "Segoe UI, Inter, Arial, sans-serif",
          fontSize: 28,
          minFontSize: 14,
          color: "#FFFFFF",
          bold: true,
          italic: false,
          align: "left",
          verticalAlign: "middle",
          maxWidth: 280,
          autoShrink: true,
          hideIfEmpty: false,
          uppercase: false,
          background: {
            color: "rgba(18, 23, 34, 0.92)",
            gradientAngleDeg: 135,
            borderColor: "rgba(255, 255, 255, 0.16)",
            borderWidth: 1.5,
            borderRadius: 8,
            paddingX: 16,
            paddingY: 6
          }
        }
      ]
    };
  }

  return {
    id,
    name,
    purpose: "thumbnail",
    canvas: { width: 1280, height: 720 },
    referenceResolution: { width: 1280, height: 720 },
    placement: {
      anchor: "top-left",
      offsetX: 0,
      offsetY: 0,
      scaleWithVideo: false
    },
    timeline: {
      fadeInStart: 0,
      fadeInDuration: 0,
      fadeOutMode: "none",
      resultsBeforeEndOffset: 0,
      fadeOutDuration: 0
    },
    layers: [
      {
        id: "bg",
        type: "beatmap_bg",
        zIndex: 0,
        visible: true,
        opacity: 1,
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        skewX: 0,
        rotation: 0,
        src: "{{beatmap.backgroundPath}}",
        blurPx: 14,
        dim: 0.48,
        vignette: 0.55,
        fallbackColor: "#141726"
      },
      {
        id: "player_nick",
        type: "text",
        zIndex: 4,
        visible: true,
        opacity: 1,
        x: 72,
        y: 96,
        width: 720,
        height: 76,
        skewX: 0,
        rotation: 0,
        text: "{{player.username}}",
        fontFamily: "Segoe UI, Inter, Arial, sans-serif",
        fontSize: 54,
        minFontSize: 22,
        color: "#FFFFFF",
        bold: true,
        italic: true,
        align: "left",
        verticalAlign: "middle",
        maxWidth: 700,
        autoShrink: true,
        hideIfEmpty: false,
        uppercase: false
      }
    ]
  };
}
