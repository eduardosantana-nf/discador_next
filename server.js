require('dotenv').config();
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const path = require('path');

const security = require('./services/security');
const nextfit = require('./services/nextfit');
const { getRamalPorEmail } = require('./services/ramais');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const loginLimiter = security.createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: 'Muitas tentativas de login. Aguarde 15 minutos.'
});

app.use(security.securityHeadersMiddleware);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Sessões e filas isoladas por agente (tokenHash -> sessão / email -> lista de contatos)
const sessoes = new Map();
const filasPorAgente = new Map();

function limparTelefone(valor) {
  if (!valor) return '';
  return String(valor).replace(/\D/g, '');
}

function obterSessaoDaReq(req) {
  const cookies = security.parseCookies(req);
  const rawToken = cookies[security.SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const hash = security.hashToken(rawToken);
  const s = sessoes.get(hash);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    sessoes.delete(hash);
    return null;
  }
  return { ...s, hash };
}

function requireAuth(req, res, next) {
  const sessao = obterSessaoDaReq(req);
  if (!sessao) {
    return res.status(401).json({ erro: 'Sessão expirada ou não autenticada. Faça login.' });
  }
  req.agent = sessao;
  next();
}

// Config inicial (usado pelo front para saber se já está logado e qual o ramal)
app.get('/api/auth/me', (req, res) => {
  const sessao = obterSessaoDaReq(req);
  if (!sessao) return res.json({ authenticated: false });

  const ramalInfo = getRamalPorEmail(sessao.email);
  return res.json({
    authenticated: true,
    user: {
      email: sessao.email,
      nome: ramalInfo.nome,
      ramal: ramalInfo.ramal,
      widgetSrc: ramalInfo.widgetSrc
    }
  });
});

// Login com e-mail, senha e 2FA do Painel ADM Next Fit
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

    await nextfit.loginNextFit({ username: email, password, code });

    const rawToken = security.generateSessionToken();
    const hash = security.hashToken(rawToken);
    sessoes.set(hash, {
      email,
      nome: ramalInfo.nome,
      ramal: ramalInfo.ramal,
      expiresAt: Date.now() + security.SESSION_TTL_MS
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

app.post('/api/auth/logout', (req, res) => {
  const sessao = obterSessaoDaReq(req);
  if (sessao) sessoes.delete(sessao.hash);
  security.clearSessionCookie(res);
  res.json({ ok: true });
});

// Upload de planilha isolado por agente
app.post('/api/importar', requireAuth, upload.single('planilha'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });
    }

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

    filasPorAgente.set(req.agent.email, contatos);
    res.json({ ok: true, total: contatos.length });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao ler planilha: ' + err.message });
  }
});

// Retorna apenas a fila do agente logado
app.get('/api/estado', requireAuth, (req, res) => {
  const contatos = filasPorAgente.get(req.agent.email) || [];
  res.json({ contatos });
});

app.get('/healthz', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`Discador Sequencial multilogin rodando na porta ${PORT}`);
});