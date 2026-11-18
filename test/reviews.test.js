const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { Readable } = require('node:stream');
const { once } = require('node:events');
const { handleReviewsRequest, importReviews, parseWorkbook, requestVerification, submitReview, verifyToken } = require('../reviews');

const workbookPath = path.join(__dirname, '..', 'attached_assets', 'transfert_avis_clients-v18_1794997340874.xlsx');

test('the official workbook imports 14 authentic reviews and ignores its summary row', async () => {
  const buffer = await fs.readFile(workbookPath);
  const rows = await parseWorkbook(buffer);
  assert.equal(rows.length, 14);
  assert.equal(rows.some((row) => String(row[0]).includes('Moyenne générale')), false);
  assert.ok(rows.every((row) => row.length === 8));
  assert.ok(rows.every((row) => row[2] >= 3 && row[2] <= 5));
  assert.ok(rows.every((row) => row[7].length > 0));
  const average = rows.reduce((sum, row) => sum + row[2], 0) / rows.length;
  assert.ok(average >= 4.6);
  assert.equal(average.toFixed(1), '4.6');
  assert.ok(rows.some((row) => row[0] === 'Marine C.' && row[7].includes('Mes diapos sont enfin digestes')));
});

test('import uses all eight official fields and ignores duplicate rows', async () => {
  const buffer = await fs.readFile(workbookPath);
  let queryText = '';
  let parameters = [];
  const result = await importReviews({
    async query(sql, values) {
      queryText = sql;
      parameters = values;
      return { rowCount: 14 };
    },
  }, buffer);

  assert.deepEqual(result, { total: 14, imported: 14, skipped: 0 });
  assert.match(queryText, /ON CONFLICT DO NOTHING/);
  assert.equal(parameters.length, 14 * 8);
});

test('public review response includes the global and three category scores', async () => {
  const response = {};
  const review = {
    prenom: 'Test', secteur_activite: 'Formation', note_globale: '4.3',
    note_interet: 4, note_accessibilite: 5, note_plaisir: 4,
    date_publication: '2026-11-18', commentaire: 'Avis de test.',
  };
  const res = {
    writeHead(status) { response.status = status; },
    end(body) { response.body = JSON.parse(body); },
  };
  await handleReviewsRequest({ url: '/api/reviews', method: 'GET' }, res, {
    async query(sql) {
      return sql.includes('COUNT(*)')
        ? { rows: [{ count: 1, average: '4.3' }] }
        : { rows: [review] };
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.reviews[0].note_globale, '4.3');
  assert.equal(response.body.reviews[0].note_interet, 4);
  assert.equal(response.body.reviews[0].note_accessibilite, 5);
  assert.equal(response.body.reviews[0].note_plaisir, 4);
});

test('verification stays closed until real email sending is explicitly enabled', async () => {
  const old = process.env.REVIEW_EMAILS_ENABLED;
  delete process.env.REVIEW_EMAILS_ENABLED;
  const response = {};
  const res = {
    writeHead(status, headers) { response.status = status; response.headers = headers; },
    end(body) { response.body = JSON.parse(body); },
  };
  await requestVerification({}, res, { query: async () => { throw new Error('must not query'); } });
  if (old !== undefined) process.env.REVIEW_EMAILS_ENABLED = old;
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'verification_non_configuree');
});

test('expired or malformed review tokens cannot open a submission session', async () => {
  const response = {};
  const req = Readable.from([Buffer.from(JSON.stringify({ token: 'bad' }))]);
  const res = {
    writeHead(status) { response.status = status; },
    end(body) { response.body = JSON.parse(body); },
  };
  await verifyToken(req, res, { connect: async () => { throw new Error('must not connect'); } });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'lien_invalide');
});

test('invalid ratings and missing consent are rejected before storage', async () => {
  const response = {};
  const req = Readable.from([Buffer.from(JSON.stringify({
    prenom: 'Test', secteur_activite: 'Test', note_interet: 2,
    note_accessibilite: 5, note_plaisir: 5, commentaire: 'Test', consent: true,
  }))]);
  req.headers = {};
  const res = {
    writeHead(status) { response.status = status; },
    end(body) { response.body = JSON.parse(body); },
  };
  await submitReview(req, res, { connect: async () => { throw new Error('must not connect'); } });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'avis_invalide');
});

test('a valid email session submits the computed score and consumes the session', async () => {
  const response = {};
  const session = 's'.repeat(43);
  const req = Readable.from([Buffer.from(JSON.stringify({
    prenom: 'Test T.', secteur_activite: 'Formation', note_interet: 3,
    note_accessibilite: 4, note_plaisir: 5, commentaire: 'Retour authentique.', consent: true,
  }))]);
  req.headers = { cookie: `review_session=${session}` };
  const inserts = [];
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
      if (/UPDATE review_sessions/.test(sql)) return { rowCount: 1, rows: [{ email_hash: 'e'.repeat(64) }] };
      inserts.push({ sql, params });
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const res = {
    writeHead(status) { response.status = status; },
    end(body) { response.body = JSON.parse(body); },
  };
  await submitReview(req, res, { connect: async () => client });
  const reviewInsert = inserts.find((entry) => /INSERT INTO reviews/.test(entry.sql));
  assert.equal(response.status, 201);
  assert.equal(response.body.ok, true);
  assert.equal(reviewInsert.params[2], 4);
  assert.equal(reviewInsert.params[6], 'Retour authentique.');
});

