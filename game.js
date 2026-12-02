'use strict';
// «Дорожные знаки» — физическая игра на слияние.
// Знаки падают в стакан, катятся по куче, два одинаковых знака сливаются в следующий.

const { Engine, Bodies, Body, Composite, Events, Vertices } = Matter;

// ---------- Размеры поля (логические пиксели) ----------
const W = 420, H = 720;
const WALL = 14;                 // толщина стенок
const TOP_BAR = 70;              // верхняя панель со счётом
const DROP_Y = TOP_BAR + 45;     // откуда падает знак
const DANGER_Y = TOP_BAR + 95;   // линия переполнения
const MAX_DROP_LEVEL = 4;        // какие знаки могут выпадать (0..4)

// ---------- Цепочка знаков ----------
// shape: форма знака и его физического тела (circle, tri, square, diamond)
const SIGNS = [
  { name: 'Въезд запрещён',        shape: 'circle',  r: 16,  draw: noEntry },
  { name: 'Движение запрещено',    shape: 'circle',  r: 18.5,draw: noTraffic },
  { name: 'Осторожно, дети',       shape: 'tri',     r: 21,  draw: children },
  { name: 'Ограничение 40',        shape: 'circle',  r: 24,  draw: (c, r) => speedLimit(c, r, '40') },
  { name: 'Дорожные работы',       shape: 'tri',     r: 28,  draw: roadWorks },
  { name: 'Стоянка запрещена',     shape: 'circle',  r: 32,  draw: noParking },
  { name: 'Пешеходный переход',    shape: 'square',  r: 36.5,draw: crossing },
  { name: 'Остановка запрещена',   shape: 'circle',  r: 42,  draw: noStopping },
  { name: 'Движение прямо',        shape: 'circle',  r: 48,  draw: aheadOnly },
  { name: 'Главная дорога',        shape: 'diamond', r: 55,  draw: mainRoad },
  { name: 'Конец главной дороги',  shape: 'diamond', r: 63,  draw: endMainRoad },
  { name: 'Круговое движение',     shape: 'circle',  r: 72,  draw: roundabout },
  { name: 'Ограничение 90',        shape: 'circle',  r: 83,  draw: (c, r) => speedLimit(c, r, '90') },
  { name: 'Конец ограничений',     shape: 'circle',  r: 95,  draw: endRestrictions },
  { name: 'Золотой знак',          shape: 'circle',  r: 108, draw: goldSign },
];

// Вершины формы в локальных координатах (центр формы — в нуле)
function shapeVerts(shape, r) {
  if (shape === 'tri') {
    const R = r * 1.35;
    return [-90, 30, 150].map(d => ({ x: Math.cos(d * Math.PI / 180) * R, y: Math.sin(d * Math.PI / 180) * R }));
  }
  if (shape === 'square') { const a = r * 0.92; return [{ x: -a, y: -a }, { x: a, y: -a }, { x: a, y: a }, { x: -a, y: a }]; }
  if (shape === 'diamond') { const R = r * 1.3; return [{ x: 0, y: -R }, { x: R, y: 0 }, { x: 0, y: R }, { x: -R, y: 0 }]; }
  return null;
}
for (const sg of SIGNS) {
  sg.verts = shapeVerts(sg.shape, sg.r);
  sg.ext = sg.verts ? Math.max(...sg.verts.map(v => Math.hypot(v.x, v.y))) : sg.r; // габаритный радиус
}
const SCORE_FOR = SIGNS.map((_, i) => (i + 1) * (i + 2) / 2);

// ---------- Canvas и масштабирование ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let scale = 1;

function resize() {
  const s = Math.min(window.innerWidth / W, window.innerHeight / H) * 0.98;
  const dpr = window.devicePixelRatio || 1;
  scale = s;
  canvas.style.width = W * s + 'px';
  canvas.style.height = H * s + 'px';
  canvas.width = Math.round(W * s * dpr);
  canvas.height = Math.round(H * s * dpr);
  ctx.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
  document.getElementById('wrap').style.setProperty('--s', s);
}
window.addEventListener('resize', resize);
resize();

// ---------- Состояние игры ----------
let engine, signs, score, best, current, next, aimX, canDrop, dangerTime, effects, mergeQueue;
let mode = 'splash'; // splash | menu | play | pause | over
let demoTimer = 0;
try { best = +(localStorage.getItem('roadSignsBest') || 0); } catch (e) { best = 0; }

function randomLevel() { return Math.floor(Math.random() * (MAX_DROP_LEVEL + 1)); }

