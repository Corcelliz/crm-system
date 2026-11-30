'use strict';

const h = require('./helpers/test-server'); // PRIMEIRO require: isola banco e segredos
const { before, after, describe, test } = require('node:test');
const assert = require('node:assert/strict');

let ctx;
before(async () => {
  ctx = await h.startTestServer();
});
after(() => ctx.close());

const INVALID_MSG = 'E-mail ou senha incorretos.';
const MISSING_MSG = 'Informe seu e-mail e sua senha.';

/** Últimas ações de auditoria de um e-mail. */
function auditActions(email) {
  return ctx.db.all('SELECT action FROM audit_logs WHERE user_email = ? ORDER BY id', [email]).map((r) => r.action);
}

function findCookie(cookies, name) {
  return cookies.find((c) => c.startsWith(`${name}=`));
}

describe('POST /api/auth/login', () => {
  test('colaborador entra com sucesso e recebe cookie de sessão', async () => {
    const user = h.createUser({ role: 'colaborador' });
    const res = await h.login(user.email, user.password);

    assert.equal(res.status, 200);
    assert.equal(res.body.redirect, '/colaborador');
    assert.equal(res.body.user.email, user.email);
    assert.equal(res.body.user.role, 'colaborador');
    assert.ok(!('password_hash' in res.body.user));
    assert.ok(!('token_version' in res.body.user));

    const raw = findCookie(res.cookies, 'crm_system_session');
    assert.ok(raw, 'deveria enviar o cookie de sessão');
    assert.ok(res.cookie);
    assert.match(raw, /HttpOnly/i);
    assert.match(raw, /SameSite=Strict/i);
    assert.doesNotMatch(raw, /Max-Age/i);

    const row = ctx.db.get('SELECT last_login_at FROM users WHERE id = ?', [user.id]);
    assert.ok(row.last_login_at);
    assert.ok(auditActions(user.email).includes('auth.login'));
  });

  test('administrador é redirecionado para /admin', async () => {
    const user = h.createUser({ role: 'admin' });
    const res = await h.login(user.email, user.password);
    assert.equal(res.status, 200);
    assert.equal(res.body.redirect, '/admin');
  });

  test('remember: true define Max-Age de 30 dias', async () => {
    const user = h.createUser();
    const res = await h.login(user.email, user.password, { remember: true });
    assert.equal(res.status, 200);
    const raw = findCookie(res.cookies, 'crm_system_session');
    assert.match(raw, new RegExp(`Max-Age=${30 * 86400}(;|$)`));
  });

  test('e-mail com maiúsculas e espaços é normalizado', async () => {
    const user = h.createUser();
    const messy = `  ${user.email.charAt(0).toUpperCase()}${user.email.slice(1).toUpperCase()} `;
    const res = await h.login(messy, user.password);
    assert.equal(res.status, 200);
    assert.equal(res.body.user.id, user.id);
  });

  test('senha errada → 401 INVALID_CREDENTIALS, sem cookie', async () => {
    const user = h.createUser();
    const res = await h.login(user.email, 'SenhaErrada99');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    assert.equal(res.body.error, INVALID_MSG);
    assert.ok(!('remaining' in res.body));
    assert.equal(res.cookie, null);
    assert.ok(auditActions(user.email).includes('auth.login_failed'));
  });

  test('usuário inexistente → mesma resposta da senha errada (sem enumeração)', async () => {
    const res = await h.login(`naoexiste-${Date.now()}@teste.local`, 'Qualquer123');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    assert.equal(res.body.error, INVALID_MSG);
    assert.equal(res.cookie, null);
  });

  test('campos faltando → 422', async () => {
    const ip = h.uniqueIp();
    const semEmail = await h.api('POST', '/api/auth/login', { body: { password: 'x' }, ip });
    const semSenha = await h.api('POST', '/api/auth/login', { body: { email: 'a@b.com' }, ip });
    const vazio = await h.api('POST', '/api/auth/login', { body: {}, ip });
    const semCorpo = await h.api('POST', '/api/auth/login', { ip });
    for (const res of [semEmail, semSenha, vazio, semCorpo]) {
      assert.equal(res.status, 422);
      assert.equal(res.body.error, MISSING_MSG);
    }
  });

  test('campos grandes demais → 422', async () => {
    const longEmail = `${'a'.repeat(149)}@teste.local`; // 161 caracteres
    assert.equal(longEmail.length, 161);
    const r1 = await h.login(longEmail, 'Senha1234');
    assert.equal(r1.status, 422);
    const r2 = await h.login('a@teste.local', 'x'.repeat(129));
    assert.equal(r2.status, 422);
  });

  test('JSON malformado → 400', async () => {
    const res = await h.api('POST', '/api/auth/login', { rawBody: '{x', ip: h.uniqueIp() });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Os dados enviados estão malformados.');
  });

  test('sem cabeçalho CSRF → 403 CSRF', async () => {
    const user = h.createUser();
    const res = await h.api('POST', '/api/auth/login', {
      body: { email: user.email, password: user.password },
      csrf: false,
      ip: h.uniqueIp(),
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'CSRF');
  });

  test('bloqueio por conta+IP após 5 falhas; outro IP continua liberado', async () => {
    const user = h.createUser();
    const ip = h.uniqueIp();

    for (let i = 1; i <= 2; i++) {
      const r = await h.login(user.email, 'Errada123', { ip });
      assert.equal(r.status, 401, `falha ${i}`);
      assert.ok(!('remaining' in r.body), `falha ${i} não deveria ter remaining`);
    }
    const r3 = await h.login(user.email, 'Errada123', { ip });
    assert.equal(r3.status, 401);
    assert.equal(r3.body.remaining, 2);
    const r4 = await h.login(user.email, 'Errada123', { ip });
    assert.equal(r4.status, 401);
    assert.equal(r4.body.remaining, 1);

    const r5 = await h.login(user.email, 'Errada123', { ip });
    assert.equal(r5.status, 429);
    assert.equal(r5.body.code, 'LOCKED');
    assert.ok(Number(r5.headers.get('retry-after')) > 0);
    assert.ok(r5.body.retryAfter > 0);

    const r6 = await h.login(user.email, user.password, { ip });
    assert.equal(r6.status, 429);
    assert.equal(r6.body.code, 'LOCKED');
    assert.equal(r6.cookie, null);

    const outroIp = await h.login(user.email, user.password, { ip: h.uniqueIp() });
    assert.equal(outroIp.status, 200);

    assert.ok(auditActions(user.email).includes('auth.locked'));
  });

  test('login com sucesso zera o contador de falhas', async () => {
    const user = h.createUser();
    const ip = h.uniqueIp();
    for (let i = 0; i < 2; i++) {
      assert.equal((await h.login(user.email, 'Errada123', { ip })).status, 401);
    }
    assert.equal((await h.login(user.email, user.password, { ip })).status, 200);
    for (let i = 0; i < 4; i++) {
      const r = await h.login(user.email, 'Errada123', { ip });
      assert.equal(r.status, 401, `falha ${i + 1} após sucesso`);
    }
  });

  test('limite por IP: 40 tentativas, a 41ª → 429 RATE_LIMITED', async () => {
    const ip = h.uniqueIp();
    for (let i = 1; i <= 40; i++) {
      const r = await h.api('POST', '/api/auth/login', { body: {}, ip });
      assert.equal(r.status, 422, `tentativa ${i}`);
    }
    const r41 = await h.api('POST', '/api/auth/login', { body: {}, ip });
    assert.equal(r41.status, 429);
    assert.equal(r41.body.code, 'RATE_LIMITED');
    assert.ok(Number(r41.headers.get('retry-after')) > 0);
  });

  test('conta inativa com senha certa → 403 ACCOUNT_DISABLED', async () => {
    const user = h.createUser({ status: 'inativo' });
    const res = await h.login(user.email, user.password);
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'ACCOUNT_DISABLED');
    assert.equal(res.cookie, null);
  });

  test('modo manutenção: colaborador 503, admin 200', async (t) => {
    const colab = h.createUser({ role: 'colaborador' });
    const admin = h.createUser({ role: 'admin' });
    ctx.db.saveSettings({ maintenance_mode: true });
    t.after(() => ctx.db.saveSettings({ maintenance_mode: false }));

    const rc = await h.login(colab.email, colab.password);
    assert.equal(rc.status, 503);
    assert.equal(rc.body.code, 'MAINTENANCE');
    assert.equal(rc.cookie, null);

    const ra = await h.login(admin.email, admin.password);
    assert.equal(ra.status, 200);
  });
});

