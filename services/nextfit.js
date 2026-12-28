const db = require('./database');

const BASE_URL = 'https://apiadm.nextfit.com.br/api';
const NEXTFIT_HEADERS = {
  'Origin': 'https://adm.nextfit.com.br',
  'Referer': 'https://adm.nextfit.com.br/'
};

async function loginNextFit({ username, password, code }) {
  const email = String(username || '').trim().toLowerCase();
  const body = new URLSearchParams({
    username: email,
    password: String(password || ''),
    grant_type: 'password',
    code: String(code || '').trim()
  });

  const res = await fetch(`${BASE_URL}/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...NEXTFIT_HEADERS
    },
    body: body.toString()
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.Message || `Falha no login Next Fit (HTTP ${res.status})`);
  }

  return {
    userEmail: email,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresAt: Date.now() + ((data.expires_in || 1800) - 120) * 1000
  };
}

async function refreshAgentToken(agentSession) {
  if (!agentSession.nfRefreshToken) {
    throw new Error('Sessão Next Fit expirada. Faça login novamente.');
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: agentSession.nfRefreshToken
  });

  const res = await fetch(`${BASE_URL}/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...NEXTFIT_HEADERS
    },
    body: body.toString()
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('Refresh token expirado. Faça login novamente no discador.');
  }

  agentSession.nfAccessToken = data.access_token;
  if (data.refresh_token) agentSession.nfRefreshToken = data.refresh_token;
  agentSession.nfExpiresAt = Date.now() + ((data.expires_in || 1800) - 120) * 1000;

  await db.updateUserSessionNextFitTokens(agentSession.hash, {
    accessToken: agentSession.nfAccessToken,
    refreshToken: agentSession.nfRefreshToken,
    expiresAt: agentSession.nfExpiresAt
  });

  return agentSession.nfAccessToken;
}

async function getValidAgentToken(agentSession) {
  if (!agentSession?.nfAccessToken) {
    throw new Error('Token Next Fit ausente. Saia e entre novamente no discador.');
  }
  if (Date.now() >= (agentSession.nfExpiresAt || 0)) {
    return refreshAgentToken(agentSession);
  }
  return agentSession.nfAccessToken;
}

async function obterDadosCliente(codigoCadastro, agentSession, retried = false) {
  const token = await getValidAgentToken(agentSession);

  const filterDono = JSON.stringify([
    { property: 'CodigoCadastro', operator: 'equal', value: String(codigoCadastro), and: false }
  ]);
  const urlDono = `${BASE_URL}/CadastroDono/Listar?filter=${encodeURIComponent(filterDono)}&includes=${encodeURIComponent('[]')}`;

  const filterCad = JSON.stringify([
    { property: 'Id', operator: 'equal', value: String(codigoCadastro), and: false }
  ]);
  const urlCad = `${BASE_URL}/Cadastro/Listar?filter=${encodeURIComponent(filterCad)}&includes=${encodeURIComponent(JSON.stringify(['Cidade']))}`;

  const [resDono, resCad] = await Promise.all([
    fetch(urlDono, { method: 'GET', headers: { Authorization: `Bearer ${token}`, ...NEXTFIT_HEADERS } }),
    fetch(urlCad, { method: 'GET', headers: { Authorization: `Bearer ${token}`, ...NEXTFIT_HEADERS } })
  ]);

  if ((resDono.status === 401 || resCad.status === 401) && !retried) {
    await refreshAgentToken(agentSession);
    return obterDadosCliente(codigoCadastro, agentSession, true);
  }

  const dataDono = await resDono.json().catch(() => ({}));
  const dataCad = await resCad.json().catch(() => ({}));

  const dono = (dataDono.Content || [])[0];
  const cliente = (dataCad.Content || [])[0];
  if (!dono && !cliente) {
    return { nome: `Cliente ${codigoCadastro}`, nomeFantasia: '', telefoneRaw: '' };
  }

  const nomeDono = String(dono?.Nome || '').trim();
  const nomeFantasia = String(cliente?.Nome || cliente?.RazaoSocial || '').trim();

  const telDono = `${String(dono?.DddCelular || '').replace(/\D/g, '')}${String(dono?.Celular || '').replace(/\D/g, '')}`;
  const telCad = `${String(cliente?.DddFone || '').replace(/\D/g, '')}${String(cliente?.Fone || '').replace(/\D/g, '')}`;

  return {
    nome: nomeDono || nomeFantasia || `Cliente ${codigoCadastro}`,
    nomeFantasia,
    telefoneRaw: telDono || telCad
  };
}

module.exports = {
  loginNextFit,
  obterDadosCliente
};