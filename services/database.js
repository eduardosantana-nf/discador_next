const { Pool } = require('pg');
const security = require('./security');

let pool = null;

// Fallbacks em memória caso rode local sem DATABASE_URL
const memUserSessions = new Map();
const memAuthSessions = new Map();
const memQueues = new Map();

async function initDB() {
  if (!process.env.DATABASE_URL) {
    console.warn('[DB] DATABASE_URL não definida. Usando memória RAM (sessões serão perdidas ao reiniciar).');
    return;
  }

  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS dialer_user_sessions (
      token_hash VARCHAR(64) PRIMARY KEY,
      user_email VARCHAR(160) NOT NULL,
      nome VARCHAR(160),
      ramal VARCHAR(40),
      nf_access_token TEXT,
      nf_refresh_token TEXT,
      nf_expires_at BIGINT DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_dialer_sessions_expires ON dialer_user_sessions (expires_at);

    CREATE TABLE IF NOT EXISTS dialer_auth_sessions (
      id VARCHAR(60) PRIMARY KEY,
      access_token TEXT,
      refresh_token TEXT,
      expires_at BIGINT DEFAULT 0,
      user_email TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dialer_queues (
      user_email VARCHAR(160) PRIMARY KEY,
      contatos_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  console.log('[DB] PostgreSQL conectado e tabelas do discador prontas.');
}

/* ==================== SESSÕES DE USUÁRIOS (MULTILOGIN) ==================== */

async function createUserSession({ rawToken, email, nome, ramal, nfAccessToken, nfRefreshToken, nfExpiresAt, ttlMs }) {
  const tokenHash = security.hashToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlMs);
  const encAccess = nfAccessToken ? security.encryptSecret(nfAccessToken) : null;
  const encRefresh = nfRefreshToken ? security.encryptSecret(nfRefreshToken) : null;

  if (pool) {
    await pool.query(
      `INSERT INTO dialer_user_sessions (
         token_hash, user_email, nome, ramal, nf_access_token, nf_refresh_token, nf_expires_at, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [tokenHash, email, nome, ramal, encAccess, encRefresh, nfExpiresAt || 0, expiresAt]
    );
    return;
  }

  memUserSessions.set(tokenHash, {
    email,
    nome,
    ramal,
    nfAccessToken: nfAccessToken || null,
    nfRefreshToken: nfRefreshToken || null,
    nfExpiresAt: nfExpiresAt || 0,
    expiresAt: expiresAt.getTime()
  });
}

async function getUserSession(rawToken) {
  if (!rawToken) return null;
  const tokenHash = security.hashToken(rawToken);

  if (pool) {
    const res = await pool.query(
      `SELECT * FROM dialer_user_sessions WHERE token_hash = $1 AND expires_at > NOW()`,
      [tokenHash]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      hash: tokenHash,
      email: r.user_email,
      nome: r.nome,
      ramal: r.ramal,
      nfAccessToken: r.nf_access_token ? security.decryptSecret(r.nf_access_token) : null,
      nfRefreshToken: r.nf_refresh_token ? security.decryptSecret(r.nf_refresh_token) : null,
      nfExpiresAt: Number(r.nf_expires_at || 0),
      expiresAt: new Date(r.expires_at).getTime()
    };
  }

  const s = memUserSessions.get(tokenHash);
  if (!s || Date.now() > s.expiresAt) {
    memUserSessions.delete(tokenHash);
    return null;
  }
  return { hash: tokenHash, ...s };
}

async function updateUserSessionNextFitTokens(tokenHash, { accessToken, refreshToken, expiresAt }) {
  const encAccess = accessToken ? security.encryptSecret(accessToken) : null;
  const encRefresh = refreshToken ? security.encryptSecret(refreshToken) : null;

  if (pool) {
    await pool.query(
      `UPDATE dialer_user_sessions
       SET nf_access_token = $1,
           nf_refresh_token = COALESCE($2, nf_refresh_token),
           nf_expires_at = $3
       WHERE token_hash = $4`,
      [encAccess, encRefresh, expiresAt || 0, tokenHash]
    );
    return;
  }

  const s = memUserSessions.get(tokenHash);
  if (s) {
    s.nfAccessToken = accessToken || s.nfAccessToken;
    if (refreshToken) s.nfRefreshToken = refreshToken;
    s.nfExpiresAt = expiresAt || s.nfExpiresAt;
  }
}

async function deleteUserSession(rawToken) {
  if (!rawToken) return;
  const tokenHash = security.hashToken(rawToken);
  if (pool) {
    await pool.query(`DELETE FROM dialer_user_sessions WHERE token_hash = $1`, [tokenHash]);
    return;
  }
  memUserSessions.delete(tokenHash);
}

/* ==================== SESSÕES COMPARTILHADAS (POWER BI) ==================== */

async function saveNamedAuthSession(sessionId, session) {
  const encAccess = session.accessToken ? security.encryptSecret(session.accessToken) : null;
  const encRefresh = session.refreshToken ? security.encryptSecret(session.refreshToken) : null;

  if (pool) {
    await pool.query(
      `INSERT INTO dialer_auth_sessions (id, access_token, refresh_token, expires_at, user_email, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (id) DO UPDATE SET
         access_token = EXCLUDED.access_token,
         refresh_token = EXCLUDED.refresh_token,
         expires_at = EXCLUDED.expires_at,
         user_email = EXCLUDED.user_email,
         updated_at = NOW()`,
      [sessionId, encAccess, encRefresh, session.expiresAt || 0, session.userEmail || null]
    );
    return;
  }
  memAuthSessions.set(sessionId, { ...session });
}

async function getNamedAuthSession(sessionId) {
  if (pool) {
    const res = await pool.query(`SELECT * FROM dialer_auth_sessions WHERE id = $1`, [sessionId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      accessToken: r.access_token ? security.decryptSecret(r.access_token) : null,
      refreshToken: r.refresh_token ? security.decryptSecret(r.refresh_token) : null,
      expiresAt: Number(r.expires_at || 0),
      userEmail: r.user_email
    };
  }
  return memAuthSessions.get(sessionId) || null;
}

async function clearNamedAuthSession(sessionId) {
  if (pool) {
    await pool.query(`DELETE FROM dialer_auth_sessions WHERE id = $1`, [sessionId]);
    return;
  }
  memAuthSessions.delete(sessionId);
}

/* ==================== FILAS POR AGENTE ==================== */

async function saveQueue(email, contatos) {
  if (pool) {
    await pool.query(
      `INSERT INTO dialer_queues (user_email, contatos_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_email) DO UPDATE SET
         contatos_json = EXCLUDED.contatos_json,
         updated_at = NOW()`,
      [email, JSON.stringify(contatos || [])]
    );
    return;
  }
  memQueues.set(email, contatos || []);
}

async function getQueue(email) {
  if (pool) {
    const res = await pool.query(
      `SELECT contatos_json FROM dialer_queues WHERE user_email = $1`,
      [email]
    );
    return Array.isArray(res.rows[0]?.contatos_json) ? res.rows[0].contatos_json : [];
  }
  return memQueues.get(email) || [];
}

module.exports = {
  initDB,
  createUserSession,
  getUserSession,
  updateUserSessionNextFitTokens,
  deleteUserSession,
  saveNamedAuthSession,
  getNamedAuthSession,
  clearNamedAuthSession,
  saveQueue,
  getQueue
};