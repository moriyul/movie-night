{
  'use strict';

  /* ---------- storage ---------- */
  const K = { list: 'mn.movies', key: 'mn.tmdbKey', lang: 'mn.lang' };
  const store = {
    get(k, fallback) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  let movies = [];
  let lang = store.get(K.lang, 'en-US');
  let filter = 'all';
  /* ---------- sync with the shared list on the server ----------
     `synced` holds what the server has. save() sends only the differences. */
  let synced = new Map();
  let syncing = Promise.resolve();
  let pending = 0;
  const snap = (m) => JSON.stringify(m);
  async function api(path, opts = {}) {
    const res = await fetch('/api' + path, {
      ...opts,
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      credentials: 'same-origin',
    });
    if (res.status === 401) { showGate(true); throw Object.assign(new Error('auth'), { code: 'auth' }); }
    if (!res.ok) throw Object.assign(new Error('server ' + res.status), { status: res.status });
    return res.json();
  }
  function save() {
    pending++;
    syncing = syncing.then(async () => {
      const now = new Map(movies.map((m) => [m.id, m]));
      try {
        for (const [id] of synced) {
          if (!now.has(id)) { await api('/movies/' + id, { method: 'DELETE' }); synced.delete(id); }
        }
        for (const [id, m] of now) {
          const j = snap(m);
          if (synced.get(id) !== j) { await api('/movies/' + id, { method: 'PUT', body: j }); synced.set(id, j); }
        }
      } catch (e) {
        toast(e.code === 'auth' ? 'Please sign in again.' : 'Could not save. Check your connection.');
      } finally { pending--; }
    });
    return syncing;
  }
  async function loadFromServer() {
    const data = await api('/movies');
    movies = data.movies || [];
    synced = new Map(movies.map((m) => [m.id, snap(m)]));
  }

  /* ---------- helpers ---------- */
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const IMG = 'https://image.tmdb.org/t/p/';
  const img = (path, size) => (path ? IMG + size + path : '');
  const yearOf = (d) => (d ? String(d).slice(0, 4) : '');
  const safeUrl = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : '');
  const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/></svg>';
  const EYE_CHECK = '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6"/></svg>';
  const PLUS = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
  const DOTS = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
  const PEN = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
  const TRASH = '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 3.5h4M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/></svg>';
  const CHECK ='<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  let toastTimer;
  function toast(msg, action) {
    const t = $('#toast');
    t.textContent = msg;
    if (action) {
      const b = document.createElement('button');
      b.className = 'toast-btn';
      b.textContent = action.label;
      b.addEventListener('click', () => { t.classList.remove('show'); action.run(); });
      t.appendChild(b);
    }
    t.classList.toggle('has-action', !!action);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), action ? 5000 : 1800);
  }
  function removeMovie(id) {
    const i = movies.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [m] = movies.splice(i, 1);
    save();
    renderList();
    toast('Removed', { label: 'Undo', run: () => {
      if (!movies.some((x) => x.id === m.id)) { movies.splice(Math.min(i, movies.length), 0, m); save(); renderList(); }
    } });
  }

  /* ---------- TMDB ---------- */
  async function tmdb(path, params = {}) {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch('/api/tmdb' + path + (qs ? '?' + qs : ''), { credentials: 'same-origin' });
    if (res.status === 401) { showGate(true); throw Object.assign(new Error('auth'), { code: 'auth' }); }
    if (res.status === 409) throw Object.assign(new Error('nokey'), { code: 'nokey' });
    if (!res.ok) throw new Error('TMDB error ' + res.status);
    return res.json();
  }
  const detailCache = new Map();
  async function details(id) {
    const ck = id + '|' + lang;
    if (detailCache.has(ck)) return detailCache.get(ck);
    const d = await tmdb('/movie/' + id, {
      language: lang,
      append_to_response: 'credits,videos,watch/providers',
      include_video_language: lang.slice(0, 2) + ',en,null',
    });
    if (!d.overview && lang !== 'en-US') {
      try { const en = await tmdb('/movie/' + id, { language: 'en-US' }); d.overview = en.overview; } catch {}
    }
    detailCache.set(ck, d);
    return d;
  }
  function errText(e) {
    if (e.code === 'auth') return 'Please sign in again.';
    if (e.code === 'nokey') return 'Add the TMDB key in Set first.';
    return 'Could not reach TMDB. Check your connection and try again.';
  }

  /* ---------- views ---------- */
  function show(view) {
    $$('.view').forEach((v) => (v.hidden = v.id !== 'view-' + view));
    $$('.nav-btn').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
    if (view === 'list') renderList();
    if (view === 'add') setTimeout(() => $('#search-input').focus(), 50);
    if (view === 'set') renderSet();
    window.scrollTo(0, 0);
  }

  /* ---------- list ---------- */
  function renderList() {
    const rows = movies
      .filter((m) => (filter === 'all' ? true : filter === 'watched' ? m.watched : !m.watched))
      .sort((a, b) => (a.watched - b.watched) || (b.added - a.added));
    $('#cards').innerHTML = rows.map(cardHTML).join('');
    const none = rows.length === 0;
    $('#empty').hidden = !none;
    if (none) {
      $('#empty').innerHTML = movies.length
        ? '<p class="empty-title">Nothing here</p><p>No movies match this filter.</p>'
        : '<p class="empty-title">No movies yet</p><p>Tap <b>Add</b> to search for a movie and save who recommended it.</p>';
    }
  }
  function cardHTML(m) {
    const poster = m.poster
      ? `<img class="poster" src="${esc(img(m.poster, 'w342'))}" alt="" loading="lazy">`
      : '<div class="poster"></div>';
    const genre = m.genres && m.genres[0] ? `<span class="tag genre" dir="auto">${esc(m.genres[0])}</span>` : '';
    const who = m.who ? `<span class="tag who" dir="auto">${esc(m.who)}</span>` : '';
    return `<article class="card" data-id="${esc(m.id)}">
      ${poster}
      <div class="card-info">
        <p class="year">${esc(m.year)}</p>
        <p class="title" dir="auto">${esc(m.title)}</p>
        <p class="desc" dir="auto">${esc(m.overview)}</p>
        <div class="tags">${genre}${who}</div>
      </div>
      <button class="card-open" data-open="${esc(m.id)}" aria-label="Details: ${esc(m.title)}"></button>
      <button class="more" data-more="${esc(m.id)}" aria-label="More options: ${esc(m.title)}" aria-haspopup="menu" aria-expanded="false">${DOTS}</button>
      <button class="eye ${m.watched ? 'on' : ''}" data-watch="${esc(m.id)}" aria-pressed="${m.watched}" aria-label="${m.watched ? 'Watched' : 'Not watched yet'}">${m.watched ? EYE_CHECK : EYE}</button>
    </article>`;
  }
  function toggleWatched(id) {
    const m = movies.find((x) => x.id === id);
    if (!m) return;
    m.watched = !m.watched;
    save();
    renderList();
    toast(m.watched ? 'Marked as watched' : 'Back on the to-watch list');
  }

  /* ---------- card menu & edit ---------- */
  function closeMenu() {
    const open = $('.menu');
    if (!open) return;
    const btn = open.parentElement.querySelector('.more');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    open.remove();
  }
  function openMenu(btn, id) {
    const wasOpen = btn.getAttribute('aria-expanded') === 'true';
    closeMenu();
    if (wasOpen) return;
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `<button role="menuitem" data-act="edit">${PEN}<span>Edit</span></button>
      <button role="menuitem" data-act="delete" class="del">${TRASH}<span>Delete</span></button>`;
    btn.parentElement.appendChild(menu);
    btn.setAttribute('aria-expanded', 'true');
    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      const a = e.target.closest('[data-act]');
      if (!a) return;
      closeMenu();
      if (a.dataset.act === 'edit') openEdit(id);
      else removeMovie(id);
    });
    $('button', menu).focus();
  }
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu, .more')) closeMenu(); });

  function openEdit(id) {
    const m = movies.find((x) => x.id === id);
    if (!m) return;
    const pic = m.poster ? `<img src="${esc(img(m.poster, 'w185'))}" alt="">` : '<div class="ph"></div>';
    openSheet(`
      <div class="backdrop none"></div>
      <div class="sheet-in">
        <div class="sheet-head">${pic}<div class="t"><h3 id="sheet-title" dir="auto">${esc(m.title)}</h3><div class="meta">${esc(m.year)}</div></div></div>
        <label class="field"><span>Who told us to watch it?</span>
          <input id="e-who" type="text" list="who-list" value="${esc(m.who)}" dir="auto" enterkeyhint="done">
          <datalist id="who-list">${recommenders().map((w) => `<option value="${esc(w)}">`).join('')}</datalist>
        </label>
        <div class="field"><span>Status</span>
          <div class="row" style="margin-top:0">
            <button type="button" class="chip ${m.watched ? '' : 'on'}" data-st="0">To watch</button>
            <button type="button" class="chip ${m.watched ? 'on' : ''}" data-st="1">Watched</button>
          </div>
        </div>
        <div class="field"><span>Wrong movie?</span>
          <button type="button" class="btn ghost" id="e-replace">Search again and replace</button>
        </div>
        <div class="row"><button class="btn" id="e-save">Save</button></div>
      </div>`);
    let watched = m.watched;
    $$('[data-st]').forEach((b) => b.addEventListener('click', () => {
      watched = b.dataset.st === '1';
      $$('[data-st]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    $('#e-save').addEventListener('click', () => {
      m.who = $('#e-who').value.trim();
      m.watched = watched;
      save(); closeSheet(); renderList(); toast('Saved');
    });
    $('#e-who').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#e-save').click(); } });
    $('#e-replace').addEventListener('click', () => {
      replacing = { id: m.id, who: $('#e-who').value.trim(), watched };
      closeSheet();
      show('add');
      $('#search-input').value = m.title;
      $('#search-msg').textContent = '';
      doSearch(m.title).then(() => { $('#search-msg').textContent = `Pick the right movie to replace “${m.title}”.`; });
    });
  }
  let replacing = null;

  /* ---------- search / add ---------- */
  let searchSeq = 0;
  async function doSearch(q) {
    q = q.trim();
    const msg = $('#search-msg');
    if (!q) { $('#results').innerHTML = ''; msg.textContent = ''; return; }
    const seq = ++searchSeq;
    msg.textContent = 'Searching…';
    try {
      const data = await tmdb('/search/movie', { query: q, language: lang, include_adult: 'false' });
      if (seq !== searchSeq) return;
      const list = (data.results || []).slice(0, 20);
      msg.textContent = list.length ? '' : 'No movies found. Try another spelling or the English title.';
      $('#results').innerHTML = list.map(resultHTML).join('');
    } catch (e) {
      if (seq !== searchSeq) return;
      msg.textContent = errText(e);
      $('#results').innerHTML = '';
    }
  }
  const lastResults = new Map();
  function resultHTML(r) {
    lastResults.set(r.id, r);
    const has = movies.some((m) => m.id === r.id);
    const pic = r.poster_path ? `<img src="${esc(img(r.poster_path, 'w154'))}" alt="" loading="lazy">` : '<div class="ph"></div>';
    return `<button class="result ${has ? 'in' : ''}" data-pick="${esc(r.id)}">
      ${pic}
      <span><b dir="auto">${esc(r.title)}</b><small dir="auto">${esc(yearOf(r.release_date))}${r.original_title && r.original_title !== r.title ? ' · ' + esc(r.original_title) : ''}</small></span>
      <span class="plus" aria-hidden="true">${has ? CHECK : PLUS}</span>
    </button>`;
  }
  function recommenders() {
    return [...new Set(movies.map((m) => m.who).filter(Boolean))];
  }
  function openAdd(id) {
    const r = lastResults.get(id);
    if (!r) return;
    if (replacing && replacing.id !== id && !movies.some((m) => m.id === id)) {
      const r0 = r, rep = replacing;
      replacing = null;
      (async () => {
        let genres = [], overview = r0.overview || '';
        try { const d = await details(r0.id); genres = (d.genres || []).map((g) => g.name); overview = d.overview || overview; } catch {}
        const i = movies.findIndex((x) => x.id === rep.id);
        const old = i >= 0 ? movies[i] : null;
        const rec = { id: r0.id, title: r0.title, year: yearOf(r0.release_date), overview, poster: r0.poster_path || '', genres,
          who: rep.who, watched: rep.watched, added: old ? old.added : Date.now() };
        if (i >= 0) movies.splice(i, 1, rec); else movies.push(rec);
        save(); show('list'); toast('Movie replaced');
      })();
      return;
    }
    if (movies.some((m) => m.id === id)) { openDetails(id); return; }
    const pic = r.poster_path ? `<img src="${esc(img(r.poster_path, 'w185'))}" alt="">` : '<div class="ph"></div>';
    openSheet(`
      <div class="backdrop none"></div>
      <div class="sheet-in">
        <div class="sheet-head">${pic}<div class="t"><h3 id="sheet-title" dir="auto">${esc(r.title)}</h3><div class="meta">${esc(yearOf(r.release_date))}</div></div></div>
        <p class="overview" dir="auto">${esc(r.overview)}</p>
        <label class="field"><span>Who told us to watch it?</span>
          <input id="who-input" type="text" list="who-list" placeholder="e.g. Noa" dir="auto" enterkeyhint="done">
          <datalist id="who-list">${recommenders().map((w) => `<option value="${esc(w)}">`).join('')}</datalist>
        </label>
        <div class="row"><button class="btn" id="confirm-add">Add to list</button></div>
      </div>`);
    $('#confirm-add').addEventListener('click', () => addMovie(r, $('#who-input').value.trim()));
    $('#who-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#confirm-add').click(); } });
  }
  async function addMovie(r, who) {
    const btn = $('#confirm-add');
    btn.disabled = true;
    btn.textContent = 'Adding…';
    let genres = [];
    let overview = r.overview || '';
    try {
      const d = await details(r.id);
      genres = (d.genres || []).map((g) => g.name);
      overview = d.overview || overview;
    } catch { /* keep search data */ }
    movies.push({
      id: r.id, title: r.title, year: yearOf(r.release_date), overview,
      poster: r.poster_path || '', genres, who, watched: false, added: Date.now(),
    });
    save();
    closeSheet();
    $$(`[data-pick="${r.id}"]`).forEach((b) => { b.classList.add('in'); $('.plus', b).innerHTML = CHECK; });
    toast('Added to your list');
  }

  /* ---------- details sheet ---------- */
  async function openDetails(id) {
    const m = movies.find((x) => x.id === id);
    if (!m) return;
    openSheet('<div class="loading">Loading…</div>');
    let d = null, err = null;
    try { d = await details(id); } catch (e) { err = e; }
    if ($('#sheet-wrap').hidden) return;
    const title = (d && d.title) || m.title;
    const back = d && d.backdrop_path ? `<img class="backdrop" src="${esc(img(d.backdrop_path, 'w780'))}" alt="">` : '<div class="backdrop none"></div>';
    const posterPath = (d && d.poster_path) || m.poster;
    const pic = posterPath ? `<img src="${esc(img(posterPath, 'w185'))}" alt="">` : '<div class="ph"></div>';
    const metaBits = [m.year];
    if (d && d.runtime) metaBits.push(Math.floor(d.runtime / 60) + 'h ' + (d.runtime % 60) + 'm');
    const score = d && d.vote_average ? ` · <span class="score">★ ${d.vote_average.toFixed(1)}</span>` : '';
    let facts = '';
    let links = '';
    if (d) {
      const crew = (d.credits && d.credits.crew) || [];
      const director = crew.filter((c) => c.job === 'Director').map((c) => c.name).join(', ');
      const cast = ((d.credits && d.credits.cast) || []).slice(0, 6).map((c) => c.name).join(', ');
      const genres = (d.genres || []).map((g) => g.name).join(', ');
      const prov = (d['watch/providers'] && d['watch/providers'].results && d['watch/providers'].results.IL) || null;
      const stream = prov ? [...(prov.flatrate || []), ...(prov.free || []), ...(prov.ads || [])] : [];
      const rentbuy = prov ? [...(prov.rent || []), ...(prov.buy || [])] : [];
      const uniq = (arr) => arr.filter((p, i) => arr.findIndex((q) => q.provider_id === p.provider_id) === i);
      const provHTML = (arr) => `<div class="providers">${uniq(arr).slice(0, 8).map((p) => `<img src="${esc(img(p.logo_path, 'w92'))}" alt="${esc(p.provider_name)}" title="${esc(p.provider_name)}">`).join('')}</div>`;
      const row = (k, v) => (v ? `<div><dt>${k}</dt><dd dir="auto">${v}</dd></div>` : '');
      facts = `<dl class="facts">
        ${row('Director', esc(director))}
        ${row('Cast', esc(cast))}
        ${row('Genre', esc(genres))}
        ${stream.length ? row('Stream in IL', provHTML(stream)) : ''}
        ${rentbuy.length ? row('Rent / buy', provHTML(rentbuy)) : ''}
        ${!stream.length && !rentbuy.length ? row('Where to watch', 'No streaming info for Israel') : ''}
      </dl>`;
      const trailer = ((d.videos && d.videos.results) || []).find((v) => v.site === 'YouTube' && v.type === 'Trailer')
        || ((d.videos && d.videos.results) || []).find((v) => v.site === 'YouTube');
      const L = [];
      if (trailer && /^[\w-]+$/.test(trailer.key)) L.push(['▶ Trailer', 'https://www.youtube.com/watch?v=' + trailer.key]);
      if (d.imdb_id && /^tt\d+$/.test(d.imdb_id)) L.push(['IMDb', 'https://www.imdb.com/title/' + d.imdb_id + '/']);
      L.push(['TMDB', 'https://www.themoviedb.org/movie/' + id]);
      if (prov && safeUrl(prov.link)) L.push(['All watch options', prov.link]);
      links = `<div class="links">${L.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join('')}</div>`;
    } else {
      links = `<p class="msg">${esc(errText(err))}</p><div class="links"><a href="https://www.themoviedb.org/movie/${esc(id)}" target="_blank" rel="noopener">TMDB</a></div>`;
    }
    openSheet(`
      ${back}
      <div class="sheet-in">
        <div class="sheet-head">${pic}<div class="t"><h3 id="sheet-title" dir="auto">${esc(title)}</h3><div class="meta">${esc(metaBits.filter(Boolean).join(' · '))}${score}</div></div></div>
        <p class="overview" dir="auto">${esc((d && d.overview) || m.overview)}</p>
        ${facts}
        ${links}
        <label class="field"><span>Who told us to watch it?</span>
          <input id="who-edit" type="text" list="who-list" value="${esc(m.who)}" dir="auto" enterkeyhint="done">
          <datalist id="who-list">${recommenders().map((w) => `<option value="${esc(w)}">`).join('')}</datalist>
        </label>
        <div class="row">
          <button class="btn ${m.watched ? 'ghost' : ''}" id="d-watch">${m.watched ? 'Mark as not watched' : 'Mark as watched'}</button>
        </div>
        <div class="row"><button class="btn danger" id="d-remove">Remove from list</button></div>
      </div>`);
    const whoEl = $('#who-edit');
    const commitWho = () => { const v = whoEl.value.trim(); if (v !== m.who) { m.who = v; save(); renderList(); toast('Saved'); } };
    whoEl.addEventListener('change', commitWho);
    whoEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); whoEl.blur(); } });
    $('#d-watch').addEventListener('click', () => { toggleWatched(id); closeSheet(); });
    const rm = $('#d-remove');
    rm.addEventListener('click', () => {
      closeSheet();
      removeMovie(id);
    });
  }

  /* ---------- sheet ---------- */
  let lastFocus = null;
  function openSheet(html) {
    const wrap = $('#sheet-wrap');
    if (wrap.hidden) lastFocus = document.activeElement;
    $('#sheet-body').innerHTML = html;
    wrap.hidden = false;
    document.body.style.overflow = 'hidden';
    $('.sheet').scrollTop = 0;
  }
  function closeSheet() {
    $('#sheet-wrap').hidden = true;
    $('#sheet-body').innerHTML = '';
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  /* ---------- settings ---------- */
  let settings = { hasToken: true, seeded: true };
  function renderSet() {
    $$('.lang').forEach((b) => b.classList.toggle('on', b.dataset.lang === lang));
    $('#key-panel').hidden = settings.hasToken;
  }
  async function saveKey() {
    const v = $('#key-input').value.trim();
    const msg = $('#key-msg');
    if (!v) { msg.textContent = 'Paste the key first.'; return; }
    $('#key-save').disabled = true;
    msg.textContent = 'Checking key…';
    try {
      const res = await fetch('/api/settings/tmdb', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: v }), credentials: 'same-origin' });
      if (!res.ok) throw new Error(res.status === 400 ? 'TMDB rejected this key. Check it and try again.' : 'Could not save. Reload and try again.');
      $('#key-input').value = '';
      settings.hasToken = true;
      renderSet();
      toast('Key saved');
      maybeSeed();
    } catch (e) {
      msg.textContent = e.message;
    } finally { $('#key-save').disabled = false; }
  }
  // First run: fill the empty shared list with the starter list, once.
  async function maybeSeed() {
    if (settings.seeded || !settings.hasToken || movies.length) return;
    settings.seeded = true;
    show('set');
    $('#bulk-starter').click();
    await new Promise((r) => setTimeout(r, 600));
    await runBulk();
    await save();
    fetch('/api/settings/seeded', { method: 'PUT', credentials: 'same-origin' }).catch(() => {});
  }
  /* ---------- bulk add ---------- */
  function parseBulk(text) {
    return text.split(/\r?\n/).map((raw) => {
      let line = raw.trim();
      if (!line) return null;
      let watched = false;
      const box = line.match(/^\[( |x|X|✓)?\]\s*/);
      if (box) { watched = !!box[1] && box[1] !== ' '; line = line.slice(box[0].length); }
      else if (/^✓\s*/.test(line)) { watched = true; line = line.replace(/^✓\s*/, ''); }
      let year = '';
      const y = line.match(/\s*\((\d{4})\)\s*$/);
      if (y) { year = y[1]; line = line.slice(0, y.index); }
      line = line.trim();
      return line ? { q: line, year, watched, raw: raw.trim() } : null;
    }).filter(Boolean);
  }
  let bulkRunning = false;
  async function runBulk() {
    if (bulkRunning) return;
    const items = parseBulk($('#bulk-input').value);
    const msg = $('#bulk-msg');
    const report = $('#bulk-report');
    if (!items.length) { msg.textContent = 'Paste at least one movie name.'; return; }
    bulkRunning = true;
    $('#bulk-add').disabled = true;
    report.innerHTML = '';
    const added = [], missing = [], skipped = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      msg.textContent = `Adding ${i + 1} of ${items.length}…`;
      try {
        const params = { query: it.q, language: lang, include_adult: 'false' };
        if (it.year) params.primary_release_year = it.year;
        let res = await tmdb('/search/movie', params);
        let r = (res.results || [])[0];
        if (!r && it.year) { delete params.primary_release_year; res = await tmdb('/search/movie', params); r = (res.results || [])[0]; }
        if (!r) { missing.push(it.raw); continue; }
        if (movies.some((m) => m.id === r.id)) { skipped.push(r.title); continue; }
        let genres = [], overview = r.overview || '';
        try { const d = await details(r.id); genres = (d.genres || []).map((g) => g.name); overview = d.overview || overview; } catch {}
        movies.push({
          id: r.id, title: r.title, year: yearOf(r.release_date), overview,
          poster: r.poster_path || '', genres, who: '', watched: it.watched, added: Date.now() - i,
        });
        save();
        added.push([it.raw, r.title + (r.release_date ? ' (' + yearOf(r.release_date) + ')' : '')]);
      } catch (e) {
        if (e.code) { msg.textContent = errText(e); break; }
        missing.push(it.raw);
      }
    }
    bulkRunning = false;
    $('#bulk-add').disabled = false;
    msg.textContent = `Done: ${added.length} added, ${skipped.length} already in the list, ${missing.length} not found.`;
    report.innerHTML =
      (missing.length ? `<h4>Not found. Try another spelling in Add</h4>${missing.map((m) => `<div class="bad" dir="auto">${esc(m)}</div>`).join('')}` : '') +
      (added.length ? `<h4>Added. Check the matches</h4>${added.map(([q, t]) => `<div dir="auto">${esc(q)} → <b>${esc(t)}</b></div>`).join('')}` : '');
    if (added.length) { $('#bulk-input').value = missing.join('\n'); toast(`${added.length} movies added`); }
  }

  async function exportList() {
    const data = JSON.stringify({ app: 'movie-night', version: 1, exported: new Date().toISOString(), movies }, null, 2);
    const d = new Date();
    const name = `movie-night-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    const file = new File([data], name, { type: 'application/json' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Movie Night backup' });
        $('#backup-msg').textContent = `Exported ${movies.length} movies.`;
        return;
      }
    } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    $('#backup-msg').textContent = `Exported ${movies.length} movies.`;
  }
  async function importList(file) {
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data) ? data : data.movies;
      if (!Array.isArray(incoming)) throw new Error('bad');
      let added = 0;
      incoming.forEach((m) => {
        if (!m || typeof m.id !== 'number' || !m.title) return;
        if (movies.some((x) => x.id === m.id)) return;
        movies.push({
          id: m.id, title: String(m.title), year: String(m.year || ''), overview: String(m.overview || ''),
          poster: String(m.poster || ''), genres: Array.isArray(m.genres) ? m.genres.map(String) : [],
          who: String(m.who || ''), watched: !!m.watched, added: Number(m.added) || Date.now(),
        });
        added++;
      });
      save();
      $('#backup-msg').textContent = `Imported ${added} new movies (${incoming.length - added} already in the list).`;
    } catch {
      $('#backup-msg').textContent = 'That file isn’t a Movie Night backup.';
    }
  }

  /* ---------- events ---------- */
  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => { replacing = null; show(b.dataset.view); }));
  $$('.filters .chip').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.filter;
    $$('.filters .chip').forEach((x) => x.classList.toggle('on', x === b));
    renderList();
  }));
  $('#cards').addEventListener('click', (e) => {
    const w = e.target.closest('[data-watch]');
    if (w) { toggleWatched(Number(w.dataset.watch)); return; }
    const mo = e.target.closest('[data-more]');
    if (mo) { openMenu(mo, Number(mo.dataset.more)); return; }
    const o = e.target.closest('[data-open]');
    if (o) openDetails(Number(o.dataset.open));
  });
  $('#search-form').addEventListener('submit', (e) => { e.preventDefault(); $('#search-input').blur(); doSearch($('#search-input').value); });
  let typeTimer;
  $('#search-input').addEventListener('input', (e) => { clearTimeout(typeTimer); typeTimer = setTimeout(() => doSearch(e.target.value), 450); });
  $('#results').addEventListener('click', (e) => { const p = e.target.closest('[data-pick]'); if (p) openAdd(Number(p.dataset.pick)); });
  $('#sheet-wrap').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet-wrap').hidden) closeSheet(); });
  $$('.lang').forEach((b) => b.addEventListener('click', () => {
    lang = b.dataset.lang;
    store.set(K.lang, lang);
    detailCache.clear();
    renderSet();
    toast(lang === 'he-IL' ? 'מידע על סרטים בעברית' : 'Movie info in English');
  }));
  $('#bulk-add').addEventListener('click', runBulk);
  $('#key-save').addEventListener('click', saveKey);
  $('#bulk-starter').addEventListener('click', async () => {
    try {
      const res = await fetch('starter-list.txt', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      $('#bulk-input').value = (await res.text()).trim();
      $('#bulk-msg').textContent = `${parseBulk($('#bulk-input').value).length} movies ready. Tap Add all.`;
    } catch { $('#bulk-msg').textContent = 'Could not load the starter list.'; }
  });
  $('#export').addEventListener('click', exportList);
  $('#import').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) importList(f); e.target.value = ''; });

  /* ---------- password gate ---------- */
  let gateMode = 'login';
  let started = false;
  function showGate(login, setup) {
    gateMode = setup ? 'setup' : 'login';
    $('#gate').hidden = false;
    $('#gate-pw').value = ''; $('#gate-pw2').value = '';
    $('#gate-pw2').hidden = !setup;
    $('#gate-pw2').required = !!setup;
    $('#gate-pw').autocomplete = setup ? 'new-password' : 'current-password';
    $('#gate-hint').textContent = setup
      ? 'First time here: choose a password. You’ll share it with whoever should see the list.'
      : 'Enter the password to see the list.';
    $('#gate-btn').textContent = setup ? 'Create password' : 'Enter';
    $('#gate-msg').textContent = '';
    setTimeout(() => $('#gate-pw').focus(), 50);
  }
  $('#gate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#gate-pw').value;
    const msg = $('#gate-msg');
    if (gateMode === 'setup' && pw !== $('#gate-pw2').value) { msg.textContent = 'The two passwords don’t match.'; return; }
    $('#gate-btn').disabled = true;
    msg.textContent = '';
    try {
      const res = await fetch('/api/auth/' + (gateMode === 'setup' ? 'setup' : 'login'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }), credentials: 'same-origin',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { msg.textContent = data.error || 'Something went wrong. Try again.'; return; }
      $('#gate').hidden = true;
      if (!started) startApp(); else loadFromServer().then(() => show('list')).catch(() => {});
    } catch { msg.textContent = 'No connection. Try again.'; }
    finally { $('#gate-btn').disabled = false; }
  });
  $('#pw-change').addEventListener('click', async () => {
    const pw = $('#pw-new').value;
    const msg = $('#pw-msg');
    if (pw.length < 6) { msg.textContent = 'Use at least 6 characters.'; return; }
    const res = await fetch('/api/auth/change', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }), credentials: 'same-origin' }).catch(() => null);
    msg.textContent = res && res.ok ? 'Password changed. Other phones will need the new one.' : 'Could not change it. Try again.';
    if (res && res.ok) $('#pw-new').value = '';
  });
  $('#logout').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    showGate(true);
  });

  /* ---------- start ---------- */
  function startApp() {
  started = true;
  $('#cards').innerHTML = '<div class="loading">Loading your list…</div>';
  Promise.all([loadFromServer(), api('/settings').then((s) => { settings = s; })])
    .then(() => {
      if (!settings.hasToken) show('set');
      else if (!settings.seeded && !movies.length) maybeSeed();
      else show('list');
    })
    .catch((e) => {
      $('#cards').innerHTML = '';
      $('#empty').hidden = false;
      $('#empty').innerHTML = `<p class="empty-title">Can’t load the list</p><p>${esc(e.code === 'auth' ? 'Please sign in again.' : 'Check your connection and reload the page.')}</p>`;
    });
  }
  fetch('/api/auth', { credentials: 'same-origin' })
    .then((r) => r.json())
    .then((a) => { if (!a.hasPassword) showGate(false, true); else if (!a.signedIn) showGate(true); else startApp(); })
    .catch(() => { $('#empty').hidden = false; $('#empty').innerHTML = '<p class="empty-title">No connection</p><p>Check your connection and reload the page.</p>'; });
  // Pick up changes the other person made when the app comes back to the screen.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || pending || !started || !$('#gate').hidden) return;
    loadFromServer().then(() => { if (!$('#view-list').hidden) renderList(); }).catch(() => {});
  });
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
