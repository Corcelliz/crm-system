'use strict';

/**
 * Ambiente isolado para os testes de API.
 *
 * Este módulo PRECISA ser o primeiro `require` de cada arquivo de teste: ele define
 * NODE_ENV, DATA_DIR (pasta temporária) e JWT_SECRET antes de qualquer módulo de
 * `server/` ser carregado, para que o banco real em `data/` e os segredos reais
 * nunca sejam tocados.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = TMP_DIR;
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

// Trava de segurança: confirma que a configuração aponta para a pasta temporária
// antes de carregar o módulo do banco (que abre o arquivo no `require`).
const config = require('../../server/config');
if (!config.DB_FILE.startsWith(TMP_DIR + path.sep) || config.DATA_DIR === path.join(ROOT, 'data')) {
  throw new Error(`Ambiente de teste inseguro: o banco apontaria para ${config.DB_FILE}. Abortando.`);
}

const database = require('../../server/db/database');
const { hashPasswordSync } = require('../../server/utils/password');
const { createApp } = require('../../server/app');

/** @typedef {'admin'|'colaborador'} Role */
/** @typedef {{ id: number, email: string, password: string, role: Role, name: string }} TestUser */
/** @typedef {{ status: number, body: any, headers: Headers, cookies: string[] }} ApiResponse */

const DEFAULT_PASSWORD = 'Senha1234';

let baseUrl = null;
let emailCounter = 0;
let ipCounter = 0;

/** Um hash por senha basta: o scrypt é caro e as fixtures repetem a senha padrão. */
const hashCache = new Map();
function hashFor(password) {
  if (!hashCache.has(password)) hashCache.set(password, hashPasswordSync(password));
  return hashCache.get(password);
}

function uniqueEmail() {
  emailCounter += 1;
  return `u${Date.now()}-${emailCounter}@teste.local`;
}