function reset() {
  engine = Engine.create();
  engine.gravity.y = 1.1;
  engine.positionIterations = 10;
  engine.velocityIterations = 8;
  const wallOpts = { isStatic: true, friction: 0.4, restitution: 0.1, label: 'wall' };
  Composite.add(engine.world, [
    Bodies.rectangle(W / 2, H - WALL / 2, W, WALL, wallOpts),
    Bodies.rectangle(WALL / 2, H / 2, WALL, H * 2, wallOpts),
    Bodies.rectangle(W - WALL / 2, H / 2, WALL, H * 2, wallOpts),
  ]);
  Events.on(engine, 'collisionStart', onCollide);
  Events.on(engine, 'collisionStart', onImpact);
  Events.on(engine, 'collisionActive', onCollide);

  signs = new Set();
  score = 0;
  current = randomLevel();
  next = randomLevel();
  aimX = W / 2;
  canDrop = true;
  dangerTime = 0;
  effects = [];
  mergeQueue = [];
}

function createSign(level, x, y) {
  const sg = SIGNS[level];
  const opts = {
    restitution: 0.15,
    friction: 0.25,
    frictionStatic: 0.4,
    frictionAir: 0.005,
    density: 0.0012,
    label: 'sign',
  };
  let body;
  if (sg.shape === 'circle') {
    body = Bodies.circle(x, y, sg.r, opts);
  } else {
    // скруглённые углы, чтобы знаки не цеплялись остриями
    const verts = Vertices.chamfer(sg.verts.map(v => ({ x: v.x, y: v.y })), sg.r * 0.14, -1, 2, 8);
    body = Bodies.fromVertices(x, y, [verts], opts);
    Body.setPosition(body, { x, y });
  }
  body.level = level;
  body.born = performance.now();
  body.merged = false;
  Composite.add(engine.world, body);
  signs.add(body);
  return body;
}

function clampAim(x, level) {
  const r = SIGNS[level].ext;
  return Math.max(WALL + r + 1, Math.min(W - WALL - r - 1, x));
}

function drop() {
  if (!canDrop || mode !== 'play') return;
  canDrop = false;
  const b = createSign(current, clampAim(aimX, current), DROP_Y);
  Body.setAngularVelocity(b, (Math.random() - 0.5) * 0.05);
  sfx.drop();
  current = next;
  next = randomLevel();
  setTimeout(() => { canDrop = true; }, 450);
}

// ---------- Слияние ----------
function onCollide(e) {
  for (const { bodyA: a, bodyB: b } of e.pairs) {
    if (a.label !== 'sign' || b.label !== 'sign') continue;
    if (a.merged || b.merged || a.level !== b.level) continue;
    a.merged = b.merged = true;
    mergeQueue.push([a, b]);
  }
}

let lastThud = 0;
function onImpact(e) {
  const now = performance.now();
  for (const { bodyA: a, bodyB: b } of e.pairs) {
    for (const s of [a, b]) {
      if (s.label !== 'sign' || s.landed) continue;
      s.landed = true;
      const other = s === a ? b : a;
      const speed = Math.hypot(s.velocity.x - other.velocity.x, s.velocity.y - other.velocity.y);
      if (speed > 1.5 && now - lastThud > 60) { lastThud = now; sfx.thud(speed, s.level); }
    }
  }
}

function processMerges() {
  for (const [a, b] of mergeQueue) {
    const level = a.level;
    const x = (a.position.x + b.position.x) / 2;
    const y = (a.position.y + b.position.y) / 2;
    Composite.remove(engine.world, [a, b]);
    signs.delete(a); signs.delete(b);
    score += SCORE_FOR[level] * 2;

    if (level + 1 < SIGNS.length) {
      const n = createSign(level + 1, x, y);
      n.born = 0; // новый знак сразу считается «устоявшимся»
      Body.setVelocity(n, { x: (a.velocity.x + b.velocity.x) / 2, y: Math.min(a.velocity.y, b.velocity.y, 0) - 1 });
      Body.setAngle(n, (a.angle + b.angle) / 2);
      n.landed = true;
      addEffect(x, y, SIGNS[level + 1].ext, SIGNS[level + 1].name);
      sfx.merge(level + 1);
    } else {
      score += 500; // два золотых знака — большой бонус
      addEffect(x, y, SIGNS[level].ext * 1.5, 'БОНУС +500');
      sfx.bonus();
    }
  }
  mergeQueue.length = 0;
  if (mode === 'play' && score > best) { best = score; try { localStorage.setItem('roadSignsBest', best); } catch (e) {} }
}

function addEffect(x, y, r, text) {
  effects.push({ x, y, r, text, t: 0 });
}

// ---------- Звук (синтезируется на лету через Web Audio, без файлов) ----------
let actx = null, master = null, muted = false;
try { muted = localStorage.getItem('roadSignsMuted') === '1'; } catch (e) {}

function initAudio() { // браузеры разрешают звук только после касания/клика
  if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  actx = new AC();
  master = actx.createGain();
  master.gain.value = muted ? 0 : 0.6;
  master.connect(actx.destination);
}
function setMuted(m) {
  muted = m;
  if (master) master.gain.value = muted ? 0 : 0.6;
  try { localStorage.setItem('roadSignsMuted', muted ? '1' : '0'); } catch (e) {}
  if (amb.on) { if (muted) music.pause(); else { music.play().catch(() => {}); fadeMusic(MUSIC_VOL, 600); } }
}
function tone(freq, dur, { type = 'sine', vol = 0.3, delay = 0, slide = 0, force = false } = {}) {
  if (!actx || muted || (mode === 'menu' && !force)) return;
  const t = actx.currentTime + delay;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}
