# ADR-092 — A VM da pessoa com o servidor no Mac (modo local)

**Status** aceito · decidido e implementado em 2026-10-09 (o Marlon escolheu este caminho para ligar a
`nod-motor-teste` ao nod diário, entre voltar a VM para a produção e passar o diário ao modo compartilhado)

Estende a ADR-090 (motor numa máquina Linux da pessoa) ao modo local. Mantém a ADR-021 (o servidor nunca disca para
a máquina), a ADR-022 (o agente não escolhe a máquina) e a regra 0005 (a sessão do CLI é de quem a criou).

## Contexto

A ADR-090 foi escrita para o modo compartilhado: as máquinas falam com o servidor pela ponte HTTP (`/api/maquina/*`),
autenticadas pela chave de máquina. No modo local (o nod diário) o servidor roda no próprio Mac e executa os bots dentro
do processo. A ponte HTTP e a autorização por chave ficavam desligadas (`boot.ts`: `autorizarMaquina` só no
compartilhado).

Em 2026-10-09 o pareamento da `nod-motor-teste` com o diário passou, porque a tela emite a chave em qualquer modo. A
primeira chamada do motor, porém, voltou 401, e depois de três recusas ele desistiu. Os outros caminhos eram:

- passar o diário ao modo compartilhado, o que tiraria o Mac de dentro do servidor e mudaria o dia a dia (gh detectado
  no servidor, arquivo do Mac da ADR-068);
- deixar a VM só na produção.

## Decisão

1. **No modo local a ponte HTTP também fica de pé.** A chave de máquina passa a valer: rotas `/api/maquina/*`, a
   varredura de presença e a lista viva de "Máquinas". O Mac continua rodando os bots neste processo, e o seletor de
   IA continua sendo o deste Mac.
2. **Sem máquina escolhida, o bot roda no Mac.** A máquina da ponte só pega o turno que tem ELA como alvo, pela mesma
   ordem da ADR-090: o "desta vez", a máquina do bot e o padrão da pessoa (`reivindicar` com `soComoAlvo`). Com o
   servidor no Mac, os arquivos e os clones dos bots estão no Mac. Uma VM que pegasse turno de qualquer bot faria o bot
   acordar sem a pasta dele. Na tela, "Qualquer uma" vira "Este Mac", e conectar uma máquina não muda o padrão da pessoa.
3. **O turno da VM sai como no compartilhado.** O plano leva as IAs, o gh e o nome da VM, executor `local` (a IA real,
   mesmo com o Mac no catcher), sem `--resume` e sem as pastas de projeto do Mac (`maquinaRemota`), que não existem lá.
4. **A sessão do CLI devolvida pela VM é descartada** (`descartarSessao` na ponte). A sessão da conversa e a do
   trabalho são do Mac, e o próximo turno no Mac as retoma. Gravar a da VM faria o Mac pedir `--resume` de uma sessão que
   ele não tem. O que a VM respondeu chega ao Mac pelo histórico da conversa, como qualquer fala depois da sessão.
5. **O que é do Mac fica com o Mac.** A VM não grava o inventário persistido por pessoa, que é o do Mac e é o que o
   gate pré-spawn lê. Ela também não repete as falas barradas por falta de IA no Mac e não puxa itens do gh, que no
   modo local rodam no Mac na hora.
6. **Transporte: túnel SSH aberto pelo Mac.** O diário escuta só em 127.0.0.1, com login stub. Um túnel reverso
   (`ssh -N -R 8888:127.0.0.1:8888 <vm>`) faz a VM enxergar a API em `http://127.0.0.1:8888`, que o motor aceita por
   ser loopback. Nada fica exposto na internet, e o motor continua puxando (ADR-021): quem abre o túnel é a pessoa,
   não o servidor. A tela "Conectar uma máquina" mostra o túnel e o comando com o endereço da API (`servidorNoMac.api`).

## Alternativas rejeitadas

- **Diário no modo compartilhado.** Resolve o motor, mas muda como o Mac roda os bots para todas as conversas, por
  causa de um teste.
- **Túnel público (ngrok etc.).** Exporia o login stub do diário a qualquer pessoa com o endereço.
- **A VM pegar o bot sem escolha ("qualquer uma", como no compartilhado).** No modo local o bot acordaria sem os
  arquivos dele, num lugar que a pessoa não escolheu.
- **Guardar a sessão por máquina (coluna nova) para a VM também retomar.** Seria o certo para os dois modos, mas mexe
  no esquema e nas regras de sessão da ADR-083. Fica para quando a VM tiver uso diário. Hoje ela recebe o histórico,
  como no compartilhado.