function uniqueIp() {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

/**
 * Sobe o app em 127.0.0.1:0. Chamar uma vez por arquivo (em `before`).
 * @returns {Promise<{
 *   baseUrl: string,
 *   db: { get: Function, all: Function, run: Function, saveSettings: Function },
 *   close: () => Promise<void>,
 * }>}
 */
async function startTestServer() {
  if (baseUrl) throw new Error('startTestServer() já foi chamado neste arquivo de teste.');
  const app = createApp();
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.once('error', reject);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;

  async function close() {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    baseUrl = null;
    database.db.close();
    fs.rmSync(TMP_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return {
    baseUrl,
    db: { get: database.get, all: database.all, run: database.run, saveSettings: database.saveSettings },
    close,
  };
}

/**
 * Cria usuário direto no banco (senha com hashPasswordSync). E-mail único se omitido.
 * @param {{ role?: Role, status?: 'ativo'|'inativo', email?: string, password?: string, name?: string }} [opts]
 * @returns {TestUser}
 */
function createUser(opts = {}) {
  const role = opts.role ?? 'colaborador';
  const email = (opts.email ?? uniqueEmail()).trim().toLowerCase();
  const password = opts.password ?? DEFAULT_PASSWORD;
  const name = opts.name ?? `Usuário ${email}`;
  const ts = database.now();
  const { lastId } = database.run(
    `INSERT INTO users (name, email, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [name, email, hashFor(password), role, opts.status ?? 'ativo', ts, ts],
  );
  return { id: lastId, email, password, role, name };
}

/**
 * Cria cliente direto no banco (fixture para GET/PUT/DELETE).
 * @param {{ ownerId: number|null, company?: string, contact_name?: string, status?: string, segment?: string|null, city?: string|null, email?: string|null }} opts
 * @returns {{ id: number, company: string }}
 */
function createClient(opts) {
  const company = opts.company ?? `Empresa ${crypto.randomUUID().slice(0, 8)}`;
  const ts = database.now();
  const { lastId } = database.run(
    `INSERT INTO clients (company, contact_name, email, segment, city, status, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      company,
      opts.contact_name ?? 'Contato Teste',
      opts.email ?? null,
      opts.segment ?? null,
      opts.city ?? null,
      opts.status ?? 'lead',
      opts.ownerId,
      ts,
      ts,
    ],
  );
  return { id: lastId, company };
}

/**
 * Cria negócio direto no banco (para testar transferência de carteira).
 * @param {{ clientId: number, ownerId: number|null, stage: string, value?: number }} opts
 * @returns {{ id: number }}
 */
function createDeal(opts) {
  const ts = database.now();
  const { lastId } = database.run(
    `INSERT INTO deals (title, client_id, owner_id, value, stage, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [`Negócio ${opts.stage}`, opts.clientId, opts.ownerId, opts.value ?? 1000, opts.stage, ts, ts],
  );
  return { id: lastId };
}

/**
 * Chamada HTTP à API. Envia JSON, `x-requested-with: CRMSystem` (salvo csrf:false),
 * `Cookie` (se informado) e `X-Forwarded-For` (se `ip` informado).
 * @param {string} method
 * @param {string} urlPath  ex.: '/api/clients?scope=all'
 * @param {{ body?: unknown, cookie?: string|null, ip?: string, csrf?: boolean, rawBody?: string }} [opts]
 * @returns {Promise<ApiResponse>}
 */
async function api(method, urlPath, opts = {}) {
  if (!baseUrl) throw new Error('Servidor de teste não iniciado: chame startTestServer() no before().');
  /** @type {Record<string, string>} */
  const headers = {};
  if (opts.csrf !== false) headers[config.CSRF_HEADER] = config.CSRF_VALUE;
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.ip) headers['x-forwarded-for'] = opts.ip;

  let payload;
  if (opts.rawBody !== undefined) payload = opts.rawBody;
  else if (opts.body !== undefined) payload = JSON.stringify(opts.body);
  if (payload !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(baseUrl + urlPath, { method, headers, body: payload });
  const text = await res.text();
  let body = null;
  if ((res.headers.get('content-type') || '').includes('application/json') && text) {
    body = JSON.parse(text);
  }
  return { status: res.status, body, headers: res.headers, cookies: res.headers.getSetCookie() };
}

/**
 * Extrai o par 'crm_system_session=<jwt>' de uma lista de Set-Cookie.
 * @param {string[]} cookies
 * @returns {string|null}
 */
function sessionCookie(cookies) {
  const found = cookies.find((c) => c.startsWith(`${config.COOKIE_NAME}=`));
  if (!found) return null;
  const pair = found.split(';')[0];
  return pair === `${config.COOKIE_NAME}=` ? null : pair;
}

/**
 * POST /api/auth/login. `ip` padrão = IP único por chamada.
 * @param {string} email
 * @param {string} password
 * @param {{ remember?: boolean, ip?: string }} [opts]
 * @returns {Promise<ApiResponse & { cookie: string|null }>}
 */
async function login(email, password, opts = {}) {
  const body = { email, password };
  if (opts.remember !== undefined) body.remember = opts.remember;
  const res = await api('POST', '/api/auth/login', { body, ip: opts.ip ?? uniqueIp() });
  return { ...res, cookie: sessionCookie(res.cookies) };
}

/**
 * Atalho: cria usuário e devolve { user, cookie } já logado.
 * @param {{ role?: Role, email?: string, password?: string, name?: string }} [opts]
 * @returns {Promise<{ user: TestUser, cookie: string }>}
 */
async function loggedUser(opts = {}) {
  const user = createUser(opts);
  const res = await login(user.email, user.password);
  if (res.status !== 200 || !res.cookie) {
    throw new Error(`Falha ao logar usuário de teste (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return { user, cookie: res.cookie };
}

module.exports = {
  startTestServer,
  createUser,
  createClient,
  createDeal,
  api,
  login,
  loggedUser,
  sessionCookie,
  uniqueIp,
  TMP_DIR,
};
