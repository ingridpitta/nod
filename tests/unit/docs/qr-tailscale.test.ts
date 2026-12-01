import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { svgDoTailscale, URL_DO_TAILSCALE } from "../../../scripts/qr-tailscale.ts";

const arquivo = (caminho: string) => readFileSync(new URL(`../../../${caminho}`, import.meta.url), "utf8");

describe("o QR do Tailscale no guia", () => {
  it("o SVG versionado é o que o gerador produz hoje", () => {
    expect(arquivo("docs/img/qr-tailscale.svg")).toBe(svgDoTailscale());
  });

  it("o QR aponta para a página de download e cabe na versão 3", () => {
    expect(URL_DO_TAILSCALE).toBe("https://tailscale.com/download");
    expect(svgDoTailscale()).toContain('viewBox="0 0 37 37"');
  });

  it("o guia mostra o QR e os links das duas lojas", () => {
    const guia = arquivo("docs/motor-na-vm.md");
    expect(guia).toContain("img/qr-tailscale.svg");
    expect(guia).toContain("https://tailscale.com/download/ios");
    expect(guia).toContain("https://tailscale.com/download/android");
  });
});
