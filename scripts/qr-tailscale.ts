/**
 * NOD-418 (parte 4): o QR do Tailscale que o guia mostra para o celular. A URL é fixa e o SVG é versionado — este
 * script existe para regerar o arquivo, e o teste confere que o arquivo versionado continua sendo o que ele produz
 * (um QR errado ninguém percebe a olho). Sem dependência nova: o gerador é o mesmo do pareamento pelo celular
 * (`web/lib/qr.ts`, PR #84).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { svgQr } from "../web/lib/qr.ts";

export const URL_DO_TAILSCALE = "https://tailscale.com/download";
export const ROTULO_DO_QR = "QR code para baixar o Tailscale no celular";

/** O conteúdo de `docs/img/qr-tailscale.svg`, com a quebra de linha do fim. */
export function svgDoTailscale(): string {
  const svg = svgQr(URL_DO_TAILSCALE, ROTULO_DO_QR);
  if (!svg) throw new Error("o QR do Tailscale não coube na versão 10 do formato");
  return `${svg}\n`;
}

export function gravar(): void {
  mkdirSync(new URL("../docs/img/", import.meta.url), { recursive: true });
  writeFileSync(new URL("../docs/img/qr-tailscale.svg", import.meta.url), svgDoTailscale());
}

// Só quando o script é o programa; importado pelo teste, não grava nada.
if (process.argv[1]?.endsWith("qr-tailscale.ts")) gravar();
