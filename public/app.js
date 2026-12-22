const $ = (id) => document.getElementById(id);

let contatos = [];
let indiceAtual = -1;
let rodando = false;
let timerProximo = null;
let filtroAba = 'todos';
let tabAudioStream = null;
let iaAtiva = false;
let analisandoAtendimento = false;

window.ativarDetectorIA = async function () {
  const btn = $('btnDetectorIA');

  if (iaAtiva && tabAudioStream) {
    tabAudioStream.getTracks().forEach((t) => t.stop());
    tabAudioStream = null;
    iaAtiva = false;
    btn.textContent = 'Ativar Detector IA (Caixa Postal)';
    showToast('Detector IA desativado.', 'info');
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
      preferCurrentTab: true, // Abre já na aba do Discador
      selfBrowserSurface: 'include',
      systemAudio: 'exclude'
    });

    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      showToast('Marque a opção "Compartilhar áudio da aba" ao selecionar.', 'warning', 5000);
      return;
    }

    // Não precisamos do vídeo, só do áudio
    stream.getVideoTracks().forEach((t) => t.stop());
    tabAudioStream = new MediaStream(audioTracks);
    iaAtiva = true;
    btn.textContent = 'Detector IA: ATIVO ✓';
    showToast('Detector de Caixa Postal ativado!', 'success');

    audioTracks[0].addEventListener('ended', () => {
      iaAtiva = false;
      tabAudioStream = null;
      btn.textContent = 'Ativar Detector IA (Caixa Postal)';
    });
  } catch (err) {
    showToast('Permissão de áudio da aba cancelada.', 'warning');
  }
};

function desligarChamadaSonax() {
  // Tenta disparar evento de desligar ou clicar no botão vermelho dentro do widget
  window.dispatchEvent(new CustomEvent('sonax:hangup'));
  const activeBar = document.getElementById('active-call-minimized');
  const btnHangup = activeBar?.querySelector('button, .hangup, [onclick*="hang"], [onclick*="end"]');
  if (btnHangup) btnHangup.click();
}

function definirAudioWebphone(mutado) {
  document.querySelectorAll('audio, video').forEach((el) => {
    el.muted = mutado;
  });
}

