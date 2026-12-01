import { createServer } from "node:http";
import { ARQUIVOS_DO_MOTOR } from "../../domain/atualizacao-do-motor.ts";
import { log } from "../../obs/log.ts";
import { criarRoteador, type DepsRoteador, type Rota } from "./roteador.ts";
import { ESPERA_CONEXOES_ATIVAS_MS } from "./servidor.ts";

/**
 * A escuta própria da ponte de máquina — emenda de 2026-11-30 ao item 6 da ADR-092 (#418).
 *
 * O diário escuta em 127.0.0.1 com o login stub, que "lista as pessoas do cadastro e entra como uma delas sem prova
 * nenhuma" (ADR-030). Era por isso que o item 6 punha um túnel SSH reverso entre a máquina e o Mac: o jeito de a máquina
 * alcançar a API sem o diário ficar alcançável junto. Para uma máquina doméstica atrás do NAT da operadora não há para
 * onde discar o túnel, e numa tailnet ele não é preciso — o que não pode vazar é a UI, não a ponte, que já se autentica
 * por chave de máquina em qualquer modo (item 1 da mesma ADR).
 *
 * Então a divisão é por CONJUNTO DE ROTAS, não por endereço. Esta escuta sobe um roteador com as rotas da máquina, as
 * internas (o turno) e uma lista curta de públicas — e nada mais. O `criarRoteador` decide a família pelo prefixo do
 * caminho, não pelo array, então o que não está no array não existe aqui: /api/sessao/* dá 404 e, com `resolverEscopo`
 * sempre null, /api/t/:tenantId/* dá 401. Sem `fallback` não há estático nem página do backoffice; sem `mcp` não há
 * /api/mcp; e /metrics, que mora no `criarServidor` e não no roteador, também não sobe.
 *
 * Continua em loopback, numa porta própria (NOD_PONTE_PORTA): quem termina o TLS e põe na tailnet é o `tailscale serve`,
 * à frente. A ADR-021 segue de pé — quem disca é sempre a máquina.
 */

/**
 * As rotas públicas (sem sessão e sem token) de que a máquina precisa antes de ter chave: o script de instalação do
 * motor, o manifesto e os arquivos que ele baixa (ADR-090, ADR-100, ADR-151) e o pareamento por código (ADR-090).
 * Saúde, métricas e `/api/pareamento/trocar` — que é do app no celular, não da máquina — ficam de fora.
 *
 * A lista é de CAMINHOS, não de padrões: a rota entra se o padrão dela casa um destes. Assim uma rota que mudar de
 * endereço sai da ponte, em vez de outra entrar por acidente.
 */
export const CAMINHOS_PUBLICOS_DA_PONTE: readonly string[] = [
  "/motor/instalar",
  "/motor/instalar-windows",
  "/motor/manifesto",
  `/motor/arquivos/${ARQUIVOS_DO_MOTOR[0]}`,
  "/pareamento/dispositivo",
  "/pareamento/dispositivo/trocar",
];

/** As rotas de `app.rotas` que a ponte serve. O resto do nod não sobe nesta escuta. */
export function rotasDaPonte(rotas: readonly Rota[]): Rota[] {
  return rotas.filter((r) => r.maquina === true || r.interno === true || (r.publica === true && CAMINHOS_PUBLICOS_DA_PONTE.some((caminho) => r.padrao.test(caminho))));
}

export type DepsPonte = {
  rotas: readonly Rota[];
  autorizarMaquina?: DepsRoteador["autorizarMaquina"];
  autorizarTokenTurno?: DepsRoteador["autorizarTokenTurno"];
};

export function criarServidorDaPonte(deps: DepsPonte) {
  const roteador = criarRoteador(rotasDaPonte(deps.rotas), {
    // Nenhuma rota de pessoa sobe aqui, e sem escopo as que o prefixo alcança respondem 401 em vez de servir a sessão.
    resolverEscopo: () => null,
    autorizarMaquina: deps.autorizarMaquina,
    autorizarTokenTurno: deps.autorizarTokenTurno,
  });
  return createServer((req, res) => roteador(req, res));
}

export type PonteEscutando = { porta: number; fechar(): Promise<void> };

/**
 * Sobe a ponte numa porta própria. `host` é 127.0.0.1 e não vem de configuração: o endereço da tailnet é do
 * `tailscale serve`, à frente, e NOD_HOST desligaria a captura de tela do computador (compor.ts) em silêncio.
 */
