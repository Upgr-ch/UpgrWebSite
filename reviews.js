const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const Busboy = require('busboy');

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const verificationRequests = new Map();
const REVIEW_COLUMNS = [
  'prenom', 'secteur_activite', 'note_globale', 'date_publication',
  'note_interet', 'note_accessibilite', 'note_plaisir', 'commentaire',
];

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function readJsonBody(req, maxBytes = 8 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('payload_trop_volumineux'), { statusCode: 413 }));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('json_invalide'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

function sendSystemeVerificationEmail(recipientAddress, token) {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.SYSTEMEIO_API_KEY || '';
    if (!apiKey || process.env.REVIEW_EMAILS_ENABLED !== 'true') {
      return reject(new Error('verification_non_configuree'));
    }
    const link = `https://www.upgr.ch/l-art-de-transmettre#review-token=${encodeURIComponent(token)}`;
    const body = {
      recipientAddress,
      content: {
        subject: 'Votre lien de vérification — L’Art de Transmettre',
        editorType: 'classic',
        bodyHtml: `<p>Bonjour,</p><p>Voici votre lien temporaire pour déposer un avis sur L’Art de Transmettre. Il expire dans 15 minutes et ne peut être utilisé qu’une fois.</p><p><a href="${link}">Vérifier mon adresse et déposer un avis</a></p><p>Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.</p>`,
      },
    };
    const https = require('node:https');
    const payload = JSON.stringify(body);
    const request = https.request({
      hostname: 'api.systeme.io',
      path: '/api/mailing/automation-emails-to-specific-address',
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': 'application/json',
        accept: 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (response) => {
      let responseBody = '';
      response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => {
        if (response.statusCode === 201) return resolve();
        reject(new Error(`systemeio_email_${response.statusCode}`));
      });
    });
    request.on('error', reject);
    request.setTimeout(8000, () => request.destroy(new Error('systemeio_timeout')));
    request.end(payload);
  });
}

function authorized(req) {
  const password = process.env.ADMIN_PAYMENT_LINKS_PASSWORD || '';
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Basic\s+([A-Za-z0-9+/]+={0,2})$/i);
  const provided = match ? Buffer.from(match[1], 'base64').toString('utf8') : '';
  const expected = Buffer.from(`admin:${password}`);
  const actual = Buffer.from(provided);
  return Boolean(password && match && actual.length === expected.length &&
    crypto.timingSafeEqual(actual, expected));
}

function dateOnly(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
  }
  if (typeof value === 'number') {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
    return dateOnly(date);
  }
  const text = String(value || '').trim();
  const match = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  throw new Error('date_publication_invalide');
}

function normalizeReview(row, rowNumber) {
  const [prenom, secteur, _noteGlobale, date, interet, accessibilite, plaisir, commentaire] = row;
  if (!prenom && !secteur && !commentaire) return null; // résumé ou ligne vide
  if (!prenom && /moyenne générale/i.test(String(secteur || ''))) return null;
  const ratings = [interet, accessibilite, plaisir].map(Number);
  if (!prenom || !secteur || !commentaire || ratings.some((n) => !Number.isInteger(n) || n < 3 || n > 5)) {
    throw new Error(`ligne_${rowNumber}_invalide`);
  }
  const noteGlobale = Math.round((ratings.reduce((sum, value) => sum + value, 0) / 3) * 10) / 10;
  return [
    String(prenom).trim().slice(0, 100),
    String(secteur).trim().slice(0, 255),
    noteGlobale,
    dateOnly(date),
    ...ratings,
    String(commentaire),
  ];
}

async function parseWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('feuille_manquante');
  const headers = sheet.getRow(1).values.slice(1).map((value) =>
    String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
  );
  const expected = ['prenom', 'secteuractivite', 'noteglobale', 'datepublication', 'noteinteret', 'noteaccessibilite', 'noteplaisir', 'commentaire'];
  if (expected.some((name, index) => headers[index] !== name)) throw new Error('colonnes_inattendues');
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = row.values.slice(1, 9).map((cell) => cell && typeof cell === 'object' && 'text' in cell ? cell.text : cell);
    const review = normalizeReview(values, rowNumber);
    if (review) rows.push(review);
  });
  if (!rows.length) throw new Error('aucun_avis');
  return rows;
}