test('a verified token creates an HTTP-only session cookie', async () => {
  const response = {};
  const token = 't'.repeat(43);
  let tokenConsumed = false;
  const req = Readable.from([Buffer.from(JSON.stringify({ token }))]);
  req.headers = {};
  const client = {
    async query(sql) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
      if (/UPDATE review_verification_tokens/.test(sql)) {
        if (tokenConsumed) return { rowCount: 0, rows: [] };
        tokenConsumed = true;
        return { rowCount: 1, rows: [{ email_hash: 'e'.repeat(64) }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const res = {
    writeHead(status, headers) { response.status = status; response.headers = headers; },
    end(body) { response.body = JSON.parse(body); },
  };
  await verifyToken(req, res, { connect: async () => client });
  assert.equal(response.status, 200);
  assert.match(response.headers['Set-Cookie'], /HttpOnly/);
  assert.match(response.headers['Set-Cookie'], /SameSite=Strict/);
  assert.equal(response.body.ok, true);
});

test('the Excel import route requires admin auth and imports the workbook', async (t) => {
  const oldPassword = process.env.ADMIN_PAYMENT_LINKS_PASSWORD;
  process.env.ADMIN_PAYMENT_LINKS_PASSWORD = 'test-only-password';
  const buffer = await fs.readFile(workbookPath);
  let insertCount = 0;
  const server = http.createServer((req, res) => {
    handleReviewsRequest(req, res, {
      async query(sql, params) {
        assert.match(sql, /ON CONFLICT DO NOTHING/);
        assert.equal(params.length, 112);
        insertCount += 1;
        return { rowCount: 14 };
      },
    }).catch(() => res.writeHead(500).end());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    if (oldPassword === undefined) delete process.env.ADMIN_PAYMENT_LINKS_PASSWORD;
    else process.env.ADMIN_PAYMENT_LINKS_PASSWORD = oldPassword;
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const denied = await fetch(`${url}/admin/reviews`);
  assert.equal(denied.status, 401);

  const form = new FormData();
  form.append('file', new Blob([buffer]), 'reviews.xlsx');
  const auth = Buffer.from('admin:test-only-password').toString('base64');
  const response = await fetch(`${url}/admin/reviews/import`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}` },
    body: form,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { total: 14, imported: 14, skipped: 0 });
  assert.equal(insertCount, 1);
});

test('changing a published review comment requires admin auth and matches the exact prior text', async (t) => {
  const oldPassword = process.env.ADMIN_PAYMENT_LINKS_PASSWORD;
  process.env.ADMIN_PAYMENT_LINKS_PASSWORD = 'test-only-password';
  const prior = "Merci pour vos interventions. Ces cours furent très intéressants, autant personnellement que professionnellement. J'espère continuer ces cours tout au long de mon Bachelor à Win Sport School Genève.";
  const replacement = "Merci pour vos interventions. Ce fut très intéressants, autant personnellement que professionnellement. J'espère continuer ces cours tout au long de mon Bachelor à Win Sport School Genève.";
  const queries = [];
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
      if (/^SELECT ctid/.test(sql)) return { rowCount: 1, rows: [{ row_ref: '(0,1)' }] };
      if (/^UPDATE reviews/.test(sql)) return { rowCount: 1, rows: [{ prenom: 'Manèle S.', commentaire: replacement }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const server = http.createServer((req, res) => {
    handleReviewsRequest(req, res, {
      connect: async () => client,
    }).catch(() => res.writeHead(500).end());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    if (oldPassword === undefined) delete process.env.ADMIN_PAYMENT_LINKS_PASSWORD;
    else process.env.ADMIN_PAYMENT_LINKS_PASSWORD = oldPassword;
    server.close();
  });

  const url = `http://127.0.0.1:${server.address().port}/admin/reviews/update-comment`;
  const payload = { prenom: 'Manèle S.', oldComment: prior, newComment: replacement };
  const denied = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(denied.status, 401);
  assert.equal(queries.length, 0);

  const auth = Buffer.from('admin:test-only-password').toString('base64');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    review: { prenom: 'Manèle S.', commentaire: replacement },
  });
  assert.deepEqual(queries.find((query) => /^SELECT ctid/.test(query.sql)).params, ['Manèle S.', prior]);
  assert.equal(queries.at(-1).sql, 'COMMIT');
});
