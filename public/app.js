const $ = (id) => document.getElementById(id);

let contatos = [];
let indiceAtual = -1;
let rodando = false;
let timerProximo = null;
let filtroAba = 'todos';

let ultimoCancelamentoMs = 0;

function desligarChamadaSonax() {
  if (Date.now() - ultimoCancelamentoMs < 2000) return;
  ultimoCancelamentoMs = Date.now();
  // finishCall e activeCall são globais do main.js do widget Sonax
  if (window.activeCall && typeof finishCall === 'function') finishCall();
  // O widget só cancela uma vez e esquece a chamada, mas a central pode seguir para outra tentativa
  else reenviarCancelamento();
}

// Só disca o próximo depois que a chamada atual terminou de verdade
function desligarEDiscarProximo() {
  pararSomChamando();
  cancelarTimer();
  ultimoCancelamentoMs = 0;
  escutaAtual?.parar();
  const inicio = Date.now();
  let livreDesde = 0;
  const verificar = () => {
    if (window.activeCall || chamadaViva) {
      livreDesde = 0;
      if (Date.now() - inicio > 30000) {
        chamadaViva = false; // sem isso, uma queda de conexão travaria a fila para sempre
        rodando = false;
        setLog('O webphone não encerrou a chamada. Desligue no widget e inicie a fila de novo.');
        showToast('Chamada não encerrou. Fila pausada.', 'error', 6000);
        renderizar();
        return;
      }
      desligarChamadaSonax();
    } else {
      livreDesde = livreDesde || Date.now();
      if (Date.now() - livreDesde >= 1000) {
        if (rodando) discarProximo();
        return;
      }
    }
    timerProximo = setTimeout(verificar, 200);
  };
  verificar();
}

function definirAudioWebphone(mutado) {
  document.querySelectorAll('audio, video').forEach((el) => {
    el.muted = mutado;
  });
}

/* ==================== EFEITOS SONOROS (CHAMANDO & ATENDIDO) ==================== */

let audioCtxFx = null;
let ringTimer = null;

function getAudioCtxFx() {
  if (!audioCtxFx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) audioCtxFx = new AudioCtx();
  }
  if (audioCtxFx?.state === 'suspended') {
    audioCtxFx.resume().catch(() => {});
  }
  return audioCtxFx;
}

function tocarTomChamando() {
  const ctx = getAudioCtxFx();
  if (!ctx) return;

  const agora = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  // Tom padrão de chamada telefônica (425 Hz, padrão Brasil)
  osc.type = 'sine';
  osc.frequency.setValueAtTime(425, agora);

  gain.gain.setValueAtTime(0.001, agora);
  gain.gain.exponentialRampToValueAtTime(0.04, agora + 0.04);
  gain.gain.setValueAtTime(0.04, agora + 0.9);
  gain.gain.exponentialRampToValueAtTime(0.001, agora + 1.0);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(agora);
  osc.stop(agora + 1.02);
}

function iniciarSomChamando() {
  pararSomChamando();
  tocarTomChamando();
  ringTimer = setInterval(tocarTomChamando, 4000); // 1s tocando, 3s silêncio
}

function pararSomChamando() {
  if (ringTimer) {
    clearInterval(ringTimer);
    ringTimer = null;
  }
}