// шум для «деревянных» звуков
let noiseBuf = null;
function noise(dur, { freq = 1500, q = 1, vol = 0.3, delay = 0, type = 'bandpass', decay = dur } = {}) {
  if (!actx || muted) return;
  if (!noiseBuf) {
    noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = actx.currentTime + delay;
  const src = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain();
  src.buffer = noiseBuf;
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t, Math.random() * 0.5); src.stop(t + dur);
}
// заставка студии: удары топором, «бум» доски и сыплющиеся щепки
const splashSfx = {
  chop(d) {
    noise(0.12, { freq: 1800, q: 1.2, vol: 0.7, delay: d, decay: 0.09 });   // треск дерева
    noise(0.05, { freq: 4500, q: 0.8, vol: 0.35, delay: d, decay: 0.03 });  // щелчок лезвия
    tone(180, 0.16, { type: 'sine', vol: 0.45, delay: d, slide: 0.45, force: true }); // глухой удар
    tone(620, 0.06, { type: 'triangle', vol: 0.15, delay: d, slide: 0.7, force: true });
  },
  pop(d) {
    tone(110, 0.35, { type: 'sine', vol: 0.5, delay: d, slide: 0.5, force: true }); // доска падает
    noise(0.25, { freq: 900, q: 0.7, vol: 0.4, delay: d, decay: 0.2 });
    // весёлое «тадам» деревянными нотами
    [0, 4, 7, 12].forEach((n, i) => {
      const f = 392 * Math.pow(2, n / 12), t = d + 0.12 + i * 0.09;
      tone(f, 0.22, { type: 'triangle', vol: 0.18, delay: t, force: true });
      noise(0.04, { freq: f * 4, q: 3, vol: 0.12, delay: t, decay: 0.03 });
    });
  },
  chips(d) {
    for (let i = 0; i < 9; i++) {
      const t = d + i * 0.045 + Math.random() * 0.03;
      noise(0.04, { freq: 2500 + Math.random() * 3500, q: 4, vol: 0.18, delay: t, decay: 0.025 });
    }
  },
};

// ---------- Фон главного меню: запись шоссе (audio/menu.mp3) ----------
// Две копии записи: перед концом одной плавно включается другая — повтор без паузы на стыке.
const tracks = [new Audio('audio/menu.mp3'), new Audio('audio/menu.mp3')];
for (const t of tracks) t.preload = 'auto';
let cur = 0;
const MUSIC_VOL = 0.7, XFADE = 1.5;
const amb = { on: false, xfading: false, unlocked: false };
const music = { // текущая дорожка
  get el() { return tracks[cur]; },
  get paused() { return tracks[cur].paused; },
  play() { return tracks[cur].play(); },
  pause() { for (const t of tracks) t.pause(); amb.xfading = false; },
};
function fadeEl(el, to, ms, done) {
  clearInterval(el._fade);
  const from = el.volume, t0 = performance.now();
  el._fade = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    try { el.volume = from + (to - from) * k; } catch (e) {}
    if (k >= 1) { clearInterval(el._fade); if (done) done(); }
  }, 30);
}
function fadeMusic(to, ms, done) { fadeEl(music.el, to, ms, done); }
setInterval(() => { // следим за концом записи
  const el = music.el;
  if (!amb.on || muted || amb.xfading || el.paused || !el.duration) return;
  if (el.currentTime < el.duration - XFADE) return;
  amb.xfading = true;
  const other = tracks[1 - cur];
  other.currentTime = 0;
  try { other.volume = 0; } catch (e) {}
  other.play().catch(() => {});
  fadeEl(other, MUSIC_VOL, XFADE * 1000);
  fadeEl(el, 0, XFADE * 1000, () => { el.pause(); amb.xfading = false; });
  cur = 1 - cur;
}, 100);
function unlockMusic() { // вызывается из касания: после этого браузер разрешит играть запись
  if (amb.unlocked) return;
  amb.unlocked = true;
  for (const t of tracks) {
    t.muted = true;
    const p = t.play();
    if (p) p.then(() => { if (!amb.on || t !== music.el) t.pause(); t.muted = false; }).catch(() => { t.muted = false; });
  }
}
function startAmbience() {
  if (amb.on) return;
  amb.on = true;
  if (muted) return; // включится при снятии «без звука»
  const el = music.el;
  el.muted = false;
  try { el.volume = 0; } catch (e) {}
  const p = el.play();
  if (p) p.catch(() => { amb.on = false; }); // браузер не разрешил — попробуем при следующем касании
  fadeMusic(MUSIC_VOL, 1500);
}
function stopAmbience() {
  if (!amb.on) return;
  amb.on = false;
  fadeMusic(0, 600, () => { if (!amb.on) music.pause(); });
}

