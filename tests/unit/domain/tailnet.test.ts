import { describe, expect, it } from "vitest";
import { estadoDaFalhaAoLigar, estadoDaTailnet, lerServeStatus, lerStatus, motivoDaSaida, urlDaTailnet } from "../../../src/domain/tailnet.ts";

/** NOD-418 (parte 3). Tudo aqui é inventado: nome de máquina, tailnet e link nunca saem de uma máquina de verdade. */
const DNS = "desktop-de-exemplo.tailnet.ts.net";
const PORTA = 8899;

describe("tailnet: lerStatus", () => {
  it("lê a máquina ligada e tira o ponto final do nome DNS", () => {
    const r = lerStatus({ BackendState: "Running", Self: { DNSName: `${DNS}.` } });
    expect(r).toEqual({ rodando: true, dns: DNS });
  });

  it("sem BackendState Running não está rodando, mesmo com nome", () => {
    expect(lerStatus({ BackendState: "Stopped", Self: { DNSName: `${DNS}.` } })).toEqual({ rodando: false, dns: DNS });
    expect(lerStatus({ BackendState: "NeedsLogin", Self: { DNSName: `${DNS}.` } }).rodando).toBe(false);
  });

  it("sem nome DNS devolve null, e JSON torto não estoura", () => {
    expect(lerStatus({ BackendState: "Running" })).toEqual({ rodando: true, dns: null });
    expect(lerStatus({ BackendState: "Running", Self: { DNSName: "" } }).dns).toBe(null);
    expect(lerStatus(null)).toEqual({ rodando: false, dns: null });
    expect(lerStatus("nada disso")).toEqual({ rodando: false, dns: null });
    expect(lerStatus([1, 2, 3])).toEqual({ rodando: false, dns: null });
  });
});