function readMultipartFile(req) {
  return new Promise((resolve, reject) => {
    let fileBuffer = null;
    let failed = false;
    const parser = Busboy({ headers: req.headers, limits: { files: 1, fileSize: MAX_IMPORT_BYTES } });
    parser.on('file', (_name, stream) => {
      const chunks = [];
      stream.on('limit', () => { failed = true; });
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => { fileBuffer = Buffer.concat(chunks); });
    });
    parser.on('filesLimit', () => { failed = true; });
    parser.on('error', reject);
    parser.on('finish', () => {
      if (failed) return reject(Object.assign(new Error('fichier_trop_volumineux'), { statusCode: 413 }));
      if (!fileBuffer) return reject(Object.assign(new Error('fichier_requis'), { statusCode: 400 }));
      resolve(fileBuffer);
    });
    req.pipe(parser);
  });
}

async function importReviews(db, buffer) {
  const rows = await parseWorkbook(buffer);
  const placeholders = [];
  const params = [];
  rows.forEach((row, rowIndex) => {
    const offset = rowIndex * REVIEW_COLUMNS.length;
    placeholders.push(`(${row.map((_, colIndex) => `$${offset + colIndex + 1}`).join(', ')})`);
    params.push(...row);
  });
  const result = await db.query(
    `INSERT INTO reviews (${REVIEW_COLUMNS.join(', ')})
     VALUES ${placeholders.join(', ')}
     ON CONFLICT DO NOTHING`,
    params,
  );
  return { total: rows.length, imported: result.rowCount, skipped: rows.length - result.rowCount };
}

async function updateReviewComment(req, res, db) {
  const body = await readJsonBody(req);
  const prenom = String(body.prenom || '').trim();
  const oldComment = String(body.oldComment || '');
  const newComment = String(body.newComment || '').trim();
  if (!prenom || prenom.length > 100 || !oldComment || !newComment || newComment.length > 2000) {
    return sendJson(res, 400, { error: 'modification_invalide' });
  }

  const client = await db.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const matches = await client.query(
      'SELECT ctid::text AS row_ref FROM reviews WHERE prenom = $1 AND commentaire = $2 FOR UPDATE',
      [prenom, oldComment],
    );
    if (matches.rowCount !== 1) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return sendJson(res, matches.rowCount ? 409 : 404, {
        error: matches.rowCount ? 'avis_ambigu' : 'avis_introuvable',
      });
    }

    const updated = await client.query(
      `UPDATE reviews SET commentaire = $2
       WHERE ctid = $1::tid AND prenom = $3 AND commentaire = $4
       RETURNING prenom, commentaire`,
      [matches.rows[0].row_ref, newComment, prenom, oldComment],
    );
    if (updated.rowCount !== 1) throw new Error('avis_modifie_concurremment');
    await client.query('COMMIT');
    transactionOpen = false;
    return sendJson(res, 200, { ok: true, review: updated.rows[0] });
  } catch (error) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    throw error;
  } finally {
    client.release();
  }
}