export function escutarPonte(porta: number, deps: DepsPonte, host = "127.0.0.1"): Promise<PonteEscutando> {
  const server = criarServidorDaPonte(deps);
  return new Promise((resolve, reject) => {
    // Sem isto, a porta ocupada vira exceção não tratada: a ponte é um extra do diário e não pode derrubar o boot dele.
    const aoFalhar = (e: Error): void => reject(e);
    server.once("error", aoFalhar);
    server.listen(porta, host, () => {
      server.removeListener("error", aoFalhar);
      server.on("error", (e: Error) => log("aviso", "ponte_escuta_erro", { erro: e.message }));
      const addr = server.address();
      const p = typeof addr === "object" && addr ? addr.port : porta;
      log("info", "ponte_escutando", { host, porta: p });
      resolve({
        porta: p,
        fechar: () =>
          new Promise((r, j) => {
            server.close((e) => (e ? j(e) : r()));
            // Como no servidor principal: o `close` só para de escutar, as conexões keep-alive do motor seguiriam abertas.
            server.closeIdleConnections();
            setTimeout(() => server.closeAllConnections(), ESPERA_CONEXOES_ATIVAS_MS).unref();
          }),
      });
    });
  });
}

/**
 * NOD-418 (parte 3): a porta da ponte é FIXA, e não sorteada.
 *
 * `tailscale serve --bg` grava a configuração no nó e ela sobrevive a reinício — da máquina e do nod. Com porta
 * sorteada, o `serve` apontaria para uma porta que não existe mais no reinício seguinte e a pessoa veria "está na
 * tailnet" com o endereço morto. Porta fixa faz a configuração do `serve` continuar valendo depois do reinício.
 *
 * definido em 2026-12-01: 8899, fora das faixas comuns de desenvolvimento e vizinha da 8888 da API local (ADR-092).
 */
export const PORTA_PADRAO_DA_PONTE = 8899;

/**
 * A porta efetiva da ponte, em um lugar só: o boot e as rotas têm de concordar, senão a tela liga uma porta e o
 * `serve` publica outra. NOD_PONTE_PORTA vale quando é inteiro maior que zero; fora disso, a padrão.
 */
export function portaEfetivaDaPonte(valor: string | number | undefined | null): number {
  const n = typeof valor === "number" ? valor : Number(valor ?? Number.NaN);
  return Number.isInteger(n) && n > 0 ? n : PORTA_PADRAO_DA_PONTE;
}

/** A porta já está em uso. Erro próprio para a rota virar `porta_ocupada` sem pôr recado do Node na tela. */
export class PortaDaPonteOcupada extends Error {
  readonly porta: number;
  constructor(porta: number) {
    super("porta_ocupada");
    this.name = "PortaDaPonteOcupada";
    this.porta = porta;
  }
}

/**
 * Ligar e desligar a ponte com o nod em pé — é o que a tela de conectar máquina precisa (#418, parte 3). O estado
 * guardado é só o servidor vivo: a memória de "a pessoa quis" é a configuração do `tailscale serve`, não uma tabela
 * nossa.
 *
 * As chamadas entram numa fila: dois cliques seguidos no botão não sobem dois servidores na mesma porta.
 */
export type ControlePonte = {
  porta(): number | null;
  ligar(porta: number): Promise<number>;
  desligar(): Promise<void>;
};

export function criarControlePonte(deps: () => DepsPonte): ControlePonte {
  let viva: PonteEscutando | null = null;
  let fila: Promise<unknown> = Promise.resolve();

  const naFila = <T>(fn: () => Promise<T>): Promise<T> => {
    const proxima = fila.then(fn, fn);
    fila = proxima.then(() => undefined, () => undefined);
    return proxima;
  };

  return {
    porta: () => viva?.porta ?? null,
    ligar: (porta) => naFila(async () => {
      if (viva !== null && viva.porta === porta) return viva.porta;
      if (viva !== null) { await viva.fechar(); viva = null; }
      try {
        viva = await escutarPonte(porta, deps());
      } catch (e) {
        if (e !== null && typeof e === "object" && (e as { code?: unknown }).code === "EADDRINUSE") throw new PortaDaPonteOcupada(porta);
        throw e;
      }
      return viva.porta;
    }),
    desligar: () => naFila(async () => {
      if (viva === null) return;
      const a = viva;
      viva = null;
      await a.fechar();
    }),
  };
}