describe("tailnet: lerServeStatus", () => {
  it("acha a nossa ponte na raiz, por 127.0.0.1 e por localhost", () => {
    const porIp = { Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORTA}` } } } } };
    expect(lerServeStatus(porIp, PORTA)).toEqual({ nosso: true, outros: [] });
    const porNome = { Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: `http://localhost:${PORTA}/` } } } } };
    expect(lerServeStatus(porNome, PORTA).nosso).toBe(true);
  });

  it("outra porta na raiz não é nossa: vira alvo de outra coisa", () => {
    const json = { Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } };
    const r = lerServeStatus(json, PORTA);
    expect(r.nosso).toBe(false);
    expect(r.outros).toHaveLength(1);
    expect(r.outros[0]).toMatch(/3000/);
  });

  it("a nossa porta EMBAIXO de um caminho não conta como nossa", () => {
    const json = { Web: { [`${DNS}:443`]: { Handlers: { "/nod": { Proxy: `http://127.0.0.1:${PORTA}` } } } } };
    const r = lerServeStatus(json, PORTA);
    expect(r.nosso).toBe(false);
    expect(r.outros).toHaveLength(1);
  });

  it("conta encaminhamento TCP como alvo de outra coisa, porque o reset apaga ele junto", () => {
    expect(lerServeStatus({ TCP: { "2222": { TCPForward: "127.0.0.1:22" } } }, PORTA)).toEqual({ nosso: false, outros: ["TCP :2222"] });
  });

  it("serve vazio, JSON torto ou nulo devolvem vazio e nunca estouram", () => {
    expect(lerServeStatus({}, PORTA)).toEqual({ nosso: false, outros: [] });
    expect(lerServeStatus(null, PORTA)).toEqual({ nosso: false, outros: [] });
    expect(lerServeStatus("{{{", PORTA)).toEqual({ nosso: false, outros: [] });
    expect(lerServeStatus({ Web: "nada disso" }, PORTA)).toEqual({ nosso: false, outros: [] });
  });

  it("a nossa ponte convivendo com alvo alheio: é nossa E tem outros", () => {
    const json = {
      Web: {
        [`${DNS}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORTA}` } } },
        [`${DNS}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:5173" } } },
      },
    };
    const r = lerServeStatus(json, PORTA);
    expect(r.nosso).toBe(true);
    expect(r.outros).toHaveLength(1);
  });
});

describe("tailnet: motivoDaSaida", () => {
  it("serve não liberado traz o link que veio na saída, sem pontuação grudada", () => {
    const saida = "Serve is not enabled on your tailnet. To enable, visit: https://login.tailscale.com/f/serve?node=xxxx";
    expect(motivoDaSaida(saida)).toEqual({ codigo: "serve_nao_liberado", link: "https://login.tailscale.com/f/serve?node=xxxx" });
  });

  it("serve não liberado sem link devolve link nulo: não se inventa endereço", () => {
    expect(motivoDaSaida("Serve is not enabled on your tailnet.")).toEqual({ codigo: "serve_nao_liberado", link: null });
  });

  it("recado de operador vira precisa_operador", () => {
    expect(motivoDaSaida("Access denied: ...").codigo).toBe("precisa_operador");
    expect(motivoDaSaida("local-tailscaled.sock: you must be the operator").codigo).toBe("precisa_operador");
  });

  it("o resto é falha, sem link", () => {
    expect(motivoDaSaida("boom")).toEqual({ codigo: "falha", link: null });
    expect(motivoDaSaida("")).toEqual({ codigo: "falha", link: null });
  });
});

describe("tailnet: a tabela de precedência", () => {
  const status = { rodando: true, dns: DNS };

  it("1. sem binário ganha de tudo", () => {
    expect(estadoDaTailnet({ temBinario: false, status, serve: { nosso: true, outros: [] } })).toEqual({ tipo: "sem_tailscale" });
  });

  it("2. status ausente, parado ou sem nome DNS é desligado", () => {
    expect(estadoDaTailnet({ temBinario: true, status: null, serve: null }).tipo).toBe("desligado");
    expect(estadoDaTailnet({ temBinario: true, status: { rodando: false, dns: DNS }, serve: null }).tipo).toBe("desligado");
    expect(estadoDaTailnet({ temBinario: true, status: { rodando: true, dns: null }, serve: null }).tipo).toBe("desligado");
  });

  it("3. sem conseguir ler o serve, oferece ligar em vez de afirmar que está ligado", () => {
    expect(estadoDaTailnet({ temBinario: true, status, serve: null })).toEqual({ tipo: "pronto", dns: DNS });
  });

  it("4. a nossa ponte na raiz é ligado, com a URL da tailnet", () => {
    expect(estadoDaTailnet({ temBinario: true, status, serve: { nosso: true, outros: ["seja o que for"] } }))
      .toEqual({ tipo: "ligado", dns: DNS, url: `https://${DNS}` });
  });

  it("5. só alvo alheio é serve_de_outra_coisa, e leva a lista", () => {
    expect(estadoDaTailnet({ temBinario: true, status, serve: { nosso: false, outros: ["a", "b"] } }))
      .toEqual({ tipo: "serve_de_outra_coisa", alvos: ["a", "b"] });
  });

  it("6. logado e sem serve nenhum é pronto", () => {
    expect(estadoDaTailnet({ temBinario: true, status, serve: { nosso: false, outros: [] } })).toEqual({ tipo: "pronto", dns: DNS });
  });
});

describe("tailnet: urlDaTailnet e a falha ao ligar", () => {
  it("a URL é https no nome, sem porta", () => {
    expect(urlDaTailnet(DNS)).toBe(`https://${DNS}`);
  });

  it("a falha ao ligar vira estado, e a falha genérica não vaza a saída do tailscale", () => {
    expect(estadoDaFalhaAoLigar({ codigo: "serve_nao_liberado", link: "https://exemplo.invalido/f/serve" }))
      .toEqual({ tipo: "precisa_liberar_serve", link: "https://exemplo.invalido/f/serve" });
    expect(estadoDaFalhaAoLigar({ codigo: "serve_nao_liberado", link: null })).toEqual({ tipo: "precisa_liberar_serve", link: null });
    expect(estadoDaFalhaAoLigar({ codigo: "precisa_operador", link: null })).toEqual({ tipo: "precisa_operador" });
    const falha = estadoDaFalhaAoLigar({ codigo: "falha", link: null });
    expect(falha.tipo).toBe("falha");
    expect(falha).toEqual({ tipo: "falha", mensagem: expect.stringMatching(/tailscale/i) });
  });
});