async function analisarComIA() {
  if (!iaAtiva || !tabAudioStream) {
    marcarAtendido(true);
    if (contatos[indiceAtual]) {
      contatos[indiceAtual].detalhe = 'Atendido (Detector IA desligado)';
      renderizar();
    }
    return;
  }

  if (analisandoAtendimento) return;

  const contato = contatos[indiceAtual];
  if (!contato) return;

  analisandoAtendimento = true;
  cancelarTimer();
  definirAudioWebphone(false); // Libera o áudio para a IA ouvir a operadora
  contato.status = 'analisando';
  contato.detalhe = 'Aguardando áudio para análise IA...';
  setLog(`Analisando áudio de ${contato.nome} com IA...`);
  renderizar();

  try {
    // Aguarda 1s após conectar para pegar a frase da operadora desde o começo
    await new Promise((r) => setTimeout(r, 1000));

    contato.detalhe = 'Ouvindo 4,5s com IA...';
    renderizar();

    const chunks = [];
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    const recorder = new MediaRecorder(tabAudioStream, { mimeType });

    const audioBlob = await new Promise((resolve) => {
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      recorder.start();
      setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop();
      }, 4500);
    });

    const formData = new FormData();
    formData.append('audio', audioBlob, 'atendimento.webm');

    const res = await fetch('/api/analisar-atendimento', { method: 'POST', body: formData });
    const data = await res.json();

    console.log('[Resultado IA na tela]:', data);

    if (data.resultado === 'CAIXA_POSTAL') {
      contato.status = 'nao_atendeu';
      contato.detalhe = 'Caixa postal (detectada por IA)';
      setLog(`Caixa postal detectada em ${contato.nome}. Pulando...`);
      showToast(`Caixa postal pulada: ${contato.nome}`, 'warning');
      desligarChamadaSonax();
      definirAudioWebphone(true);
      rodando = true;
      renderizar();
      setTimeout(() => discarProximo(), 800);
    } else {
      marcarAtendido(true);
      if (data.motivo) {
        contato.detalhe = `Atendido (IA fallback: ${data.motivo})`;
        renderizar();
      }
    }
  } catch (err) {
    console.error('Erro ao analisar áudio com IA:', err);
    marcarAtendido(true);
  } finally {
    analisandoAtendimento = false;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function showToast(msg, type = 'info', duration = 3500) {
  const container = $('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

function setLog(msg) {
  $('statusLog').textContent = msg;
}

function atualizarBadgeEstado() {
  const badge = $('queueStateBadge');
  if (rodando) {
    badge.className = 'badge running';
    badge.textContent = 'Disparando';
  } else if (contatos.length && indiceAtual >= 0) {
    badge.className = 'badge paused';
    badge.textContent = 'Pausado';
  } else {
    badge.className = 'badge idle';
    badge.textContent = 'Aguardando';
  }
}

function cancelarTimer() {
  if (timerProximo) {
    clearTimeout(timerProximo);
    timerProximo = null;
  }
}

// Intercepta o log nativo do Webphone Sonax quando o cliente atende a chamada
const originalConsoleLog = console.log.bind(console);
console.log = function (...args) {
  originalConsoleLog(...args);

  const texto = args.map((a) => String(a)).join(' ').toLowerCase();
  if (texto.includes('coonected start starttimer') || texto.includes('connected start starttimer')) {
    if (rodando && indiceAtual >= 0 && contatos[indiceAtual]?.status === 'discando') {
      analisarComIA();
    }
  }
};

// Permissão de microfone
navigator.mediaDevices.getUserMedia({ audio: true })
  .then(() => {
    $('micPill').classList.add('connected');
    $('micLabel').textContent = 'Microfone OK';
  })
  .catch(() => {
    $('micPill').classList.remove('connected');
    $('micLabel').textContent = 'Sem Microfone';
    showToast('Autorize o microfone no navegador para usar o Webphone.', 'warning', 5000);
  });

function discarPeloWebphone(numero) {
  const limpo = String(numero).replace(/\D/g, '');
  window.dispatchEvent(new CustomEvent('sonax:makeCall', {
    detail: { numero: limpo }
  }));
}

function renderizar() {
  const cntTodos = contatos.length;
  const cntPend = contatos.filter((c) => c.status === 'pendente').length;
  const cntAtend = contatos.filter((c) => c.status === 'atendido').length;
  const cntNao = contatos.filter((c) => c.status === 'nao_atendeu' || c.status === 'pulado').length;
  const processados = cntTodos - cntPend;

  $('cnt-todos').textContent = cntTodos;
  $('cnt-pendente').textContent = cntPend;
  $('cnt-atendido').textContent = cntAtend;
  $('cnt-nao_atendeu').textContent = cntNao;
  $('queueProgressLabel').textContent = `${processados}/${cntTodos}`;
  atualizarBadgeEstado();

  const q = ($('quickFilter').value || '').trim().toLowerCase();
  const filtrados = contatos.filter((c) => {
    if (filtroAba === 'pendente' && c.status !== 'pendente') return false;
    if (filtroAba === 'atendido' && c.status !== 'atendido') return false;
    if (filtroAba === 'nao_atendeu' && !['nao_atendeu', 'pulado'].includes(c.status)) return false;
    if (!q) return true;
    return `${c.nome} ${c.telefone} ${c.detalhe}`.toLowerCase().includes(q);
  });

  const tbody = $('tbodyContatos');
  if (!filtrados.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty">Nenhum contato encontrado nesta visualização.</td></tr>';
    return;
  }

  tbody.innerHTML = filtrados.map((c) => {
    const idxGlobal = contatos.indexOf(c);
    const ativoClass = idxGlobal === indiceAtual ? 'ativo' : '';
    return `
      <tr class="${ativoClass}">
        <td class="mono sub">${c.id}</td>
        <td><strong>${escapeHtml(c.nome)}</strong></td>
        <td class="mono">${escapeHtml(c.telefone)}</td>
        <td><span class="status-chip ${c.status}">${c.status.replace('_', ' ')}</span></td>
        <td class="sub">${escapeHtml(c.detalhe)}</td>
      </tr>`;
  }).join('');
}

function discarProximo() {
  cancelarTimer();
  const proxIdx = contatos.findIndex((c, idx) => idx > indiceAtual && c.status === 'pendente');

  if (proxIdx === -1) {
    rodando = false;
    setLog('Fila finalizada! Todos os contatos foram processados.');
    showToast('Fila finalizada!', 'success');
    renderizar();
    return;
  }

  indiceAtual = proxIdx;
  const contato = contatos[indiceAtual];
  contato.status = 'discando';
  contato.detalhe = 'Discando pelo Webphone...';
  setLog(`Discando para ${contato.nome} (${contato.telefone})...`);
  renderizar();

  definirAudioWebphone(true);

  discarPeloWebphone(contato.telefone);

  const tempoSeg = Number($('tempo').value) || 25;
  timerProximo = setTimeout(() => {
    if (rodando && contato.status === 'discando') {
      contato.status = 'nao_atendeu';
      contato.detalhe = `Sem resposta em ${tempoSeg}s`;
      renderizar();
      discarProximo();
    }
  }, tempoSeg * 1000);
}

window.iniciarFila = function () {
  if (!contatos.length) {
    showToast('Suba uma planilha primeiro.', 'warning');
    return setLog('Suba uma planilha primeiro.');
  }
  rodando = true;
  discarProximo();
};

window.pausarFila = function () {
  rodando = false;
  cancelarTimer();
  setLog('Fila pausada.');
  renderizar();
};

window.pularProximo = function () {
  if (!contatos.length) return;
  cancelarTimer();
  const atual = contatos[indiceAtual];
  if (atual && (atual.status === 'discando' || atual.status === 'atendido' || atual.status === 'analisando')) {
    if (atual.status === 'atendido') {
      atual.status = 'nao_atendeu';
      atual.detalhe = 'Caixa postal / Pulado';
    } else {
      atual.status = 'pulado';
      atual.detalhe = 'Pulado manualmente';
    }
  }
  rodando = true;
  renderizar();
  discarProximo();
};

window.marcarAtendido = function (automatico = false) {
  if (indiceAtual < 0 || !contatos[indiceAtual]) return;
  cancelarTimer();
  rodando = false;
  definirAudioWebphone(false);
  const contato = contatos[indiceAtual];
  contato.status = 'atendido';
  contato.detalhe = automatico ? 'Atendido (detectado automaticamente)' : 'Atendido (manual)';
  setLog(`Cliente atendeu: ${contato.nome} (${contato.telefone}). Fila pausada.`);
  showToast(`Ligação atendida: ${contato.nome}`, 'success');
  renderizar();
};

// Upload da planilha
$('planilha').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) $('fileNameLabel').textContent = f.name;
});

