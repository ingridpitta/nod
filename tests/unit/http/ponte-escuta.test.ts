import { request } from "node:http";
import { describe, expect, it } from "vitest";
import { CAMINHOS_PUBLICOS_DA_PONTE, criarControlePonte, escutarPonte, PORTA_PADRAO_DA_PONTE, portaEfetivaDaPonte, PortaDaPonteOcupada, rotasDaPonte } from "../../../src/adapters/http/ponte-escuta.ts";
import { rotasMotor } from "../../../src/adapters/http/rotas/motor.ts";
import type { Rota } from "../../../src/adapters/http/roteador.ts";

/**
 * A escuta própria da ponte (emenda de 2026-11-30 à ADR-092, #418). O ponto da emenda é que a ponte pode ir para a
 * tailnet porque o que sobe nela é um conjunto de rotas restrito — não porque exista guarda nova. Então o que estes
 * testes medem é o que NÃO existe nessa escuta: a sessão (o login stub da ADR-030, que entra como qualquer pessoa do
 * cadastro), as rotas de pessoa, o estático, o backoffice e o /metrics. E o que existe: a máquina, o turno e a
 * instalação do motor.
 */

const rotaMaquina: Rota = { metodo: "GET", padrao: /^\/plano$/, maquina: true, async handler(ctx) { ctx.json(200, { de: "maquina" }); } };
const rotaInterna: Rota = { metodo: "GET", padrao: /^\/plano$/, interno: true, async handler(ctx) { ctx.json(200, { de: "interno" }); } };
const rotaDaPessoa: Rota = { metodo: "GET", padrao: /^\/bots$/, async handler(ctx) { ctx.json(200, { de: "pessoa" }); } };
const rotaDeSessao: Rota = { metodo: "GET", padrao: /^\/sessao\/modo$/, publica: true, async handler(ctx) { ctx.json(200, { modo: "stub" }); } };
const rotaDeTroca: Rota = { metodo: "POST", padrao: /^\/pareamento\/trocar$/, publica: true, async handler(ctx) { ctx.json(201, { chave: "nao" }); } };
const rotaDeSaude: Rota = { metodo: "GET", padrao: /^\/saude$/, publica: true, async handler(ctx) { ctx.json(200, { ok: true }); } };

function pedir(porta: number, caminho: string, cabecalhos: Record<string, string> = {}): Promise<{ status: number; corpo: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: porta, path: caminho, headers: cabecalhos }, (res) => {
      let corpo = "";
      res.setEncoding("utf8");
      res.on("data", (p: string) => { corpo += p; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, corpo }));
    });
    r.on("error", reject);
    r.end();
  });
}

describe("rotasDaPonte", () => {
  it("fica com a máquina, o turno e a lista curta de públicas; o resto não sobe", () => {
    const todas = [rotaMaquina, rotaInterna, rotaDaPessoa, rotaDeSessao, rotaDeTroca, rotaDeSaude, ...rotasMotor({ pasta: "dist/motor", versao: "0.0.0-teste" })];
    const daPonte = rotasDaPonte(todas);
    expect(daPonte).toContain(rotaMaquina);
    expect(daPonte).toContain(rotaInterna);
    expect(daPonte).not.toContain(rotaDaPessoa);
    expect(daPonte).not.toContain(rotaDeSessao);
    // O pareamento do app no celular não é da máquina: fica fora de propósito (emenda à ADR-092).
    expect(daPonte).not.toContain(rotaDeTroca);
    expect(daPonte).not.toContain(rotaDeSaude);
    // As públicas que sobem são as da lista, e só elas: aqui, as cinco do motor — `instalar-windows` tem GET e HEAD.
    const publicas = daPonte.filter((r) => r.publica === true);
    expect(publicas).toHaveLength(5);
    expect(publicas.every((r) => CAMINHOS_PUBLICOS_DA_PONTE.some((caminho) => r.padrao.test(caminho)))).toBe(true);
    // Que cada caminho da lista tenha dono entre as rotas DE VERDADE é o guarda contra renomeação, e ele precisa do app
    // inteiro: vive em tests/concurrency/ponte-escuta-propria.test.ts.
  });
});

