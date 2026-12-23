// Descarte de caixa postal pelo volume do áudio do cliente (mesma ideia do AMD do Asterisk).
// Pessoa: "alô?" curto e fica em silêncio esperando. Caixa postal: operadora fala sem parar.
// A operadora costuma tocar a mensagem ANTES de atender (só atende no bipe), por isso ouvimos desde a discagem.
const AMD_FRAME_MS = 50;
const AMD_LIMIAR_FALA = 0.02; // RMS do áudio (0 a 1)
const AMD_PAUSA_MAX_MS = 300; // pausa entre palavras que ainda conta como fala contínua
const AMD_FALA_MIN_MS = 200; // menos que isso é estalo da conexão, não "alô"
const AMD_SILENCIO_HUMANO_MS = 1600; // falou e calou isso tudo -> pessoa esperando resposta
// Tempo tocando sem ninguém atender, contado do primeiro toque (a operadora pode levar 15s ou mais para começar a tocar).
// A central da Sonax liga de novo para o cliente ~25s depois do primeiro toque, então precisa ficar abaixo disso.
const AMD_MAX_TOCANDO_MS = 22000;
const AMD_MAX_SEM_TOQUE_MS = 45000; // discou e nem chegou a tocar
const AMD_MAX_INICIO_MS = 5000; // webphone nem começou a discar

// niveis: RMS de cada frame. Devolve 'HUMANO', 'CAIXA_POSTAL' ou null (indefinido).
// soCaixaPostal: antes de atender o toque de chamada (1s on / 4s off) pareceria "alô" curto, então só vale a gravação.
function classificarAmd(niveis, falaContinuaMs, soCaixaPostal = false) {
  let fala = 0;
  let silencio = 0;
  let voz = 0;
  let falou = false;
  for (const rms of niveis) {
    if (rms >= AMD_LIMIAR_FALA) {
      if (silencio > AMD_PAUSA_MAX_MS) fala = voz = 0;
      else fala += silencio;
      fala += AMD_FRAME_MS;
      voz += AMD_FRAME_MS;
      silencio = 0;
      if (voz >= AMD_FALA_MIN_MS) falou = true;
      if (fala >= falaContinuaMs) return 'CAIXA_POSTAL';
    } else {
      silencio += AMD_FRAME_MS;
      if (!soCaixaPostal && falou && silencio >= AMD_SILENCIO_HUMANO_MS) return 'HUMANO';
    }
  }
  return null;
}

// O toque de chamada dura 1s e repete a cada 5s. Som mais longo ou que volta antes é o bipe da caixa postal.
function temBipeForaDoToque(niveis) {
  let som = 0;
  let silencio = Infinity;
  for (const rms of niveis) {
    if (rms < AMD_LIMIAR_FALA) {
      silencio += AMD_FRAME_MS;
      continue;
    }
    if (silencio <= AMD_PAUSA_MAX_MS) som += silencio;
    else if (silencio < 2000) return true;
    else som = 0;
    som += AMD_FRAME_MS;
    silencio = 0;
    if (som > 1400) return true;
  }
  return false;
}

// O SIPml do widget Sonax põe o áudio do cliente no <audio id="audio_remote">.
// Track encerrada = sobra da chamada anterior.
function audioDoCliente() {
  const s = document.getElementById('audio_remote')?.srcObject;
  return s && s.getAudioTracks().some((t) => t.readyState === 'live') ? s : null;
}

// true entre o início da chamada no widget e o 'terminated' do SIP
let chamadaViva = false;

// Repete o CANCEL de uma chamada que ainda não foi atendida (API interna do SIPml, usado pelo widget)
function reenviarCancelamento() {
  const pilha = window.stack;
  const dialogo = pilha?.oSipStack?.o_stack?.o_layer_dialog?.find_by_ss(pilha.callSession?.o_session);
  if (dialogo && dialogo.e_state !== tsip_dialog_state_e.ESTABLISHED) dialogo.send_cancel();
}

// Registra no console só o andamento da chamada: método ou resposta, sem número nem credencial
if (typeof WebSocket !== 'undefined') {
  const enviar = WebSocket.prototype.send;
  const acompanhados = new WeakSet();
  const registrar = (seta, dados) => {
    if (typeof dados !== 'string') return;
    const metodo = dados.match(/^CSeq:\s*\d+\s+(INVITE|CANCEL|BYE)/im)?.[1];
    if (!metodo) return;
    const resposta = dados.match(/^SIP\/2\.0 (\d{3}[^\r\n]*)/)?.[1];
    console.log(`[SIP] ${seta} ${resposta ? `${resposta} (${metodo})` : metodo}`);
  };
  WebSocket.prototype.send = function (dados) {
    if (!acompanhados.has(this)) {
      acompanhados.add(this);
      this.addEventListener('message', (e) => registrar('<-', e.data));
    }
    registrar('->', dados);
    return enviar.call(this, dados);
  };
}

