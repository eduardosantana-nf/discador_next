require('dotenv').config();
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage() });

// Variáveis de ambiente no Render
const SONAX_CLICK2CALL_URL =
  process.env.SONAX_CLICK2CALL_URL || 'https://click2call.sonax.net.br/sonax-click2call.php';
const SONAX_ID_FILA = process.env.SONAX_ID_FILA || '1054157';
const SONAX_ID_CLIENTE = process.env.SONAX_ID_CLIENTE || '';
const SONAX_TOKEN = process.env.SONAX_TOKEN || '';
const SONAX_SENHA = process.env.SONAX_SENHA || '';

// Estado global da Fila em memória
const estadoFila = {
  contatos: [],      // { id, nome, telefone, observacao, status, detalhe }
  indiceAtual: -1,
  rodando: false,    // true = discando automaticamente
  emAtendimento: false,
  ramal: '101',
  tempoEsperaSeg: 25,
  ultimoLog: 'Nenhuma fila iniciada.'
};

let timerProximo = null;
const clientesSse = [];

const SONAX_STATUS_URL =
  process.env.SONAX_STATUS_URL ||
  'https://api.sonax.net.br/a2billing_v2/admin/Public/dbdial_webapi.php';

let intervalMonitor = null;

function pararMonitoramento() {
  if (intervalMonitor) {
    clearInterval(intervalMonitor);
    intervalMonitor = null;
  }
}

async function consultarStatusRamal(ramal) {
  const params = new URLSearchParams({
    acao: 'verifica_status_ramal',
    ramal: ramal,
    token: SONAX_TOKEN
  });
  const url = `${SONAX_STATUS_URL}?${params.toString()}`;
  const res = await fetch(url, { method: 'GET' });
  const texto = await res.text();
  return texto.trim().toLowerCase();
}

function iniciarMonitoramentoStatus(contato) {
  pararMonitoramento();
  let jaEntrouEmLigacao = false;

  intervalMonitor = setInterval(async () => {
    // Se já saiu de discando, para de monitorar
    if (contato.status !== 'discando' || !estadoFila.rodando) {
      pararMonitoramento();
      return;
    }

    try {
      const statusTexto = await consultarStatusRamal(estadoFila.ramal);
      console.log(`[Monitor Ramal ${estadoFila.ramal}] -> ${statusTexto}`);

      const estaFalando =
        statusTexto.includes('falando') ||
        statusTexto.includes('ocupad') ||
        statusTexto.includes('em uso') ||
        statusTexto.includes('inuse') ||
        statusTexto.includes('busy');

      const estaDisponivel =
        statusTexto.includes('disponivel') ||
        statusTexto.includes('disponível') ||
        statusTexto.includes('livre');

      if (estaFalando) {
        jaEntrouEmLigacao = true;
        cancelarTimer(); // Para o cronômetro de 20s imediatamente
        pararMonitoramento();
        contato.status = 'atendido';
        contato.detalhe = `Atendido (${statusTexto})`;
        estadoFila.emAtendimento = true;
        estadoFila.rodando = false;
        estadoFila.ultimoLog = `Cliente atendeu: ${contato.nome} (${contato.telefone})! Fila pausada.`;
        notificarTela();
      } else if (jaEntrouEmLigacao && estaDisponivel) {
        // Estava falando e voltou a ficar livre -> encerrou sem atender / recusou
        cancelarTimer();
        pararMonitoramento();
        contato.status = 'nao_atendeu';
        contato.detalhe = 'Encerrada / Não atendida';
        notificarTela();
        discarProximo();
      }
    } catch (err) {
      console.log('[Monitor Erro]:', err.message);
    }
  }, 2000);
}

function limparTelefone(valor) {
  if (!valor) return '';
  return String(valor).replace(/\D/g, '');
}

function cancelarTimer() {
  if (timerProximo) {
    clearTimeout(timerProximo);
    timerProximo = null;
  }
  pararMonitoramento();
}

