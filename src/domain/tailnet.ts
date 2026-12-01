/**
 * NOD-418 (parte 3): o estado da tailnet da máquina onde o nod roda, e a leitura das saídas do `tailscale`.
 *
 * Puro de propósito: aqui não há `node:*`, processo nem rede. O adaptador (src/adapters/rede/tailscale.ts) chama o
 * binário e entrega o texto; quem decide o que aquilo significa é este arquivo, que fecha sozinho em teste.
 *
 * ADR-092: no modo local o servidor é o Mac da pessoa. Pôr a ponte na tailnet é o jeito de uma máquina Windows (ou
 * outro Mac) alcançar esse servidor sem túnel SSH e sem terminal.
 */

/**
 * O que a tela mostra. Um estado por tela: a pessoa nunca vê dois.
 *
 * `pronto` é "dá para ligar" e `ligado` é "está na tailnet". Os quatro últimos são saídas de erro e moram no MESMO
 * campo dos outros, de propósito: a tela trata tudo como "qual é o estado agora", sem campo de erro à parte.
 */
export type EstadoDaTailnet =
  | { tipo: "sem_tailscale" }
  | { tipo: "desligado" }
  | { tipo: "pronto"; dns: string }
  | { tipo: "ligado"; dns: string; url: string }
  | { tipo: "serve_de_outra_coisa"; alvos: string[] }
  | { tipo: "porta_ocupada"; porta: number }
  | { tipo: "precisa_liberar_serve"; link: string | null }
  | { tipo: "precisa_operador" }
  | { tipo: "falha"; mensagem: string };

/** O que interessa de `tailscale status --json`. */
export type StatusDaTailnet = { rodando: boolean; dns: string | null };

/** O que interessa de `tailscale serve status --json`, à luz da porta da ponte. */
export type ServeDaTailnet = { nosso: boolean; outros: string[] };

/** A causa de um `tailscale serve` que não foi em frente. */
export type MotivoDaSaida = { codigo: "serve_nao_liberado" | "precisa_operador" | "falha"; link: string | null };

function objeto(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/**
 * Lê `tailscale status --json`. A máquina só conta como ligada com `BackendState === "Running"` E um nome DNS.
 *
 * O `DNSName` do tailscale vem com ponto no fim (nome absoluto); a URL não leva esse ponto, então ele cai aqui, uma
 * vez só, e não em cada lugar que monta endereço.
 */
export function lerStatus(json: unknown): StatusDaTailnet {
  const raiz = objeto(json);
  if (raiz === null) return { rodando: false, dns: null };
  const rodando = raiz.BackendState === "Running";
  const self = objeto(raiz.Self);
  const bruto = self === null ? null : texto(self.DNSName);
  const dns = bruto === null ? null : bruto.replace(/\.+$/, "");
  return { rodando, dns: dns === null || dns === "" ? null : dns };
}

function alvoNaPorta(alvo: string, porta: number): boolean {
  return alvo === `http://127.0.0.1:${porta}` || alvo === `http://localhost:${porta}`
    || alvo === `http://127.0.0.1:${porta}/` || alvo === `http://localhost:${porta}/`;
}

/**
 * Lê `tailscale serve status --json` (a ServeConfig: `Web` por `host:porta`, com um `Handlers` por caminho; `TCP` por
 * porta).
 *
 * `nosso` é verdade só quando a RAIZ (`/`) aponta para a ponte nesta máquina. Um alvo nosso embaixo de um caminho
 * (`/nod`, por exemplo) NÃO conta como nosso: quem configurou aquilo foi outra pessoa, com outra intenção, e o nosso
 * `desligar` apaga a configuração inteira. Na dúvida, não é nosso — o preço de errar para esse lado é a pessoa ver um
 * botão de ligar a mais; para o outro lado, é apagar o que ela montou.
 *
 * JSON torto não estoura: devolve vazio, e a precedência de `estado` trata isso como "dá para ligar".
 */
export function lerServeStatus(json: unknown, porta: number): ServeDaTailnet {
  const raiz = objeto(json);
  if (raiz === null) return { nosso: false, outros: [] };
  let nosso = false;
  const outros: string[] = [];

  const web = objeto(raiz.Web);
  if (web !== null) {
    for (const [hospedeiro, conteudo] of Object.entries(web)) {
      const handlers = objeto(objeto(conteudo)?.Handlers);
      if (handlers === null) continue;
      for (const [caminho, handler] of Object.entries(handlers)) {
        const h = objeto(handler);
        const proxy = h === null ? null : texto(h.Proxy);
        if (caminho === "/" && proxy !== null && alvoNaPorta(proxy, porta)) { nosso = true; continue; }
        const destino = proxy ?? (h !== null && typeof h.Path === "string" ? "arquivos" : h !== null && typeof h.Text === "string" ? "texto" : "algo");
        outros.push(`${hospedeiro}${caminho} → ${destino}`);
      }
    }
  }

  const tcp = objeto(raiz.TCP);
  if (tcp !== null) for (const p of Object.keys(tcp)) outros.push(`TCP :${p}`);

  return { nosso, outros };
}

/**
 * medido em 2026-12-01 (tailscale 1.104.7): quando a tailnet não libera o `serve`, o CLI escreve
 * `Serve is not enabled on your tailnet.` seguido de um endereço de login para o dono liberar. O endereço é LIDO da
 * saída — nunca montado aqui: ele leva um identificador do nó, e um link inventado manda a pessoa para o lugar errado.
 * Quando não vier, a tela só diz o que fazer, sem link.
 */
export function motivoDaSaida(saida: string): MotivoDaSaida {
  const s = saida.toLowerCase();
  if (s.includes("serve is not enabled")) {
    const achado = /https?:\/\/[^\s"'<>]+/.exec(saida)?.[0] ?? null;
    const link = achado === null ? null : achado.replace(/[.,;:)\]]+$/, "");
    return { codigo: "serve_nao_liberado", link: link === null || link === "" ? null : link };
  }
  if (s.includes("operator") || s.includes("access denied")) return { codigo: "precisa_operador", link: null };
  return { codigo: "falha", link: null };
}

