require('dotenv').config();
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const path = require('path');

const db = require('./services/database');
const security = require('./services/security');
const nextfit = require('./services/nextfit');
const powerbi = require('./services/powerbi');
const { getRamalPorEmail } = require('./services/ramais');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const loginLimiter = security.createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  message: 'Muitas tentativas de login. Aguarde 15 minutos.'
});

app.use(security.securityHeadersMiddleware);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function limparTelefone(valor) {
  if (!valor) return '';
  return String(valor).replace(/\D/g, '');
}

function normalizarDataISO(valor) {
  if (valor === null || valor === undefined || valor === '') return '';
  if (typeof valor === 'number' && valor > 20000) {
    return new Date(Math.round((valor - 25569) * 86400 * 1000)).toISOString().slice(0, 10);
  }
  const str = String(valor).trim();
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const slash = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slash) {
    const p1 = parseInt(slash[1], 10);
    const p2 = parseInt(slash[2], 10);
    const mes = p1 > 12 ? p2 : p1;
    const dia = p1 > 12 ? p1 : p2;
    return `${slash[3]}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  }
  return '';
}

function deveIgnorarPorDataAgendamento(valor) {
  if (!String(valor ?? '').trim()) return false;
  const dataISO = normalizarDataISO(valor);
  if (!dataISO) return false;
  const anoAtual = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 4);
  return dataISO.slice(0, 4) >= anoAtual;
}

function aplicarFiltrosPlanilha(rows, body) {
  let filtradas = rows.filter((row) => {
    const keyAgendamento = Object.keys(row).find((k) => {
      const nk = k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
      return nk === 'ultimo agendamento' || nk === 'ultimo_agendamento';
    });
    if (keyAgendamento && deveIgnorarPorDataAgendamento(row[keyAgendamento])) return false;

    const keySolicitacao = Object.keys(row).find((k) => {
      const nk = k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
      return ['solicitacao cancelamento', 'solicitacao_cancelamento', 'solicitacao de cancelamento', 'datasolicitacao'].includes(nk);
    });
    if (keySolicitacao && deveIgnorarPorDataAgendamento(row[keySolicitacao])) return false;
    return true;
  });

  const dataInicio = String(body.dataCancelamentoInicio || '').trim();
  const dataFim = String(body.dataCancelamentoFim || '').trim();
  if (dataInicio || dataFim) {
    filtradas = filtradas.filter((row) => {
      const keyPrev = Object.keys(row).find((k) => {
        const nk = k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
        return nk === 'previsao de cancelamento' || nk === 'previsao_de_cancelamento';
      });
      const dataISO = normalizarDataISO(keyPrev ? row[keyPrev] : '');
      if (!dataISO) return false;
      if (dataInicio && dataISO < dataInicio) return false;
      if (dataFim && dataISO > dataFim) return false;
      return true;
    });
  }

  return filtradas;
}

async function obterSessaoDaReq(req) {
  const cookies = security.parseCookies(req);
  const rawToken = cookies[security.SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  return db.getUserSession(rawToken);
}

async function requireAuth(req, res, next) {
  try {
    const sessao = await obterSessaoDaReq(req);
    if (!sessao) {
      return res.status(401).json({ erro: 'Sessão expirada ou não autenticada. Faça login.' });
    }
    req.agent = sessao;
    next();
  } catch (err) {
    return res.status(401).json({ erro: 'Falha ao validar sessão.' });
  }
}

app.get('/api/auth/me', async (req, res) => {
  try {
    const sessao = await obterSessaoDaReq(req);
    if (!sessao) return res.json({ authenticated: false });

    const ramalInfo = getRamalPorEmail(sessao.email);
    if (!ramalInfo) return res.json({ authenticated: false });

    return res.json({
      authenticated: true,
      user: {
        email: sessao.email,
        nome: ramalInfo.nome,
        ramal: ramalInfo.ramal,
        widgetSrc: ramalInfo.widgetSrc
      }
    });
  } catch {
    return res.json({ authenticated: false });
  }
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  try {
    const email = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const code = String(req.body?.code || '').trim();

    if (!email || !password || !code) {
      return res.status(400).json({ erro: 'Preencha e-mail, senha e código 2FA.' });
    }

    const ramalInfo = getRamalPorEmail(email);
    if (!ramalInfo) {
      return res.status(403).json({
        erro: 'Este e-mail não possui um ramal cadastrado no discador. Fale com o responsável.'
      });
    }

    const nfAuth = await nextfit.loginNextFit({ username: email, password, code });
    const rawToken = security.generateSessionToken();

    await db.createUserSession({
      rawToken,
      email,
      nome: ramalInfo.nome,
      ramal: ramalInfo.ramal,
      nfAccessToken: nfAuth.accessToken,
      nfRefreshToken: nfAuth.refreshToken,
      nfExpiresAt: nfAuth.expiresAt,
      ttlMs: security.SESSION_TTL_MS
    });

    security.setSessionCookie(res, rawToken);
    console.log(`[AUTH] Login realizado: ${email} -> ramal ${ramalInfo.ramal}`);

    res.json({
      ok: true,
      user: {
        email,
        nome: ramalInfo.nome,
        ramal: ramalInfo.ramal,
        widgetSrc: ramalInfo.widgetSrc
      }
    });
  } catch (err) {
    res.status(401).json({ erro: err.message || 'Falha na autenticação.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  const cookies = security.parseCookies(req);
  const rawToken = cookies[security.SESSION_COOKIE_NAME];
  await db.deleteUserSession(rawToken);
  security.clearSessionCookie(res);
  res.json({ ok: true });
});

/* ==================== POWER BI ==================== */

app.get('/api/powerbi/status', requireAuth, (req, res) => {
  res.json(powerbi.getAuthStatus());
});

app.get('/api/powerbi/agentes', requireAuth, async (req, res) => {
  try {
    if (!powerbi.getAuthStatus().authenticated) {
      return res.json({ agentes: [] });
    }
    const filtro = req.query.filtro || 'todos';
    const agentes = await powerbi.listarAgentesBI({ filtroStatus: filtro });
    res.json({ agentes });
  } catch (err) {
    console.warn('[POWERBI] Erro ao listar agentes:', err.message);
    res.status(500).json({ erro: err.message, agentes: [] });
  }
});

app.post('/api/powerbi/device-login', requireAuth, async (req, res) => {
  try {
    const info = await powerbi.iniciarDeviceLogin();
    res.json({ ok: true, ...info });
  } catch (err) {
    res.status(400).json({ erro: err.message });
  }
});

app.post('/api/powerbi/logout', requireAuth, async (req, res) => {
  await powerbi.logoutPowerBi();
  res.json({ ok: true });
});

// Progresso da sincronização do BI por agente (email -> status)
const biSyncStatus = new Map();

const biSyncCancelFlags = new Set();

app.post('/api/powerbi/sync-cancel', requireAuth, (req, res) => {
  const email = req.agent.email;
  const st = biSyncStatus.get(email);
  if (!st || !st.running) {
    return res.json({ ok: true, running: false });
  }
  biSyncCancelFlags.add(email);

  // Se ainda estiver travado nos 5% (consultando o BI), libera a tela na hora
  if (st.total === 0) {
    biSyncStatus.set(email, {
      running: false,
      cancelled: true,
      phase: 'Busca cancelada antes de carregar os contatos.',
      current: 0,
      total: 0,
      percent: 0,
      prontos: 0,
      totalLidoBI: 0,
      erro: null,
      finishedAt: Date.now()
    });
  }

  res.json({ ok: true, cancelling: true });
});

app.get('/api/powerbi/sync-status', requireAuth, (req, res) => {
  res.json(
    biSyncStatus.get(req.agent.email) || {
      running: false,
      current: 0,
      total: 0,
      percent: 0,
      phase: 'idle',
      erro: null
    }
  );
});

app.post('/api/powerbi/sync', requireAuth, async (req, res) => {
  if (!powerbi.getAuthStatus().authenticated) {
    return res.status(401).json({ erro: 'Conecte o Power BI no topo da tela antes de puxar os clientes.' });
  }

  const email = req.agent.email;
  const atual = biSyncStatus.get(email);
  if (atual?.running) {
    return res.status(409).json({ erro: 'Já existe uma busca do Power BI em andamento.' });
  }

  const filtro = req.body.filtro || 'todos';
  const lote = Math.max(0, parseInt(req.body.lote || 0, 10) || 0);
  const agenteNome = req.body.apenasMeus
    ? req.agent.nome
    : String(req.body.agenteNome || '').trim();
  const bodyFiltros = { ...req.body };
  const agentSession = { ...req.agent };

  biSyncStatus.set(email, {
    running: true,
    phase: 'Consultando Power BI...',
    current: 0,
    total: 0,
    percent: 5,
    prontos: 0,
    totalLidoBI: 0,
    erro: null,
    finishedAt: 0
  });

  // Responde na hora para o navegador não ficar travado esperando
  res.json({ ok: true, started: true });

  biSyncCancelFlags.delete(email);

  (async () => {
    try {
      console.log(`[BI] Iniciando consulta: filtro=${filtro}, agente="${agenteNome}"`);
      const rawRows = await powerbi.buscarClientesBI({ filtroStatus: filtro, agenteNome });
      console.log(`[BI] Consulta retornou ${rawRows.length} registros.`);

      if (biSyncCancelFlags.has(email)) {
        biSyncCancelFlags.delete(email);
        return;
      }
      let filtradas = aplicarFiltrosPlanilha(rawRows, bodyFiltros);
      if (lote > 0) filtradas = filtradas.slice(0, lote);

      if (!filtradas.length) {
        biSyncStatus.set(email, {
          running: false,
          phase: 'idle',
          current: 0,
          total: 0,
          percent: 0,
          erro: `O BI retornou ${rawRows.length} registros, mas 0 atenderam aos filtros selecionados.`,
          finishedAt: Date.now()
        });
        return;
      }

      const total = filtradas.length;
      const contatos = [];
      let prontos = 0;

      for (let i = 0; i < total; i++) {
        if (biSyncCancelFlags.has(email)) {
          biSyncCancelFlags.delete(email);
          await db.saveQueue(email, contatos);
          biSyncStatus.set(email, {
            running: false,
            cancelled: true,
            phase: `Cancelado! ${prontos} contato(s) mantidos na fila.`,
            current: i,
            total,
            percent: Math.round((i / total) * 100),
            prontos,
            totalLidoBI: rawRows.length,
            erro: null,
            finishedAt: Date.now()
          });
          return;
        }
        
        const row = filtradas[i];
        const idCadastro = String(row.Idcadastro || '').trim();
        let nome = row['Nome Fantasia'] || `Cliente ${idCadastro}`;
        let telefone = '';

        if (idCadastro) {
          try {
            const dados = await nextfit.obterDadosCliente(idCadastro, agentSession);
            nome = dados.nome || nome;
            telefone = limparTelefone(dados.telefoneRaw);
          } catch (err) {
            console.warn(`[BI->ADM] Erro cadastro ${idCadastro}:`, err.message);
          }
        }

        const valido = Boolean(telefone && telefone.length >= 8);
        if (valido) prontos++;

        contatos.push({
        id: i + 1,
        idCadastro,
        nome: String(nome),
        telefone,
        observacao: `ID ${idCadastro} • ${row.Status || ''}`,
        status: valido ? 'pendente' : 'ignorado',
        detalhe: valido ? 'Aguardando na fila' : 'Telefone ausente/inválido no ADM'
      });

        biSyncStatus.set(email, {
          running: true,
          phase: `Buscando telefones (${i + 1}/${total})...`,
          current: i + 1,
          total,
          percent: Math.min(99, Math.round(((i + 1) / total) * 100)),
          prontos,
          totalLidoBI: rawRows.length,
          erro: null,
          finishedAt: 0
        });
      }

      await db.saveQueue(email, contatos);
      biSyncStatus.set(email, {
        running: false,
        phase: 'Concluído!',
        current: total,
        total,
        percent: 100,
        prontos,
        totalLidoBI: rawRows.length,
        erro: null,
        finishedAt: Date.now()
      });
    } catch (err) {
      console.error('[BI] Erro na sincronização:', err.message);
      biSyncStatus.set(email, {
        running: false,
        phase: 'idle',
        current: 0,
        total: 0,
        percent: 0,
        erro: err.message || 'Erro ao puxar do Power BI.',
        finishedAt: Date.now()
      });
    }
  })();
});

/* ==================== PLANILHA & FILA ==================== */

app.post('/api/importar', requireAuth, upload.single('planilha'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const linhas = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' });
    if (!linhas.length) return res.status(400).json({ erro: 'A planilha está vazia.' });

    const contatos = linhas.map((linha, idx) => {
      const idCadastro = String(
        linha.Idcadastro || linha.idcadastro || linha.ID || linha.id_cadastro || ''
      ).replace(/\D/g, '');
      const nome = linha.Nome || linha.nome || linha.NOME || linha.Cliente || linha.cliente || 'Sem nome';
      const telBruto =
        linha.Telefone || linha.telefone || linha.TELEFONE ||
        linha.Celular || linha.celular || linha.Número || linha.número ||
        linha.Numero || linha.numero || linha.NÚMERO || '';
      const telefone = limparTelefone(telBruto);
      const observacao = linha.Observacao || linha.observacao || linha.CPF || linha.cpf || '';

      return {
        id: idx + 1,
        idCadastro,
        nome: String(nome),
        telefone: telefone || String(telBruto),
        observacao: String(observacao),
        status: telefone && telefone.length >= 8 ? 'pendente' : 'ignorado',
        detalhe: telefone && telefone.length >= 8 ? 'Aguardando na fila' : 'Telefone inválido'
      };
    });

    await db.saveQueue(req.agent.email, contatos);
    res.json({ ok: true, total: contatos.length });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao ler planilha: ' + err.message });
  }
});

app.get('/api/estado', requireAuth, async (req, res) => {
  const contatos = await db.getQueue(req.agent.email);
  res.json({ contatos });
});

app.post('/api/limpar', requireAuth, async (req, res) => {
  await db.saveQueue(req.agent.email, []);
  res.json({ ok: true });
});

app.post('/api/fila/remover', requireAuth, async (req, res) => {
  const ids = new Set((req.body?.ids || []).map((x) => Number(x)));
  if (!ids.size) return res.json({ ok: true, removidos: 0 });

  const atual = await db.getQueue(req.agent.email);
  const nova = atual.filter((c) => !ids.has(Number(c.id)));
  await db.saveQueue(req.agent.email, nova);

  res.json({ ok: true, removidos: atual.length - nova.length, contatos: nova });
});

app.get('/healthz', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ ok: true });
});

db.initDB()
  .then(() => powerbi.initAuth())
  .then(() => {
    app.listen(PORT, () => console.log(`Discador Sequencial rodando na porta ${PORT}`));
  })
  .catch((err) => {
    console.error('Erro ao inicializar servidor:', err);
    process.exit(1);
  });