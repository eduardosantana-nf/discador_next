// Descarte de caixa postal pelo volume do áudio do cliente (mesma ideia do AMD do Asterisk).
// Pessoa: "alô?" curto e fica em silêncio esperando. Caixa postal: operadora fala sem parar.
const AMD_FRAME_MS = 50;
const AMD_LIMIAR_FALA = 0.02; // RMS do áudio (0 a 1)
const AMD_PAUSA_MAX_MS = 300; // pausa entre palavras que ainda conta como fala contínua
const AMD_SILENCIO_HUMANO_MS = 700; // falou e calou isso tudo -> pessoa esperando resposta

// niveis: RMS de cada frame desde o atendimento. Devolve 'HUMANO', 'CAIXA_POSTAL' ou null (indefinido).
function classificarAmd(niveis, falaContinuaMs) {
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
      if (falou && silencio >= AMD_SILENCIO_HUMANO_MS) return 'HUMANO';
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
      this.addEventListener('track', (e) => {
        if (e.track.kind === 'audio') streamRemotoWebphone = e.streams[0] || new MediaStream([e.track]);
      });
    }
  };
}

async function detectarCaixaPostal(falaContinuaMs) {
  const stream =
    streamRemotoWebphone ||
    [...document.querySelectorAll('audio, video')]
      .map((el) => el.srcObject)
      .find((s) => s && s.getAudioTracks && s.getAudioTracks().length);
  if (!stream) return { resultado: 'HUMANO', motivo: 'sem áudio do webphone' };

  const janelaMs = Math.max(4000, falaContinuaMs + 1500);
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const niveis = [];
    const inicio = Date.now();

    const resultado = await new Promise((resolve) => {
      const id = setInterval(() => {
        analyser.getFloatTimeDomainData(buf);
        let soma = 0;
        for (const v of buf) soma += v * v;
        niveis.push(Math.sqrt(soma / buf.length));
        const r = classificarAmd(niveis, falaContinuaMs);
        if (r || niveis.length * AMD_FRAME_MS >= janelaMs) {
          clearInterval(id);
          resolve(r || 'HUMANO'); // na dúvida não desliga
        }
      }, AMD_FRAME_MS);
    });

    const seg = ((Date.now() - inicio) / 1000).toFixed(1);
    return { resultado, motivo: `detectado em ${seg}s` };
  } catch (err) {
    return { resultado: 'HUMANO', motivo: `erro no detector: ${err.message}` };
  } finally {
    ctx.close();
  }
}

if (typeof module !== 'undefined') module.exports = { classificarAmd, AMD_FRAME_MS };