/** O endereço do nod na tailnet. O `serve` termina em 443, então não entra porta na URL. */
export function urlDaTailnet(dns: string): string {
  return `https://${dns}`;
}

/**
 * A tabela de precedência do estado, em um lugar só. Vale a ordem: a primeira linha que casa ganha.
 *
 *   1. sem binário                         → sem_tailscale
 *   2. `status` falhou, ou não está        → desligado
 *      rodando, ou não tem nome DNS
 *   3. `serve status` falhou               → pronto   (logado, e não dá para afirmar que há serve)
 *   4. a raiz aponta para a nossa ponte    → ligado
 *   5. há serve de outra coisa             → serve_de_outra_coisa
 *   6. o resto                             → pronto
 *
 * A linha 3 antes da 4 é de propósito: sem conseguir ler o serve, o certo é oferecer ligar (ação explícita da pessoa)
 * e não afirmar que está ligado.
 */
export function estadoDaTailnet(p: { temBinario: boolean; status: StatusDaTailnet | null; serve: ServeDaTailnet | null }): EstadoDaTailnet {
  if (!p.temBinario) return { tipo: "sem_tailscale" };
  if (p.status === null || !p.status.rodando || p.status.dns === null) return { tipo: "desligado" };
  const dns = p.status.dns;
  if (p.serve === null) return { tipo: "pronto", dns };
  if (p.serve.nosso) return { tipo: "ligado", dns, url: urlDaTailnet(dns) };
  if (p.serve.outros.length > 0) return { tipo: "serve_de_outra_coisa", alvos: p.serve.outros };
  return { tipo: "pronto", dns };
}

/** A saída de erro de `tailscale serve` virando estado, para a tela ter uma coisa só para tratar. */
export function estadoDaFalhaAoLigar(motivo: MotivoDaSaida): EstadoDaTailnet {
  if (motivo.codigo === "serve_nao_liberado") return { tipo: "precisa_liberar_serve", link: motivo.link };
  if (motivo.codigo === "precisa_operador") return { tipo: "precisa_operador" };
  return { tipo: "falha", mensagem: "o tailscale não aceitou pôr a ponte na tailnet" };
}
