import { describe, expect, it } from "vitest";
import { BUILTIN_THEMES, DEFAULT_THEME_ID, contrast, isLight, parseHex, parseThemeFile, themeFile, themeVariables, withScheme } from "./themes";

describe("thèmes", () => {
  it("propose Studio éditorial par défaut et conserve Nuit bleue", () => {
    const studio = BUILTIN_THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
    expect(studio.id).toBe("studio");
    expect(themeVariables(studio)["--accent"]).toBe("#38d9c0");
    expect(themeVariables(studio)["--home-bg"]).toBe("#141719");
    expect(BUILTIN_THEMES.find((t) => t.id === "nuit")?.colors.accent).toBe("#3aa8ff");
  });
  it("dérive toutes les variables, voiles foncés sur thème clair", () => {
    const papier = BUILTIN_THEMES.find((t) => t.id === "papier")!;
    const neon = BUILTIN_THEMES.find((t) => t.id === "neon")!;
    expect(isLight(papier)).toBe(true);
    expect(isLight(neon)).toBe(false);
    const light = themeVariables(papier);
    expect(light["--fg-rgb"]).toBe("36, 33, 28");
    expect(light["--accent"]).toBe("#2f6fdb");
    expect(themeVariables(neon)["--fg-rgb"]).toBe("246, 236, 255");
  });

  it("choisit un texte lisible sur l'accent", () => {
    const cyber = BUILTIN_THEMES.find((t) => t.id === "cyberpunk")!;
    expect(themeVariables(cyber)["--on-accent"]).toBe("#0c0c10");
    expect(themeVariables(BUILTIN_THEMES.find((t) => t.id === "theatre")!)["--on-accent"]).toBe("#0c0c10");
    expect(themeVariables(BUILTIN_THEMES.find((t) => t.id === "papier")!)["--on-accent"]).toBe("#fff");
  });

  it("les thèmes fournis ont un texte lisible", () => {
    for (const t of BUILTIN_THEMES) {
      expect(contrast(parseHex(t.colors.bg)!, parseHex(t.colors.text)!), t.name).toBeGreaterThan(7);
    }
  });

  it("exporte puis réimporte un thème, et rejette un fichier douteux", () => {
    const galaxie = BUILTIN_THEMES.find((t) => t.id === "galaxie")!;
    const back = parseThemeFile(themeFile(galaxie))!;
    expect(back.colors).toEqual(galaxie.colors);
    expect(back.fonts).toEqual(galaxie.fonts);
    expect(back.id).not.toBe(galaxie.id);
    expect(parseThemeFile("pas du json")).toBeNull();
    expect(parseThemeFile(JSON.stringify({ colors: { bg: "red", surface: "#000", text: "#fff", accent: "#fff" } }))).toBeNull();
    const hostile = parseThemeFile(JSON.stringify({ name: "x", colors: { bg: "#000", surface: "#111", text: "#fff", accent: "#0f0" }, radius: 999, fonts: { ui: "url(evil)" } }))!;
    expect(hostile.radius).toBe(20);
    expect(hostile.fonts).toBeUndefined();
  });

  it("passe chaque thème en clair ou en sombre, toujours lisible", () => {
    for (const t of BUILTIN_THEMES) {
      for (const light of [true, false]) {
        const v = withScheme(t, light);
        expect(isLight(v), `${t.name} ${light}`).toBe(light);
        const bg = parseHex(v.colors.bg)!;
        expect(contrast(bg, parseHex(v.colors.text)!)).toBeGreaterThan(7);
        expect(contrast(bg, parseHex(v.colors.accent)!), `${t.name} accent`).toBeGreaterThanOrEqual(3);
      }
    }
    const neon = BUILTIN_THEMES.find((t) => t.id === "neon")!;
    expect(withScheme(neon, false)).toBe(neon);
  });
});

describe("couleurs avancées (lot 0.12.0)", () => {
  const base = BUILTIN_THEMES.find((t) => t.id === "ocean")!;

  it("ne changent rien tant qu'aucune n'est choisie", () => {
    const vars = themeVariables(base);
    expect(themeVariables({ ...base, colors: { ...base.colors } })).toEqual(vars);
  });

  it("remplacent seulement les variables choisies", () => {
    const vars = themeVariables({ ...base, colors: { ...base.colors, sidebar: "#112233", text2: "#abcdef", danger: "#ff0000" } });
    const auto = themeVariables(base);
    expect(vars["--bg-sidebar"]).toBe("#112233");
    expect(vars["--text-2"]).toBe("#abcdef");
    expect(vars["--danger"]).toBe("#ff0000");
    expect(vars["--danger-soft"]).toBe("rgba(255, 0, 0, 0.16)");
    expect(vars["--bar-rgb"]).toBe(auto["--bar-rgb"]);
    expect(vars["--success"]).toBeUndefined();
  });

  it("voyagent dans un fichier de thème, vérifiées une à une", () => {
    const theme = { ...base, colors: { ...base.colors, bar: "#202020", success: "#00ff88" } };
    const back = parseThemeFile(themeFile(theme))!;
    expect(back.colors.bar).toBe("#202020");
    expect(back.colors.success).toBe("#00ff88");
    const bad = JSON.stringify({ theme: { name: "x", colors: { ...base.colors, sidebar: "rouge", bar: "url(x)" } } });
    expect(parseThemeFile(bad)!.colors.sidebar).toBeUndefined();
    expect(parseThemeFile(bad)!.colors.bar).toBeUndefined();
  });
});