function tocarSomAtendido() {
  const ctx = getAudioCtxFx();
  if (!ctx) return;

  const agora = ctx.currentTime;
  // Bip duplo ascendente curto e agradável
  [
    { freq: 587.33, inicio: 0, dur: 0.09 },     // D5
    { freq: 880.00, inicio: 0.11, dur: 0.14 }   // A5
  ].forEach(({ freq, inicio, dur }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, agora + inicio);

    gain.gain.setValueAtTime(0.001, agora + inicio);
    gain.gain.exponentialRampToValueAtTime(0.08, agora + inicio + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, agora + inicio + dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(agora + inicio);
    osc.stop(agora + inicio + dur + 0.02);
  });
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

let escutaAtual = null;

// Resultado do amd.js para a chamada atual
function decidirAtendimento(contato, { resultado, motivo }) {
  pararSomChamando();
  // Operador marcou atendido, pulou ou a fila já seguiu
  if (contatos[indiceAtual] !== contato || contato.status !== 'discando') return;

  if (resultado === 'HUMANO') {
    marcarAtendido(true);
    contato.detalhe = `Atendido (${motivo})`;
    renderizar();
    return;
  }

  if (resultado === 'NAO_DISCOU') {
    // Não chegou a ligar: devolve o contato para a fila em vez de queimar a lista
    contato.status = 'pendente';
    contato.detalhe = 'Webphone não discou, aguardando na fila';
    indiceAtual--;
    rodando = false;
    setLog('O webphone não iniciou a chamada. Fila pausada.');
    showToast('Webphone não discou. Confira a conexão e inicie a fila de novo.', 'error', 6000);
    renderizar();
    return;
  }

  const rotulo = resultado === 'CAIXA_POSTAL' ? 'Caixa postal' : 'Não atendeu';
  contato.status = 'nao_atendeu';
  contato.detalhe = `${rotulo} (${motivo})`;
  setLog(`${rotulo}: ${contato.nome}.`);
  showToast(`${rotulo}: ${contato.nome}`, 'warning');
  renderizar();
  desligarEDiscarProximo();
}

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
    tbody.innerHTML = '<tr><td colspan="7" class="empty">Nenhum contato encontrado nesta visualização.</td></tr>';
    return;
  }

  tbody.innerHTML = filtrados.map((c) => {
    const idxGlobal = contatos.indexOf(c);
    const ativoClass = idxGlobal === indiceAtual ? 'ativo' : '';
    const checked = selecionadosParaRemover.has(Number(c.id)) ? 'checked' : '';
    const podeRemover = c.status === 'pendente' || c.status === 'ignorado';
    const checkTd = podeRemover
      ? `<input type="checkbox" ${checked} onchange="toggleSelecionado(${c.id}, this.checked)" />`
      : '';
    const idAdm = String(
      c.idCadastro || (c.observacao || '').match(/\bID\s+(\d+)\b/i)?.[1] || ''
    ).trim();
    const admBtn = idAdm
      ? `<a class="btn-secondary" style="padding:4px 9px; font-size:11px; text-decoration:none;" href="https://adm.nextfit.com.br/cliente/${encodeURIComponent(idAdm)}/cliente-dashboard" target="_blank" rel="noopener">Abrir ADM</a>`
      : '<span class="sub">—</span>';

    return `
      <tr class="${ativoClass}">
        <td>${checkTd}</td>
        <td class="mono sub">${c.id}</td>
        <td><strong>${escapeHtml(c.nome)}</strong></td>
        <td class="mono">${escapeHtml(c.telefone)}</td>
        <td><span class="status-chip ${c.status}">${c.status.replace('_', ' ')}</span></td>
        <td class="sub">${escapeHtml(c.detalhe)}</td>
        <td style="text-align:right; white-space:nowrap;">${admBtn}</td>
      </tr>`;
  }).join('');
}

function discarProximo() {
  cancelarTimer();
  escutaAtual?.parar();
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
  iniciarSomChamando();

  // Marca de chamada ativa que sobra no widget se a página recarregar no meio da ligação e trava a discagem
  if (!window.activeCall) localStorage.removeItem('webphone-incall');
  discarPeloWebphone(contato.telefone);

  // Mínimo de 1,5s: o toque de chamada dura 1s e não pode passar por gravação
  const limiteMs = Math.max(1.5, Number($('limiteCaixaPostal')?.value) || 2.5) * 1000;
  escutaAtual = ouvirChamada(limiteMs, (r) => decidirAtendimento(contato, r));
}

window.iniciarFila = function () {
  if (!contatos.length) {
    showToast('Suba uma planilha primeiro.', 'warning');
    return setLog('Suba uma planilha primeiro.');
  }
  rodando = true;
  if (contatos[indiceAtual]?.status === 'discando') return renderizar(); // retoma sem ligar por cima
  desligarEDiscarProximo();
};

window.pausarFila = function () {
  pararSomChamando();
  rodando = false;
  cancelarTimer();
  setLog('Fila pausada.');
  renderizar();
};