// Chamar logo após discar. aoDecidir({ resultado, motivo }) é chamado uma única vez, com resultado:
// HUMANO, CAIXA_POSTAL, NAO_ATENDEU (tempo esgotado), ENCERRADA (desligou/recusou) ou NAO_DISCOU.
function ouvirChamada(falaContinuaMs, aoDecidir) {
  const inicio = Date.now();
  const janelaMs = Math.max(4000, falaContinuaMs + 1500);
  const niveis = [];
  const seg = (ms) => (ms / 1000).toFixed(1);
  let sessao = null;
  let ctx = null;
  let analyser = null;
  let buf = null;
  let semAudio = false;
  let tocouEm = 0;
  let atendeuEm = 0;
  let idxAtendeu = 0;
  let acabou = false;

  // Worker porque o setInterval da página cai para 1x/s quando a aba fica em segundo plano
  const urlRelogio = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${AMD_FRAME_MS})`]));
  const relogio = new Worker(urlRelogio);
  URL.revokeObjectURL(urlRelogio);

  const parar = () => {
    if (acabou) return;
    acabou = true;
    relogio.terminate();
    if (ctx) ctx.close();
  };
  const fim = (resultado, motivo) => {
    if (acabou) return;
    parar();
    // Um caractere a cada 0,25s: # som, . silêncio
    const som = niveis.filter((_, i) => i % 5 === 0).map((r) => (r >= AMD_LIMIAR_FALA ? '#' : '.')).join('');
    console.log(`[AMD] ${resultado} - ${motivo} | som: ${som || 'nenhum áudio recebido'}`);
    aoDecidir({ resultado, motivo });
  };

  function acompanharSessao() {
    // stack e activeCall são globais do main.js do widget; eventSession é nova a cada chamada
    if (sessao || !window.activeCall || !window.stack?.eventSession) return;
    sessao = window.stack.eventSession;
    chamadaViva = true;
    sessao.on('connected', () => {
      if (atendeuEm) return;
      atendeuEm = Date.now();
      idxAtendeu = niveis.length;
      if (!acabou) console.log(`[AMD] conectou em ${seg(atendeuEm - inicio)}s`);
    });
    sessao.on('terminated', () => {
      chamadaViva = false;
      fim('ENCERRADA', `encerrada em ${seg(Date.now() - inicio)}s`);
    });
  }

  function medirVolume() {
    if (semAudio) return;
    try {
      if (!analyser) {
        const stream = audioDoCliente();
        if (!stream) return;
        ctx = new AudioContext();
        ctx.resume();
        const novo = ctx.createAnalyser();
        novo.fftSize = 2048;
        ctx.createMediaStreamSource(stream).connect(novo);
        buf = new Float32Array(novo.fftSize);
        analyser = novo;
      }
      analyser.getFloatTimeDomainData(buf);
      let soma = 0;
      for (const v of buf) soma += v * v;
      const rms = Math.sqrt(soma / buf.length);
      niveis.push(rms);
      if (!tocouEm && rms >= AMD_LIMIAR_FALA) tocouEm = Date.now();
    } catch (err) {
      semAudio = true;
      console.warn('[AMD] sem leitura de áudio:', err.message);
    }
  }

  relogio.onmessage = () => {
    if (acabou) return;
    const decorrido = Date.now() - inicio;
    acompanharSessao();
    if (!sessao) {
      if (decorrido > AMD_MAX_INICIO_MS) fim('NAO_DISCOU', 'webphone não iniciou a chamada');
      return;
    }
    medirVolume();

    if (!atendeuEm) {
      if (classificarAmd(niveis, falaContinuaMs, true) === 'CAIXA_POSTAL') {
        fim('CAIXA_POSTAL', `gravação antes de atender, ${seg(decorrido)}s`);
      } else if (tocouEm && Date.now() - tocouEm > AMD_MAX_TOCANDO_MS) {
        fim('NAO_ATENDEU', `tocou ${seg(Date.now() - tocouEm)}s sem resposta`);
      } else if (!tocouEm && decorrido > AMD_MAX_SEM_TOQUE_MS) {
        fim('NAO_ATENDEU', `não chegou a tocar em ${seg(decorrido)}s`);
      }
      return;
    }

    const depois = niveis.slice(idxAtendeu);
    const antes = niveis.slice(0, idxAtendeu);
    const r = classificarAmd(depois, falaContinuaMs);
    const atendida = Date.now() - atendeuEm;

    // Se NÃO houve toque antes de conectar e o primeiro som pós-atendimento durou >= 1s seguido de silêncio -> operadora/caixa postal
    const semToquePrevio = !antes.some((rms) => rms >= AMD_LIMIAR_FALA);
    const falaPosMs = depois.filter((rms) => rms >= AMD_LIMIAR_FALA).length * AMD_FRAME_MS;
    if (r === 'HUMANO' && semToquePrevio && falaPosMs >= 1000) {
      fim('CAIXA_POSTAL', `gravação curta sem toque prévio (${seg(falaPosMs)}s)`);
      return;
    }

    const mudo = depois.length > 0 && falaPosMs < AMD_FALA_MIN_MS;
    if (!r && atendida >= janelaMs && mudo && temBipeForaDoToque(antes)) {
      fim('CAIXA_POSTAL', `bipe e silêncio, ${seg(atendida)}s`);
    } else if (r || atendida >= janelaMs) fim(r || 'HUMANO', `detectado em ${seg(atendida)}s`); // na dúvida não desliga // na dúvida não desliga
  };

  return { parar };
}

if (typeof module !== 'undefined') module.exports = { classificarAmd, ouvirChamada, AMD_FRAME_MS };
