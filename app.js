'use strict';
const $ = s => document.querySelector(s);
const view = $('#view'), pad = $('#pad');
const COVER_CACHE = 'albumranking-covers';
const albums = new Map(); // gespeicherte Alben, id -> Album
const ui = { mode: 'albums', artist: '', query: '', searchMode: 'albums', results: null };
let renderId = 0;

/* ---------- Hilfen ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
const art = (a, px) => a.art.replace(/\d+x\d+bb/, `${px}x${px}bb`);
const cover = a => h('img', { class: 'cover', src: a.art ? art(a, 200) : null, crossorigin: 'anonymous', alt: '', loading: 'lazy' });
const active = a => a.tracks.filter(t => !t.excluded);
const rated = a => active(a).filter(t => t.rating != null);
function albumValue(a) {
  const r = rated(a);
  return r.length ? r.reduce((s, t) => s + t.rating, 0) / r.length : null;
}
const isDone = a => rated(a).length > 0 && rated(a).length === active(a).length;
const valueEl = v => h('span', { class: 'val', style: v == null ? 'color:var(--dim)' : `color:${ratingColor(v)}` }, v == null ? '–' : formatValue(v));

/* ---------- Speicher ---------- */
const dbReady = new Promise((ok, fail) => {
  const r = indexedDB.open('albumranking', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('albums', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
});
async function dbRun(mode, fn) {
  const tx = (await dbReady).transaction('albums', mode);
  const req = fn(tx.objectStore('albums'));
  return new Promise((ok, fail) => {
    tx.oncomplete = () => ok(req && req.result);
    tx.onerror = tx.onabort = () => fail(tx.error);
  });
}
async function saveAlbum(a) {
  a.updated = Date.now();
  // Ohne Bewertung und ohne Ausschluss gibt es nichts aufzubewahren
  const keep = a.tracks.some(t => t.rating != null || t.excluded);
  const isNew = keep && !albums.has(a.id);
  try {
    if (keep) { albums.set(a.id, a); await dbRun('readwrite', s => s.put(a)); }
    else { albums.delete(a.id); await dbRun('readwrite', s => s.delete(a.id)); }
  } catch (e) {
    console.error(e);
    toast('Speichern fehlgeschlagen. Ist der Speicher voll?');
  }
  if (isNew) {
    navigator.storage?.persist?.();
    keepCovers([a]);
  }
}
/* Cover gespeicherter Alben offline vorhalten (klein für Listen, groß für die Story) */
async function keepCovers(list) {
  if (!('caches' in window) || !navigator.onLine) return;
  const c = await caches.open(COVER_CACHE);
  for (const a of list) {
    if (!a.art) continue;
    for (const url of [art(a, 200), art(a, 1000)]) {
      try { if (!await c.match(url, { ignoreVary: true })) await c.add(new Request(url, { mode: 'cors' })); } catch { /* beim nächsten Start erneut */ }
    }
  }
}

/* ---------- iTunes ---------- */
function jsonp(url) {
  return new Promise((ok, fail) => {
    const cb = 'itunes_' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const end = (fn, v) => { clearTimeout(t); s.remove(); window[cb] = () => {}; fn(v); };
    const t = setTimeout(() => end(fail, new Error('Zeitüberschreitung')), 10000);
    window[cb] = d => end(ok, d);
    s.onerror = () => end(fail, new Error('Netzwerkfehler'));
    s.src = `${url}&callback=${cb}`;
    document.head.append(s);
  });
}
async function itunes(path, params) {
  const url = `https://itunes.apple.com/${path}?${new URLSearchParams({ country: 'DE', ...params })}`;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (await r.json()).results;
  } catch (e) {
    if (!navigator.onLine) throw e;
    return (await jsonp(url)).results;
  }
}
const toAlbum = c => ({
  id: c.collectionId, title: c.collectionName, artist: c.artistName,
  year: (c.releaseDate || '').slice(0, 4), art: c.artworkUrl100 || '', count: c.trackCount,
});
async function loadAlbum(id) {
  if (albums.has(id)) return albums.get(id);
  const res = await itunes('lookup', { id, entity: 'song', limit: 200 });
  const c = res.find(r => r.wrapperType === 'collection');
  if (!c) throw new Error('Album nicht gefunden');
  const { count, ...a } = toAlbum(c);
  a.tracks = res.filter(r => r.wrapperType === 'track' && r.kind === 'song')
    .sort((x, y) => x.discNumber - y.discNumber || x.trackNumber - y.trackNumber)
    .map(t => ({ id: t.trackId, disc: t.discNumber, n: t.trackNumber, name: t.trackName, artist: t.artistName, rating: null, excluded: false }));
  return a;
}
/* Die iTunes-Albumsuche lässt viele als "explicit" markierte Alben weg. Deshalb kommen
   Treffer der Songsuche und die komplette Albumliste passender Künstler dazu. */
const words = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
async function searchAlbums(q) {
  const query = words(q);
  const hit = (list, w) => list.some(x => x.startsWith(w));
  const inQuery = name => { const n = words(name); return n.length > 0 && n.every(w => query.some(x => w.startsWith(x))); };
  const found = await Promise.allSettled([
    itunes('search', { term: q, media: 'music', entity: 'album', limit: 50 }),
    itunes('search', { term: q, media: 'music', entity: 'song', limit: 200 }),
  ]);
  if (found.every(r => r.status === 'rejected')) throw found[0].reason;
  const [byAlbum, bySong] = found.map(r => r.value || []);

  const artists = new Map();
  for (const r of [...byAlbum, ...bySong]) if (r.artistId && inQuery(r.artistName)) artists.set(r.artistId, (artists.get(r.artistId) || 0) + 1);
  const top = [...artists].sort((a, b) => b[1] - a[1])[0];
  const byArtist = top ? await itunes('lookup', { id: top[0], entity: 'album', limit: 200 }).catch(() => []) : [];

  const all = new Map();
  for (const r of [...byAlbum, ...byArtist, ...bySong]) {
    if (!r.collectionId || !r.collectionName || all.has(r.collectionId)) continue;
    const a = toAlbum(r);
    if (r.wrapperType === 'track') a.artist = r.collectionArtistName || r.artistName;
    a.cleaned = r.collectionExplicitness === 'cleaned';
    const title = words(a.title.replace(/ - (Single|EP)$/, '')), artist = words(a.artist);
    const rest = query.filter(w => !hit(artist, w));
    a.score = 10 * query.filter(w => hit(title, w) || hit(artist, w)).length / (query.length || 1)
      + (rest.length && rest.join(' ') === title.join(' ') ? 3 : 0)
      + (inQuery(a.artist) ? 2 : 0)
      + (a.count > 3 ? 1 : 0);
    all.set(a.id, a);
  }
  // Zensierte Fassung weglassen, wenn es das Original gibt
  const key = a => words(`${a.artist} ${a.title}`).join(' ');
  const originals = new Set([...all.values()].filter(a => !a.cleaned).map(key));
  return [...all.values()].filter(a => !a.cleaned || !originals.has(key(a))).sort((a, b) => b.score - a.score).slice(0, 80);
}
async function searchSongs(q) {
  const res = (await itunes('search', { term: q, media: 'music', entity: 'song', limit: 100 }))
    .filter(r => r.kind === 'song' && r.collectionId);
  // Gleicher Song auf gleichem Album nur einmal, das Original vor der zensierten Fassung
  const seen = new Map();
  for (const r of res) {
    const key = words(`${r.artistName} ${r.trackName} ${r.collectionName}`).join(' ');
    const old = seen.get(key);
    if (!old || (old.trackExplicitness === 'cleaned' && r.trackExplicitness !== 'cleaned')) seen.set(key, r);
  }
  return [...seen.values()].map(r => ({ id: r.trackId, name: r.trackName, artist: r.artistName, album: toAlbum(r) }));
}
const errorText = () => navigator.onLine
  ? 'iTunes antwortet gerade nicht. Warte kurz und versuch es noch einmal.'
  : 'Du bist offline. Bereits bewertete Alben findest du in der Rangliste.';

/* ---------- Rangliste ---------- */
function segment(options, current, onpick) {
  return h('div', { class: 'seg' }, options.map(([key, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(key === current), onclick: () => onpick(key) }, label)));
}
function ranked(items, value) {
  items.sort((a, b) => value(b) - value(a));
  let rank = 0;
  return items.map((item, i) => {
    if (!i || Math.abs(value(item) - value(items[i - 1])) > 1e-9) rank = i + 1;
    return [rank, item];
  });
}
const albumRow = (a, lead, end, sub) => h('li', {}, h('a', { class: 'row', href: `#/album/${a.id}` },
  lead != null && h('span', { class: 'rank' }, String(lead)), cover(a),
  h('span', { class: 'txt' }, h('b', {}, a.title), h('span', {}, sub || a.artist)), end));

function showRanking() {
  const all = [...albums.values()].sort((a, b) => a.title.localeCompare(b.title, 'de'));
  const artists = [...new Set(all.map(a => a.artist))].sort((a, b) => a.localeCompare(b, 'de'));
  if (!artists.includes(ui.artist)) ui.artist = '';
  const list = all.filter(a => !ui.artist || a.artist === ui.artist);
  const out = [h('h1', {}, 'Rangliste')];

  if (!all.length) {
    out.push(h('div', { class: 'empty' }, 'Noch kein Album bewertet.', h('br'),
      h('a', { class: 'btn primary', href: '#/suche' }, 'Album suchen')));
  } else {
    out.push(h('div', { class: 'tools' },
      segment([['albums', 'Alben'], ['songs', 'Songs']], ui.mode, m => { ui.mode = m; showRanking(); }),
      h('select', { 'aria-label': 'Nach Künstler filtern', onchange: e => { ui.artist = e.target.value; showRanking(); } },
        h('option', { value: '' }, 'Alle Künstler'),
        artists.map(a => h('option', { value: a, selected: a === ui.artist }, a)))));
    if (ui.mode === 'albums') {
      const done = list.filter(isDone);
      const open = list.filter(a => !isDone(a)).sort((a, b) => b.updated - a.updated);
      out.push(done.length
        ? h('ol', { class: 'list' }, ranked(done, albumValue).map(([r, a]) => albumRow(a, r, valueEl(albumValue(a)))))
        : h('p', { class: 'dim' }, 'Noch kein Album fertig bewertet.'));
      if (open.length) out.push(h('h2', {}, 'Noch nicht fertig'),
        h('ul', { class: 'list' }, open.map(a => albumRow(a, null,
          h('span', { class: 'val', style: 'color:var(--dim)' }, `${rated(a).length}/${active(a).length}`)))));
    } else {
      const songs = list.flatMap(a => rated(a).map(t => ({ a, t })));
      out.push(songs.length
        ? h('ol', { class: 'list' }, ranked(songs, s => s.t.rating).map(([r, { a, t }]) =>
          h('li', {}, h('a', { class: 'row', href: `#/album/${a.id}` }, h('span', { class: 'rank' }, String(r)), cover(a),
            h('span', { class: 'txt' }, h('b', {}, t.name), h('span', {}, `${t.artist} · ${a.title}`)),
            valueEl(t.rating)))))
        : h('p', { class: 'dim' }, 'Noch keine Songs bewertet.'));
    }
  }
  out.push(h('div', { class: 'backup' },
    h('button', { type: 'button', disabled: !all.length, onclick: exportData }, 'Exportieren'),
    h('button', { type: 'button', onclick: () => $('#importFile').click() }, 'Importieren')));
  view.replaceChildren(...out);
}

/* ---------- Suche ---------- */
let searchTimer, searchId = 0;
function showSearch() {
  const results = h('div'), songs = ui.searchMode === 'songs';
  const run = async () => {
    clearTimeout(searchTimer);
    const q = ui.query.trim(), id = ++searchId;
    if (q.length < 2) { ui.results = null; results.replaceChildren(); return; }
    results.replaceChildren(h('p', { class: 'empty' }, 'Suche läuft …'));
    try {
      const res = await (songs ? searchSongs(q) : searchAlbums(q));
      if (id !== searchId) return;
      ui.results = res;
      draw();
    } catch {
      if (id === searchId) results.replaceChildren(h('p', { class: 'empty' }, errorText()));
    }
  };
  const draw = () => results.replaceChildren(ui.results.length
    ? h('ul', { class: 'list' }, ui.results.map(a => {
      if (songs) {
        const t = albums.get(a.album.id)?.tracks.find(x => x.id === a.id);
        return h('li', {}, h('a', { class: 'row', href: `#/album/${a.album.id}/${a.id}` }, cover(a.album),
          h('span', { class: 'txt' }, h('b', {}, a.name), h('span', {}, `${a.artist} · ${a.album.title}`)),
          t && t.rating != null && !t.excluded && valueEl(t.rating)));
      }
      const saved = albums.get(a.id);
      const count = a.count === 1 ? '1 Song' : `${a.count} Songs`;
      return albumRow(a, null, saved && valueEl(albumValue(saved)), [a.artist, a.year, count].filter(Boolean).join(' · '));
    }))
    : h('p', { class: 'empty' }, 'Nichts gefunden. Prüfe die Schreibweise oder suche nur nach dem Künstler.'));
  const input = h('input', {
    type: 'search', placeholder: songs ? 'Song oder Künstler' : 'Album oder Künstler', 'aria-label': songs ? 'Song oder Künstler' : 'Album oder Künstler', value: ui.query,
    enterkeyhint: 'search', autocomplete: 'off',
    oninput: e => { ui.query = e.target.value; searchId++; clearTimeout(searchTimer); searchTimer = setTimeout(run, 700); },
    onkeydown: e => { if (e.key === 'Enter') { run(); input.blur(); } },
  });
  const modes = segment([['albums', 'Alben'], ['songs', 'Songs']], ui.searchMode, m => {
    if (m === ui.searchMode) return;
    clearTimeout(searchTimer);
    searchId++;
    ui.searchMode = m;
    ui.results = null;
    showSearch();
  });
  view.replaceChildren(h('h1', {}, 'Suche'), input, modes, results);
  if (ui.results) draw(); else { input.focus(); if (ui.query) run(); }
}

/* ---------- Album ---------- */
async function showAlbum(id, songId) {
  const token = renderId;
  view.replaceChildren(h('p', { class: 'empty' }, 'Album wird geladen …'));
  let a;
  try { a = await loadAlbum(id); } catch (e) {
    console.error(e);
    if (token === renderId) view.replaceChildren(h('p', { class: 'empty' }, errorText()),
      h('button', { type: 'button', class: 'wide', onclick: route }, 'Erneut versuchen'));
    return;
  }
  if (token !== renderId) return;

  let selected = -1;
  const value = h('span', { 'aria-live': 'polite' });
  const progress = h('span');
  const storyBtn = h('button', { type: 'button', class: 'wide', onclick: () => openStory(a) }, 'Story erstellen');
  const resetBtn = h('button', { type: 'button', class: 'wide quiet', onclick: async () => {
    if (!confirm(`Alle Bewertungen für „${a.title}“ löschen?`)) return;
    a.tracks.forEach(t => { t.rating = null; t.excluded = false; });
    select(-1);
    refresh();
    await saveAlbum(a);
  } }, 'Bewertungen löschen');
  const multi = new Set(a.tracks.map(t => t.disc)).size > 1;
  const rows = a.tracks.map((t, i) => h('button', { type: 'button', class: 'row song', onclick: () => select(selected === i ? -1 : i) }));

  const drawRow = i => {
    const t = a.tracks[i];
    rows[i].classList.toggle('out', t.excluded);
    rows[i].setAttribute('aria-pressed', String(i === selected));
    rows[i].replaceChildren(h('span', { class: 'rank' }, String(t.n)),
      h('span', { class: 'txt' }, h('b', {}, t.name), t.artist !== a.artist && h('span', {}, t.artist)),
      t.excluded ? h('span', { class: 'val' }, 'zählt nicht')
        : valueEl(t.rating));
  };
  const drawHead = () => {
    value.replaceChildren(valueEl(albumValue(a)));
    progress.textContent = `${rated(a).length}/${active(a).length} bewertet`;
    storyBtn.disabled = !rated(a).length;
    storyBtn.classList.toggle('primary', isDone(a));
    resetBtn.hidden = !a.tracks.some(t => t.rating != null || t.excluded);
  };
  const refresh = () => { a.tracks.forEach((_, i) => drawRow(i)); drawHead(); };
  const select = i => {
    const old = selected;
    selected = i;
    whole = null;
    if (old >= 0) drawRow(old);
    pad.hidden = i < 0;
    document.body.classList.toggle('rating', i >= 0);
    if (i < 0) return;
    drawRow(i);
    drawPad();
    rows[i].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const isOpen = t => t.rating == null && !t.excluded;
  const next = () => {
    const order = a.tracks.map((_, k) => (selected + 1 + k) % a.tracks.length);
    const open = order.find(k => isOpen(a.tracks[k])) ?? -1;
    select(open);
    if (open < 0) scrollTo({ top: 0, behavior: 'smooth' }); // fertig: Story-Button zeigen
  };
  let whole = null;    // gewählte ganze Zahl, solange die Nachkommastelle fehlt
  let advance = false; // Song war vor der Eingabe offen: danach zum nächsten springen
  const change = patch => {
    Object.assign(a.tracks[selected], patch);
    saveAlbum(a);
    drawRow(selected);
    drawHead();
  };
  const pickWhole = v => {
    advance = isOpen(a.tracks[selected]);
    change({ rating: v, excluded: false }); // zählt sofort als x,0
    if (v === 10) finish(); else { whole = v; drawPad(); }
  };
  const finish = () => {
    whole = null;
    if (advance) next(); else drawPad();
  };
  const numBtn = (v, label, on, onclick) => h('button', { type: 'button', style: `background:${ratingColor(v)}`, 'aria-pressed': String(on), onclick }, label);
  const drawPad = () => {
    const t = a.tracks[selected];
    const has = t.rating != null && !t.excluded;
    pad.replaceChildren(
      h('div', { class: 'padhead' }, h('p', {}, `${t.n}. ${t.name}`),
        h('button', { type: 'button', 'aria-label': 'Bewertung schließen', onclick: () => select(-1) }, '✕')),
      whole == null
        ? h('div', { class: 'nums whole' }, Array.from({ length: 11 }, (_, v) =>
          numBtn(v, String(v), has && Math.floor(t.rating) === v, () => pickWhole(v))))
        : h('div', { class: 'nums' }, Array.from({ length: 10 }, (_, d) => (whole * 10 + d) / 10).map(v =>
          numBtn(v, formatValue(v), false, () => { change({ rating: v }); finish(); }))),
      h('div', { class: 'padacts' },
        whole != null
          ? h('button', { type: 'button', onclick: () => { whole = null; if (advance) change({ rating: null }); drawPad(); } }, 'Andere Zahl')
          : [h('button', { type: 'button', onclick: () => {
              const out = !t.excluded;
              change({ excluded: out });
              if (out) next(); else drawPad();
            } }, t.excluded ? 'Wieder mitzählen' : 'Nicht mitzählen'),
            has && h('button', { type: 'button', onclick: () => { change({ rating: null }); drawPad(); } }, 'Wert entfernen')],
        h('a', { class: 'btn', target: '_blank', rel: 'noopener',
          href: `https://open.spotify.com/search/${encodeURIComponent(`${t.artist} ${t.name}`)}` }, 'Spotify')));
  };

  let disc = 0;
  view.replaceChildren(
    h('header', { class: 'head' },
      h('button', { type: 'button', class: 'back', 'aria-label': 'Zurück', onclick: () => cameFromApp ? history.back() : location.replace('#/') }, '←'),
      cover(a),
      h('div', { class: 'txt' }, h('h1', {}, a.title), h('span', {}, [a.artist, a.year].filter(Boolean).join(' · ')), progress),
      value),
    storyBtn,
    ...a.tracks.flatMap((t, i) => {
      const head = multi && t.disc !== disc ? [h('p', { class: 'disc' }, `CD ${t.disc}`)] : [];
      disc = t.disc;
      return [...head, rows[i]];
    }),
    resetBtn);
  refresh();
  if (!a.tracks.length) view.append(h('p', { class: 'empty' }, 'Für dieses Album liefert iTunes keine Titelliste.'));
  // Direkt beim ersten offenen Song weitermachen
  const wanted = a.tracks.findIndex(t => t.id === songId); // aus der Songsuche geöffnet
  const first = wanted >= 0 ? wanted : a.tracks.findIndex(isOpen);
  if (first >= 0) select(first);
}

/* ---------- Story ---------- */
const story = { album: null, mode: 'all', blob: null, url: null, img: null, id: 0 };
function loadImage(src) {
  return new Promise((ok, fail) => {
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.onload = () => ok(i);
    i.onerror = () => fail(new Error('Cover nicht ladbar'));
    i.src = src;
  });
}
const storyFile = () => new File([story.blob],
  `${story.album.artist} - ${story.album.title}`.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) + '.png', { type: 'image/png' });

async function openStory(a) {
  story.album = a;
  story.img = null;
  story.mode = a.tracks.length > 25 ? 'top' : 'all'; // sehr lange Listen sind in der Story kaum lesbar
  const probe = new File(['x'], 'x.png', { type: 'image/png' });
  $('#storyShare').hidden = !navigator.canShare?.({ files: [probe] });
  $('#storySave').classList.toggle('primary', $('#storyShare').hidden);
  $('#story').showModal();
  await drawStory();
}
async function drawStory() {
  const id = ++story.id, a = story.album;
  document.querySelectorAll('#storyMode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === story.mode)));
  $('#storyShare').disabled = $('#storySave').disabled = true;
  if (!story.url) $('#storyMsg').textContent = 'Bild wird erstellt …';
  try {
    if (!story.img && a.art) {
      try { story.img = await loadImage(art(a, 1000)); }
      catch { if (id === story.id) toast('Cover nicht erreichbar, das Bild entsteht ohne Cover.'); }
    }
    if (id !== story.id) return;
    const blob = await renderStory({ ...a, value: albumValue(a) }, a.tracks, story.mode, story.img);
    if (id !== story.id) return;
    if (story.url) URL.revokeObjectURL(story.url);
    story.blob = blob;
    story.url = URL.createObjectURL(blob);
    $('#storyImg').src = story.url;
    $('#storyImg').hidden = false;
    $('#storyMsg').textContent = '';
    $('#storyShare').disabled = $('#storySave').disabled = false;
  } catch (e) {
    console.error(e);
    if (id === story.id) $('#storyMsg').textContent = 'Das Bild konnte nicht erstellt werden. Schließ die Vorschau und versuch es noch einmal.';
  }
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$('#storyMode').addEventListener('click', e => {
  const m = e.target.dataset.mode;
  if (m && m !== story.mode) { story.mode = m; drawStory(); }
});
$('#storyClose').addEventListener('click', () => $('#story').close());
$('#storySave').addEventListener('click', () => download(story.blob, storyFile().name));
$('#storyShare').addEventListener('click', async () => {
  const file = storyFile();
  try { await navigator.share({ files: [file] }); }
  catch (e) { if (e.name !== 'AbortError') { download(file, file.name); toast('Teilen ging nicht, das Bild wurde gespeichert.'); } }
});
$('#story').addEventListener('close', () => {
  story.id++;
  if (story.url) URL.revokeObjectURL(story.url);
  story.url = story.blob = story.img = null;
  $('#storyImg').hidden = true;
  $('#storyImg').removeAttribute('src');
});

/* ---------- Export und Import ---------- */
function exportData() {
  const data = { app: 'albumranking', version: 1, exported: new Date().toISOString(), albums: [...albums.values()] };
  download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `albumranking-${data.exported.slice(0, 10)}.json`);
}
function cleanAlbum(a) {
  const text = v => (typeof v === 'string' ? v : '');
  if (!a || !Number.isSafeInteger(a.id) || !text(a.title) || !Array.isArray(a.tracks)) return null;
  return {
    id: a.id, title: a.title, artist: text(a.artist), year: text(a.year),
    art: /^https:\/\/[\w.-]+\.mzstatic\.com\//.test(a.art) ? a.art : '',
    updated: Number.isFinite(a.updated) ? a.updated : 0,
    tracks: a.tracks.filter(t => t && text(t.name)).map((t, i) => ({
      id: t.id, disc: Number(t.disc) || 1, n: Number(t.n) || i + 1, name: t.name, artist: text(t.artist),
      rating: Number.isFinite(t.rating) && t.rating >= 0 && t.rating <= 10 ? Math.round(t.rating * 10) / 10 : null, excluded: t.excluded === true,
    })),
  };
}
$('#importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data?.app !== 'albumranking' || !Array.isArray(data.albums)) throw new Error('Format');
    // Bei Alben, die es schon gibt, gewinnt die neuere Bewertung
    const list = data.albums.map(cleanAlbum).filter(a => a && !(albums.get(a.id)?.updated >= a.updated));
    await dbRun('readwrite', s => { list.forEach(a => s.put(a)); });
    list.forEach(a => albums.set(a.id, a));
    toast(list.length ? `${list.length} ${list.length === 1 ? 'Album' : 'Alben'} importiert.` : 'Alles schon auf dem neuesten Stand.');
    route();
    keepCovers(list);
  } catch (err) {
    console.error(err);
    toast('Import nicht möglich. Wähle eine Datei, die diese App exportiert hat.');
  }
});