window.pularProximo = function () {
  if (!contatos.length) return;
  pararSomChamando();
  cancelarTimer();
  const atual = contatos[indiceAtual];
  if (atual && (atual.status === 'discando' || atual.status === 'atendido')) {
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
  desligarEDiscarProximo();
};

window.marcarAtendido = function (automatico = false) {
  if (indiceAtual < 0 || !contatos[indiceAtual]) return;
  cancelarTimer();
  escutaAtual?.parar();
  rodando = false;
  definirAudioWebphone(false);
  pararSomChamando();
  tocarSomAtendido();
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

// Suporte a arrastar e soltar (drag & drop) na dropzone
const dropzone = $('dropzone');
if (dropzone) {
  ['dragenter', 'dragover'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove('dragover');
    });
  });

  dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;

    const ext = file.name.toLowerCase();
    if (!ext.endsWith('.xlsx') && !ext.endsWith('.xls') && !ext.endsWith('.csv')) {
      showToast('Envie um arquivo .csv, .xls ou .xlsx.', 'warning');
      return;
    }

    const dt = new DataTransfer();
    dt.items.add(file);
    $('planilha').files = dt.files;
    $('fileNameLabel').textContent = file.name;
  });
}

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

let widgetCarregado = false;

function carregarWidgetSonax(widgetSrc) {
  if (widgetCarregado || !widgetSrc) return;
  widgetCarregado = true;

  const s = document.createElement('script');
  s.id = 'widget-script';
  s.src = widgetSrc;
  document.body.appendChild(s);

  const fecharWidget = () => {
    const w = document.getElementById('widget');
    if (w) w.style.display = 'none';
  };
  setTimeout(fecharWidget, 1000);
  setTimeout(fecharWidget, 2500);
}

function ativarSessao(user) {
  refreshPbiStatus();
  $('loginGate').classList.add('hidden');
  $('appShell').classList.remove('hidden');
  $('agentLabel').textContent = `${user.nome} • ${user.ramal}`;
  carregarWidgetSonax(user.widgetSrc);

  fetch('/api/estado')
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && data.contatos && data.contatos.length) {
        contatos = data.contatos;
        setLog(`${contatos.length} contato(s) prontos na fila.`);
        renderizar();
      }
    })
    .catch(() => {});
}

// Verifica se já está logado ao abrir
fetch('/api/auth/me')
  .then((r) => r.json())
  .then((data) => {
    if (data.authenticated && data.user) {
      ativarSessao(data.user);
    } else {
      $('loginGate').classList.remove('hidden');
      $('appShell').classList.add('hidden');
    }
  })
  .catch(() => {});

// Envio do login
$('loginForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').classList.add('hidden');
  const btn = $('btnSubmitLogin');
  btn.disabled = true;
  btn.textContent = 'Entrando...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: $('loginEmail').value,
        password: $('loginPassword').value,
        code: $('loginCode').value
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.erro || 'Falha no login.');

    $('loginPassword').value = '';
    $('loginCode').value = '';
    ativarSessao(data.user);
  } catch (err) {
    $('loginError').textContent = err.message;
    $('loginError').classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar no Discador';
  }
});

// Logout (recarrega a página para encerrar completamente o widget/WebSocket do agente anterior)
$('btnLogout')?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.reload();
});

/* ==================== INTEGRAÇÃO POWER BI ==================== */

document.querySelectorAll('.source-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.source-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const isFile = btn.dataset.source === 'file';
    $('formImportar').classList.toggle('hidden', !isFile);
    $('pbiFiltersBox').classList.toggle('hidden', isFile);
  });
});

