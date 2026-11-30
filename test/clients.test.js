'use strict';

const h = require('./helpers/test-server'); // PRIMEIRO require: isola banco e segredos
const { before, after, describe, test } = require('node:test');
const assert = require('node:assert/strict');

let ctx;
before(async () => {
  ctx = await h.startTestServer();
});
after(() => ctx.close());

const NOT_FOUND = 'Cliente não encontrado.';

/** admin, colabA e colabB novos e logados. */
async function team() {
  const [admin, colabA, colabB] = await Promise.all([
    h.loggedUser({ role: 'admin' }),
    h.loggedUser({ role: 'colaborador' }),
    h.loggedUser({ role: 'colaborador' }),
  ]);
  return { admin, colabA, colabB };
}

const ids = (res) => res.body.clients.map((c) => c.id).sort((a, b) => a - b);
const sorted = (...list) => list.sort((a, b) => a - b);

function auditFor(action, clientId) {
  return ctx.db.all('SELECT * FROM audit_logs WHERE action = ? AND entity = ? AND entity_id = ?', [action, 'client', clientId]);
}

function validBody(extra = {}) {
  return { company: 'Empresa Válida', contact_name: 'Fulano de Tal', ...extra };
}

describe('sem autenticação', () => {
  test('todas as rotas → 401 NO_SESSION', async () => {
    const calls = [
      ['GET', '/api/clients'],
      ['GET', '/api/clients/1'],
      ['POST', '/api/clients'],
      ['PUT', '/api/clients/1'],
      ['DELETE', '/api/clients/1'],
    ];
    for (const [method, path] of calls) {
      const res = await h.api(method, path, method === 'GET' || method === 'DELETE' ? {} : { body: validBody() });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.body.code, 'NO_SESSION', `${method} ${path}`);
    }
  });

  test('POST sem cabeçalho CSRF → 403 CSRF', async () => {
    const res = await h.api('POST', '/api/clients', { body: validBody(), csrf: false });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'CSRF');
  });
});