function notificarTela() {
  const payload = JSON.stringify({
    estado: {
      indiceAtual: estadoFila.indiceAtual,
      rodando: estadoFila.rodando,
      emAtendimento: estadoFila.emAtendimento,
      ramal: estadoFila.ramal,
      tempoEsperaSeg: estadoFila.tempoEsperaSeg,
      ultimoLog: estadoFila.ultimoLog,
      modoSimulacao: !SONAX_TOKEN || !SONAX_ID_CLIENTE
    },
    contatos: estadoFila.contatos
  });

  for (const cliente of clientesSse) {
    cliente.write(`data: ${payload}\n\n`);
  }
}

async function discarProximo() {
  cancelarTimer();

  if (!estadoFila.rodando || estadoFila.emAtendimento) {
    return;
  }

  // Avança até achar o próximo contato pendente
  let proximoIndice = estadoFila.indiceAtual + 1;
  while (
    proximoIndice < estadoFila.contatos.length &&
    estadoFila.contatos[proximoIndice].status !== 'pendente'
  ) {
    proximoIndice++;
  }

  if (proximoIndice >= estadoFila.contatos.length) {
    estadoFila.rodando = false;
    estadoFila.ultimoLog = 'Fila finalizada! Todos os contatos foram processados.';
    notificarTela();
    return;
  }

  estadoFila.indiceAtual = proximoIndice;
  const contato = estadoFila.contatos[proximoIndice];
  contato.status = 'discando';
  contato.detalhe = `Chamando no ramal ${estadoFila.ramal}...`;

  const modoSimulacao = !SONAX_TOKEN || !SONAX_ID_CLIENTE;

  if (modoSimulacao) {
    estadoFila.ultimoLog = `[SIMULAÇÃO] Discando para ${contato.nome} (${contato.telefone})...`;
    notificarTela();
  } else {
    try {
      const params = new URLSearchParams({
        token: SONAX_TOKEN,
        numero: contato.telefone,
        ramal: estadoFila.ramal,
        resposta: 'json',
        var_1: String(contato.id)
      });

      const url = `${SONAX_CLICK2CALL_URL}?${params.toString()}`;
      const response = await fetch(url, { method: 'GET' });
      const texto = await response.text();

      contato.detalhe = texto ? texto.slice(0, 120) : `HTTP ${response.status}`;
      estadoFila.ultimoLog = `Discando para ${contato.nome} (${contato.telefone}) no ramal ${estadoFila.ramal}...`;
      notificarTela();

      contato.detalhe = texto && !texto.includes('SEM RAMAL')
        ? texto.slice(0, 100)
        : `Disparado para o ramal / fila (${contato.telefone})`;
      estadoFila.ultimoLog = `Discando para ${contato.nome} (${contato.telefone})...`;
      notificarTela();
    } catch (err) {
      contato.status = 'erro';
      contato.detalhe = err.message;
      estadoFila.ultimoLog = `Erro ao discar para ${contato.telefone}: ${err.message}`;
      notificarTela();
    }
  }

  iniciarMonitoramentoStatus(contato);

  // Agenda o pulo automático para o próximo contato se ninguém atender em X segundos
  const ms = Math.max(5, Number(estadoFila.tempoEsperaSeg) || 25) * 1000;
  timerProximo = setTimeout(() => {
    if (contato.status === 'discando') {
      contato.status = 'nao_atendeu';
      contato.detalhe = `Sem resposta em ${estadoFila.tempoEsperaSeg}s`;
      notificarTela();
      discarProximo();
    }
  }, ms);
}