async function refreshPbiStatus() {
  try {
    const res = await fetch('/api/powerbi/status', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const pill = $('pbiPill');
    const text = $('pbiText');
    const box = $('pbiDeviceBox');
    if (!pill || !text) return;

    if (data.authenticated) {
      carregarAgentesBI();
      pill.classList.add('connected');
      text.textContent = `BI: ${data.userEmail || 'Conectado'}`;
      if (box) box.classList.add('hidden');
    } else {
      pill.classList.remove('connected');
      text.textContent = 'Conectar Power BI';
      if (data.pendingDeviceCode && box) {
        $('pbiVerifyLink').href = data.pendingDeviceCode.verificationUri;
        $('pbiUserCode').textContent = data.pendingDeviceCode.userCode;
        box.classList.remove('hidden');
      } else if (box) {
        box.classList.add('hidden');
      }
    }
  } catch {}
}

async function carregarAgentesBI() {
  const sel = $('biAgenteSelect');
  if (!sel) return;
  try {
    const filtro = $('biFiltro')?.value || 'todos';
    const res = await fetch(`/api/powerbi/agentes?filtro=${encodeURIComponent(filtro)}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const agentes = data.agentes || [];
    const valorAtual = sel.value;

    sel.innerHTML =
      '<option value="">Todos os agentes</option>' +
      agentes.map((nome) => `<option value="${escapeHtml(nome)}">${escapeHtml(nome)}</option>`).join('');

    if (valorAtual && agentes.includes(valorAtual)) {
      sel.value = valorAtual;
    }
  } catch {}
}

$('biFiltro')?.addEventListener('change', () => {
  carregarAgentesBI();
});

$('pbiPill')?.addEventListener('click', async () => {
  const st = await (await fetch('/api/powerbi/status')).json();
  if (st.authenticated) {
    await fetch('/api/powerbi/logout', { method: 'POST' });
    await refreshPbiStatus();
    return showToast('Power BI desconectado.', 'info');
  }

  const startRes = await fetch('/api/powerbi/device-login', { method: 'POST' });
  const startData = await startRes.json();
  if (!startRes.ok) return showToast(startData.erro || 'Erro ao conectar Power BI.', 'error');

  $('pbiVerifyLink').href = startData.verificationUri;
  $('pbiUserCode').textContent = startData.userCode;
  $('pbiDeviceBox').classList.remove('hidden');
  showToast('Código Microsoft gerado! Autorize no link à esquerda.', 'info', 5000);

  const poll = setInterval(async () => {
    const s = await (await fetch('/api/powerbi/status')).json();
    if (s.authenticated || !s.pendingDeviceCode) {
      clearInterval(poll);
      await refreshPbiStatus();
      if (s.authenticated) showToast('Power BI conectado com sucesso!', 'success');
    }
  }, 3000);
});

let biPollTimer = null;

function atualizarBarraBI(st) {
  const box = $('biProgressBox');
  if (!box) return;
  box.classList.remove('hidden');
  $('biProgressLabel').textContent = st.phase || 'Consultando Power BI...';
  $('biProgressPct').textContent = `${st.percent || 0}%`;
  $('biProgressFill').style.width = `${st.percent || 0}%`;
}

function acompanharProgressoBI() {
  if (biPollTimer) clearTimeout(biPollTimer);
  const btn = $('btnPuxarBI');

  const poll = async () => {
    try {
      const st = await (await fetch('/api/powerbi/sync-status', { cache: 'no-store' })).json();
      if (st.running) {
        atualizarBarraBI(st);
        biPollTimer = setTimeout(poll, 700);
        return;
      }

      biPollTimer = null;
      btn.disabled = false;
      btn.textContent = 'Puxar do Power BI';

      const btnCancel = $('btnCancelarBI');
      if (btnCancel) {
        btnCancel.disabled = false;
        btnCancel.textContent = 'Cancelar busca (manter os já puxados)';
      }

      if (st.erro) {
        $('biProgressBox').classList.add('hidden');
        return showToast(st.erro, 'error', 6000);
      }

      atualizarBarraBI({
        phase: st.cancelled ? st.phase : 'Concluído!',
        percent: st.cancelled ? st.percent : 100
      });

      const estadoData = await (await fetch('/api/estado')).json();
      contatos = estadoData.contatos || [];
      indiceAtual = -1;
      rodando = false;
      cancelarTimer();

      if (st.cancelled) {
        setLog(`Busca cancelada. ${st.prontos} contato(s) com telefone mantidos na fila.`);
        showToast(`Busca cancelada! ${st.prontos} contato(s) mantidos na fila.`, 'warning', 5000);
      } else {
        setLog(`${st.prontos} contato(s) com telefone prontos na fila (de ${st.total} filtrados / ${st.totalLidoBI} lidos do BI).`);
        showToast(`${st.prontos} contato(s) prontos na fila!`, 'success');
      }

      renderizar();
      setTimeout(() => $('biProgressBox')?.classList.add('hidden'), 1800);
    } catch {
      biPollTimer = setTimeout(poll, 1200);
    }
  };

  biPollTimer = setTimeout(poll, 500);
}

$('btnPuxarBI')?.addEventListener('click', async () => {
  const btn = $('btnPuxarBI');
  btn.disabled = true;
  btn.textContent = 'Buscando...';
  atualizarBarraBI({ phase: 'Consultando Power BI...', percent: 5 });

  try {
    const res = await fetch('/api/powerbi/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filtro: $('biFiltro').value,
        agenteNome: $('biAgenteSelect')?.value || '',
        dataCancelamentoInicio: $('biDataInicio').value || '',
        dataCancelamentoFim: $('biDataFim').value || '',
        lote: $('biLote').value || 0
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.erro || 'Erro ao puxar do Power BI.');
    acompanharProgressoBI();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Puxar do Power BI';
    $('biProgressBox').classList.add('hidden');
    showToast(err.message, 'error', 6000);
  }
});

window.limparFila = async function () {
  pararSomChamando();
  selecionadosParaRemover.clear();
      atualizarBotaoRemover();
      if ($('checkTodos')) $('checkTodos').checked = false;
  if (!contatos.length) return;
  if (rodando) {
    rodando = false;
    cancelarTimer();
    escutaAtual?.parar();
  }

  try {
    const res = await fetch('/api/limpar', { method: 'POST' });
    if (!res.ok) throw new Error('Não foi possível limpar a fila no servidor.');

    contatos = [];
    indiceAtual = -1;
    setLog('Fila limpa. Puxe do Power BI ou suba uma planilha para começar.');
    showToast('Fila limpa com sucesso!', 'info');
    renderizar();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

$('btnCancelarBI')?.addEventListener('click', async () => {
  const btn = $('btnCancelarBI');
  btn.disabled = true;
  btn.textContent = 'Cancelando...';
  try {
    await fetch('/api/powerbi/sync-cancel', { method: 'POST' });
  } catch {
    btn.disabled = false;
    btn.textContent = 'Cancelar busca (manter os já puxados)';
  }
});

const selecionadosParaRemover = new Set();

function atualizarBotaoRemover() {
  const btn = $('btnRemoverSelecionados');
  if (!btn) return;
  const qtd = selecionadosParaRemover.size;
  btn.classList.toggle('hidden', qtd === 0);
  btn.textContent = `Remover selecionados (${qtd})`;
}

window.toggleSelecionado = function (id, checked) {
  const numId = Number(id);
  if (checked) selecionadosParaRemover.add(numId);
  else selecionadosParaRemover.delete(numId);
  atualizarBotaoRemover();
};

$('checkTodos')?.addEventListener('change', (e) => {
  const marcar = e.target.checked;
  selecionadosParaRemover.clear();
  if (marcar) {
    contatos.filter((c) => c.status === 'pendente').forEach((c) => selecionadosParaRemover.add(Number(c.id)));
  }
  renderizar();
  atualizarBotaoRemover();
});

window.removerSelecionados = async function () {
  if (!selecionadosParaRemover.size) return;
  const ids = Array.from(selecionadosParaRemover);

  try {
    const res = await fetch('/api/fila/remover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.erro || 'Erro ao remover contatos.');

    contatos = data.contatos || contatos.filter((c) => !ids.includes(Number(c.id)));
    selecionadosParaRemover.clear();
    if ($('checkTodos')) $('checkTodos').checked = false;
    indiceAtual = -1;
    atualizarBotaoRemover();
    setLog(`${data.removidos} contato(s) removido(s) da fila.`);
    showToast(`${data.removidos} contato(s) removido(s)!`, 'info');
    renderizar();
  } catch (err) {
    showToast(err.message, 'error');
  }
};