## Limites conhecidos

- **"Rodar em <Mac> desta vez".** O Mac do modo local não tem chave e não aparece como opção. Para o bot voltar ao
  Mac, a pessoa escolhe "Este Mac" para ele em Máquinas.
- **A drenagem do SIGTERM.** No modo local ela não espera os turnos da VM. Um reinício do diário interrompe o turno
  dela, que volta pela fila, como os do Mac.
- **O túnel depende do Mac ligado.** É o mesmo limite do diário, que também roda no Mac.

## Gatilho de reversão

Se, em 14 dias com uma VM conectada ao diário, aparecer um turno da VM retomando sessão do Mac, ou um turno do Mac
falhando com sessão inexistente depois de um turno da VM, a regra do item 4 está furada. Desligar a VM (cancelar a
chave) e guardar a sessão por máquina antes de religar.

## Implementação (2026-10-09)

- `src/adapters/http/boot.ts`: `autorizarMaquina` em qualquer modo.
- `src/adapters/http/compor.ts`: ponte HTTP e varredor em qualquer modo; no local, a ponte de cada conexão roda com
  `executor: "local"` e `soComoAlvo`, sem `persistir`, `itensLocais` nem `repetirBarrados`, com `descartarSessao`.
  `maquinaDaPonte` decide o plano e o gh do turno; "Máquinas" recebe `servidorNoMac`.
- `src/repositories/turnos.repo.ts`, `src/use-cases/despachar-turno.ts`, `src/adapters/fundo/ponte-interna.ts`:
  `soComoAlvo`.
- `src/adapters/http/rotas/ponte.ts`: `descartarSessao`. `src/use-cases/emitir-plano-turno.ts`: `maquinaRemota`.
- `web/telas/maquinas.ts` e `web/main.ts`: "Este Mac", o túnel no "Conectar" e o padrão intocado.
- Teste: `tests/concurrency/ponte-http-modo-local.test.ts` (o bot sem escolha fica no Mac e a VM não o pega; o bot da
  VM sai só para ela, sem `--resume`, e a sessão dela não vira a da conversa; de volta a "Este Mac", roda no Mac).

## Emenda de 2026-10-09 — a tela fala por máquina

Com os bots na VM, a tela de "Trabalhos" juntava a leitura da VM com a do Mac e dizia "Seu Mac está ocupado" com a VM
cheia. A emenda da ADR-085 do mesmo dia faz cada trabalho esperar pela máquina dele e dizer o nome dela. Aqui no modo
local, o trabalho sem alvo é do Mac do servidor (item 2), e a lista usa a mesma regra do alvo que o `reivindicar`
(`alvoDoTurno`).

## Emenda de 2026-11-30 — a ponte tem escuta própria (#418)

O item 6 escolheu o túnel SSH reverso porque o diário escuta em 127.0.0.1 com o login stub, que entra como qualquer
pessoa do cadastro sem prova nenhuma (ADR-030): era o jeito de a máquina alcançar a API sem a UI ir junto. O túnel
pressupõe que o Mac consegue abrir SSH **para** a máquina. Vale para a VM de nuvem que originou a ADR; não vale para o
desktop de casa atrás do NAT da operadora, nem para o Mac e a máquina em redes diferentes — não há para onde discar.

Com as duas pontas numa tailnet (ou em qualquer rede privada), o túnel deixa de ser necessário. O que não pode ficar
alcançável é a **UI**, não a ponte: a ponte já se autentica por chave de máquina em qualquer modo (item 1).

**Decisão.** A divisão passa a ser por **conjunto de rotas**, não por endereço. No modo local, além do servidor de
sempre, sobe uma segunda escuta — a ponte — em 127.0.0.1, numa porta própria (`NOD_PONTE_PORTA`; vazia ou 0 = desligada,
que é o padrão). Nela só existem:

- `/api/maquina/*` (chave de máquina) e `/api/interno/*` (token de turno);
- `/api/motor/instalar`, `/api/motor/instalar-windows`, `/api/motor/manifesto` e `/api/motor/arquivos/<nome>`;
- `/api/pareamento/dispositivo` e `/api/pareamento/dispositivo/trocar`, que a máquina usa antes de ter chave.

Tudo o mais responde 404 ou 401 ali, sem guarda nova: o roteador decide a família pela URL, então rota que não está no
array não existe. Sem rota de sessão, `/api/sessao/*` é 404; com `resolverEscopo` sempre null, `/api/t/:tenantId/*` é
401; sem `fallback` não há estático nem backoffice; sem `mcp` não há `/api/mcp`; e `/metrics`, que mora no
`criarServidor`, não sobe. `/api/pareamento/trocar` fica de fora de propósito: é do app no celular, não da máquina.