describe('GET /api/clients (listagem)', () => {
  test('colaborador vê só os próprios, mesmo com scope=all', async () => {
    const { colabA, colabB } = await team();
    const a1 = h.createClient({ ownerId: colabA.user.id });
    const a2 = h.createClient({ ownerId: colabA.user.id });
    h.createClient({ ownerId: colabB.user.id });

    const res = await h.api('GET', '/api/clients', { cookie: colabA.cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(ids(res), sorted(a1.id, a2.id));
    assert.ok(Array.isArray(res.body.segments));
    assert.ok(Array.isArray(res.body.sources));
    const c = res.body.clients[0];
    for (const field of ['owner_name', 'open_deals', 'open_value', 'won_value', 'last_activity_at']) {
      assert.ok(field in c, `campo ${field}`);
    }
    assert.equal(c.owner_name, colabA.user.name);

    const all = await h.api('GET', '/api/clients?scope=all', { cookie: colabA.cookie });
    assert.equal(all.status, 200);
    assert.deepEqual(ids(all), sorted(a1.id, a2.id));
  });

  test('admin: próprios por padrão, todos com scope=all, filtro por owner', async () => {
    const { admin, colabA, colabB } = await team();
    const own = h.createClient({ ownerId: admin.user.id });
    const ca = h.createClient({ ownerId: colabA.user.id });
    const cb = h.createClient({ ownerId: colabB.user.id });

    const mine = await h.api('GET', '/api/clients', { cookie: admin.cookie });
    assert.deepEqual(ids(mine), [own.id]);

    const all = await h.api('GET', '/api/clients?scope=all', { cookie: admin.cookie });
    const allIds = ids(all);
    for (const id of [own.id, ca.id, cb.id]) assert.ok(allIds.includes(id));

    const byOwner = await h.api('GET', `/api/clients?scope=all&owner=${colabB.user.id}`, { cookie: admin.cookie });
    assert.deepEqual(ids(byOwner), [cb.id]);

    const bad = await h.api('GET', '/api/clients?scope=all&owner=abc', { cookie: admin.cookie });
    assert.equal(bad.status, 400);
  });

  test('filtros de status e segmento', async () => {
    const { colabA } = await team();
    const cliente = h.createClient({ ownerId: colabA.user.id, status: 'cliente', segment: 'Tecnologia' });
    const lead = h.createClient({ ownerId: colabA.user.id, status: 'lead', segment: 'Varejo' });

    const byStatus = await h.api('GET', '/api/clients?status=cliente', { cookie: colabA.cookie });
    assert.deepEqual(ids(byStatus), [cliente.id]);
    const badStatus = await h.api('GET', '/api/clients?status=xyz', { cookie: colabA.cookie });
    assert.equal(badStatus.status, 422);

    const bySegment = await h.api('GET', '/api/clients?segment=Varejo', { cookie: colabA.cookie });
    assert.deepEqual(ids(bySegment), [lead.id]);
    const bySegment2 = await h.api('GET', '/api/clients?segment=Tecnologia', { cookie: colabA.cookie });
    assert.deepEqual(ids(bySegment2), [cliente.id]);
    const badSegment = await h.api('GET', '/api/clients?segment=Foo', { cookie: colabA.cookie });
    assert.equal(badSegment.status, 422);
  });

  test('busca por empresa, contato, e-mail e cidade', async () => {
    const { colabA } = await team();
    const byCompany = h.createClient({ ownerId: colabA.user.id, company: 'Zebra Transportes' });
    const byContact = h.createClient({ ownerId: colabA.user.id, contact_name: 'Quintino Xavier' });
    const byEmail = h.createClient({ ownerId: colabA.user.id, email: 'compras@wolfram.test' });
    const byCity = h.createClient({ ownerId: colabA.user.id, city: 'Yporanga' });

    const cases = [
      ['zebra', byCompany.id],
      ['quintino', byContact.id],
      ['wolfram', byEmail.id],
      ['yporanga', byCity.id],
    ];
    for (const [term, expected] of cases) {
      const res = await h.api('GET', `/api/clients?search=${encodeURIComponent(term)}`, { cookie: colabA.cookie });
      assert.equal(res.status, 200);
      assert.deepEqual(ids(res), [expected], `busca "${term}"`);
    }
  });

  test('busca por % não funciona como curinga', async () => {
    const { colabA } = await team();
    const withPercent = h.createClient({ ownerId: colabA.user.id, company: 'Desconto 50% Ltda' });
    h.createClient({ ownerId: colabA.user.id, company: 'Sem Curinga Ltda' });

    const res = await h.api('GET', `/api/clients?search=${encodeURIComponent('%')}`, { cookie: colabA.cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(ids(res), [withPercent.id]);
  });
});

describe('GET /api/clients/:id (detalhe)', () => {
  test('dono vê; colaborador alheio recebe 404; admin vê qualquer um', async () => {
    const { admin, colabA, colabB } = await team();
    const client = h.createClient({ ownerId: colabA.user.id });

    const owner = await h.api('GET', `/api/clients/${client.id}`, { cookie: colabA.cookie });
    assert.equal(owner.status, 200);
    assert.equal(owner.body.client.id, client.id);
    assert.ok(Array.isArray(owner.body.deals));
    assert.ok(Array.isArray(owner.body.activities));
    assert.ok(Array.isArray(owner.body.tasks));

    const other = await h.api('GET', `/api/clients/${client.id}`, { cookie: colabB.cookie });
    assert.equal(other.status, 404);
    assert.equal(other.body.error, NOT_FOUND);

    const adm = await h.api('GET', `/api/clients/${client.id}`, { cookie: admin.cookie });
    assert.equal(adm.status, 200);
  });

  test('inexistente → 404; id inválido → 400', async () => {
    const { colabA } = await team();
    const missing = await h.api('GET', '/api/clients/999999', { cookie: colabA.cookie });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, NOT_FOUND);
    assert.equal((await h.api('GET', '/api/clients/abc', { cookie: colabA.cookie })).status, 400);
    assert.equal((await h.api('GET', '/api/clients/0', { cookie: colabA.cookie })).status, 400);
  });
});

describe('POST /api/clients (criar)', () => {
  test('colaborador cria; dono é ele mesmo, com normalizações e auditoria', async () => {
    const { colabA, colabB } = await team();
    const res = await h.api('POST', '/api/clients', {
      cookie: colabA.cookie,
      body: validBody({ owner_id: colabB.user.id, state: 'sp', email: 'Contato@Empresa.COM' }),
    });
    assert.equal(res.status, 201);
    const c = res.body.client;
    assert.equal(c.owner_id, colabA.user.id);
    assert.equal(c.status, 'lead');
    assert.equal(c.state, 'SP');
    assert.equal(c.email, 'contato@empresa.com');
    assert.equal(auditFor('client.create', c.id).length, 1);
  });

  test('admin escolhe o responsável', async () => {
    const { admin, colabA } = await team();
    const withOwner = await h.api('POST', '/api/clients', {
      cookie: admin.cookie,
      body: validBody({ owner_id: colabA.user.id }),
    });
    assert.equal(withOwner.status, 201);
    assert.equal(withOwner.body.client.owner_id, colabA.user.id);

    const noOwner = await h.api('POST', '/api/clients', { cookie: admin.cookie, body: validBody() });
    assert.equal(noOwner.status, 201);
    assert.equal(noOwner.body.client.owner_id, admin.user.id);
  });

  test('admin: responsável inativo, inexistente ou inválido é recusado', async () => {
    const { admin } = await team();
    const inactive = h.createUser({ status: 'inativo' });

    for (const ownerId of [inactive.id, 999999]) {
      const res = await h.api('POST', '/api/clients', { cookie: admin.cookie, body: validBody({ owner_id: ownerId }) });
      assert.equal(res.status, 422, `owner_id ${ownerId}`);
      assert.equal(res.body.error, 'Escolha um responsável ativo.');
    }
    const bad = await h.api('POST', '/api/clients', { cookie: admin.cookie, body: validBody({ owner_id: 'abc' }) });
    assert.equal(bad.status, 400);
  });

  test('validações do corpo → 422 com mensagem', async () => {
    const { colabA } = await team();
    const cases = [
      [{ contact_name: 'Fulano' }, 'Preencha o campo empresa.'],
      [validBody({ company: 'A' }), 'Empresa precisa ter pelo menos 2 caracteres.'],
      [validBody({ company: 'A'.repeat(121) }), 'Empresa pode ter no máximo 120 caracteres.'],
      [{ company: 'Empresa X' }, 'Preencha o campo contato.'],
      [validBody({ email: 'x@y' }), 'Informe um e-mail válido.'],
      [validBody({ segment: 'Mineração' }), 'Segmento: opção inválida.'],
      [validBody({ source: 'Rádio' }), 'Origem: opção inválida.'],
      [validBody({ status: 'vip' }), 'Status: opção inválida.'],
      [validBody({ state: 'S' }), 'UF precisa ter pelo menos 2 caracteres.'],
      [validBody({ state: 'SPX' }), 'UF pode ter no máximo 2 caracteres.'],
      [validBody({ notes: 'n'.repeat(2001) }), 'Observações pode ter no máximo 2000 caracteres.'],
      [validBody({ company: {} }), 'Empresa: valor inválido.'],
    ];
    for (const [body, message] of cases) {
      const res = await h.api('POST', '/api/clients', { cookie: colabA.cookie, body });
      assert.equal(res.status, 422, JSON.stringify(body).slice(0, 80));
      assert.equal(res.body.error, message);
    }
    const count = ctx.db.get('SELECT COUNT(*) AS n FROM clients WHERE owner_id = ?', [colabA.user.id]);
    assert.equal(count.n, 0);
  });
});

describe('PUT /api/clients/:id (atualizar)', () => {
  test('dono atualiza; omitir status volta para lead (substituição completa)', async () => {
    const { colabA } = await team();
    const client = h.createClient({ ownerId: colabA.user.id, status: 'cliente' });

    const res = await h.api('PUT', `/api/clients/${client.id}`, {
      cookie: colabA.cookie,
      body: validBody({ company: 'Nome Novo', city: 'Campinas' }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.client.company, 'Nome Novo');
    assert.equal(res.body.client.city, 'Campinas');
    assert.equal(res.body.client.status, 'lead');
    assert.equal(auditFor('client.update', client.id).length, 1);
  });

  test('colaborador em cliente alheio → 404; inexistente → 404', async () => {
    const { colabA, colabB } = await team();
    const client = h.createClient({ ownerId: colabA.user.id, company: 'Original' });

    const other = await h.api('PUT', `/api/clients/${client.id}`, { cookie: colabB.cookie, body: validBody() });
    assert.equal(other.status, 404);
    assert.equal(other.body.error, NOT_FOUND);
    assert.equal(ctx.db.get('SELECT company FROM clients WHERE id = ?', [client.id]).company, 'Original');

    const missing = await h.api('PUT', '/api/clients/999999', { cookie: colabA.cookie, body: validBody() });
    assert.equal(missing.status, 404);
  });

  test('colaborador não consegue trocar o dono', async () => {
    const { colabA, colabB } = await team();
    const client = h.createClient({ ownerId: colabA.user.id });
    const res = await h.api('PUT', `/api/clients/${client.id}`, {
      cookie: colabA.cookie,
      body: validBody({ owner_id: colabB.user.id }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.client.owner_id, colabA.user.id);
  });

  test('validação igual ao POST', async () => {
    const { colabA } = await team();
    const client = h.createClient({ ownerId: colabA.user.id });
    const res = await h.api('PUT', `/api/clients/${client.id}`, {
      cookie: colabA.cookie,
      body: validBody({ company: '' }),
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.error, 'Preencha o campo empresa.');
  });

  test('admin transfere carteira: negócios abertos acompanham, ganhos ficam', async () => {
    const { admin, colabA, colabB } = await team();
    const client = h.createClient({ ownerId: colabA.user.id });
    const open = h.createDeal({ clientId: client.id, ownerId: colabA.user.id, stage: 'proposta' });
    const won = h.createDeal({ clientId: client.id, ownerId: colabA.user.id, stage: 'ganho' });

    const res = await h.api('PUT', `/api/clients/${client.id}`, {
      cookie: admin.cookie,
      body: validBody({ owner_id: colabB.user.id }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.client.owner_id, colabB.user.id);

    assert.equal(ctx.db.get('SELECT owner_id FROM deals WHERE id = ?', [open.id]).owner_id, colabB.user.id);
    assert.equal(ctx.db.get('SELECT owner_id FROM deals WHERE id = ?', [won.id]).owner_id, colabA.user.id);

    const logs = auditFor('client.transfer', client.id);
    assert.equal(logs.length, 1);
    const details = JSON.parse(logs[0].details);
    assert.equal(details.de, colabA.user.id);
    assert.equal(details.para, colabB.user.id);

    const same = await h.api('PUT', `/api/clients/${client.id}`, {
      cookie: admin.cookie,
      body: validBody({ owner_id: colabB.user.id }),
    });
    assert.equal(same.status, 200);
    assert.equal(auditFor('client.update', client.id).length, 1);
  });
});

describe('DELETE /api/clients/:id (excluir)', () => {
  test('colaborador dono → 403 FORBIDDEN e o cliente continua', async () => {
    const { colabA } = await team();
    const client = h.createClient({ ownerId: colabA.user.id });
    const res = await h.api('DELETE', `/api/clients/${client.id}`, { cookie: colabA.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'FORBIDDEN');
    assert.ok(ctx.db.get('SELECT id FROM clients WHERE id = ?', [client.id]));
  });

  test('admin exclui; negócios vão junto (cascade) e há auditoria', async () => {
    const { admin, colabA } = await team();
    const client = h.createClient({ ownerId: colabA.user.id });
    const deal = h.createDeal({ clientId: client.id, ownerId: colabA.user.id, stage: 'negociacao' });

    const res = await h.api('DELETE', `/api/clients/${client.id}`, { cookie: admin.cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const after = await h.api('GET', `/api/clients/${client.id}`, { cookie: admin.cookie });
    assert.equal(after.status, 404);
    assert.equal(ctx.db.get('SELECT id FROM deals WHERE id = ?', [deal.id]), undefined);
    assert.equal(auditFor('client.delete', client.id).length, 1);
  });

  test('admin: inexistente → 404; id inválido → 400', async () => {
    const { admin } = await team();
    const missing = await h.api('DELETE', '/api/clients/999999', { cookie: admin.cookie });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, NOT_FOUND);
    assert.equal((await h.api('DELETE', '/api/clients/abc', { cookie: admin.cookie })).status, 400);
  });
});
