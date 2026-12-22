// Descarte de caixa postal pelo volume do áudio do cliente (mesma ideia do AMD do Asterisk).
// Pessoa: "alô?" curto e fica em silêncio esperando. Caixa postal: operadora fala sem parar.
// A operadora costuma tocar a mensagem ANTES de atender (só atende no bipe), por isso ouvimos desde a discagem.
const AMD_FRAME_MS = 50;
const AMD_LIMIAR_FALA = 0.02; // RMS do áudio (0 a 1)
const AMD_PAUSA_MAX_MS = 300; // pausa entre palavras que ainda conta como fala contínua
const AMD_SILENCIO_HUMANO_MS = 700; // falou e calou isso tudo -> pessoa esperando resposta
const AMD_MAX_CHAMANDO_MS = 60000;

// niveis: RMS de cada frame. Devolve 'HUMANO', 'CAIXA_POSTAL' ou null (indefinido).
// soCaixaPostal: antes de atender o toque de chamada (1s on / 4s off) pareceria "alô" curto, então só vale a gravação.
function classificarAmd(niveis, falaContinuaMs, soCaixaPostal = false) {
  let fala = 0;
  let silencio = 0;
  let falou = false;
  for (const rms of niveis) {
    if (rms >= AMD_LIMIAR_FALA) {
      fala = silencio > AMD_PAUSA_MAX_MS ? 0 : fala + silencio;
      fala += AMD_FRAME_MS;
      silencio = 0;
      falou = true;
      if (fala >= falaContinuaMs) return 'CAIXA_POSTAL';
    } else {
      silencio += AMD_FRAME_MS;
      if (!soCaixaPostal && falou && silencio >= AMD_SILENCIO_HUMANO_MS) return 'HUMANO';
    }
  }
  return null;
}

let streamRemotoWebphone = null;

if (typeof window !== 'undefined' && window.RTCPeerConnection) {
  // Precisa carregar antes do widget Sonax para pegar o áudio que chega do cliente
  const PCOriginal = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends PCOriginal {
    constructor(...args) {
      super(...args);
      streamRemotoWebphone = null; // chamada nova: não reaproveita o áudio da anterior
      this.addEventListener('track', (e) => {
        if (e.track.kind === 'audio') streamRemotoWebphone = e.streams[0] || new MediaStream([e.track]);
      });
    }
  };
}

// Chamar logo após discar. aoDecidir({ resultado, motivo }) é chamado uma vez.
// Devolve { atendeu(), parar() }: atendeu() quando o webphone conectar.
function ouvirChamada(falaContinuaMs, aoDecidir) {
  const inicio = Date.now();
  let ctx = null;
  let analyser = null;
  let buf = null;
  let atendeuEm = 0;
  let idxAtendeu = 0;
  const niveis = [];
  const janelaMs = Math.max(4000, falaContinuaMs + 1500);
  const seg = (ms) => (ms / 1000).toFixed(1);

  const parar = () => {
    clearInterval(id);
    if (ctx) ctx.close();
  };
  const fim = (resultado, motivo) => {
    parar();
    console.log(`[AMD] ${resultado} - ${motivo}`);
    aoDecidir({ resultado, motivo });
  };

  const id = setInterval(() => {
    try {
      if (!analyser) {
        if (!streamRemotoWebphone) {
          if (atendeuEm && Date.now() - atendeuEm > 1000) fim('HUMANO', 'sem áudio do webphone');
          else if (Date.now() - inicio > AMD_MAX_CHAMANDO_MS) parar();
          return;
        }
        ctx = new AudioContext();
        ctx.resume();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(streamRemotoWebphone).connect(analyser);
        buf = new Float32Array(analyser.fftSize);
        console.log(`[AMD] áudio do cliente capturado (${atendeuEm ? 'depois' : 'antes'} de atender)`);
      }

      analyser.getFloatTimeDomainData(buf);
      let soma = 0;
      for (const v of buf) soma += v * v;
      const rms = Math.sqrt(soma / buf.length);
      niveis.push(rms);

      const fase = atendeuEm ? 'atendida' : 'chamando';
      if (niveis.length % 5 === 0) console.log(`[AMD] ${fase} ${seg(Date.now() - inicio)}s rms=${rms.toFixed(3)}`);

      if (!atendeuEm) {
        if (classificarAmd(niveis, falaContinuaMs, true) === 'CAIXA_POSTAL') {
          fim('CAIXA_POSTAL', `mensagem antes de atender, ${seg(Date.now() - inicio)}s`);
        } else if (Date.now() - inicio > AMD_MAX_CHAMANDO_MS) {
          parar();
        }
        return;
      }

      const r = classificarAmd(niveis.slice(idxAtendeu), falaContinuaMs);
      const decorrido = Date.now() - atendeuEm;
      if (r || decorrido >= janelaMs) fim(r || 'HUMANO', `detectado em ${seg(decorrido)}s`); // na dúvida não desliga
    } catch (err) {
      fim('HUMANO', `erro no detector: ${err.message}`);
    }
  }, AMD_FRAME_MS);

  return {
    atendeu() {
      atendeuEm = Date.now();
      idxAtendeu = niveis.length;
    },
    parar
  };
}

if (typeof module !== 'undefined') module.exports = { classificarAmd, AMD_FRAME_MS };
