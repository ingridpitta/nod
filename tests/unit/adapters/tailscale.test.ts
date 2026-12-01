import { describe, expect, it } from "vitest";
import { acharBinario, criarTailscale, desligar, estado, ligar, type Executor, type IoTailscale } from "../../../src/adapters/rede/tailscale.ts";

/** NOD-418 (parte 3). Nada aqui toca o tailscale de verdade: nome, tailnet e saídas são inventados. */
const DNS = "desktop-de-exemplo.tailnet.ts.net";
const PORTA = 8899;
const BIN = "/usr/local/bin/tailscale";

const STATUS_LIGADO = JSON.stringify({ BackendState: "Running", Self: { DNSName: `${DNS}.` } });
const STATUS_PARADO = JSON.stringify({ BackendState: "NeedsLogin", Self: { DNSName: `${DNS}.` } });
const SERVE_VAZIO = JSON.stringify({});
const SERVE_NOSSO = JSON.stringify({ Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORTA}` } } } } });
const SERVE_ALHEIO = JSON.stringify({ Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } });

type Chamada = { bin: string; args: readonly string[] };

/** Um executor de mentira: responde pelo primeiro feitio que casar com os argumentos e anota tudo o que foi chamado. */
function faz(respostas: Array<{ quando: readonly string[]; ok?: boolean; saida?: string; erro?: string }>, io?: Partial<IoTailscale>): { io: IoTailscale; chamadas: Chamada[] } {
  const chamadas: Chamada[] = [];
  const executar: Executor = (bin, args) => {
    chamadas.push({ bin, args });
    const r = respostas.find((x) => x.quando.every((p, i) => args[i] === p));
    if (r === undefined || r.ok === false) return Promise.resolve({ ok: false as const, erro: r?.erro ?? "sem resposta", prazo: false });
    return Promise.resolve({ ok: true as const, saida: r.saida ?? "" });
  };
  return {
    chamadas,
    io: {
      executar,
      existe: io?.existe ?? ((c) => c === BIN),
      plataforma: io?.plataforma ?? "linux",
      caminhoDoPath: io?.caminhoDoPath ?? "/usr/local/bin:/usr/bin",
    },
  };
}

describe("tailscale: achar o binário", () => {
  it("acha no PATH", () => {
    const { io } = faz([]);
    expect(acharBinario(io)).toBe(BIN);
  });

  it("sem binário no PATH e fora do macOS, não acha nada", () => {
    const { io } = faz([], { existe: () => false });
    expect(acharBinario(io)).toBe(null);
  });

  it("no macOS acha dentro do pacote do app, que não entra no PATH", () => {
    const dentro = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    const { io } = faz([], { existe: (c) => c === dentro, plataforma: "darwin" });
    expect(acharBinario(io)).toBe(dentro);
  });

  it("no Windows procura tailscale.exe, e não tailscale", () => {
    const vistos: string[] = [];
    const { io } = faz([], { existe: (c) => { vistos.push(c); return false; }, plataforma: "win32", caminhoDoPath: "/opt/ts" });
    expect(acharBinario(io)).toBe(null);
    expect(vistos).toContain("/opt/ts/tailscale.exe");
  });
});

describe("tailscale: estado", () => {
  it("sem binário é sem_tailscale, e nenhum processo sobe", async () => {
    const { io, chamadas } = faz([], { existe: () => false });
    await expect(estado(PORTA, io)).resolves.toEqual({ tipo: "sem_tailscale" });
    expect(chamadas).toHaveLength(0);
  });

  it("instalado mas não logado é desligado, e nem chega a ler o serve", async () => {
    const { io, chamadas } = faz([{ quando: ["status"], saida: STATUS_PARADO }]);
    await expect(estado(PORTA, io)).resolves.toEqual({ tipo: "desligado" });
    expect(chamadas).toHaveLength(1);
  });

  it("logado e sem serve é pronto, com o nome da máquina", async () => {
    const { io } = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_VAZIO }]);
    await expect(estado(PORTA, io)).resolves.toEqual({ tipo: "pronto", dns: DNS });
  });

  it("serve apontando para a nossa porta é ligado, com a URL da tailnet", async () => {
    const { io } = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_NOSSO }]);
    await expect(estado(PORTA, io)).resolves.toEqual({ tipo: "ligado", dns: DNS, url: `https://${DNS}` });
  });

  it("serve apontando para outra coisa é serve_de_outra_coisa", async () => {
    const { io } = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_ALHEIO }]);
    const r = await estado(PORTA, io);
    expect(r.tipo).toBe("serve_de_outra_coisa");
  });
});