const sfx = {
  drop() { tone(520, 0.08, { type: 'triangle', vol: 0.12, slide: 0.6 }); },
  thud(strength, level) { // удар о кучу: чем больше знак, тем ниже звук
    const v = Math.min(0.35, 0.05 + strength * 0.03);
    tone(150 - level * 8, 0.12, { type: 'sine', vol: v, slide: 0.5 });
    tone(900 - level * 40, 0.05, { type: 'square', vol: v * 0.15 });
  },
  merge(level) { // металлический «дзынь», выше с каждым уровнем
    const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31, 33];
    const f = 330 * Math.pow(2, scale[level] / 12);
    tone(f, 0.35, { type: 'triangle', vol: 0.25 });
    tone(f * 2.76, 0.2, { type: 'sine', vol: 0.08 }); // обертон металла
    tone(f * 1.5, 0.25, { type: 'sine', vol: 0.1, delay: 0.06 });
  },
  bonus() { [0, 4, 7, 12, 16].forEach((n, i) => tone(523 * Math.pow(2, n / 12), 0.3, { type: 'triangle', vol: 0.2, delay: i * 0.08 })); },
  warn() { tone(880, 0.1, { type: 'square', vol: 0.06 }); },
  gameOver() { // гудок застрявшей машины
    tone(392, 0.45, { type: 'sawtooth', vol: 0.12 }); tone(466, 0.45, { type: 'sawtooth', vol: 0.1 });
    tone(330, 0.7, { type: 'sawtooth', vol: 0.12, delay: 0.5, slide: 0.8 }); tone(392, 0.7, { type: 'sawtooth', vol: 0.1, delay: 0.5, slide: 0.8 });
  },
};

// кнопка звука в верхней панели
const SOUND_BTN = { x: W / 2 + 40, y: 35, r: 20 };
const PAUSE_BTN = { x: W / 2 - 20, y: 35, r: 20 };
function inPauseBtn(x, y) { return mode === 'play' && Math.hypot(x - PAUSE_BTN.x, y - PAUSE_BTN.y) < PAUSE_BTN.r + 6; }
function drawPauseBtn() {
  if (mode !== 'play') return;
  const { x, y, r } = PAUSE_BTN;
  ctx.fillStyle = 'rgba(255,255,255,.12)';
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.fillRect(x - 7, y - 9, 5, 18); ctx.fillRect(x + 2, y - 9, 5, 18);
}
function inSoundBtn(x, y) { return Math.hypot(x - SOUND_BTN.x, y - SOUND_BTN.y) < SOUND_BTN.r + 6; }
function drawSoundBtn() {
  const { x, y } = SOUND_BTN;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(255,255,255,.12)';
  ctx.beginPath(); ctx.arc(0, 0, SOUND_BTN.r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.moveTo(-9, -4); ctx.lineTo(-4, -4); ctx.lineTo(2, -10); ctx.lineTo(2, 10); ctx.lineTo(-4, 4); ctx.lineTo(-9, 4); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
  if (muted) {
    ctx.strokeStyle = '#ff5a4f'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-12, -12); ctx.lineTo(12, 12); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(3, 0, 6, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(3, 0, 11, -0.9, 0.9); ctx.stroke();
  }
  ctx.restore();
}

// ---------- Управление ----------
function toLogical(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale };
}
let pressed = null; // 'sound' | 'pause' | 'field'
canvas.addEventListener('pointermove', e => { aimX = toLogical(e).x; });
canvas.addEventListener('pointerdown', e => {
  initAudio();
  const p = toLogical(e);
  pressed = inSoundBtn(p.x, p.y) ? 'sound' : inPauseBtn(p.x, p.y) ? 'pause' : 'field';
  if (pressed === 'field') aimX = p.x;
});
canvas.addEventListener('pointerup', e => {
  const p = toLogical(e), was = pressed;
  pressed = null;
  if (was === 'sound') { if (inSoundBtn(p.x, p.y)) setMuted(!muted); return; }
  if (was === 'pause') { if (inPauseBtn(p.x, p.y)) pauseGame(); return; }
  if (was === 'field') { aimX = p.x; drop(); }
});
window.addEventListener('keydown', e => {
  initAudio();
  if (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь') setMuted(!muted);
  if (e.key === 'Escape' || e.key === 'p' || e.key === 'з') { mode === 'play' ? pauseGame() : mode === 'pause' && resumeGame(); return; }
  const enter = e.key === ' ' || e.key === 'Enter';
  if (enter && (mode === 'over' || (mode === 'menu' && $('menu').classList.contains('show')))) { e.preventDefault(); startGame(); return; }
  if (mode !== 'play') return;
  if (e.key === 'ArrowLeft' || e.key === 'a') aimX = clampAim(aimX, current) - 20;
  if (e.key === 'ArrowRight' || e.key === 'd') aimX = clampAim(aimX, current) + 20;
  if (e.key === ' ' || e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); drop(); }
});

