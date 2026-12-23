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
    expiresAt: Date.now() + ((data.expires_in || 1800) - 120) * 1000
  };
}

module.exports = {
  loginNextFit
};