describe("tailscale: ligar", () => {
  it("monta exatamente serve --bg <porta> e relê o estado depois", async () => {
    const chamadas: Chamada[] = [];
    let jaLigou = false;
    const io: IoTailscale = {
      existe: (c) => c === BIN,
      plataforma: "linux",
      caminhoDoPath: "/usr/local/bin",
      executar: (bin, args) => {
        chamadas.push({ bin, args });
        if (args[0] === "status") return Promise.resolve({ ok: true as const, saida: STATUS_LIGADO });
        if (args[0] === "serve" && args[1] === "status") return Promise.resolve({ ok: true as const, saida: jaLigou ? SERVE_NOSSO : SERVE_VAZIO });
        jaLigou = true;
        return Promise.resolve({ ok: true as const, saida: "" });
      },
    };
    await expect(ligar(PORTA, io)).resolves.toEqual({ tipo: "ligado", dns: DNS, url: `https://${DNS}` });
    expect(chamadas.some((c) => c.args.join(" ") === `serve --bg ${PORTA}`)).toBe(true);
  });

  it("com serve de outra coisa não escreve nada: só lê", async () => {
    const { io, chamadas } = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_ALHEIO }]);
    expect((await ligar(PORTA, io)).tipo).toBe("serve_de_outra_coisa");
    expect(chamadas.some((c) => c.args.includes("--bg"))).toBe(false);
  });

  it("tailnet sem serve liberado vira precisa_liberar_serve com o link da saída", async () => {
    const link = "https://login.tailscale.com/f/serve?node=xxxx";
    const { io } = faz([
      { quando: ["status"], saida: STATUS_LIGADO },
      { quando: ["serve", "status"], saida: SERVE_VAZIO },
      { quando: ["serve", "--bg"], ok: false, erro: `Serve is not enabled on your tailnet. To enable, visit: ${link}` },
    ]);
    await expect(ligar(PORTA, io)).resolves.toEqual({ tipo: "precisa_liberar_serve", link });
  });

  it("sem binário não tenta nada", async () => {
    const { io, chamadas } = faz([], { existe: () => false });
    await expect(ligar(PORTA, io)).resolves.toEqual({ tipo: "sem_tailscale" });
    expect(chamadas).toHaveLength(0);
  });
});

describe("tailscale: desligar", () => {
  it("com serve de outra coisa NÃO roda reset: o reset apaga a configuração inteira", async () => {
    const { io, chamadas } = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_ALHEIO }]);
    expect((await desligar(PORTA, io)).tipo).toBe("serve_de_outra_coisa");
    expect(chamadas.some((c) => c.args.includes("reset"))).toBe(false);
  });

  it("com só a nossa ponte, roda serve reset e relê", async () => {
    const chamadas: Chamada[] = [];
    let resetou = false;
    const io: IoTailscale = {
      existe: (c) => c === BIN,
      plataforma: "linux",
      caminhoDoPath: "/usr/local/bin",
      executar: (bin, args) => {
        chamadas.push({ bin, args });
        if (args[0] === "status") return Promise.resolve({ ok: true as const, saida: STATUS_LIGADO });
        if (args[0] === "serve" && args[1] === "status") return Promise.resolve({ ok: true as const, saida: resetou ? SERVE_VAZIO : SERVE_NOSSO });
        resetou = true;
        return Promise.resolve({ ok: true as const, saida: "" });
      },
    };
    await expect(desligar(PORTA, io)).resolves.toEqual({ tipo: "pronto", dns: DNS });
    expect(chamadas.some((c) => c.args.join(" ") === "serve reset")).toBe(true);
  });

  it("não estando ligado, não roda reset", async () => {
    const { io, chamadas } = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_VAZIO }]);
    expect((await desligar(PORTA, io)).tipo).toBe("pronto");
    expect(chamadas.some((c) => c.args.includes("reset"))).toBe(false);
  });
});

describe("tailscale: funnel nunca", () => {
  it("nenhum caminho desta fatia passa a palavra funnel ao binário", async () => {
    const todas: Chamada[] = [];
    const anotar = (c: { io: IoTailscale; chamadas: Chamada[] }) => { todas.push(...c.chamadas); return c.io; };

    const a = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_VAZIO }, { quando: ["serve", "--bg"], saida: "" }]);
    const t1 = criarTailscale(a.io);
    await t1.estado(PORTA);
    await t1.ligar(PORTA);
    anotar(a);

    const b = faz([{ quando: ["status"], saida: STATUS_LIGADO }, { quando: ["serve", "status"], saida: SERVE_NOSSO }, { quando: ["serve", "reset"], saida: "" }]);
    await criarTailscale(b.io).desligar(PORTA);
    anotar(b);

    expect(todas.length).toBeGreaterThan(0);
    for (const c of todas) for (const a2 of c.args) expect(a2).not.toMatch(/funnel/i);
  });
});
