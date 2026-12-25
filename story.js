'use strict';
/* Zeichnet das Story-Bild (1080 x 1920). Oben 250 px und unten 340 px bleiben frei. */
const STORY = { w: 1080, h: 1920, top: 262, bottom: 1920 - 352, side: 72 };
const STORY_FONT = 'system-ui, Roboto, "Segoe UI", sans-serif';

const ratingColor = v => `hsl(${Math.round(Math.min(10, Math.max(0, v)) * 13)} 72% 54%)`;
const formatValue = v => (Math.round(v * 10 + 1e-6) / 10).toFixed(1).replace('.', ',');

function fitText(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  const chars = Array.from(text);
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(chars.slice(0, mid).join('').trimEnd() + '…').width <= max) lo = mid; else hi = mid - 1;
  }
  return chars.slice(0, lo).join('').trimEnd() + '…';
}

function storyLayout(count, top5) {
  const cols = top5 || count < 15 ? 1 : count <= 50 ? 2 : 3;
  const rows = Math.max(1, Math.ceil(count / cols));
  const space = STORY.bottom - STORY.top;
  const text = 336; // Titel, Künstler, Wert und Abstände
  const maxRow = cols > 1 ? 58 : 88;
  const minCover = count > 50 ? 260 : 340;
  const rowH = Math.min(maxRow, (space - text - minCover) / rows);
  const cover = Math.min(600, space - text - rows * rowH);
  const offset = (space - text - cover - rows * rowH) / 2;
  return { cols, rows, rowH, cover, y: STORY.top + offset };
}

function drawBackground(ctx, img) {
  const { w, h } = STORY;
  ctx.fillStyle = '#17171a';
  ctx.fillRect(0, 0, w, h);
  if (img) {
    // Erst stark verkleinern, dann weichzeichnen: schnell und auch ohne ctx.filter weich
    let c = document.createElement('canvas');
    c.width = c.height = 32;
    c.getContext('2d').drawImage(img, 0, 0, 32, 32);
    for (let s = 64; s <= 512; s *= 2) {
      const n = document.createElement('canvas');
      n.width = n.height = s;
      const x = n.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(c, 0, 0, s, s);
      c = n;
    }
    ctx.save();
    ctx.filter = 'blur(50px)';
    const s = h + 240;
    ctx.drawImage(c, (w - s) / 2, -120, s, s);
    ctx.restore();
  }
  ctx.fillStyle = 'rgba(10,10,12,.74)';
  ctx.fillRect(0, 0, w, h);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}