// ---------- Экраны и меню ----------
const $ = id => document.getElementById(id);
let prevScreen = 'menu';
function showScreen(id) {
  for (const el of document.querySelectorAll('.screen')) el.classList.toggle('show', el.id === id);
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
}
function openMenu() {
  mode = 'menu';
  reset();
  $('menuBest').textContent = best ? 'Рекорд: ' + best : '';
  startAmbience();
  updateSoundLabel();
  showScreen('menu');
}
function startGame() {
  initAudio();
  stopAmbience();
  reset();
  mode = 'play';
  showScreen(null);
}
function pauseGame() { if (mode !== 'play') return; mode = 'pause'; showScreen('pause'); }
function resumeGame() { mode = 'play'; acc = 0; showScreen(null); }
function updateSoundLabel() { $('btnSound').textContent = 'Звук: ' + (muted ? 'выкл' : 'вкл'); }
function openSub(id) { prevScreen = 'menu'; showScreen(id); }

$('btnPlay').addEventListener('click', startGame);
$('btnHelp').addEventListener('click', () => openSub('help'));
$('btnChain').addEventListener('click', () => openSub('chain'));
$('btnSound').addEventListener('click', () => { initAudio(); setMuted(!muted); updateSoundLabel(); });
$('btnResume').addEventListener('click', resumeGame);
$('btnRestart').addEventListener('click', startGame);
$('btnAgain').addEventListener('click', startGame);
for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', () => showScreen(prevScreen));
for (const b of document.querySelectorAll('[data-menu]')) b.addEventListener('click', openMenu);
// не даём кликам по экранам «проваливаться» на поле
for (const el of document.querySelectorAll('.screen')) el.addEventListener('pointerup', e => e.stopPropagation());
// игра сама встаёт на паузу, если свернуть вкладку
function unlockAudio() {
  initAudio();
  if (!actx) return;
  unlockMusic();
  if (mode === 'menu' && (!amb.on || music.paused) && !muted) { amb.on = false; startAmbience(); }
  if (actx.state !== 'running') actx.resume().catch(() => {});
}
window.addEventListener('pointerdown', unlockAudio, true);
window.addEventListener('keydown', unlockAudio, true);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pauseGame(); if (actx) actx.suspend(); music.pause(); } // в свёрнутой вкладке — тишина
  else { if (actx) actx.resume(); if (amb.on && !muted) music.play().catch(() => {}); }
});

// список знаков для экрана «Цепочка»
function buildChainList() {
  const list = $('chainList');
  const dpr = window.devicePixelRatio || 1, size = 44;
  SIGNS.forEach((sg, i) => {
    const row = document.createElement('div'); row.className = 'row';
    const num = document.createElement('span'); num.className = 'num'; num.textContent = (i + 1) + '.';
    const cv = document.createElement('canvas');
    cv.width = size * dpr; cv.height = size * dpr;
    cv.style.width = 'calc(var(--s) * ' + size + 'px)'; cv.style.height = 'calc(var(--s) * ' + size + 'px)';
    const c = cv.getContext('2d');
    c.scale(dpr, dpr); c.translate(size / 2, size / 2);
    sg.draw(c, sg.r * (size / 2 - 1) / sg.ext);
    const name = document.createElement('span'); name.textContent = sg.name;
    const tag = document.createElement('span'); tag.className = 'tag';
    tag.textContent = i <= MAX_DROP_LEVEL ? 'выпадает' : i === SIGNS.length - 1 ? 'цель!' : 'слиянием';
    row.append(num, cv, name, tag);
    list.append(row);
  });
}

// фоновая «демо-игра» в главном меню
function demoTick(dt) {
  demoTimer += dt;
  if (demoTimer < 700) return;
  demoTimer = 0;
  let tooHigh = false;
  for (const b of signs) if (b.position.y - SIGNS[b.level].ext < DANGER_Y + 80) tooHigh = true;
  if (tooHigh || signs.size > 26) { reset(); return; }
  const lvl = Math.floor(Math.random() * 7);
  const b = createSign(lvl, clampAim(WALL + Math.random() * (W - 2 * WALL), lvl), DROP_Y);
  Body.setAngularVelocity(b, (Math.random() - 0.5) * 0.1);
}

// ---------- Проверка переполнения ----------
function checkDanger(dt) {
  const now = performance.now();
  let over = false;
  for (const b of signs) {
    if (now - b.born < 1200) continue; // только что брошенный знак не считается
    if (b.position.y - SIGNS[b.level].ext < DANGER_Y && Math.abs(b.velocity.y) < 1.5) { over = true; break; }
  }
  const prev = dangerTime;
  dangerTime = over ? dangerTime + dt : Math.max(0, dangerTime - dt * 2);
  if (over && Math.floor(dangerTime / 400) !== Math.floor(prev / 400)) sfx.warn();
  if (dangerTime > 2000) endGame();
}

