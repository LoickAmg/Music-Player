import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

// Reconnaître un son (#26) : sans clé d'API rien ne part ; avec un fichier, le morceau trouvé
// s'affiche et se transforme en recherche « Artiste - Titre ».
vi.mock("@/lib/api", () => ({ api: { recognizeSound: vi.fn() } }));

import { api } from "@/lib/api";
import RecognizeSound from "./RecognizeSound.vue";

const song = { title: "Blinding Lights", artist: "The Weeknd", album: "After Hours", release_date: null, link: null };

async function chooseFile(wrapper: ReturnType<typeof mount>) {
  const input = wrapper.find('input[type="file"]');
  Object.defineProperty(input.element, "files", { value: [new File([new Uint8Array([1, 2, 3])], "extrait.mp3")], configurable: true });
  await input.trigger("change");
  await flushPromises();
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(api.recognizeSound).mockReset();
});

describe("RecognizeSound", () => {
  it("désactive l'écoute et le fichier tant qu'il n'y a pas de clé", () => {
    const wrapper = mount(RecognizeSound);
    expect(wrapper.find("button").attributes("disabled")).toBeDefined();
    expect(wrapper.find('input[type="file"]').attributes("disabled")).toBeDefined();
  });

  it("affiche le morceau trouvé et lance la recherche demandée", async () => {
    vi.mocked(api.recognizeSound).mockResolvedValue(song);
    localStorage.setItem("mp:audd", "token");
    const wrapper = mount(RecognizeSound);
    await chooseFile(wrapper);
    expect(api.recognizeSound).toHaveBeenCalledWith([1, 2, 3], "token");
    expect(wrapper.text()).toContain("Blinding Lights");
    await wrapper.find(".result button").trigger("click");
    expect(wrapper.emitted("search")).toEqual([["The Weeknd - Blinding Lights"]]);
  });

  it("dit quand rien n'est reconnu et montre l'erreur du moteur", async () => {
    localStorage.setItem("mp:audd", "token");
    const wrapper = mount(RecognizeSound);
    vi.mocked(api.recognizeSound).mockResolvedValueOnce(null);
    await chooseFile(wrapper);
    expect(wrapper.text()).toContain("Aucun morceau reconnu");
    vi.mocked(api.recognizeSound).mockRejectedValueOnce("AudD a refusé la demande : Wrong API token");
    await chooseFile(wrapper);
    expect(wrapper.find('[role="alert"]').text()).toContain("Wrong API token");
  });
});
