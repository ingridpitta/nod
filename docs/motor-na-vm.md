# Motor na VM: como conectar e testar

Guia do teste real da [ADR-090](adr/adr-090-o-motor-numa-maquina-linux-da-pessoa.md). O servidor precisa estar com a
versão que tem o motor (o deploy do `main` depois do merge desta feature).

## 1. A VM

Qualquer provedor. Debian 12 ou Ubuntu 22.04/24.04, x64 ou arm64. Para começar, 2 vCPU e 4 GB; com vários bots
rodando testes e builds, 4 vCPU e 8 GB. Nenhuma porta precisa ficar aberta além do SSH que você usa para entrar. Use a
VM só para o Nod: ela vai guardar o login das suas IAs.

## 2. Instalar

No terminal da VM, como root ou com sudo:

```bash
curl -fsSL https://<seu-nod>/motor | sh
# com o Codex também:
curl -fsSL https://<seu-nod>/motor | NOD_COM_CODEX=1 sh
```

Sem nenhum swap na máquina, o instalador liga um swap comprimido em memória (zram: metade da memória, até 8 GB). Se o
kernel não tiver zram, ele usa um arquivo de swap de 4 GB no disco. O serviço vem com `OOMPolicy=continue`: quando a
memória acaba, cai só o processo que o Linux escolher, não o motor inteiro (ADR-097, fase 0b). Para atualizar uma VM
que já tem o motor, rode o mesmo `curl`.

Com `Delegate=yes` na unidade (ADR-097, fase 2), cada turno roda no seu grupo de controle (cgroup v2), em
`/sys/fs/cgroup/system.slice/nod-motor.service/turno-<id>`. O teto de memória de cada task é a máquina menos 1,5 GB, com
até 2 GB de swap, e o peso de processador é o mesmo para todas. Uma task que passa disso perde um processo dela, não os
das outras. O motor fica em `…/motor`, com peso maior, para seguir respondendo. O log `grupos_da_maquina_ligados` diz
que a repartição ligou; `grupos_da_maquina_desligados` diz por que não (sem cgroup v2 ou sem a delegação, por exemplo
num motor instalado antes da fase 2). Desligada, tudo roda como antes.

Os comandos pesados dos bots (testes, `tsc`, builds) fazem fila pela memória da máquina (ADR-097, fase 1b): quando não
cabe, o comando espera a vez dentro do terminal do bot, e os outros bots seguem. O estado fica em
`~/.local/share/nod-motor/executor/vaga` do usuário `nod`: quem tem a vez (`com-a-vez/`), quem espera (`espera/`) e o
pico de memória de cada comando por repositório (`historico.json`). Para desligar a fila, ponha
`Environment=NOD_FILA_DO_FORNO=0` na unidade `nod-motor` e reinicie o serviço.

No fim ele mostra um código (ex.: `K7QM-4F2X`) e um link. Abra o Nod (no Mac ou no navegador) em **Seu espaço ›
Máquinas › Conectar uma máquina**, digite o código e confirme. O terminal diz "Conectada como <nome>".

## 3. Entrar nas IAs (na VM)

```bash
nod-motor entrar claude    # o Claude Code mostra um link: abra em outro aparelho e cole o código de volta
nod-motor entrar codex     # opcional
nod-motor entrar github    # opcional (para o bot usar gh)
nod-motor estado           # o servidor conectado e o estado de cada IA
```

O login é seu, direto com o fornecedor. O Nod não vê a senha nem a chave. Com o serviço ainda sem IA pronta, ele percebe
o login sozinho em segundos e a tela do Nod marca a IA como pronta. Se você entrar numa segunda IA com o motor já
trabalhando, ela passa a valer no próximo `sudo systemctl restart nod-motor` (que interrompe o que estiver rodando).

## 4. Escolher onde cada bot trabalha

Em **Máquinas**: marque os bots que vão para a VM no último passo do "Conectar", ou depois em "Onde cada bot trabalha".
"Bot sem escolha" define onde trabalha bot novo.

## 5. O que conferir

- Mande uma mensagem a um bot preso à VM: com o modo dev ligado (⌘⇧D), a faixa embaixo da resposta e o Raio-X mostram
  "rodou em" a VM (desde 2026-10-18 a etiqueta não fica mais no balão, ADR-114, emenda do PR 6), e o bot diz que está na
  máquina Linux.
- Feche o app do Mac: o bot da VM continua respondendo pelo navegador.
- Pare o serviço na VM (`sudo systemctl stop nod-motor`) e mande uma mensagem: a linha da fila diz "<vm> não responde
  desde HH:MM" e oferece "Rodar em <Mac> desta vez".