function endGame() {
  sfx.gameOver();
  mode = 'over';
  $('overScore').textContent = score;
  const isRecord = score > 0 && score >= best;
  $('overBest').innerHTML = isRecord ? '<span class="record">Новый рекорд!</span>' : 'Рекорд: ' + best;
  showScreen('over');
}

// ---------- Отрисовка ----------
function draw() {
  // фон-асфальт
  ctx.fillStyle = '#3c4148';
  ctx.fillRect(0, 0, W, H);
  // разметка
  ctx.strokeStyle = 'rgba(255,255,255,.08)';
  ctx.lineWidth = 6;
  ctx.setLineDash([30, 30]);
  ctx.beginPath(); ctx.moveTo(W / 2, TOP_BAR); ctx.lineTo(W / 2, H); ctx.stroke();
  ctx.setLineDash([]);

  // линия переполнения
  const blink = dangerTime > 0 ? 0.4 + 0.6 * Math.abs(Math.sin(performance.now() / 120)) : 0.35;
  ctx.strokeStyle = `rgba(255,70,60,${blink})`;
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 8]);
  ctx.beginPath(); ctx.moveTo(WALL, DANGER_Y); ctx.lineTo(W - WALL, DANGER_Y); ctx.stroke();
  ctx.setLineDash([]);

  // прицел и текущий знак
  if (mode === 'play' || mode === 'pause') {
    const x = clampAim(aimX, current);
    ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 8]);
    ctx.beginPath(); ctx.moveTo(x, DROP_Y); ctx.lineTo(x, H - WALL); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = canDrop ? 1 : 0.4;
    drawSign(current, x, DROP_Y, 0);
    ctx.globalAlpha = 1;
  }

  // знаки
  for (const b of signs) drawSign(b.level, b.position.x, b.position.y, b.angle);

  // эффекты слияния
  for (const f of effects) {
    const k = f.t / 600;
    ctx.strokeStyle = `rgba(255,230,120,${1 - k})`;
    ctx.lineWidth = 4 * (1 - k);
    ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1 + k * 0.6), 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = `rgba(255,255,255,${1 - k})`;
    ctx.font = 'bold 15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(f.text, f.x, f.y - f.r - 8 - k * 25);
  }

  // стенки
  ctx.fillStyle = '#c9a227';
  ctx.fillRect(0, TOP_BAR, WALL, H - TOP_BAR);
  ctx.fillRect(W - WALL, TOP_BAR, WALL, H - TOP_BAR);
  ctx.fillRect(0, H - WALL, W, WALL);
  ctx.fillStyle = '#222';
  for (let y = TOP_BAR; y < H; y += 28) {
    ctx.fillRect(0, y, WALL, 14);
    ctx.fillRect(W - WALL, y + 14, WALL, 14);
  }

  // верхняя панель
  ctx.fillStyle = '#1f2a22';
  ctx.fillRect(0, 0, W, TOP_BAR);
  if (mode === 'menu') return; // в меню панель пустая
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'left';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.fillText(score, 18, 38);
  ctx.font = '13px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,.6)';
  ctx.fillText('Рекорд: ' + best, 18, 58);
  ctx.textAlign = 'right';
  ctx.fillText('Следующий', W - 64, 40);
  drawSign(next, W - 34, TOP_BAR / 2, 0, 22 / SIGNS[next].ext);
  drawSoundBtn();
  drawPauseBtn();
}

function drawSign(level, x, y, angle, k = 1) {
  const sg = SIGNS[level], r = sg.r * k;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  // тень
  ctx.fillStyle = 'rgba(0,0,0,.25)';
  ctx.save(); ctx.translate(2, 3); shapePath(ctx, sg.shape, r); ctx.fill(); ctx.restore();
  sg.draw(ctx, r);
  ctx.restore();
}

// ---------- Рисунки знаков (рисуются в координатах центра, радиус r) ----------
function disc(c, r, color) { c.fillStyle = color; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill(); }
function ring(c, r, w, color) { c.strokeStyle = color; c.lineWidth = w; c.beginPath(); c.arc(0, 0, r - w / 2, 0, Math.PI * 2); c.stroke(); }
const RED = '#d8232a', BLUE = '#1c5fb8', WHITE = '#ffffff';

