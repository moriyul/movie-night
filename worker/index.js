// Movie Night API: shared list in D1 + TMDB proxy (key kept as a secret).
// The API is locked with one shared password (hash kept in D1). A signed,
// HttpOnly cookie keeps each device signed in.

const TMDB = 'https://api.themoviedb.org/3';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS movies (id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)'
  ).run();
  await db.prepare('CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
  schemaReady = true;
}

function clean(m) {
  if (!m || typeof m.id !== 'number' || !Number.isFinite(m.id) || !m.title) return null;
  const s = (v, n) => String(v ?? '').slice(0, n);
  return {
    id: m.id,
    title: s(m.title, 300),
    year: s(m.year, 4),
    overview: s(m.overview, 4000),
    poster: s(m.poster, 200),
    genres: Array.isArray(m.genres) ? m.genres.slice(0, 10).map((g) => s(g, 60)) : [],
    who: s(m.who, 120),
    watched: !!m.watched,
    added: Number(m.added) || Date.now(),
  };
}

async function getSetting(db, k) {
  const row = await db.prepare('SELECT v FROM settings WHERE k = ?1').bind(k).first();
  return row ? row.v : null;
}
async function setSetting(db, k, v) {
  await db.prepare('INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2').bind(k, v).run();
}
async function tmdbFetch(token, path, params) {
  const target = new URL(TMDB + path);
  if (params) params.forEach((v, k) => target.searchParams.set(k, v));
  const key = token.trim();
  const headers = { accept: 'application/json' };
  if (key.includes('.')) headers.Authorization = 'Bearer ' + key;
  else target.searchParams.set('api_key', key);
  return fetch(target, { headers, cf: { cacheTtl: 3600, cacheEverything: true } });
}