- `journalctl -u nod-motor -f` mostra o log do motor.

## Com o Nod no seu Mac (modo local, o diário)

**O que isso resolve, em uma frase:** usar o computador mais forte de onde você estiver — o Nod continua no seu Mac e
o trabalho pesado roda noutra máquina sua.

O Nod só atende a quem está no seu próprio Mac: ele não fica aberto na internet
([ADR-092](adr/adr-092-motor-remoto-com-o-servidor-no-mac.md)). Para a outra máquina chegar até ele há dois caminhos.
O primeiro não pede nenhum comando no Mac, e é o que a tela oferece primeiro.

### O que você precisa

- As duas máquinas ligadas: o Mac com o Nod aberto e a máquina que vai trabalhar.
- Uma conta de [Tailscale](https://tailscale.com/download), a mesma nas duas máquinas. É grátis para uso pessoal.
- A máquina que vai trabalhar pode ser Linux (Debian ou Ubuntu) ou Windows.

### O caminho de sempre: pela sua tailnet

Tailnet é a rede privada que o Tailscale monta entre os seus aparelhos. Quem não está na sua conta não enxerga nada
dela, e nenhuma porta sua fica aberta na internet.

1. Instale o [Tailscale](https://tailscale.com/download) nas duas máquinas e entre com a mesma conta nas duas.
   **Deu certo quando:** o app do Tailscale lista as duas máquinas como conectadas.
2. No Nod, vá em **Máquinas › Conectar uma máquina**. No primeiro passo, *Instalar*, um cartão diz em que pé está o
   Tailscale nesta máquina; com ela conectada, clique em **Pôr o nod na minha tailnet**.
   **Deu certo quando:** o cartão passa a dizer que o Nod *está* na sua tailnet e mostra, logo abaixo, os comandos
   prontos para copiar.
3. Copie o comando que o cartão mostra e rode na máquina que vai trabalhar: no Linux, no Terminal dela; no Windows, no
   PowerShell (o Nod mostra os dois). É uma linha só, que instala o Nod lá.
   **Deu certo quando:** a instalação termina mostrando um código curto, de letras e números.
4. Volte ao Nod, no passo *Digitar o código*, e digite esse código.
   **Deu certo quando:** aparece a tela de confirmação, com o nome da máquina.
5. Confira o nome e clique em **Conectar**.
   **Deu certo quando:** o terminal da máquina diz `✓ Conectada como <nome>` e ela aparece na lista de **Máquinas**.
6. Entre nas suas contas de IA **naquela** máquina — é lá que o bot vai rodar. Os comandos estão em
   [Entrar nas IAs](#3-entrar-nas-ias-na-vm), mais acima neste guia.
   **Deu certo quando:** em **Máquinas**, a IA aparece como pronta.

Para desfazer, use **Tirar o nod da minha tailnet**, no mesmo cartão. Isso limpa a configuração de publicação do
Tailscale desta máquina inteira, não só a parte do Nod — por isso, quando já existe outra coisa publicada ali, o Nod
se recusa a mexer e avisa.

### O Tailscale no celular

O Tailscale é o mesmo app em todo aparelho, e no celular é onde digitar endereço cansa mais. Aponte a câmera:

<img src="img/qr-tailscale.svg" alt="QR code para baixar o Tailscale no celular" width="160" height="160"> Ou baixe direto: [iOS](https://tailscale.com/download/ios) · [Android](https://tailscale.com/download/android).

Uma ressalva honesta: o endereço que o Nod publica na sua tailnet serve só o que a máquina que trabalha precisa. Abrir
esse endereço no celular não mostra a tela do Nod — no celular, o Nod continua sendo a mesma web de sempre
([ADR-094](adr/adr-094-celular-e-a-mesma-web-instalavel.md)), no endereço que você já usa.

### Quando não dá

- **A máquina está desligada ou sem rede.** Os bots presos a ela ficam "sem contato" e esperam; em **Máquinas** você
  pode movê-los para "Este Mac".
- **A conta de IA não está nela.** A conta escolhida precisa estar na máquina que roda o bot
  ([ADR-102](adr/adr-102-contas-da-pessoa-em-todas-as-maquinas.md), emenda NOD-268). Entrar no Claude ou no Codex aqui
  no seu Mac não vale para a outra máquina: o login é feito lá, pelo passo 6.
- **Alguém administra a sua tailnet** (conta da empresa, por exemplo). Pode ser preciso liberar a publicação uma vez; o
  cartão mostra o link quando o Tailscale manda.
- **O Tailscale não está instalado ou não está conectado** numa das duas. O cartão diz qual é o caso e o que fazer.

### O outro caminho: um túnel SSH (só Linux)

<details>
<summary>Era o único caminho antes da tailnet, e ainda serve quando a máquina não pode ter Tailscale.</summary>

Um túnel SSH é uma ligação que você abre do Mac até a outra máquina e deixa aberta; enquanto ela está de pé, a máquina
enxerga o Nod do seu Mac. Só funciona onde a sua conexão alcança a máquina (uma VM de nuvem, por exemplo) e só no
Linux: o instalador do Windows ([ADR-151](adr/adr-151-instalador-do-motor-no-windows.md)) precisa de um endereço
`https`, que só a tailnet dá.

1. No Mac, no Terminal, abra o túnel e deixe a janela aberta:
   ```bash
   ssh -N -o ServerAliveInterval=15 -R 127.0.0.1:8888:127.0.0.1:8888 voce@sua-vm
   # numa VM do GCP: gcloud compute ssh <vm> --zone <zona> --tunnel-through-iap -- -N -R 127.0.0.1:8888:127.0.0.1:8888
   ```
   **Deu certo quando:** o comando fica aberto, sem devolver o prompt, e sem mensagem de erro.
2. No Terminal da VM: `curl -fsSL http://127.0.0.1:8888/api/motor/instalar | sh`.
   **Deu certo quando:** a instalação termina mostrando o código.
3. Digite e confirme o código em **Máquinas**, como nos passos 4 e 5 acima.
   **Deu certo quando:** a VM aparece na lista. Uma VM já pareada com outro Nod troca de servidor com
   `sudo nod-motor parear http://127.0.0.1:8888`.

Se o túnel cair, a máquina fica "sem contato" até você abri-lo de novo.

</details>

### O que muda em relação ao compartilhado

- **Bot sem escolha roda neste Mac** ("Este Mac" em **Máquinas**). A outra máquina só pega os bots escolhidos para ela,
  porque os arquivos dos demais estão no Mac.
- **O turno da outra máquina não retoma sessão.** Ele recebe o histórico recente, e a sessão da conversa continua a do
  Mac.
- **Se a conexão cair, a máquina fica "sem contato".** Os bots dela esperam, ou você os põe em "Este Mac".

## Atualizar e desligar

- Atualizar: rode o mesmo `curl … | sh`. Ele troca os arquivos e mantém a conexão e os logins. Com o motor já rodando,
  a versão nova só vale depois de `sudo systemctl restart nod-motor`. Desde a ADR-131 o reinício não derruba as tasks:
  elas voltam para a fila na hora e continuam da mesma sessão. Normalmente nada disso é preciso: o motor se atualiza
  sozinho (ADR-100).
- Atualizar a IA (NOD-9, definido em 2026-10-23): o motor atualiza sozinho o Claude Code e o Codex que ficarem abaixo
  da versão que o nod precisa, quando a IA não tem turno rodando. Para pedir na hora: `nod-motor atualizar-ia claude`
  (ou `codex`), como o usuário `nod`: `sudo -u nod nod-motor atualizar-ia claude`. Ele espera os turnos daquela IA,
  mostra o andamento e sai com 0 quando terminou. Também dá para pedir pela tela (o **Atualizar** no login que falhou
  por IA desatualizada). Sem sudo: a IA é reinstalada por cima em `~/.local` com o npm do motor. No máximo 3 pedidos
  por hora por IA. Se a IA vem de `NOD_CLAUDE_BIN`/`NOD_CODEX_BIN`, o nod não mexe nela.
- Desconectar: em **Máquinas**, cancele a chave da VM. Os bots presos a ela voltam a rodar em qualquer máquina.
- Remover da VM: `sudo systemctl disable --now nod-motor` e apague `/opt/nod-motor` e o usuário `nod`.

## Problemas conhecidos

- **O pareamento venceu:** o código vale 10 min. Rode `nod-motor parear https://<seu-nod>`.
- **"Chave não vale mais":** a chave foi cancelada (o motor só desiste depois de três recusas seguidas, a 1 min uma da
  outra). Rode `nod-motor parear https://<seu-nod>` e mova os bots para a máquina nova em Máquinas.
- **Segurança:** a chave do motor, o login do Claude Code (`~/.claude/.credentials.json`) e o do Codex
  (`~/.codex/auth.json`) contam como credenciais para o terminal do bot: ele não os lê sem você aprovar.
- **"O servidor pede um motor mais novo":** rode o `curl … | sh` de novo.
