import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { estadoDaFalhaAoLigar, estadoDaTailnet, lerServeStatus, lerStatus, motivoDaSaida, type EstadoDaTailnet } from "../../domain/tailnet.ts";
import { log } from "../../obs/log.ts";

/**
 * NOD-418 (parte 3): a conversa com o binário do `tailscale` na máquina onde o nod roda (modo local, ADR-092).
 *
 * É o CLI, e não a API do tailscale, porque a pessoa já está autenticada na máquina dela: o `tailscale` local usa a
 * credencial do daemon. Uma API pediria chave, escopo e um lugar para guardar — para fazer o que o CLI já faz em uma
 * linha, com a permissão que a pessoa já deu ao instalar o Tailscale.
 *
 * Nada daqui é logado cru: a saída do `tailscale` tem o nome da máquina e o endereço da tailnet da pessoa. O log leva
 * só o `tipo` do estado e a porta.
 */

export type Executor = (bin: string, args: readonly string[], prazoMs: number) => Promise<{ ok: true; saida: string } | { ok: false; erro: string; prazo: boolean }>;

const executarPadrao: Executor = (bin, args, prazoMs) => new Promise((resolver) => {
  execFile(bin, [...args], { timeout: prazoMs, shell: false, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (e, stdout, stderr) => {
    if (e) resolver({ ok: false, erro: String(stderr || e.message).slice(0, 1000), prazo: e.killed === true });
    else resolver({ ok: true, saida: String(stdout) });
  });
});

/** Os dois pontos de injeção: quem roda o binário e quem diz se um caminho existe. Em teste, nenhum processo sobe. */
export type IoTailscale = { executar: Executor; existe: (caminho: string) => boolean; plataforma: NodeJS.Platform; caminhoDoPath: string | undefined };

const ioPadrao: IoTailscale = { executar: executarPadrao, existe: existsSync, plataforma: process.platform, caminhoDoPath: process.env.PATH };

/** definido em 2026-12-01: ler status é local (fala com o daemon da máquina); 3 s é folga de sobra. */
const PRAZO_LEITURA_MS = 3_000;
/** definido em 2026-12-01: o primeiro `serve` da máquina provisiona o certificado TLS do nó, e isso vai à rede. */
const PRAZO_LIGAR_MS = 20_000;

/** O Tailscale do macOS vem pela App Store e não põe nada no PATH: o binário mora dentro do pacote do app. */
const NO_PACOTE_DO_MAC = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/**
 * Acha o `tailscale` sem subir processo nenhum: varre o PATH e, no macOS, olha dentro do app. Barato o bastante para
 * rodar no boot de toda máquina local — inclusive nas que nunca ouviram falar de tailnet.
 */
export function acharBinario(io: IoTailscale = ioPadrao): string | null {
  const nome = io.plataforma === "win32" ? "tailscale.exe" : "tailscale";
  for (const dir of (io.caminhoDoPath ?? "").split(delimiter)) {
    if (dir === "") continue;
    const caminho = join(dir, nome);
    if (io.existe(caminho)) return caminho;
  }
  if (io.plataforma === "darwin" && io.existe(NO_PACOTE_DO_MAC)) return NO_PACOTE_DO_MAC;
  return null;
}

function json(texto: string): unknown {
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    return null;
  }
}

/** O estado agora, pelas duas leituras que o domínio sabe interpretar. Nunca escreve nada. */
export async function estado(porta: number, io: IoTailscale = ioPadrao): Promise<EstadoDaTailnet> {
  const bin = acharBinario(io);
  if (bin === null) return { tipo: "sem_tailscale" };

  const s = await io.executar(bin, ["status", "--json"], PRAZO_LEITURA_MS);
  const status = s.ok ? lerStatus(json(s.saida)) : null;
  if (status === null || !status.rodando || status.dns === null) return estadoDaTailnet({ temBinario: true, status, serve: null });

  const v = await io.executar(bin, ["serve", "status", "--json"], PRAZO_LEITURA_MS);
  const serve = v.ok ? lerServeStatus(json(v.saida), porta) : null;
  const r = estadoDaTailnet({ temBinario: true, status, serve });
  log("info", "tailnet_estado", { tipo: r.tipo, porta });
  return r;
}

/**
 * Põe a ponte na tailnet: `tailscale serve --bg <porta>`, que publica a porta local em `https://<nome>` DENTRO da
 * tailnet. Nunca `funnel` — funnel publica para a internet inteira, e não é disso que esta fatia trata.
 *
 * Antes de escrever, relê: com serve de outra coisa configurado, o `serve --bg` trocaria o alvo da raiz alheio pelo
 * nosso. Aí devolve o estado e não roda nada (a tela, nesse estado, também não oferece o botão).
 */
export async function ligar(porta: number, io: IoTailscale = ioPadrao): Promise<EstadoDaTailnet> {
  const bin = acharBinario(io);
  if (bin === null) return { tipo: "sem_tailscale" };

  const antes = await estado(porta, io);
  if (antes.tipo === "desligado" || antes.tipo === "ligado" || antes.tipo === "serve_de_outra_coisa") return antes;

  const r = await io.executar(bin, ["serve", "--bg", String(porta)], PRAZO_LIGAR_MS);
  if (!r.ok) {
    const depois = estadoDaFalhaAoLigar(motivoDaSaida(r.erro));
    log("aviso", "tailnet_ligar_falhou", { tipo: depois.tipo, porta, prazo: r.prazo });
    return depois;
  }
  const depois = await estado(porta, io);
  log("info", "tailnet_ligada", { tipo: depois.tipo, porta });
  return depois;
}

/**
 * Tira a ponte da tailnet. `tailscale serve reset` é a ÚNICA forma de remover um alvo pelo CLI (1.104.7 não tem como
 * tirar um alvo só do nó), e ele apaga a configuração inteira de serve da máquina. Por isso relê antes: havendo
 * qualquer alvo que não seja o nosso, não roda nada e devolve `serve_de_outra_coisa`. A tela avisa disso antes de
 * oferecer o link de desligar.
 */
export async function desligar(porta: number, io: IoTailscale = ioPadrao): Promise<EstadoDaTailnet> {
  const bin = acharBinario(io);
  if (bin === null) return { tipo: "sem_tailscale" };

  const antes = await estado(porta, io);
  if (antes.tipo === "serve_de_outra_coisa") {
    log("aviso", "tailnet_desligar_recusado", { tipo: antes.tipo, porta });
    return antes;
  }
  if (antes.tipo !== "ligado") return antes;

  const r = await io.executar(bin, ["serve", "reset"], PRAZO_LEITURA_MS);
  if (!r.ok) {
    const depois = estadoDaFalhaAoLigar(motivoDaSaida(r.erro));
    log("aviso", "tailnet_desligar_falhou", { tipo: depois.tipo, porta, prazo: r.prazo });
    return depois;
  }
  const depois = await estado(porta, io);
  log("info", "tailnet_desligada", { tipo: depois.tipo, porta });
  return depois;
}

/** O que a composição injeta nas rotas (src/adapters/http/rotas/maquinas.ts). */
export type AdaptadorTailnet = { estado(porta: number): Promise<EstadoDaTailnet>; ligar(porta: number): Promise<EstadoDaTailnet>; desligar(porta: number): Promise<EstadoDaTailnet> };

export function criarTailscale(io: IoTailscale = ioPadrao): AdaptadorTailnet {
  return { estado: (p) => estado(p, io), ligar: (p) => ligar(p, io), desligar: (p) => desligar(p, io) };
}