/* ---------- password + session ---------- */
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomB64 = (n) => b64(crypto.getRandomValues(new Uint8Array(n)));
async function hashPassword(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return b64(bits);
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
const COOKIE = 'mn_session';
const YEAR = 60 * 60 * 24 * 365;
async function makeSession(db) {
  let secret = await getSetting(db, 'session_key');
  if (!secret) { secret = randomB64(32); await setSetting(db, 'session_key', secret); }
  const issued = String(Date.now());
  const sig = await hmac(secret, issued);
  return `${COOKIE}=${issued}.${sig}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`;
}
async function isSignedIn(request, db) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(COOKIE + '=([^;]+)'));
  if (!m) return false;
  const [issued, sig] = m[1].split('.');
  const secret = await getSetting(db, 'session_key');
  if (!secret || !issued || !sig) return false;
  return safeEqual(await hmac(secret, issued), sig);
}
const withCookie = (res, cookie) => { res.headers.append('set-cookie', cookie); return res; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function handleAuth(request, env, path) {
  const db = env.DB;
  const stored = await getSetting(db, 'pw_hash');
  if (path === '/auth' && request.method === 'GET') {
    return json({ hasPassword: !!stored, signedIn: !!stored && (await isSignedIn(request, db)) });
  }
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  const pw = typeof body.password === 'string' ? body.password : '';

  if (path === '/auth/setup' && request.method === 'POST') {
    if (stored) return json({ error: 'A password already exists' }, 409);
    if (pw.length < 6 || pw.length > 200) return json({ error: 'Use at least 6 characters' }, 400);
    const salt = randomB64(16);
    await setSetting(db, 'pw_salt', salt);
    await setSetting(db, 'pw_hash', await hashPassword(pw, salt));
    return withCookie(json({ ok: true }), await makeSession(db));
  }
  if (path === '/auth/login' && request.method === 'POST') {
    if (!stored) return json({ error: 'No password yet' }, 409);
    // simple brute-force brake: after 10 wrong tries, wait 15 minutes
    const fails = JSON.parse((await getSetting(db, 'pw_fails')) || '{"n":0,"t":0}');
    if (fails.n >= 10 && Date.now() - fails.t < 15 * 60 * 1000) return json({ error: 'Too many tries. Wait 15 minutes.' }, 429);
    const ok = safeEqual(await hashPassword(pw, await getSetting(db, 'pw_salt')), stored);
    if (!ok) {
      const n = Date.now() - fails.t > 15 * 60 * 1000 ? 1 : fails.n + 1;
      await setSetting(db, 'pw_fails', JSON.stringify({ n, t: Date.now() }));
      await sleep(800);
      return json({ error: 'Wrong password' }, 401);
    }
    await setSetting(db, 'pw_fails', '{"n":0,"t":0}');
    return withCookie(json({ ok: true }), await makeSession(db));
  }
  if (path === '/auth/change' && request.method === 'POST') {
    if (!(await isSignedIn(request, db))) return json({ error: 'Sign-in required' }, 401);
    if (pw.length < 6 || pw.length > 200) return json({ error: 'Use at least 6 characters' }, 400);
    const salt = randomB64(16);
    await setSetting(db, 'pw_salt', salt);
    await setSetting(db, 'pw_hash', await hashPassword(pw, salt));
    await setSetting(db, 'session_key', randomB64(32)); // signs out every other device
    return withCookie(json({ ok: true }), await makeSession(db));
  }
  if (path === '/auth/logout' && request.method === 'POST') {
    return withCookie(json({ ok: true }), `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  }
  return json({ error: 'Not found' }, 404);
}

async function handleApi(request, env, url) {
  const path = url.pathname.replace(/^\/api/, '');
  if (!env.DB) return json({ error: 'Database is not connected' }, 500);
  await ensureSchema(env.DB);

  if (path === '/auth' || path.startsWith('/auth/')) return handleAuth(request, env, path);
  if (!(await isSignedIn(request, env.DB))) return json({ error: 'Sign-in required' }, 401);
  const user = 'member';
  const token = env.TMDB_TOKEN || (await getSetting(env.DB, 'tmdb'));

  // --- settings ---
  if (path === '/settings' && request.method === 'GET') {
    return json({ hasToken: !!token, seeded: (await getSetting(env.DB, 'seeded')) === '1', user });
  }
  if (path === '/settings/tmdb' && request.method === 'PUT') {
    const body = await request.json().catch(() => null);
    const t = body && typeof body.token === 'string' ? body.token.trim() : '';
    if (!t || t.length > 2000) return json({ error: 'Missing key' }, 400);
    const check = await tmdbFetch(t, '/configuration');
    if (!check.ok) return json({ error: 'TMDB rejected the key' }, 400);
    await setSetting(env.DB, 'tmdb', t);
    return json({ ok: true });
  }
  if (path === '/settings/seeded' && request.method === 'PUT') {
    await setSetting(env.DB, 'seeded', '1');
    return json({ ok: true });
  }

  // --- TMDB proxy (read only) ---
  if (path.startsWith('/tmdb/') && request.method === 'GET') {
    if (!token) return json({ error: 'No TMDB key yet' }, 409);
    const tpath = path.slice('/tmdb'.length);
    if (!/^\/(search\/movie|movie\/\d+|configuration)$/.test(tpath)) return json({ error: 'Not allowed' }, 404);
    const res = await tmdbFetch(token, tpath, url.searchParams);
    return new Response(res.body, {
      status: res.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=600' },
    });
  }

  // --- shared list ---
  if (path === '/movies' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT data FROM movies').all();
    return json({ movies: results.map((r) => JSON.parse(r.data)), user });
  }

  const one = path.match(/^\/movies\/(\d+)$/);
  if (one && request.method === 'PUT') {
    const m = clean(await request.json().catch(() => null));
    if (!m || m.id !== Number(one[1])) return json({ error: 'Bad movie' }, 400);
    await env.DB.prepare(
      'INSERT INTO movies (id, data, updated) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = ?2, updated = ?3'
    ).bind(m.id, JSON.stringify(m), Date.now()).run();
    return json({ ok: true, movie: m });
  }
  if (one && request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM movies WHERE id = ?1').bind(Number(one[1])).run();
    return json({ ok: true });
  }
  // Replace one movie with another (used by "Search again and replace")
  if (path === '/movies/replace' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const m = clean(body && body.movie);
    const oldId = body && Number(body.oldId);
    if (!m || !oldId) return json({ error: 'Bad request' }, 400);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM movies WHERE id = ?1').bind(oldId),
      env.DB.prepare(
        'INSERT INTO movies (id, data, updated) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = ?2, updated = ?3'
      ).bind(m.id, JSON.stringify(m), Date.now()),
    ]);
    return json({ ok: true, movie: m });
  }
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (e) {
        return json({ error: 'Server error' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
