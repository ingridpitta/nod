import { afterAll, beforeAll, expect, it } from "vitest";
import { describeIntegracao } from "../helpers/integracao.ts";
import { servidorCompleto, type ServidorCompleto } from "../helpers/servidor-completo.ts";
import { limparPessoaE2E } from "./limpeza-e2e.ts";
import { CAMINHOS_PUBLICOS_DA_PONTE, rotasDaPonte } from "../../src/adapters/http/ponte-escuta.ts";
import type { MaquinasDto } from "../../src/contracts/maquina.ts";
import { vincularEscopo } from "../../src/db/tx.ts";

/**
 * Emenda de 2026-11-30 à ADR-092 (#418): a escuta própria da ponte, pelo boot de verdade. O teste de unidade mede o
 * conjunto de rotas; este mede a fiação — a segunda escuta sobe com o nod, serve a máquina com a chave de verdade e
 * cai junto no fechar. E mede o que ela NÃO serve: é essa porta, e só ela, que vai para a tailnet com
 * `tailscale serve`, então o login do diário (stub, ADR-030) e a API da pessoa não podem existir nela.
 */
describeIntegracao("a escuta própria da ponte: a máquina entra por ela, o diário não", () => {
  let srv: ServidorCompleto;
  let chave = "", vmId = "", fechado = false;
  const pronto = { estado: "pronto", versao: "fake-sem-custo", em: 0 };
  const naPonte = (caminho: string) => `http://127.0.0.1:${srv.pontePorta}${caminho}`;
  const comChave = (caminho: string, corpo: unknown = {}, autorizacao = `Bearer ${chave}`) =>
    fetch(naPonte(caminho), { method: "POST", headers: { authorization: autorizacao, "content-type": "application/json", "x-nod-versao": "0.1.0" }, body: JSON.stringify(corpo) });

  beforeAll(async () => {
    srv = await servidorCompleto({ pontePorta: 0, env: { NOD_LONGPOLL_MS: "20" } });
    const k = await srv.json<{ chave: string; dados: { id: string } }>("POST", "maquinas/chaves", { nome: "desktop-de-fortaleza" });
    chave = k.chave; vmId = k.dados.id;
  });
  afterAll(async () => {
    if (!srv) return;
    if (!fechado) await srv.fechar();
    await srv.db.begin(async (tx) => { await vincularEscopo(tx, srv.pessoa); await tx`delete from maquina_tokens where owner_id = ${srv.pessoa.pessoaId}`; });
    await limparPessoaE2E(srv.db, srv.dbDono, srv.pessoa, { agentes: [], conversas: [] });
    await srv.desligar();
  });

  it("sobe numa porta própria, separada da do nod", () => {
    expect(srv.pontePorta).toBeGreaterThan(0);
    expect(srv.pontePorta).not.toBe(srv.port);
  });

  it("cada caminho público da lista tem dono entre as rotas de verdade — e o pareamento que vira chave fica fora", () => {
    const daPonte = rotasDaPonte(srv.app.rotas);
    // Guarda contra renomeação: a lista é de CAMINHOS, então uma rota que mude de endereço some da ponte em silêncio.
    for (const caminho of CAMINHOS_PUBLICOS_DA_PONTE) expect(daPonte.some((r) => r.padrao.test(caminho))).toBe(true);
    // `/api/pareamento/trocar` troca chave por chave e é da máquina já pareada; não tem o que fazer na porta exposta.
    expect(daPonte.some((r) => r.padrao.test("/pareamento/trocar"))).toBe(false);
  });

  it("a máquina conecta e pede turno por essa porta, com a chave de máquina", async () => {
    expect((await comChave("/api/maquina/conectar", { nome: "desktop-de-fortaleza", plataforma: "linux", versaoContrato: 1, inventario: pronto, harnesses: { "claude-cli": pronto } })).status).toBe(200);
    // A máquina que conectou pela ponte é a mesma que aparece em Máquinas, pela porta de sempre.
    const m = await srv.json<MaquinasDto>("GET", "maquinas");
    expect(m.maquinas.find((x) => x.id === vmId)).toMatchObject({ conectada: true, plataforma: "linux" });
    const puxou = await comChave("/api/maquina/puxar");
    expect(puxou.status).toBe(200);
    expect(((await puxou.json()) as { plano: unknown }).plano).toBeNull();
  });

  it("sem a chave, a ponte não entrega nada", async () => {
    expect((await comChave("/api/maquina/puxar", {}, "")).status).toBe(401);
    expect((await comChave("/api/maquina/puxar", {}, "Bearer chave-que-nao-existe")).status).toBe(401);
  });

  it("o login do diário não existe nessa porta — nem para listar as pessoas, nem para entrar como uma", async () => {
    expect((await fetch(naPonte("/api/sessao/modo"))).status).toBe(404);
    const entrar = await fetch(naPonte("/api/sessao/entrar"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pessoaId: srv.pessoa.pessoaId }) });
    expect(entrar.status).toBe(404);
    // Na porta de sempre, em 127.0.0.1, o stub continua lá: o que muda é só quem alcança cada porta.
    expect((await fetch(`${srv.url}/api/sessao/modo`)).status).toBe(200);
  });

  it("nem a API da pessoa, nem a saúde, nem as métricas, nem a web", async () => {
    // Com cookie VÁLIDO: 401 não é falta de credencial, é a ponte não resolver escopo de pessoa nenhuma.
    const comCookie = await fetch(naPonte(`/api/t/${srv.pessoa.tenantId}/maquinas`), { headers: { cookie: srv.pessoa.cookie } });
    expect(comCookie.status).toBe(401);
    for (const caminho of ["/api/saude", "/metrics", "/"]) expect((await fetch(naPonte(caminho))).status).toBe(404);
  });

  it("ao desligar o nod, a porta da ponte cai junto", async () => {
    await srv.fechar();
    fechado = true;
    await expect(fetch(naPonte("/api/maquina/puxar"), { method: "POST" })).rejects.toThrow();
  });
});
