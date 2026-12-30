import { describe, expect, it } from "vitest";
import { filterByGenre, topGenres } from "./genres";

const g = (genre: string | null) => ({ genre });

describe("chips de filtre par genre", () => {
  it("compte les genres par fréquence décroissante, sans vides, limités à la demande", () => {
    const list = [g("Rock"), g("Rock"), g("Jazz"), g(null), g("  "), g("Pop"), g("Rock"), g("Jazz"), g("Électro")];
    expect(topGenres(list)).toEqual(["Rock", "Jazz", "Pop", "Électro"]);
    expect(topGenres(list, 2)).toEqual(["Rock", "Jazz"]);
  });

  it("renvoie une liste vide quand aucun morceau n'a de genre", () => {
    expect(topGenres([g(null), g(null)])).toEqual([]);
  });

  it("s'arrête à 6 genres par défaut et compte chaque casse séparément", () => {
    const many = ["A", "B", "C", "D", "E", "F", "G"].map(g);
    expect(topGenres(many)).toHaveLength(6);
    // Deux morceaux « rock » et « Rock » ne forment pas le même filtre : c'est le tri
    // exact qui s'applique aussi au filtrage (voir filterByGenre).
    expect(topGenres([g("rock"), g("Rock"), g("rock")])).toEqual(["rock", "Rock"]);
  });

  it("filtre sur le genre exact, blancs autour ignorés, sans toucher à la liste d'origine", () => {
    const list = [g("Rock"), g(" Jazz "), g("Pop"), g(null)];
    expect(filterByGenre(list, "Jazz")).toHaveLength(1);
    expect(filterByGenre(list, "Rock")).toHaveLength(1);
    expect(filterByGenre(list, null)).toHaveLength(4);
    expect(list).toHaveLength(4);
  });
});
