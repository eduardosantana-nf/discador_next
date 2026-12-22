// Roda amd.js + app.js reais com relógio virtual e um webphone Sonax falso.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const codigo = ['amd.js', 'app.js']
  .map((f) => fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'))
  .join('\n');

// roteiro(tMs): { som, evento } da chamada, com t desde o clique em Ligar
function simular({ contatos, roteiro, duracaoMs, acoes = {}, webphoneOk = true, terminaAoDesligar = true }) {
  let agora = 0;
  let tarefas = [];
  let seq = 0;
  const agendar = (fn, ms, cada) => tarefas.push({ id: ++seq, fn, em: agora + (ms || 0), cada }) && seq;
  const cancelar = (id) => { tarefas = tarefas.filter((t) => t.id !== id); };
  const discagens = [];
  let desligamentos = 0;
  let sessao = null;
  let inicioChamada = 0;
  let stream = null;

  const elementos = {};
  const el = (id) => (elementos[id] ??= {
    value: id === 'limiteCaixaPostal' ? '2.5' : '',
    style: {}, classList: { add() {}, remove() {} }, addEventListener() {}, appendChild() {}, remove() {}
  });

  const win = {
    console: { log() {}, warn() {}, error() {} },
    Date: { now: () => agora },
    setTimeout: (fn, ms) => agendar(fn, ms),
    clearTimeout: cancelar,
    Blob: class {},
    URL: { createObjectURL: () => '', revokeObjectURL() {} },
    Worker: class {
      constructor() { this.id = agendar(() => this.onmessage?.(), 50, 50); }
      terminate() { cancelar(this.id); }
    },
    AudioContext: class {
      resume() {}
      close() {}
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() {
        return { getFloatTimeDomainData: (b) => b.fill(sessao && roteiro(agora - inicioChamada).som ? 0.21 : 0) };
      }
    },
    CustomEvent: class { constructor(tipo, o) { this.detail = o.detail; } },
    localStorage: { removeItem() {} },
    navigator: { mediaDevices: { getUserMedia: () => new Promise(() => {}) } },
    fetch: () => new Promise(() => {}),
    document: {
      getElementById: (id) => (id === 'audio_remote' ? { srcObject: stream } : el(id)),
      querySelectorAll: () => [], addEventListener() {}, createElement: () => ({ remove() {} })
    },
    addEventListener() {},
    activeCall: null,
    stack: null
  };
  win.window = win;

  const disparar = (s, tipo) => {
    if (s.encerrada) return;
    if (tipo === 'terminated') {
      s.encerrada = true;
      stream = null;
      win.activeCall = null;
      sessao = null;
    }
    (s.ouvintes[tipo] || []).forEach((f) => f());
  };
  win.dispatchEvent = (e) => {
    if (!webphoneOk) return;
    agendar(() => {
      assert.ok(!sessao, 'discou por cima de uma chamada ativa');
      discagens.push({ numero: e.detail.numero, em: agora });
      const s = { ouvintes: {}, on(t, f) { (this.ouvintes[t] ??= []).push(f); } };
      sessao = s;
      inicioChamada = agora;
      win.stack = { eventSession: s };
      win.activeCall = {};
      stream = { getAudioTracks: () => [{ readyState: 'live' }] };
      const id = agendar(() => {
        const { evento } = roteiro(agora - inicioChamada);
        if (sessao !== s) return cancelar(id);
        if (evento && s.ultimo !== evento) disparar(s, (s.ultimo = evento));
      }, 50, 50);
    }, 300);
  };
  win.finishCall = () => {
    desligamentos++;
    const s = sessao;
    win.activeCall = null; // o widget zera antes de o SIP terminar
    if (s && terminaAoDesligar) agendar(() => disparar(s, 'terminated'), 300);
  };

  vm.createContext(win);
  vm.runInContext(codigo, win);
  win.lista = contatos.map((telefone, i) => ({ id: i + 1, nome: `C${i + 1}`, telefone, detalhe: '', status: 'pendente' }));
  vm.runInContext('contatos = lista; iniciarFila();', win);
  for (const [em, cmd] of Object.entries(acoes)) agendar(() => vm.runInContext(cmd, win), Number(em));

  while (agora < duracaoMs) {
    const prox = tarefas.filter((t) => t.em <= duracaoMs).sort((a, b) => a.em - b.em || a.id - b.id)[0];
    if (!prox) break;
    agora = prox.em;
    if (prox.cada) prox.em += prox.cada;
    else cancelar(prox.id);
    prox.fn();
  }
  return {
    contatos: win.lista, discagens, desligamentos,
    relogiosAtivos: tarefas.filter((t) => t.cada && !sessao).length,
    rodando: vm.runInContext('rodando', win)
  };
}

const entre = (t, a, b) => t >= a && t < b;
const status = (r) => r.contatos.map((c) => c.status);
let r;

// Log real de 22/12: toca aos 4,8s, cliente recusa, a central tocaria de novo aos 30,3s na mesma chamada
r = simular({ contatos: ['1'], duracaoMs: 120000, roteiro: (t) => ({ som: entre(t, 4500, 5500) || entre(t, 30000, 31000) }) });
assert.deepStrictEqual(status(r), ['nao_atendeu']);
assert.strictEqual(r.discagens.length, 1);
assert.strictEqual(r.desligamentos, 1);
assert.strictEqual(r.relogiosAtivos, 0);
assert.match(r.contatos[0].detalhe, /tocou 22\.\ds sem resposta/);

// Log real: só começou a tocar aos 18s. O tempo conta do primeiro toque, então dá para atender aos 38s
const tardio = (t) => t >= 18000 && (t - 18000) % 5000 < 1000;
r = simular({ contatos: ['1'], duracaoMs: 90000, roteiro: (t) => ({ som: t < 38000 ? tardio(t) : entre(t, 38500, 39000), evento: t > 38000 ? 'connected' : null }) });
assert.deepStrictEqual(status(r), ['atendido']);
r = simular({ contatos: ['1'], duracaoMs: 90000, roteiro: (t) => ({ som: tardio(t) }) });
assert.match(r.contatos[0].detalhe, /tocou 22/);

// Nunca tocou
r = simular({ contatos: ['1'], duracaoMs: 90000, roteiro: () => ({ som: false }) });
assert.match(r.contatos[0].detalhe, /não chegou a tocar em 45/);

// Encerrou enquanto chamava: avança uma vez só, sem religar para o mesmo contato
r = simular({ contatos: ['1', '2'], duracaoMs: 14000, roteiro: (t) => ({ som: t % 5000 < 1000, evento: t > 8000 ? 'terminated' : null }) });
assert.deepStrictEqual(r.discagens.map((d) => d.numero), ['1', '2']);
assert.deepStrictEqual(status(r), ['nao_atendeu', 'discando']);

// Gravação tocando antes de atender
r = simular({ contatos: ['1'], duracaoMs: 60000, roteiro: (t) => ({ som: t % 5000 < 1000 && t < 10000 || t > 12000 }) });
assert.match(r.contatos[0].detalhe, /^Caixa postal/);
assert.strictEqual(r.desligamentos, 1);

// Gravação tocando depois de atender
r = simular({ contatos: ['1'], duracaoMs: 60000, roteiro: (t) => ({ som: t > 8200, evento: t > 8000 ? 'connected' : null }) });
assert.match(r.contatos[0].detalhe, /^Caixa postal/);
assert.deepStrictEqual(status(r), ['nao_atendeu']);

// Log real de 22/12 (caixa postal que só dá bipe): toques em 9,7s e 14,7s, bipe em 17s, conecta em 19,2s e fica muda
const toques = (t) => entre(t, 9700, 10700) || entre(t, 14700, 15700);
r = simular({ contatos: ['1'], duracaoMs: 60000, roteiro: (t) => ({ som: toques(t) || entre(t, 17000, 18000), evento: t > 19200 ? 'connected' : null }) });
assert.match(r.contatos[0].detalhe, /^Caixa postal \(bipe/);

// Outro log real do mesmo número: terceiro som esticado, conecta e dá um estalo de 0,1s que passava por "alô"
for (const pausa of [100, 250, 400]) {
  const som = (t) => entre(t, 4000, 5200) || entre(t, 9000, 10200) || entre(t, 13700, 14200) || entre(t, 14200 + pausa, 15200 + pausa);
  r = simular({ contatos: ['1'], duracaoMs: 60000, roteiro: (t) => ({ som: som(t) || entre(t, 15800, 15900), evento: t >= 15800 ? 'connected' : null }) });
  assert.match(r.contatos[0].detalhe, /^Caixa postal \(bipe/, `pausa ${pausa}`);
}

// Mesmo com som estranho antes, quem fala é pessoa ("oi" de 0,25s)
r = simular({ contatos: ['1'], duracaoMs: 60000, roteiro: (t) => ({ som: toques(t) || entre(t, 17000, 18000) || entre(t, 20000, 20250), evento: t > 19200 ? 'connected' : null }) });
assert.deepStrictEqual(status(r), ['atendido']);

// Atendeu e demorou a falar, sem bipe antes: na dúvida é pessoa
r = simular({ contatos: ['1'], duracaoMs: 60000, roteiro: (t) => ({ som: toques(t), evento: t > 17000 ? 'connected' : null }) });
assert.deepStrictEqual(status(r), ['atendido']);

// Pessoa: "alô?" e silêncio. Fila pausa e a chamada segue de pé além do limite de toque
r = simular({ contatos: ['1', '2'], duracaoMs: 60000, roteiro: (t) => ({ som: entre(t, 8300, 8900), evento: t > 8000 ? 'connected' : null }) });
assert.deepStrictEqual(status(r), ['atendido', 'pendente']);
assert.strictEqual(r.desligamentos, 0);
assert.strictEqual(r.rodando, false);

// Pausou enquanto chamava e a pessoa atendeu: não pode derrubar
r = simular({ contatos: ['1'], duracaoMs: 60000, acoes: { 5000: 'pausarFila()' }, roteiro: (t) => ({ som: entre(t, 8300, 8900), evento: t > 8000 ? 'connected' : null }) });
assert.deepStrictEqual(status(r), ['atendido']);
assert.strictEqual(r.desligamentos, 0);

// Próximo no meio da chamada: desliga antes de discar o seguinte (o assert de dispatchEvent garante)
r = simular({ contatos: ['1', '2'], duracaoMs: 12000, acoes: { 6000: 'pularProximo()', 6100: 'iniciarFila()' }, roteiro: () => ({ som: false }) });
assert.deepStrictEqual(r.discagens.map((d) => d.numero), ['1', '2']);
assert.deepStrictEqual(status(r), ['pulado', 'discando']);

// Webphone fora do ar: pausa e devolve o contato, sem queimar a lista
r = simular({ contatos: ['1', '2'], duracaoMs: 60000, webphoneOk: false, roteiro: () => ({}) });
assert.deepStrictEqual(status(r), ['pendente', 'pendente']);
assert.strictEqual(r.rodando, false);

// Webphone não confirma o fim: pausa em vez de ligar por cima
r = simular({ contatos: ['1', '2'], duracaoMs: 60000, terminaAoDesligar: false, roteiro: (t) => ({ som: t % 5000 < 1000 }) });
assert.strictEqual(r.discagens.length, 1);
assert.strictEqual(r.rodando, false);

console.log('fila ok');