Quem põe a ponte na rede é a pessoa, com `tailscale serve --bg <porta>` à frente — ele termina o TLS e dá um endereço
`https://<maquina>.<tailnet>.ts.net`, que é a forma que o motor aceita fora do loopback. O diário, o login stub e o
`exigirConfiguracaoSegura` ficam como estão: `NOD_HOST` continua 127.0.0.1. A ADR-021 segue de pé — quem disca é a
máquina. O túnel SSH do item 6 continua valendo onde já funcionava; passa a ser **um** caminho, não o único.

**Limites conhecidos**

- **Quem alcança a porta é a tailnet inteira.** `tailscale serve` não é o Funnel: não vai para a internet. Mas numa
  tailnet com outras pessoas, todas alcançam a ponte. O que protege é a autenticação: chave de máquina, token de turno,
  e o pareamento por código, que só vira chave depois de alguém aprovar na tela (ou com um convite de uso único).
- **Os cabeçalhos do `tailscale serve`, medidos em 30/11/2026.** O proxy manda `x-forwarded-proto: https` e
  `x-forwarded-host: <maquina>.<tailnet>.ts.net` — exatamente o que o `servidorParaScript` lê —, então
  `/api/motor/instalar` monta o endereço certo sem `NOD_URL_PUBLICA`. Medido com um servidor de eco atrás de
  `tailscale serve --bg <porta>`; a documentação do Tailscale não lista os `x-forwarded-*`, então isto é comportamento
  observado, não contrato: manter o `NOD_URL_PUBLICA` como saída.