describe("a escuta própria da ponte", () => {
  it("serve a máquina, o turno e o motor — e nada da pessoa", { timeout: 15_000 }, async () => {
    const ponte = await escutarPonte(0, {
      rotas: [rotaMaquina, rotaInterna, rotaDaPessoa, rotaDeSessao, rotaDeSaude, ...rotasMotor({ pasta: "dist/motor", versao: "0.0.0-teste" })],
      autorizarMaquina: async (token) => (token === "chave-boa" ? { tenantId: "t1", pessoaId: "p1", chaveId: "c1" } : null),
      autorizarTokenTurno: (token) => (token === "turno-bom" ? { tenantId: "t1", pessoaId: "p1", turnoId: "u1", agenteId: "a1" } : null),
    });
    try {
      // A ponte, que é o motivo da escuta existir.
      expect(await pedir(ponte.porta, "/api/maquina/plano")).toMatchObject({ status: 401 });
      expect(await pedir(ponte.porta, "/api/maquina/plano", { authorization: "Bearer chave-boa" })).toMatchObject({ status: 200, corpo: '{"de":"maquina"}' });
      expect(await pedir(ponte.porta, "/api/interno/plano")).toMatchObject({ status: 401 });
      expect(await pedir(ponte.porta, "/api/interno/plano", { authorization: "Bearer turno-bom" })).toMatchObject({ status: 200, corpo: '{"de":"interno"}' });
      // O script de instalação do motor, que a máquina baixa antes de ter chave. Em loopback ele aceita http.
      const instalar = await pedir(ponte.porta, "/api/motor/instalar");
      expect(instalar.status).toBe(200);
      expect(instalar.corpo).toContain(`NOD_SERVIDOR="http://127.0.0.1:${ponte.porta}"`);
      // O que a emenda promete que não existe nesta escuta: sessão (o stub), rota de pessoa, saúde e métricas.
      expect(await pedir(ponte.porta, "/api/sessao/modo")).toMatchObject({ status: 404 });
      expect(await pedir(ponte.porta, "/api/saude")).toMatchObject({ status: 404 });
      expect(await pedir(ponte.porta, "/metrics")).toMatchObject({ status: 404 });
      expect(await pedir(ponte.porta, "/")).toMatchObject({ status: 404 });
      // Rota de pessoa: 401 por falta de escopo, nunca servida — a ponte não resolve sessão nenhuma.
      expect(await pedir(ponte.porta, "/api/t/t1/bots")).toMatchObject({ status: 401 });
    } finally {
      await ponte.fechar();
    }
  });

  it("porta ocupada não derruba quem chamou: a promessa falha", { timeout: 15_000 }, async () => {
    const primeira = await escutarPonte(0, { rotas: [rotaMaquina] });
    try {
      await expect(escutarPonte(primeira.porta, { rotas: [rotaMaquina] })).rejects.toThrow();
    } finally {
      await primeira.fechar();
    }
  });
});

describe("a porta da ponte (NOD-418, parte 3)", () => {
  it("a porta padrão é fixa, porque a configuração do `tailscale serve` sobrevive ao reinício", () => {
    expect(PORTA_PADRAO_DA_PONTE).toBe(8899);
    expect(Number.isInteger(PORTA_PADRAO_DA_PONTE)).toBe(true);
  });

  it("NOD_PONTE_PORTA manda quando é inteiro maior que zero; fora disso, a padrão", () => {
    expect(portaEfetivaDaPonte("9100")).toBe(9100);
    expect(portaEfetivaDaPonte(9100)).toBe(9100);
    expect(portaEfetivaDaPonte(undefined)).toBe(PORTA_PADRAO_DA_PONTE);
    expect(portaEfetivaDaPonte("")).toBe(PORTA_PADRAO_DA_PONTE);
    expect(portaEfetivaDaPonte("0")).toBe(PORTA_PADRAO_DA_PONTE);
    expect(portaEfetivaDaPonte("-1")).toBe(PORTA_PADRAO_DA_PONTE);
    expect(portaEfetivaDaPonte("oito mil")).toBe(PORTA_PADRAO_DA_PONTE);
    expect(portaEfetivaDaPonte("8899.5")).toBe(PORTA_PADRAO_DA_PONTE);
  });
});

describe("ligar e desligar a ponte com o nod em pé (NOD-418, parte 3)", () => {
  it("ligar duas vezes na mesma porta não sobe duas escutas, e desligar sem ponte não estoura", async () => {
    const controle = criarControlePonte(() => ({ rotas: [rotaMaquina] }));
    expect(controle.porta()).toBe(null);
    await controle.desligar();
    try {
      const porta = await controle.ligar(0);
      expect(porta).toBeGreaterThan(0);
      expect(await controle.ligar(porta)).toBe(porta);
      expect(controle.porta()).toBe(porta);
      expect(await pedir(porta, "/api/maquina/plano")).toMatchObject({ status: 401 });
    } finally {
      await controle.desligar();
    }
    expect(controle.porta()).toBe(null);
  }, 15_000);

  it("porta ocupada vira erro nosso, e não recado do Node na tela", async () => {
    const ocupante = await escutarPonte(0, { rotas: [rotaMaquina] });
    const controle = criarControlePonte(() => ({ rotas: [rotaMaquina] }));
    try {
      await expect(controle.ligar(ocupante.porta)).rejects.toBeInstanceOf(PortaDaPonteOcupada);
      expect(controle.porta()).toBe(null);
    } finally {
      await controle.desligar();
      await ocupante.fechar();
    }
  }, 15_000);
});