// Upload da planilha e criação da fila
app.post('/api/importar', upload.single('planilha'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });
    }

    cancelarTimer();
    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const primeiraAba = workbook.SheetNames[0];
    const linhas = XLSX.utils.sheet_to_json(workbook.Sheets[primeiraAba], { defval: '' });

    if (!linhas.length) {
      return res.status(400).json({ erro: 'A planilha está vazia.' });
    }

    const contatos = [];
    linhas.forEach((linha, idx) => {
      const nome =
        linha.Nome || linha.nome || linha.NOME || linha.Cliente || linha.cliente || 'Sem nome';
      const telBruto =
        linha.Telefone ||
        linha.telefone ||
        linha.TELEFONE ||
        linha.Celular ||
        linha.celular ||
        linha.Número ||
        linha.número ||
        linha.Numero ||
        linha.numero ||
        linha.NÚMERO ||
        '';
      const telefone = limparTelefone(telBruto);
      const observacao = linha.Observacao || linha.observacao || linha.CPF || linha.cpf || '';

      contatos.push({
        id: idx + 1,
        nome: String(nome),
        telefone: telefone || String(telBruto),
        observacao: String(observacao),
        status: telefone && telefone.length >= 8 ? 'pendente' : 'ignorado',
        detalhe: telefone && telefone.length >= 8 ? 'Aguardando na fila' : 'Telefone inválido'
      });
    });

    estadoFila.contatos = contatos;
    estadoFila.indiceAtual = -1;
    estadoFila.rodando = false;
    estadoFila.emAtendimento = false;
    estadoFila.ultimoLog = `${contatos.length} contato(s) carregados na fila.`;

    notificarTela();
    res.json({ ok: true, total: contatos.length });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao ler planilha: ' + err.message });
  }
});

// Controles da fila
app.post('/api/fila/iniciar', (req, res) => {
  if (req.body.ramal) estadoFila.ramal = String(req.body.ramal).trim();
  if (req.body.tempoEsperaSeg) estadoFila.tempoEsperaSeg = Number(req.body.tempoEsperaSeg) || 25;

  estadoFila.rodando = true;
  estadoFila.emAtendimento = false;
  estadoFila.ultimoLog = 'Fila iniciada...';
  notificarTela();
  discarProximo();
  res.json({ ok: true });
});

app.post('/api/fila/pausar', (req, res) => {
  cancelarTimer();
  estadoFila.rodando = false;
  estadoFila.ultimoLog = 'Fila pausada pelo operador.';
  notificarTela();
  res.json({ ok: true });
});

app.post('/api/fila/proximo', (req, res) => {
  cancelarTimer();
  const atual = estadoFila.contatos[estadoFila.indiceAtual];
  if (atual && (atual.status === 'discando' || atual.status === 'atendido')) {
    if (atual.status === 'discando') {
      atual.status = 'pulado';
      atual.detalhe = 'Pulado manualmente';
    }
  }
  estadoFila.emAtendimento = false;
  estadoFila.rodando = true;
  notificarTela();
  discarProximo();
  res.json({ ok: true });
});

app.post('/api/fila/atendido', (req, res) => {
  cancelarTimer();
  const atual = estadoFila.contatos[estadoFila.indiceAtual];
  if (atual) {
    atual.status = 'atendido';
    atual.detalhe = 'Em atendimento';
    estadoFila.emAtendimento = true;
    estadoFila.rodando = false;
    estadoFila.ultimoLog = `Atendido: ${atual.nome} (${atual.telefone})! Fila pausada.`;
  }
  notificarTela();
  res.json({ ok: true });
});

// Webhook do Sonax: quando avisar atendimento, para a fila no cliente atual
function processarWebhook(req, res) {
  const dados = req.method === 'POST' ? { ...req.query, ...req.body } : req.query;
  console.log('Webhook Sonax recebido:', dados);

  const atual = estadoFila.contatos[estadoFila.indiceAtual];
  if (!atual) {
    return res.status(200).json({ ok: true, aviso: 'Nenhum contato ativo na fila.' });
  }

  const evento = String(dados.evento || '').toLowerCase();
  const status = String(dados.status || '').toLowerCase();
  const atendida = String(dados.atendida || '').toUpperCase();

  // Caso 1: Cliente atendeu -> para a fila aqui
  if (evento === 'atendido' || atendida === 'S' || status.includes('atendid')) {
    cancelarTimer();
    atual.status = 'atendido';
    atual.detalhe = `Atendido (${dados.ramal || estadoFila.ramal})`;
    estadoFila.emAtendimento = true;
    estadoFila.rodando = false;
    estadoFila.ultimoLog = `Cliente atendeu: ${atual.nome} (${atual.telefone})! Fila pausada.`;
    notificarTela();
    return res.status(200).json({ ok: true });
  }

  // Caso 2: Ligação desligada/recusada/ocupada sem atendimento -> pula pro próximo na hora
  if (
    evento === 'desligado' &&
    (atendida === 'N' || status.includes('ocupad') || status.includes('nao') || status.includes('recus'))
  ) {
    if (atual.status === 'discando') {
      cancelarTimer();
      atual.status = 'nao_atendeu';
      atual.detalhe = `Recusada / Não atendida (${dados.status || 'desligada'})`;
      estadoFila.ultimoLog = `${atual.nome} não atendeu. Pulando para o próximo...`;
      notificarTela();
      discarProximo();
    }
  }

  res.status(200).json({ ok: true });
}
app.get('/webhook/sonax', processarWebhook);
app.post('/webhook/sonax', processarWebhook);