function noEntry(c, r) {
  disc(c, r, WHITE); disc(c, r * 0.93, RED);
  c.fillStyle = WHITE; c.fillRect(-r * 0.62, -r * 0.16, r * 1.24, r * 0.32);
}
function noTraffic(c, r) {
  disc(c, r, WHITE); ring(c, r * 0.95, r * 0.2, RED);
}
function speedLimit(c, r, text) {
  disc(c, r, WHITE); ring(c, r * 0.95, r * 0.18, RED);
  c.fillStyle = '#111'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = `bold ${r * 0.8}px system-ui, sans-serif`;
  c.fillText(text, 0, r * 0.05);
  c.textBaseline = 'alphabetic';
}
function noParking(c, r) {
  disc(c, r, WHITE); disc(c, r * 0.95, RED); disc(c, r * 0.77, BLUE);
  c.save(); c.beginPath(); c.arc(0, 0, r * 0.77, 0, Math.PI * 2); c.clip();
  c.strokeStyle = RED; c.lineWidth = r * 0.18;
  c.beginPath(); c.moveTo(-r, -r); c.lineTo(r, r); c.stroke();
  c.restore();
}
function noStopping(c, r) {
  noParking(c, r);
  c.save(); c.beginPath(); c.arc(0, 0, r * 0.77, 0, Math.PI * 2); c.clip();
  c.strokeStyle = RED; c.lineWidth = r * 0.18;
  c.beginPath(); c.moveTo(r, -r); c.lineTo(-r, r); c.stroke();
  c.restore();
}
function arrowShape(c, r) { // стрелка вверх
  c.beginPath();
  c.moveTo(0, -r * 0.62);
  c.lineTo(r * 0.36, -r * 0.18);
  c.lineTo(r * 0.13, -r * 0.18);
  c.lineTo(r * 0.13, r * 0.6);
  c.lineTo(-r * 0.13, r * 0.6);
  c.lineTo(-r * 0.13, -r * 0.18);
  c.lineTo(-r * 0.36, -r * 0.18);
  c.closePath(); c.fill();
}
function aheadOnly(c, r) {
  disc(c, r, WHITE); disc(c, r * 0.94, BLUE);
  c.fillStyle = WHITE; arrowShape(c, r);
}
function roundabout(c, r) {
  disc(c, r, WHITE); disc(c, r * 0.94, BLUE);
  c.strokeStyle = WHITE; c.fillStyle = WHITE; c.lineWidth = r * 0.13;
  for (let i = 0; i < 3; i++) {
    c.save(); c.rotate(i * Math.PI * 2 / 3);
    c.beginPath(); c.arc(0, 0, r * 0.45, -Math.PI * 0.95, -Math.PI * 0.45); c.stroke();
    // наконечник
    const a = -Math.PI * 0.4, rr = r * 0.45;
    const px = Math.cos(a) * rr, py = Math.sin(a) * rr;
    c.translate(px, py); c.rotate(a + Math.PI);
    c.beginPath(); c.moveTo(-r * 0.17, 0); c.lineTo(r * 0.17, 0); c.lineTo(0, -r * 0.2); c.closePath(); c.fill();
    c.restore();
  }
}
function endRestrictions(c, r) {
  disc(c, r, WHITE); ring(c, r, r * 0.05, '#222');
  c.save(); c.beginPath(); c.arc(0, 0, r * 0.95, 0, Math.PI * 2); c.clip();
  c.rotate(-Math.PI / 4);
  c.fillStyle = '#222';
  for (let i = -2; i <= 2; i++) c.fillRect(-r, i * r * 0.13 - r * 0.025, r * 2, r * 0.05);
  c.restore();
}
// --- формы ---
function polyPath(c, pts, rad) { // многоугольник со скруглёнными углами
  c.beginPath();
  const n = pts.length;
  const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  const start = mid(pts[n - 1], pts[0]);
  c.moveTo(start.x, start.y);
  for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; c.arcTo(p.x, p.y, mid(p, q).x, mid(p, q).y, rad); }
  c.closePath();
}
function shapePath(c, shape, r, f = 1) { // путь формы, f — доля от полного размера
  if (shape === 'circle') { c.beginPath(); c.arc(0, 0, r * f, 0, Math.PI * 2); return; }
  const pts = shapeVerts(shape, r).map(v => ({ x: v.x * f, y: v.y * f }));
  polyPath(c, pts, r * 0.14 * f);
}
function fillShape(c, shape, r, f, color) { c.fillStyle = color; shapePath(c, shape, r, f); c.fill(); }