async function requestVerification(req, res, db) {
  if (process.env.REVIEW_EMAILS_ENABLED !== 'true' || !process.env.SYSTEMEIO_API_KEY) {
    return sendJson(res, 503, { error: 'verification_non_configuree' });
  }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now();
  const recent = verificationRequests.get(ip);
  if (recent && now - recent.startedAt < 15 * 60 * 1000 && recent.count >= 5) {
    return sendJson(res, 429, { error: 'trop_de_demandes' });
  }
  if (!recent || now - recent.startedAt >= 15 * 60 * 1000) verificationRequests.set(ip, { startedAt: now, count: 1 });
  else recent.count += 1;

  const body = await readJsonBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return sendJson(res, 400, { error: 'email_invalide' });
  }
  if (!process.env.SESSION_SECRET) return sendJson(res, 503, { error: 'verification_non_configuree' });
  const emailHash = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(email).digest('hex');
  const eligibility = await db.query(
    `SELECT 1 FROM ventes
     WHERE lower(trim(email)) = $1
       AND (lower(coalesce(produit, '')) LIKE '%masterclass%'
         OR lower(coalesce(tag, '')) IN ('pack découverte-acheteur', 'pack complet-acheteur'))
     LIMIT 1`,
    [email],
  );
  if (!eligibility.rowCount) return sendJson(res, 202, { ok: true });
  const claimed = await db.query('SELECT 1 FROM review_email_claims WHERE email_hash = $1 LIMIT 1', [emailHash]);
  if (claimed.rowCount) return sendJson(res, 202, { ok: true });

  const token = crypto.randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO review_verification_tokens (token_hash, email_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '15 minutes')
     ON CONFLICT (token_hash) DO NOTHING`,
    [hash(token), emailHash],
  );
  try {
    await sendSystemeVerificationEmail(email, token);
  } catch (error) {
    await db.query('DELETE FROM review_verification_tokens WHERE token_hash = $1 AND used_at IS NULL', [hash(token)]);
    console.error('Envoi de vérification Systeme.io impossible :', error.message);
    return sendJson(res, 503, { error: 'verification_indisponible' });
  }
  return sendJson(res, 202, { ok: true });
}

async function verifyToken(req, res, db) {
  const body = await readJsonBody(req);
  const token = String(body.token || '');
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return sendJson(res, 400, { error: 'lien_invalide' });
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const tokenResult = await client.query(
      `UPDATE review_verification_tokens SET used_at = NOW()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       RETURNING email_hash`,
      [hash(token)],
    );
    if (!tokenResult.rowCount) {
      await client.query('ROLLBACK');
      return sendJson(res, 400, { error: 'lien_expire_ou_deja_utilise' });
    }
    const session = crypto.randomBytes(32).toString('base64url');
    await client.query(
      `INSERT INTO review_sessions (session_hash, email_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
      [hash(session), tokenResult.rows[0].email_hash],
    );
    await client.query('COMMIT');
    res.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': `review_session=${session}; HttpOnly; Secure; SameSite=Strict; Path=/api/reviews; Max-Age=1800`,
    });
    res.end(JSON.stringify({ ok: true }));
    return;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function submitReview(req, res, db) {
  const body = await readJsonBody(req);
  const sessionCookie = String(req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('review_session='));
  const session = sessionCookie ? sessionCookie.slice('review_session='.length) : '';
  const prenom = String(body.prenom || '').trim();
  const secteur = String(body.secteur_activite || '').trim();
  const commentaire = String(body.commentaire || '').trim();
  const scores = [body.note_interet, body.note_accessibilite, body.note_plaisir].map(Number);
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(session) || !prenom || prenom.length > 100 ||
      !secteur || secteur.length > 255 || !commentaire || commentaire.length > 6000 ||
      body.consent !== true ||
      scores.some((score) => !Number.isInteger(score) || score < 3 || score > 5)) {
    return sendJson(res, 400, { error: 'avis_invalide' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const sessionResult = await client.query(
      `UPDATE review_sessions SET used_at = NOW()
       WHERE session_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       RETURNING email_hash`,
      [hash(session)],
    );
    if (!sessionResult.rowCount) {
      await client.query('ROLLBACK');
      return sendJson(res, 400, { error: 'session_expiree_ou_deja_utilisee' });
    }
    const emailHash = sessionResult.rows[0].email_hash;
    await client.query('INSERT INTO review_email_claims (email_hash, consented_at) VALUES ($1, NOW())', [emailHash]);
    const average = Math.round((scores.reduce((sum, score) => sum + score, 0) / 3) * 10) / 10;
    await client.query(
      `INSERT INTO reviews
       (prenom, secteur_activite, note_globale, date_publication, note_interet, note_accessibilite, note_plaisir, commentaire)
       VALUES ($1, $2, $3, CURRENT_DATE, $4, $5, $6, $7)`,
      [prenom, secteur, average, ...scores, commentaire],
    );
    await client.query('COMMIT');
    return sendJson(res, 201, { ok: true });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return sendJson(res, 409, { error: 'avis_deja_depose' });
    throw error;
  } finally {
    client.release();
  }
}

async function handleReviewsRequest(req, res, db) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/api/reviews' && req.method === 'GET') {
    try {
      const [summary, list] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS count, COALESCE(ROUND(AVG(note_globale), 1), 0)::numeric(2,1) AS average FROM reviews'),
        db.query(`SELECT ${REVIEW_COLUMNS.join(', ')} FROM reviews ORDER BY date_publication DESC, prenom ASC`),
      ]);
      return sendJson(res, 200, { ...summary.rows[0], reviews: list.rows });
    } catch (error) {
      console.error('Lecture des avis impossible :', error.message);
      return sendJson(res, 503, { error: 'avis_indisponibles' });
    }
  }

  if (url.pathname === '/api/reviews/verification-request' && req.method === 'POST') {
    try { return await requestVerification(req, res, db); }
    catch (error) {
      console.error('Demande de vérification impossible :', error.message);
      return sendJson(res, error.statusCode || 503, { error: 'verification_indisponible' });
    }
  }
  if (url.pathname === '/api/reviews/verify' && req.method === 'POST') {
    try { return await verifyToken(req, res, db); }
    catch (error) {
      console.error('Vérification d’avis impossible :', error.message);
      return sendJson(res, 503, { error: 'verification_indisponible' });
    }
  }
  if (url.pathname === '/api/reviews' && req.method === 'POST') {
    try { return await submitReview(req, res, db); }
    catch (error) {
      console.error('Dépôt d’avis impossible :', error.message);
      return sendJson(res, 503, { error: 'avis_indisponible' });
    }
  }

  if (url.pathname === '/admin/reviews' && req.method === 'GET') {
    if (!authorized(req)) {
      res.writeHead(process.env.ADMIN_PAYMENT_LINKS_PASSWORD ? 401 : 503, {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': 'Basic realm="Import des avis", charset="UTF-8"',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Accès administrateur requis.');
      return true;
    }
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Importer les avis</title><body style="font:16px sans-serif;max-width:42rem;margin:4rem auto;padding:1rem"><h1>Importer les avis officiels</h1><p>Choisissez le classeur Excel. Les commentaires restent inchangés; les notes globales sont calculées à partir des trois critères.</p><form id="f"><input name="file" type="file" accept=".xlsx" required><button>Importer</button></form><pre id="result" role="status"></pre><script>document.querySelector('#f').addEventListener('submit',async e=>{e.preventDefault();const data=new FormData(e.currentTarget);const out=document.querySelector('#result');out.textContent='Import en cours…';try{const r=await fetch('/admin/reviews/import',{method:'POST',body:data});const j=await r.json();out.textContent=r.ok?'Avis lus : '+j.total+' · importés : '+j.imported+' · doublons ignorés : '+j.skipped:'Erreur : '+(j.error||'import_impossible')}catch{out.textContent='Erreur réseau.'}})</script></body></html>`);
    return true;
  }

  if (url.pathname === '/admin/reviews/import' && req.method === 'POST') {
    if (!authorized(req)) return sendJson(res, 401, { error: 'auth_requise' });
    try {
      const file = await readMultipartFile(req);
      const result = await importReviews(db, file);
      return sendJson(res, 200, result);
    } catch (error) {
      console.error('Import des avis impossible :', error.message);
      return sendJson(res, error.statusCode || 400, { error: error.message || 'import_impossible' });
    }
  }

  if (url.pathname === '/admin/reviews/update-comment' && req.method === 'POST') {
    if (!authorized(req)) return sendJson(res, 401, { error: 'auth_requise' });
    try { return await updateReviewComment(req, res, db); }
    catch (error) {
      console.error('Modification du commentaire impossible :', error.message);
      return sendJson(res, 409, { error: 'modification_impossible' });
    }
  }

  if (url.pathname.startsWith('/api/reviews/') && req.method === 'POST') {
    return sendJson(res, 503, { error: 'fonctionnalite_non_configuree' });
  }
  return sendJson(res, 404, { error: 'route_introuvable' });
}

module.exports = { handleReviewsRequest, importReviews, parseWorkbook, requestVerification, submitReview, updateReviewComment, verifyToken };