/* ---------- Navigation und Start ---------- */
let cameFromApp = false;
const scrollPos = {};
let current = null;
function route() {
  renderId++;
  const path = location.hash.slice(1) || '/';
  pad.hidden = true;
  document.body.classList.remove('rating');
  if ($('#story').open) $('#story').close();
  const album = path.match(/^\/album\/(\d+)(?:\/(\d+))?$/);
  const page = album ? 'album' : path === '/suche' ? 'suche' : 'rang';
  $('#nav').hidden = page === 'album';
  document.querySelectorAll('#nav a').forEach(l => {
    if ((l.hash === '#/suche') === (page === 'suche')) l.setAttribute('aria-current', 'page'); else l.removeAttribute('aria-current');
  });
  if (current && current !== path) cameFromApp = true;
  current = path;
  if (album) { scrollTo(0, 0); showAlbum(Number(album[1]), Number(album[2])); }
  else {
    if (page === 'suche') showSearch(); else showRanking();
    scrollTo(0, scrollPos[path] || 0);
  }
}
history.scrollRestoration = 'manual';
addEventListener('scroll', () => { if (current && !current.startsWith('/album')) scrollPos[current] = scrollY; }, { passive: true });
addEventListener('hashchange', route);

(async () => {
  try { (await dbRun('readonly', s => s.getAll())).forEach(a => albums.set(a.id, a)); }
  catch (e) { console.error(e); toast('Der Speicher ist nicht verfügbar. Bewertungen gehen beim Schließen verloren.'); }
  route();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
  keepCovers([...albums.values()]);
})();