// --- пиктограммы (чёрные фигурки) ---
function person(c, x, y, h, { walk = 1, lean = 0 } = {}) { // (x, y) — точка у ног, h — рост
  c.save();
  c.translate(x, y);
  c.rotate(lean);
  c.strokeStyle = '#111'; c.fillStyle = '#111';
  c.lineCap = 'round'; c.lineJoin = 'round';
  c.lineWidth = h * 0.13;
  const hip = { x: 0, y: -h * 0.45 }, neck = { x: h * 0.03, y: -h * 0.78 };
  c.beginPath(); // ноги
  c.moveTo(-h * 0.2 * walk, 0); c.lineTo(hip.x, hip.y); c.lineTo(h * 0.22 * walk, 0);
  c.stroke();
  c.beginPath(); // туловище
  c.moveTo(hip.x, hip.y); c.lineTo(neck.x, neck.y); c.stroke();
  c.lineWidth = h * 0.1;
  c.beginPath(); // руки
  c.moveTo(-h * 0.2 * walk, -h * 0.5); c.lineTo(neck.x, neck.y + h * 0.05); c.lineTo(h * 0.22 * walk, -h * 0.48);
  c.stroke();
  c.beginPath(); c.arc(neck.x + h * 0.02, -h * 0.9, h * 0.1, 0, Math.PI * 2); c.fill(); // голова
  c.restore();
}
function warningBase(c, r) { // белый треугольник с красной каймой
  fillShape(c, 'tri', r, 1, WHITE);
  fillShape(c, 'tri', r, 0.92, RED);
  fillShape(c, 'tri', r, 0.62, WHITE);
}
function children(c, r) {
  warningBase(c, r);
  person(c, -r * 0.2, r * 0.32, r * 0.62, { walk: 0.9 });
  person(c, r * 0.22, r * 0.32, r * 0.46, { walk: 0.9 });
}
function roadWorks(c, r) {
  warningBase(c, r);
  person(c, -r * 0.1, r * 0.32, r * 0.6, { walk: 0.8, lean: 0.35 });
  c.strokeStyle = '#111'; c.lineCap = 'round'; c.lineWidth = r * 0.06;
  c.beginPath(); c.moveTo(-r * 0.05, -r * 0.05); c.lineTo(r * 0.26, r * 0.3); c.stroke(); // лопата
  c.fillStyle = '#111';
  c.beginPath(); c.moveTo(r * 0.12, r * 0.34); c.quadraticCurveTo(r * 0.3, r * 0.1, r * 0.48, r * 0.34); c.closePath(); c.fill(); // куча земли
}
function crossing(c, r) {
  fillShape(c, 'square', r, 1, WHITE);
  fillShape(c, 'square', r, 0.93, BLUE);
  const t = r * 0.78; // белый треугольник внутри
  c.fillStyle = WHITE;
  polyPath(c, [{ x: 0, y: -t }, { x: t * 0.95, y: t * 0.72 }, { x: -t * 0.95, y: t * 0.72 }], r * 0.06);
  c.fill();
  c.fillStyle = '#111'; // «зебра»
  for (let i = -2; i <= 2; i++) c.fillRect(i * r * 0.2 - r * 0.06, r * 0.5, r * 0.12, r * 0.1);
  person(c, 0, r * 0.45, r * 0.75, { walk: 1 });
}
function mainRoad(c, r) {
  fillShape(c, 'diamond', r, 1, '#111');
  fillShape(c, 'diamond', r, 0.96, WHITE);
  fillShape(c, 'diamond', r, 0.66, '#f6c300');
}
function endMainRoad(c, r) {
  mainRoad(c, r);
  c.save();
  shapePath(c, 'diamond', r, 0.66); c.clip();
  c.rotate(Math.PI / 4);
  c.fillStyle = '#111';
  for (let i = -2; i <= 2; i++) c.fillRect(-r, i * r * 0.14 - r * 0.025, r * 2, r * 0.05);
  c.restore();
}

function goldSign(c, r) {
  const g = c.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
  g.addColorStop(0, '#fff6b0'); g.addColorStop(0.6, '#f2c230'); g.addColorStop(1, '#b8860b');
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
  ring(c, r * 0.97, r * 0.08, '#8a6508');
  c.fillStyle = '#fff'; c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.25 : r * 0.6;
    c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  c.closePath(); c.fill();
}

// ---------- Главный цикл ----------
const STEP = 1000 / 60;
let last = performance.now(), acc = 0;
function loop(now) {
  const dt = Math.min(100, now - last);
  last = now;
  if (mode === 'play' || mode === 'menu') {
    acc += dt;
    while (acc >= STEP) {
      Engine.update(engine, STEP);
      processMerges();
      acc -= STEP;
    }
    // страховка: знак, провалившийся за пределы поля, убираем
    for (const b of signs) if (b.position.y > H + 200 || b.position.x < -200 || b.position.x > W + 200) { Composite.remove(engine.world, b); signs.delete(b); }
    if (mode === 'play') checkDanger(dt); else demoTick(dt);
  }
  for (const f of effects) f.t += dt;
  effects = effects.filter(f => f.t < 600);
  draw();
  requestAnimationFrame(loop);
}

buildChainList();
// Заставка издателя. Звук в браузере возможен только после касания,
// поэтому сначала «Нажмите, чтобы начать», затем лого со звуком.
mode = 'splash';
reset();
showScreen('splash');
let splashState = 'wait'; // wait | playing | done
function playSplash() {
  splashState = 'playing';
  initAudio();
  unlockMusic();
  $('splash').classList.add('go');
  splashSfx.chop(0.15);
  splashSfx.chop(0.55);
  splashSfx.pop(0.9);
  splashSfx.chips(0.95);
  setTimeout(endSplash, 3200);
}
function endSplash() {
  if (splashState === 'done') return;
  splashState = 'done';
  openMenu();
}
function onSplashInput() {
  if (splashState === 'wait') playSplash();
  else if (splashState === 'playing') endSplash(); // повторное касание пропускает
}
$('splash').addEventListener('pointerup', onSplashInput);
window.addEventListener('keydown', e => { if (mode === 'splash' && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); onSplashInput(); } });
requestAnimationFrame(loop);