$('formImportar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const arquivo = $('planilha').files[0];
  if (!arquivo) return showToast('Selecione uma planilha antes de carregar.', 'warning');

  const btn = $('btnCarregar');
  btn.disabled = true;
  btn.textContent = 'Carregando...';

  try {
    const formData = new FormData();
    formData.append('planilha', arquivo);

    const res = await fetch('/api/importar', { method: 'POST', body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.erro || 'Erro ao carregar planilha.');

    const estadoRes = await fetch('/api/estado');
    const estadoData = await estadoRes.json();
    contatos = estadoData.contatos || [];
    indiceAtual = -1;
    rodando = false;
    cancelarTimer();
    setLog(`${contatos.length} contato(s) carregado(s). Clique em Iniciar Fila.`);
    showToast(`${contatos.length} contato(s) prontos na fila!`, 'success');
    renderizar();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Carregar Fila';
  }
});

// Abas e busca rápida
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    filtroAba = btn.dataset.filter;
    renderizar();
  });
});

$('quickFilter').addEventListener('input', renderizar);

// Atalhos de teclado
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;

  if (e.code === 'Space' || e.code === 'ArrowRight') {
    e.preventDefault();
    pularProximo();
  } else if (e.code === 'Enter') {
    e.preventDefault();
    marcarAtendido(false);
  } else if (e.key.toLowerCase() === 'p') {
    pausarFila();
  }
});

// Carrega estado inicial ao abrir
fetch('/api/estado')
  .then((r) => r.json())
  .then((data) => {
    if (data.contatos && data.contatos.length) {
      contatos = data.contatos;
      setLog(`${contatos.length} contato(s) prontos na fila.`);
      renderizar();
    }
  })
  .catch(() => {});

  // Garante que o popup do Webphone Sonax comece fechado (mostrando só a nuvem azul)
  window.addEventListener('load', () => {
    const fecharWidget = () => {
      const w = document.getElementById('widget');
      if (w) {
        w.style.display = 'none';
      }
    };
    setTimeout(fecharWidget, 600);
    setTimeout(fecharWidget, 1500);
  });