// Estado inicial e stream em tempo real
app.get('/api/estado', (req, res) => {
  res.json({
    estado: {
      indiceAtual: estadoFila.indiceAtual,
      rodando: estadoFila.rodando,
      emAtendimento: estadoFila.emAtendimento,
      ramal: estadoFila.ramal,
      tempoEsperaSeg: estadoFila.tempoEsperaSeg,
      ultimoLog: estadoFila.ultimoLog,
      modoSimulacao: !SONAX_TOKEN || !SONAX_ID_CLIENTE
    },
    contatos: estadoFila.contatos
  });
});

app.get('/api/eventos', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  clientesSse.push(res);
  req.on('close', () => {
    const idx = clientesSse.indexOf(res);
    if (idx !== -1) clientesSse.splice(idx, 1);
  });
});

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

// Recebe ~3,5s de áudio da aba e classifica com Gemini se é humano ou caixa postal
app.post('/api/analisar-atendimento', upload.single('audio'), async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.json({ resultado: 'HUMANO', motivo: 'GEMINI_API_KEY não configurada' });
    }
    if (!req.file || !req.file.buffer?.length) {
      return res.json({ resultado: 'HUMANO', motivo: 'Áudio vazio' });
    }

    const base64Audio = req.file.buffer.toString('base64');
    const mimeType = req.file.mimetype || 'audio/webm';

    const prompt =
      'Você é um detector de caixa postal telefônica no Brasil. ' +
      'Ouça o áudio com atenção e responda APENAS com uma única palavra: ' +
      'CAIXA_POSTAL ou HUMANO.\n\n' +
      'Regras OBRIGATÓRIAS:\n' +
      '- Responda CAIXA_POSTAL SOMENTE se ouvir claramente uma gravação de operadora ou secretária eletrônica ' +
      '(ex: "sua chamada foi encaminhada para a caixa de mensagens", "vamos entregar seu recado", "deixe seu recado", "após o sinal", "número ocupado", "indisponível", "fora de área", ou um beep longo de gravação).\n' +
      '- Responda HUMANO em TODOS os outros casos: pessoa dizendo "alô", "oi", "bom dia", "quem fala?", voz humana natural, ruído de fundo, áudio baixo, ou silêncio.';

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: mimeType.split(';')[0],
                  data: base64Audio
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 20
        }
      })
    });

    if (!response.ok) {
      const errTxt = await response.text();
      console.error('[Gemini IA Erro]:', errTxt);
      return res.json({ resultado: 'HUMANO', motivo: `HTTP ${response.status}` });
    }

    const data = await response.json();
    const resposta = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '')
      .trim()
      .toUpperCase();

    console.log('[IA Atendimento] ->', resposta);
    // Só derruba se a resposta for explicitamente CAIXA_POSTAL
    const ehCaixaPostal = resposta === 'CAIXA_POSTAL' || resposta.startsWith('CAIXA_POSTAL');
    res.json({ resultado: ehCaixaPostal ? 'CAIXA_POSTAL' : 'HUMANO', bruto: resposta });
  } catch (err) {
    console.error('[IA Atendimento Exceção]:', err.message);
    res.json({ resultado: 'HUMANO', motivo: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Discador Sequencial rodando na porta ${PORT}`);
});