/* album: {title, artist, year, value}, songs: [{n, name, rating, excluded}], mode: 'all' | 'top' */
async function renderStory(album, songs, mode, img) {
  await document.fonts.ready;
  const canvas = document.createElement('canvas');
  canvas.width = STORY.w;
  canvas.height = STORY.h;
  const ctx = canvas.getContext('2d');
  const top5 = mode === 'top';
  const rated = songs.filter(s => !s.excluded && s.rating != null);
  const best = Math.max(...rated.map(s => s.rating));
  const list = top5 ? [...rated].sort((a, b) => b.rating - a.rating).slice(0, 5) : songs;
  const L = storyLayout(list.length, top5);
  const multi = songs.some(s => s.disc > 1); // Doppelalben durchzählen
  const inner = STORY.w - 2 * STORY.side;
  const mid = STORY.w / 2;
  const font = (size, weight) => { ctx.font = `${weight} ${size}px ${STORY_FONT}`; };

  drawBackground(ctx, img);
  let y = L.y;

  // Cover
  const cx = mid - L.cover / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.55)';
  ctx.shadowBlur = 50;
  ctx.shadowOffsetY = 16;
  ctx.fillStyle = '#2b2b31';
  roundRect(ctx, cx, y, L.cover, L.cover, 18);
  ctx.fill();
  ctx.restore();
  if (img) {
    ctx.save();
    roundRect(ctx, cx, y, L.cover, L.cover, 18);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, cx, y, L.cover, L.cover);
    ctx.restore();
  }
  y += L.cover + 24;

  // Titel und Künstler
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  let size = 62;
  do { font(size, 750); size -= 2; } while (size >= 42 && ctx.measureText(album.title).width > inner);
  ctx.fillText(fitText(ctx, album.title, inner), mid, y + 36);
  y += 72;
  font(36, 450);
  ctx.fillStyle = 'rgba(255,255,255,.78)';
  const year = album.year ? ` · ${album.year}` : '';
  const yearW = ctx.measureText(year).width;
  ctx.fillText(fitText(ctx, album.artist, inner - yearW) + year, mid, y + 24);
  y += 52;

  // Albumwert
  const value = formatValue(album.value);
  font(158, 800);
  const vw = ctx.measureText(value).width;
  font(44, 600);
  const sw = ctx.measureText('/10').width;
  const vx = mid - (vw + 12 + sw) / 2;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  font(158, 800);
  ctx.fillStyle = ratingColor(album.value);
  ctx.fillText(value, vx, y + 134);
  font(44, 600);
  ctx.fillStyle = 'rgba(255,255,255,.65)';
  ctx.fillText('/10', vx + vw + 12, y + 134);
  y += 188;

  // Songs
  ctx.textBaseline = 'middle';
  const gap = 44;
  const colW = (inner - gap * (L.cols - 1)) / L.cols;
  const fs = Math.min(L.cols > 1 ? 28 : 40, L.rowH * (L.cols > 1 ? .54 : .6));
  const barH = Math.max(3, L.rowH * (L.cols > 1 ? .11 : .2));
  list.forEach((s, i) => {
    const x = STORY.side + Math.floor(i / L.rows) * (colW + gap);
    const ry = y + (i % L.rows) * L.rowH;
    const has = !s.excluded && s.rating != null;
    const isBest = has && s.rating === best;
    const single = L.cols === 1;
    const ty = ry + L.rowH * (single ? .5 : .4);
    if (isBest) {
      ctx.fillStyle = 'rgba(255,255,255,.17)';
      roundRect(ctx, x - 14, ry + 1, colW + 28, L.rowH - 2, 12);
      ctx.fill();
    }
    const weight = isBest ? 750 : 500;
    const numW = fs * 1.5, valW = fs * 2.2;
    const barW = single ? 250 : colW - numW;
    ctx.fillStyle = s.excluded ? 'rgba(255,255,255,.34)' : 'rgba(255,255,255,.6)';
    font(fs * .8, 500);
    ctx.fillText(String(top5 || multi ? i + 1 : s.n), x, ty);
    font(fs, weight);
    ctx.fillStyle = s.excluded ? 'rgba(255,255,255,.34)' : '#fff';
    const nameW = single && !s.excluded ? colW - numW - valW - barW - 24 : colW - numW - (s.excluded ? 0 : valW);
    ctx.fillText(fitText(ctx, s.name, nameW), x + numW, ty);
    if (s.excluded) return;
    const bx = single ? x + colW - valW - barW : x + numW;
    const by = single ? ry + (L.rowH - barH) / 2 : ry + L.rowH * .74;
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    roundRect(ctx, bx, by, barW, barH, barH);
    ctx.fill();
    if (has && s.rating > 0) {
      ctx.fillStyle = ratingColor(s.rating);
      roundRect(ctx, bx, by, barW * s.rating / 10, barH, barH);
      ctx.fill();
    }
    ctx.textAlign = 'right';
    font(fs, 750);
    ctx.fillStyle = has ? '#fff' : 'rgba(255,255,255,.5)';
    ctx.fillText(has ? formatValue(s.rating) : '–', x + colW, ty);
    ctx.textAlign = 'left';
  });

  return new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error('PNG-Export fehlgeschlagen')), 'image/png'));
}