describe('GET /api/auth/me', () => {
  test('sem cookie → 401 NO_SESSION', async () => {
    const res = await h.api('GET', '/api/auth/me');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'NO_SESSION');
  });

  test('cookie adulterado → 401 INVALID_SESSION', async () => {
    const { cookie } = await h.loggedUser();
    const tampered = `${cookie.slice(0, -3)}${cookie.endsWith('abc') ? 'xyz' : 'abc'}`;
    const r1 = await h.api('GET', '/api/auth/me', { cookie: tampered });
    assert.equal(r1.status, 401);
    assert.equal(r1.body.code, 'INVALID_SESSION');

    const r2 = await h.api('GET', '/api/auth/me', { cookie: 'crm_system_session=lixo.aleatorio.123' });
    assert.equal(r2.status, 401);
    assert.equal(r2.body.code, 'INVALID_SESSION');
  });

  test('logado → 200 com usuário, empresa e manutenção', async () => {
    const { user, cookie } = await h.loggedUser();
    const res = await h.api('GET', '/api/auth/me', { cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, user.email);
    assert.ok(!('password_hash' in res.body.user));
    assert.equal(typeof res.body.company, 'string');
    assert.equal(typeof res.body.maintenance, 'boolean');
  });

  test('token_version incrementado → 401 SESSION_REVOKED', async () => {
    const { user, cookie } = await h.loggedUser();
    ctx.db.run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [user.id]);
    const res = await h.api('GET', '/api/auth/me', { cookie });
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'SESSION_REVOKED');
  });

  test('conta desativada depois do login → 401 ACCOUNT_DISABLED', async () => {
    const { user, cookie } = await h.loggedUser();
    ctx.db.run("UPDATE users SET status = 'inativo' WHERE id = ?", [user.id]);
    const res = await h.api('GET', '/api/auth/me', { cookie });
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'ACCOUNT_DISABLED');
  });
});

describe('POST /api/auth/logout', () => {
  test('com sessão → 200, cookie limpo e auditoria', async () => {
    const { user, cookie } = await h.loggedUser();
    const res = await h.api('POST', '/api/auth/logout', { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const raw = findCookie(res.cookies, 'crm_system_session');
    assert.ok(raw, 'deveria enviar Set-Cookie limpando a sessão');
    assert.match(raw, /^crm_system_session=;/);
    const expires = /Expires=([^;]+)/i.exec(raw);
    assert.ok(expires, 'cookie limpo deveria ter Expires');
    assert.ok(new Date(expires[1]).getTime() < Date.now());

    assert.ok(auditActions(user.email).includes('auth.logout'));
    // Comportamento atual: o logout só apaga o cookie; não revoga o JWT (não afirmado aqui).
  });

  test('sem sessão → 200 { ok: true }', async () => {
    const res = await h.api('POST', '/api/auth/logout');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
  });
});
