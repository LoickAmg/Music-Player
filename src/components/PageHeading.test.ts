import { createApp, h } from "vue";
import { afterEach, describe, expect, it } from "vitest";
import PageHeading from "./PageHeading.vue";
import EmptyState from "./EmptyState.vue";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

function render(component: Parameters<typeof h>[0], props: Record<string, string>, action = false) {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp({ render: () => h(component, props, action ? { default: () => h("button", "Action") } : undefined) });
  app.mount(root);
  cleanup = () => { app.unmount(); root.remove(); };
  return root;
}

describe("en-tête et état vide", () => {
  it("affiche un seul titre et les actions fournies", () => {
    const root = render(PageHeading, { eyebrow: "Bibliothèque", title: "Albums", description: "6 albums" }, true);
    expect(root.querySelectorAll("h1")).toHaveLength(1);
    expect(root.querySelector("h1")?.textContent).toBe("Albums");
    expect(root.querySelector("button")?.textContent).toBe("Action");
    expect(root.textContent).toContain("6 albums");
  });

  it("affiche le message vide et son action", () => {
    const root = render(EmptyState, { icon: "heart", title: "Aucun titre aimé", description: "Ajoutez un cœur." }, true);
    expect(root.querySelector("h2")?.textContent).toBe("Aucun titre aimé");
    expect(root.querySelector("button")?.textContent).toBe("Action");
    expect(root.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});