- **O `serve` também diz quem está chamando, e isso é alavanca para a parte 3.** Junto vêm `tailscale-user-login`,
  `tailscale-user-name` e `tailscale-user-profile-pic` com a identidade de quem fez a requisição. O tailscaled apaga
  esses cabeçalhos quando vêm do cliente, para não dar para forjar; não vêm de dispositivo com tag nem pelo Funnel
  (https://tailscale.com/s/serve-headers). Dá para restringir a ponte a uma lista de logins, e isso responderia o
  primeiro limite desta lista — mas só vale enquanto a escuta ficar em 127.0.0.1, porque quem alcança a porta direto
  escreve o cabeçalho que quiser. Anotado, não decidido.
- **A tela ainda não mostra esta porta.** Nesta emenda a ponte se liga por configuração; "Conectar uma máquina" continua
  falando do túnel. As partes 2 e 3 da #418 são o que transforma isso em caminho sem terminal.

**Implementação (2026-11-30)** — `src/adapters/http/ponte-escuta.ts` (filtro das rotas, servidor e escuta),
`src/adapters/http/boot.ts` (`pontePorta`/`NOD_PONTE_PORTA`, a segunda escuta depois do listen e o fechamento),
`.env.example`. Testes: `tests/unit/http/ponte-escuta.test.ts` (o conjunto de rotas que sobe) e
`tests/concurrency/ponte-escuta-propria.test.ts` (a fiação: a máquina entra pela porta da ponte com chave de verdade,
o login do nod diário dá 404 ali e 200 na porta de sempre, e a porta cai no fechamento).

## Emenda de 2026-12-01 — o nod põe a ponte na tailnet (#418, parte 3)

A emenda anterior deixou a ponte com escuta própria, mas quem a punha na rede era a pessoa, no terminal, com
`tailscale serve --bg <porta>`. A #418 é o desktop de casa: quem tem esse desktop não quer abrir terminal para
plugá-lo. Esta emenda tira o terminal do caminho — o nod chama o `tailscale` sozinho e a tela mostra o endereço.

**Por que o CLI e não a API do Tailscale.** A API de controle exige uma chave de API da tailnet, que é um segredo novo
para a pessoa gerar, guardar e rotacionar, e ela não publica porta local nenhuma: `serve` é configuração do
**tailscaled local**, não do coordenador. O binário já está na máquina (é o que a pessoa instalou para entrar na
tailnet), já está autenticado e é o mesmo comando que a emenda de 30/11 mandava digitar. Chamamos `tailscale status
--json`, `tailscale serve status --json`, `tailscale serve --bg <porta>` e `tailscale serve reset`, com `execFile` e
`shell: false` — nunca uma linha de shell montada com texto da pessoa.

**A porta é um número fixo (8899) e é por isso que o `--bg` pode persistir.** `tailscale serve --bg` sobrevive ao
reboot: volta sozinho apontando para a porta que recebeu. Se o nod subisse numa porta sorteada, no reinício seguinte o
serve apontaria para uma porta morta e a máquina de casa pararia de pegar trabalho, calada. Daí a porta fixa e daí o
boot subir a escuta da ponte quando o serve já aponta para ela (`NOD_PONTE_PORTA` segue valendo para fixar outra).

**A configuração do serve é a memória do estado — não há tabela nova.** O estado da tailnet não é guardado em lugar
nenhum do nod: ele é lido do `tailscale` a cada pergunta (`status` + `serve status`), e a tabela de precedência que o
traduz vive no domínio puro (`src/domain/tailnet.ts`). Guardar isso no banco criaria duas verdades que divergem assim
que alguém mexer no Tailscale por fora.

**Desligar recusa quando há serve de outra coisa.** Medido em 2026-12-01 na versão 1.104.7: o `serve` não sabe remover
um alvo só; só existe `serve reset`, que apaga a configuração **inteira** do serve desta máquina. Então: se o serve
publica a nossa porta e mais nada, "Tirar o nod da minha tailnet" roda o `reset` e avisa, no próprio botão, que isso
limpa a configuração do serve inteira; se há outra coisa publicada ali, a tela mostra o que está lá e **não oferece
botão nenhum que destrua** — manda desfazer no terminal. Ligar segue a mesma regra: não sobrescreve serve alheio.

**O Windows passa a caber no modo local.** `motor-instalacao-windows.ts` só aceita um endereço `https://…` ou o
loopback; o túnel SSH entrega `http://127.0.0.1:<porta>` na VM, que não casa, e por isso o ramo do Mac escondia o
comando do PowerShell. O endereço da tailnet é `https://<maquina>.<tailnet>.ts.net` e casa: é a primeira vez que uma
máquina Windows entra por um nod que roda no Mac de alguém (ADR-151).

**Funnel está fora de propósito, sempre.** `serve` publica dentro da tailnet; `funnel` publicaria na internet inteira.
Não há botão, opção escondida nem caminho de código que chame `funnel` — há um teste que falha se a palavra aparecer em
qualquer argumento passado ao binário.

**O que fica exposto à tailnet, e por que é aceitável aqui.** Com o serve ligado, qualquer aparelho da mesma tailnet
alcança as rotas da ponte. Duas delas são públicas por natureza — o pedido de pareamento e a troca de código —, e já
são assim no modo compartilhado, que está exposto à internet inteira. O pedido é limitado por taxa (429
`muitos_pedidos`), recusa chamada vinda de página (`origin` presente → 403) e **não vira chave de máquina nenhuma até
alguém aprovar o código na tela do nod**, ou até o pedido trazer um convite de uso único que o próprio nod gerou. O
resto da ponte continua exigindo chave de máquina ou token de turno. O caso de uso desta fatia é a tailnet pessoal: as
duas máquinas são da mesma pessoa.

**O filtro por `tailscale-user-login` continua anotado e não decidido.** É ele que responderia a tailnet de empresa,
com várias pessoas — a emenda de 30/11 mediu que o `serve` manda a identidade de quem chama e que o tailscaled apaga
esses cabeçalhos quando vêm do cliente. Mas é autorização nova, com decisão de produto junto (quem edita a lista? o
que acontece com a máquina já pareada quando o login sai dela?), e vira **issue própria**. Até lá, esta fatia é para
tailnet pessoal, e a emenda de 30/11 segue valendo: o filtro só vale enquanto a escuta ficar em 127.0.0.1.

**Implementação (2026-12-01)** — `src/domain/tailnet.ts` (leitura dos dois JSON, a tabela de precedência e a leitura da
saída de erro, tudo puro), `src/adapters/rede/tailscale.ts` (o binário, com `execFile` e io injetável),
`src/adapters/http/ponte-escuta.ts` (porta padrão e um controle de ligar/desligar com o nod de pé),
`src/adapters/http/compor.ts` e `boot.ts` (a fiação), `src/adapters/http/rotas/maquinas.ts` (`GET`, `POST` e `DELETE`
de `/api/maquinas/tailnet`), `src/domain/acoes/maquinas.ts` (as duas ações, `arriscada`, fora do chat: mexem na rede da
máquina onde o nod roda), `web/lib/api.ts`, `web/estado/reducer.ts`, `web/telas/maquinas.ts` e `web/main.ts` (a tela),
`.env.example`. Testes: `tests/unit/domain/tailnet.test.ts`, `tests/unit/adapters/tailscale.test.ts`,
`tests/unit/http/ponte-escuta.test.ts` e `tests/unit/web/maquinas.test.ts`.
