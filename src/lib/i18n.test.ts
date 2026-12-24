import { afterEach, describe, expect, it } from "vitest";
import { en, setLocalePref, t } from "./i18n";

// Sources de l'interface, lues telles quelles : sert à repérer les clés orphelines et les
// textes français écrits en dur dans les écrans déjà couverts.
const sources = import.meta.glob("/src/**/*.{vue,ts}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** Écrans entièrement couverts à ce stade (#23) : ajouter ici chaque écran traduit. */
const COVERED_SCREENS = ["/src/views/FavoritesView.vue", "/src/components/LanguageSection.vue"];

afterEach(() => setLocalePref("fr"));

describe("t()", () => {
  it("rend le français tel quel en français", () => {
    setLocalePref("fr");
    expect(t("Rechercher")).toBe("Rechercher");
  });

  it("rend l'anglais quand la langue est l'anglais", () => {
    setLocalePref("en");
    expect(t("Rechercher")).toBe("Search");
  });

  it("garde le français pour une chaîne pas encore traduite", () => {
    setLocalePref("en");
    expect(t("Une phrase jamais traduite")).toBe("Une phrase jamais traduite");
  });
});

describe("traductions anglaises", () => {
  it("n'a aucune clé orpheline : chaque texte français source existe encore dans l'interface", () => {
    const code = Object.entries(sources)
      .filter(([path]) => !path.endsWith("i18n.ts") && !path.endsWith(".test.ts"))
      .map(([, text]) => text)
      .join("\n");
    const orphans = Object.keys(en).filter((fr) => !code.includes(fr));
    expect(orphans).toEqual([]);
  });

  it("n'a aucune traduction vide ou identique à sa clé", () => {
    const suspicious = Object.entries(en).filter(([fr, anglais]) => !anglais.trim() || (anglais === fr && fr.length > 12));
    expect(suspicious).toEqual([]);
  });
});

describe("écrans couverts", () => {
  it.each(COVERED_SCREENS)("%s n'a aucun texte en dur dans son gabarit", (path) => {
    const template = sources[path].match(/<template>([\s\S]*)<\/template>/)?.[1] ?? "";
    // Texte entre deux balises, hors `{{ … }}` : doit passer par t().
    const hardcoded = [...template.matchAll(/>([^<>{}]*[A-Za-zÀ-ÿ]{2,}[^<>{}]*)</g)].map((m) => m[1].trim()).filter(Boolean);
    expect(hardcoded).toEqual([]);
  });
});
