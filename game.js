/* KRILLION MUSIC - UI + game controller */
(function () {
  "use strict";

  const L = window.KM_LOGIC;
  const BASE_DATA = {
    artists: (window.MUSIC_DATA && window.MUSIC_DATA.artists) || [],
    artistById: (window.MUSIC_DATA && window.MUSIC_DATA.artistById) || {},
    global: (window.MUSIC_GLOBAL && window.MUSIC_GLOBAL.global) || [],
  };
  const DATA = L.mergeCatalog(BASE_DATA, window.MUSIC_CATALOG || {}, window.MUSIC_MANUAL || {});
  const ROUNDS = L.ROUNDS_PER_DAY;

  /* ---------------- tiny helpers ---------------- */
  const $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  /* ---------------- storage ---------------- */
  const mem = {};
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { mem[k] = v; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { delete mem[k]; } }

  const SETTINGS_KEY = "km:settings";
  const STATS_KEY = "km:stats";
  const ACTIVE_KEY = "km:active";
  const GAME_PREFIX = "km:game:";

  function loadSettings() {
    let s = {};
    try { s = JSON.parse(lsGet(SETTINGS_KEY) || "{}"); } catch (e) { s = {}; }
    return { sound: s.sound !== false, contrast: !!s.contrast, motion: !!s.motion };
  }
  function loadStats() {
    let s = {};
    try { s = JSON.parse(lsGet(STATS_KEY) || "{}"); } catch (e) { s = {}; }
    return {
      gamesPlayed: s.gamesPlayed || 0,
      currentStreak: s.currentStreak || 0,
      maxStreak: s.maxStreak || 0,
      lastDailyDate: s.lastDailyDate || null,
      bestDepth: s.bestDepth || 0,
      history: s.history || {},
    };
  }
  function saveStats() { lsSet(STATS_KEY, JSON.stringify(stats)); }

  let settings = loadSettings();
  let stats = loadStats();

  /* ---------------- sound ---------------- */
  let audioCtx = null;
  function ensureAudio() {
    if (!settings.sound) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { audioCtx = new AC(); } catch (e) { return null; }
    }
    if (audioCtx.state === "suspended") { audioCtx.resume().catch(function () {}); }
    return audioCtx;
  }
  function tone(opt) {
    const c = ensureAudio(); if (!c) return;
    const now = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = opt.type || "sine";
    o.frequency.setValueAtTime(opt.f0, now);
    if (opt.f1) o.frequency.exponentialRampToValueAtTime(Math.max(1, opt.f1), now + opt.dur);
    const peak = opt.peak == null ? 0.12 : opt.peak;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(peak, now + (opt.a || 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, now + opt.dur);
    o.connect(g); g.connect(c.destination);
    o.start(now); o.stop(now + opt.dur + 0.02);
  }
  function sfx(name) {
    if (!settings.sound) return;
    if (name === "submit") tone({ type: "square", f0: 1050, dur: 0.08, peak: 0.06 });
    else if (name === "reject") { tone({ type: "sawtooth", f0: 180, f1: 70, dur: 0.24, peak: 0.1 }); }
    else if (name === "tier") { tone({ f0: 620, f1: 940, dur: 0.16, peak: 0.09 }); setTimeout(function () { tone({ f0: 940, dur: 0.1, peak: 0.06 }); }, 90); }
    else if (name === "krillion") { [523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone({ type: "triangle", f0: f, dur: 0.22, peak: 0.1 }); }, i * 95); }); }
    else if (name === "sink") tone({ f0: 420, f1: 180, dur: 0.5, peak: 0.07 });
    else if (name === "surface") { [330, 440, 660].forEach(function (f, i) { setTimeout(function () { tone({ f0: f, dur: 0.2, peak: 0.08 }); }, i * 110); }); }
    else if (name === "begin") tone({ f0: 140, f1: 90, dur: 0.35, peak: 0.12 });
  }

  /* ---------------- state ---------------- */
  let state = {
    mode: null, key: null, dateKey: null, dayNumber: 0, artistId: null, seed: null,
    prompts: [], results: [], roundIndex: 0, phase: "idle",
    previewEndsAt: null, answerEndsAt: null, score: 0, depth: 0,
    pausedAt: null,
  };
  let submitting = false;
  let rejectTimer = null;
  let cardHideTimer = null;

  /* ---------------- ocean canvas ---------------- */
  const sea = $("sea");
  const ctx = sea.getContext("2d");
  let W = 0, H = 0, dpr = 1;
  let viewDepth = 0;
  let particles = [], notes = [], creatures = [], bubbles = [];
  let plungeActive = 0, plungeImpulse = 0;
  let diverX = 0, diverY = 0;
  let diveBounds = { top: 300, bottom: 600 };
  let lastFrame = 0;

  const STOPS = [
    [0, [29, 85, 128]], [150, [18, 58, 94]], [350, [11, 21, 38]],
    [800, [8, 16, 32]], [1400, [5, 10, 20]], [2600, [3, 7, 15]],
    [5200, [2, 5, 11]], [7000, [1, 3, 10]],
  ];
  function colorAt(d) {
    d = clamp(d, 0, 7000);
    let a = STOPS[0], b = STOPS[STOPS.length - 1];
    for (let i = 0; i < STOPS.length - 1; i++) {
      if (d >= STOPS[i][0] && d <= STOPS[i + 1][0]) { a = STOPS[i]; b = STOPS[i + 1]; break; }
    }
    const t = b[0] === a[0] ? 0 : (d - a[0]) / (b[0] - a[0]);
    const r = Math.round(a[1][0] + (b[1][0] - a[1][0]) * t);
    const g = Math.round(a[1][1] + (b[1][1] - a[1][1]) * t);
    const bl = Math.round(a[1][2] + (b[1][2] - a[1][2]) * t);
    return [r, g, bl];
  }
  function rgb(c, a) { return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + (a == null ? 1 : a) + ")"; }

  function drawCreature(c, time, dt) {
    const still = settings && settings.motion;
    if (!still) c.x += c.dir * c.speed * (dt / 16.7);
    if (c.dir > 0 && c.x > W + c.size * 2) c.x = -c.size * 2;
    if (c.dir < 0 && c.x < -c.size * 2) c.x = W + c.size * 2;
    const y = c.y + Math.sin(time * 0.001 + c.ph) * 6;
    const a = c.a * (0.55 + 0.45 * clamp(1 - Math.abs(y - H * 0.5) / (H * 0.9), 0, 1));
    const s = c.size;
    ctx.save();
    ctx.translate(c.x, y);
    ctx.scale(c.dir, 1);
    ctx.globalAlpha = a;
    if (c.kind === "jelly") {
      ctx.fillStyle = "#96d2ff";
      ctx.beginPath(); ctx.arc(0, 0, s * 0.5, Math.PI, 0); ctx.lineTo(s * 0.5, s * 0.2); ctx.lineTo(-s * 0.5, s * 0.2); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = "#96d2ff"; ctx.lineWidth = 1;
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath(); ctx.moveTo(i * s * 0.18, s * 0.2);
        ctx.quadraticCurveTo(i * s * 0.18 + Math.sin(time * 0.003 + i) * s * 0.15, s * 0.7, i * s * 0.18, s);
        ctx.stroke();
      }
    } else if (c.kind === "whale") {
      ctx.fillStyle = "#78aadc";
      ctx.beginPath(); ctx.ellipse(0, 0, s * 0.75, s * 0.34, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-s * 0.7, 0); ctx.lineTo(-s * 1.05, -s * 0.28); ctx.lineTo(-s * 1.05, s * 0.28); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-s * 0.1, s * 0.2); ctx.lineTo(s * 0.12, s * 0.5); ctx.lineTo(-s * 0.3, s * 0.36); ctx.closePath(); ctx.fill();
    } else {
      ctx.fillStyle = c.kind === "angler" ? "#5a96d2" : "#82b4e6";
      ctx.beginPath(); ctx.ellipse(0, 0, s * 0.55, s * 0.26, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-s * 0.45, 0); ctx.lineTo(-s * 0.85, -s * 0.28); ctx.lineTo(-s * 0.85, s * 0.28); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#050a14";
      ctx.beginPath(); ctx.arc(s * 0.26, -s * 0.06, s * 0.045, 0, Math.PI * 2); ctx.fill();
      if (c.kind === "angler") {
        ctx.strokeStyle = "#96e6ff"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(s * 0.2, -s * 0.2); ctx.quadraticCurveTo(s * 0.35, -s * 0.6, s * 0.55, -s * 0.45); ctx.stroke();
        ctx.globalAlpha = a * (0.6 + 0.4 * Math.sin(time * 0.004 + c.ph));
        const gl = ctx.createRadialGradient(s * 0.55, -s * 0.45, 0, s * 0.55, -s * 0.45, s * 0.4);
        gl.addColorStop(0, "rgba(180,240,255,0.95)"); gl.addColorStop(1, "rgba(180,240,255,0)");
        ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(s * 0.55, -s * 0.45, s * 0.4, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  function spawnBubbles(n, x, y) {
    if (settings && settings.motion) return;
    for (let i = 0; i < n; i++) {
      bubbles.push({
        x: x + (Math.random() - 0.5) * 140, y: y + Math.random() * 50,
        r: 1.5 + Math.random() * 5, vy: -(0.5 + Math.random() * 1.2),
        ph: Math.random() * 6.28, a: 0.2 + Math.random() * 0.5,
        life: 1, maxLife: 1100 + Math.random() * 1100,
      });
    }
  }
  function drawBubbles(dt) {
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      b.y += b.vy * (dt / 16.7);
      b.x += Math.sin(performance.now() * 0.002 + b.ph) * 0.3;
      b.life -= dt / b.maxLife;
      if (b.life <= 0 || b.y < -20) { bubbles.splice(i, 1); continue; }
      ctx.globalAlpha = Math.min(1, b.life * 1.6) * b.a;
      ctx.strokeStyle = "#cfeaff"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(120,220,255,0.22)"; ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawDepthRuler(d) {
    if (W < 480) return;
    const scale = 0.07;
    const start = Math.max(0, Math.floor((d - 600) / 1000) * 1000);
    const end = d + 2600;
    ctx.save();
    ctx.font = "12px VT323, monospace";
    ctx.textAlign = "right";
    for (let m = start; m <= end; m += 1000) {
      const y = H * 0.52 + (m - d) * scale;
      if (y < 74 || y > H - 96) continue;
      const major = m % 5000 === 0;
      ctx.strokeStyle = major ? "rgba(125,147,184,0.32)" : "rgba(125,147,184,0.16)";
      ctx.setLineDash([3, 7]);
      ctx.beginPath(); ctx.moveTo(W - (major ? 112 : 72), y); ctx.lineTo(W - 16, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = major ? "rgba(125,147,184,0.78)" : "rgba(125,147,184,0.46)";
      ctx.fillText(fmt(m) + "m", W - 18, y - 3);
    }
    const cy = H * 0.52;
    ctx.fillStyle = "rgba(77,227,255,0.8)";
    ctx.beginPath(); ctx.moveTo(W - 25, cy - 5); ctx.lineTo(W - 16, cy); ctx.lineTo(W - 25, cy + 5); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  function drawDiveTrail() {
    if (!isPlaying() || !state.key) return;
    const x = diverX;
    const top = diveBounds.top - 30;
    const bottom = diveBounds.bottom + 20;
    if (top >= bottom) return;
    ctx.save();
    ctx.lineWidth = 2;
    ctx.setLineDash([2, 9]);
    ctx.strokeStyle = "rgba(125,147,184,0.12)";
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    const mid = Math.min(bottom, Math.max(top, diverY));
    ctx.strokeStyle = "rgba(77,227,255,0.22)";
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, mid); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(77,227,255,0.28)";
    for (let y = top + 22; y < mid - 8; y += 48) {
      ctx.beginPath(); ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y); ctx.lineTo(x, y + 6); ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = "rgba(77,227,255,0.3)";
    ctx.beginPath(); ctx.arc(x, mid, 32, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  function drawPlungeLines(now) {    if (!plungeActive) return;
    const t = (now - plungeActive) / 650;
    if (t < 0 || t >= 1) return;
    const a = (1 - t) * 0.32;
    ctx.save();
    ctx.strokeStyle = "rgba(200,235,255," + a + ")";
    for (let i = 0; i < 26; i++) {
      const x = (i * 97 + i * 53) % W;
      const off = (now * 0.35 + i * 90) % (H * 1.2);
      const y = off - H * 0.1;
      const len = 40 + (i % 5) * 22;
      ctx.lineWidth = 1 + (i % 3);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + len); ctx.stroke();
    }
    ctx.restore();
  }

  const AMBIENT = [
    { d: 0, text: "the surface \u2014 where every dive begins", side: "L" },
    { d: 60, text: "light begins to fade", side: "L" },
    { d: 200, text: "most sunlight stops here", side: "R" },
    { d: 332, text: "deepest scuba dive ever \u2014 332m", side: "R" },
    { d: 420, text: "a bassline drifts past", side: "L" },
    { d: 660, text: "pressure: 67x the surface", side: "L" },
    { d: 800, text: "siphonophore drift zone", side: "R" },
    { d: 1040, text: "THE MIDNIGHT ZONE", side: "L", major: true },
    { d: 1240, text: "a distant synth glows", side: "R" },
    { d: 1550, text: "the bass is felt, not heard", side: "L" },
    { d: 1850, text: "the last note echoes", side: "R" },
    { d: 2500, text: "the water is 2\u00b0C and utterly black", side: "L" },
    { d: 3000, text: "THE ABYSSAL ZONE", side: "L", major: true },
    { d: 3800, text: "the Titanic rests here \u2014 3,800m", side: "R" },
    { d: 4400, text: "a submarine sonar pings", side: "L" },
    { d: 5200, text: "the abyssal plain stretches out", side: "R" },
    { d: 6000, text: "THE HADAL ZONE", side: "R", major: true },
    { d: 6500, text: "named for Hades. fitting.", side: "L" },
    { d: 7000, text: "the trench floor \u2014 a perfect dive ends here", side: "R", major: true },
  ];
  let lastAmbient = null;
  let ambientSwap = null;
  const ambL = $("ambientL");
  const ambR = $("ambientR");
  ambL.style.top = "40%"; ambR.style.top = "51%";

  function initParticles() {
    particles = [];
    notes = [];
    creatures = [];
    bubbles = [];
    const pc = clamp(Math.round((W * H) / 15000), 40, 120);
    for (let i = 0; i < pc; i++) {
      particles.push({
        x: Math.random() * W, y: Math.random() * H, r: Math.random() < 0.7 ? 1 : 2,
        vx: (Math.random() - 0.5) * 0.16, vy: 0.12 + Math.random() * 0.5,
        a: 0.12 + Math.random() * 0.5, ph: Math.random() * Math.PI * 2,
      });
    }
    const nc = clamp(Math.round((W * H) / 70000), 6, 22);
    const chars = ["\u266A", "\u266B", "\u266C", "\u2669"];
    for (let i = 0; i < nc; i++) {
      notes.push({
        x: Math.random() * W, y: Math.random() * H, ch: chars[Math.floor(Math.random() * chars.length)],
        size: 12 + Math.random() * 18, vy: -(0.16 + Math.random() * 0.5),
        ph: Math.random() * Math.PI * 2, a: 0.08 + Math.random() * 0.22,
        color: Math.random() < 0.5 ? "#4de3ff" : Math.random() < 0.5 ? "#ff5d8f" : "#cfe0ff",
      });
    }
    const kinds = ["fish", "fish", "jelly", "whale", "fish", "angler"];
    const cc = W < 700 ? 3 : 6;
    for (let i = 0; i < cc; i++) {
      const kind = kinds[i % kinds.length];
      creatures.push({
        kind: kind,
        x: Math.random() * W,
        y: H * (0.18 + Math.random() * 0.66),
        size: kind === "whale" ? 46 + Math.random() * 40 : kind === "jelly" ? 20 + Math.random() * 22 : 14 + Math.random() * 20,
        dir: Math.random() < 0.5 ? -1 : 1,
        speed: 0.08 + Math.random() * 0.22,
        ph: Math.random() * Math.PI * 2,
        a: 0.08 + Math.random() * 0.14,
      });
    }
  }
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    sea.width = Math.floor(W * dpr); sea.height = Math.floor(H * dpr);
    sea.style.width = W + "px"; sea.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    initParticles();
    updateDiveBounds();
  }

  function drawSea(time, dt) {
    const d = viewDepth;
    const top = colorAt(d), bot = colorAt(d + 1500);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgb(top, 1)); g.addColorStop(1, rgb(bot, 1));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    const surfaceFade = clamp(1 - d / 1300, 0, 1);
    if (surfaceFade > 0.01) {
      const s = ctx.createRadialGradient(W * 0.5, -H * 0.25, 0, W * 0.5, -H * 0.25, H * 0.9);
      s.addColorStop(0, "rgba(190,235,255," + (0.42 * surfaceFade) + ")");
      s.addColorStop(1, "rgba(190,235,255,0)");
      ctx.fillStyle = s; ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.globalCompositeOperation = "screen";
      for (let i = 0; i < 6; i++) {
        const x = (i / 5) * W + Math.sin(time * 0.00018 + i * 1.4) * 46;
        const w = 34 + i * 10;
        const rg = ctx.createLinearGradient(0, 0, 0, H * 0.72);
        rg.addColorStop(0, "rgba(180,230,255," + (0.09 * surfaceFade) + ")");
        rg.addColorStop(1, "rgba(180,230,255,0)");
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x + w, 0);
        ctx.lineTo(x + w * 2 + 30, H * 0.72); ctx.lineTo(x + 30, H * 0.72);
        ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }

    for (let i = 0; i < creatures.length; i++) drawCreature(creatures[i], time, dt);

    const step = Math.min(3, 1 + d / 2400);
    const motionK = settings && settings.motion ? 0 : 1;
    ctx.fillStyle = "#dfeaff";
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.y += p.vy * (dt / 16.7) * step * motionK;
      p.x += (p.vx * (dt / 16.7) + Math.sin(time * 0.0004 + p.ph) * 0.08) * motionK;
      if (p.y > H + 4) { p.y = -4; p.x = Math.random() * W; }
      if (p.x < -4) p.x = W + 4; else if (p.x > W + 4) p.x = -4;
      ctx.globalAlpha = p.a;
      ctx.fillRect(p.x, p.y, p.r, p.r);
    }
    ctx.globalAlpha = 1;

    ctx.textAlign = "center";
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      n.y += n.vy * (dt / 16.7) * motionK;
      n.x += Math.sin(time * 0.0006 + n.ph) * 0.25 * motionK;
      if (n.y < -30) { n.y = H + 20; n.x = Math.random() * W; }
      if (n.x < -20) n.x = W + 20; else if (n.x > W + 20) n.x = -20;
      ctx.globalAlpha = n.a;
      ctx.fillStyle = n.color;
      ctx.font = n.size + "px VT323, monospace";
      ctx.fillText(n.ch, n.x, n.y);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = "start";

    drawBubbles(dt);
    if (isPlaying() || state.phase === "done") drawDepthRuler(d);
    drawDiveTrail();
    drawPlungeLines(time);
  }

  function updateAmbient(d) {
    const playing = isPlaying();
    if (!playing) return;
    let cur = null;
    for (let i = 0; i < AMBIENT.length; i++) { if (d >= AMBIENT[i].d) cur = AMBIENT[i]; }
    if (cur === lastAmbient) return;
    lastAmbient = cur;
    ambL.classList.remove("show"); ambR.classList.remove("show");
    if (ambientSwap) clearTimeout(ambientSwap);
    ambientSwap = setTimeout(function () {
      if (!cur) return;
      const target = cur.side === "L" ? ambL : ambR;
      const other = cur.side === "L" ? ambR : ambL;
      other.classList.remove("major");
      target.textContent = cur.text;
      target.classList.toggle("major", !!cur.major);
      target.classList.add("show");
    }, 260);
  }

  function frame(t) {
    const dt = lastFrame ? Math.min(60, t - lastFrame) : 16.7;
    lastFrame = t;
    let target = state.depth || 0;
    if (plungeActive) {
      const el = t - plungeActive;
      if (el >= 0 && el < 700) target += plungeImpulse * (1 - el / 700);
      else plungeActive = 0;
    }
    viewDepth += (target - viewDepth) * Math.min(1, dt / 210);
    if (Math.abs(target - viewDepth) < 0.4) viewDepth = target;
    updateDiver(t, dt);
    drawSea(t, dt);
    if (isPlaying()) {
      const hd = $("hudDepth");
      if (hd) hd.textContent = fmt(viewDepth) + "m";
    }
    updateAmbient(viewDepth);
    requestAnimationFrame(frame);
  }

  /* ---------------- screens / routing ---------------- */
  function isPlaying() {
    const p = $("screen-play");
    return !!p && p.classList.contains("active");
  }
  function showScreen(name) {
    ["home", "play", "done", "packs", "archive", "unlimited", "faq"].forEach(function (n) {
      const s = $("screen-" + n);
      if (s) s.classList.toggle("active", n === name);
    });
    const active = $("screen-" + name);
    if (active) active.scrollTop = 0;
    if (name !== "play") pauseClock();
    else { lastAmbient = null; resumeClock(); }
    if (name !== "play") { ambL.classList.remove("show"); ambR.classList.remove("show"); }
  }
  function route() {
    const h = (location.hash || "#/").toLowerCase();
    if (h.indexOf("#/packs") === 0) { renderPacks(); showScreen("packs"); }
    else if (h.indexOf("#/archive") === 0) { renderArchive(); showScreen("archive"); }
    else if (h.indexOf("#/unlimited") === 0) { showScreen("unlimited"); }
    else if (h.indexOf("#/faq") === 0) { showScreen("faq"); }
    else {
      if (state.phase === "done" || !state.key) state.depth = 0;
      renderHome();
      showScreen("home");
    }
  }

  /* ---------------- clock ---------------- */
  function pauseClock() {
    if (state.pausedAt) return;
    if (state.phase === "preview" || state.phase === "answering") {
      state.pausedAt = Date.now();
      saveProgress();
    }
  }
  function resumeClock() {
    if (!state.pausedAt) return;
    if (state.phase === "preview" || state.phase === "answering") {
      const delta = Date.now() - state.pausedAt;
      if (state.previewEndsAt) state.previewEndsAt += delta;
      if (state.answerEndsAt) state.answerEndsAt += delta;
    }
    state.pausedAt = null;
    saveProgress();
  }

  /* ---------------- progress ---------------- */
  function buildPromptsFor(rec) {
    if (rec.mode === "daily") return L.generateDaily(DATA, rec.dateKey);
    if (rec.mode === "artist") return L.generateArtistPack(DATA, rec.artistId, rec.dateKey);
    return L.generateUnlimited(DATA, rec.seed, rec.artistId || null);
  }
  function saveProgress() {
    if (!state.key) return;
    const rec = {
      key: state.key, mode: state.mode, dateKey: state.dateKey, dayNumber: state.dayNumber,
      artistId: state.artistId, seed: state.seed, roundIndex: state.roundIndex, phase: state.phase,
      previewEndsAt: state.previewEndsAt, answerEndsAt: state.answerEndsAt,
      results: state.results, score: state.score, depth: state.depth, pausedAt: state.pausedAt || null,
    };
    lsSet(GAME_PREFIX + state.key, JSON.stringify(rec));
    lsSet(ACTIVE_KEY, state.key);
  }
  function loadProgress(key) {
    try { return JSON.parse(lsGet(GAME_PREFIX + key) || "null"); } catch (e) { return null; }
  }
  function clearProgress(key) {
    lsDel(GAME_PREFIX + key);
    if (lsGet(ACTIVE_KEY) === key) lsDel(ACTIVE_KEY);
  }
  function getActive() {
    const key = lsGet(ACTIVE_KEY);
    if (!key) return null;
    const rec = loadProgress(key);
    if (!rec || rec.phase === "done") { if (rec && rec.phase === "done") lsDel(ACTIVE_KEY); return null; }
    return rec;
  }

  /* ---------------- start / resume ---------------- */
  function startDive(mode, opts) {
    opts = opts || {};
    const today = L.localDateString(new Date());
    const dateKey = opts.dateKey || today;
    const dayNumber = L.dayNumberFor(dateKey);
    let prompts, key, artistId = null, seed = null;

    if (mode === "daily") {
      prompts = L.generateDaily(DATA, dateKey);
      key = "daily|" + dateKey;
      if (stats.history[dateKey] && stats.history[dateKey].length === ROUNDS) {
        state = {
          mode: "daily", key: key, dateKey: dateKey, dayNumber: dayNumber, artistId: null, seed: null,
          prompts: prompts, results: stats.history[dateKey].slice(), roundIndex: ROUNDS - 1, phase: "done",
          previewEndsAt: null, answerEndsAt: null,
          score: stats.history[dateKey].reduce(function (s, r) { return s + (r.score || 0); }, 0),
          depth: 0, pausedAt: null,
        };
        state.depth = L.depthForScore(state.score);
        viewDepth = state.depth;
        renderDone();
        showScreen("done");
        return;
      }
    } else if (mode === "artist") {
      artistId = opts.artistId;
      if (!DATA.artistById[artistId]) { toast("unknown artist"); return; }
      prompts = L.generateArtistPack(DATA, artistId, dateKey);
      key = "artist|" + artistId + "|" + dateKey;
    } else {
      seed = opts.seed || (Date.now() >>> 0);
      artistId = opts.artistId || null;
      prompts = L.generateUnlimited(DATA, seed, artistId);
      key = "unlimited|" + seed;
    }
    if (!prompts || !prompts.length) { toast("could not generate a dive"); return; }

    if (menu.open) menu.close();
    state = {
      mode: mode, key: key, dateKey: dateKey, dayNumber: dayNumber, artistId: artistId, seed: seed,
      prompts: prompts, results: [], roundIndex: 0, phase: "preview",
      previewEndsAt: null, answerEndsAt: null, score: 0, depth: 0, pausedAt: null,
    };
    viewDepth = 0;
    lastAmbient = null;
    ambL.classList.remove("show"); ambR.classList.remove("show");
    resetMascot();
    beginRound(0);
    showScreen("play");
    updateDiveBounds();
    resetDiver();
    sfx("begin");
  }

  function resumeRec(rec) {
    const prompts = buildPromptsFor(rec);
    if (!prompts || !prompts.length) { clearProgress(rec.key); toast("dive expired"); renderHome(); return; }
    state = {
      mode: rec.mode, key: rec.key, dateKey: rec.dateKey, dayNumber: rec.dayNumber,
      artistId: rec.artistId, seed: rec.seed, prompts: prompts,
      results: rec.results || [], roundIndex: rec.roundIndex || 0,
      phase: rec.phase || "preview", previewEndsAt: null, answerEndsAt: null,
      score: rec.score || 0, depth: rec.depth || 0, pausedAt: null,
    };
    if ((state.results || []).length > state.roundIndex + 1) state.results = state.results.slice(0, state.roundIndex + 1);
    viewDepth = state.depth;
    resetMascot();
    if (menu.open) menu.close();
    showScreen("play");

    if (state.phase === "feedback") {
      renderRoundBase();
      promptCard.hidden = true;
      previewPill.hidden = true;
      const r = state.results[state.results.length - 1];
      showFeedback(r);
    } else if (state.phase === "answering") {
      renderRoundBase();
      state.phase = "answering";
      state.previewEndsAt = null;
      state.answerEndsAt = Date.now() + 10000;
      previewPill.hidden = true;
      showDock(true);
      updateTimer(L.ANSWER_MS);
      saveProgress();
    } else {
      state.phase = "preview";
      state.previewEndsAt = Date.now() + 2000;
      beginRoundUI();
      saveProgress();
    }
    resetDiver();
    if (state.phase === "feedback" && state.results.length) {
      const last = state.results[state.results.length - 1];
      setDiverAura(L.TIERS[last.tier].color);
    }
  }

  function beginRound(index) {
    state.roundIndex = index;
    state.phase = "preview";
    state.previewEndsAt = Date.now() + L.PREVIEW_MS;
    state.answerEndsAt = null;
    saveProgress();
    beginRoundUI();
  }
  function beginRoundUI() {
    renderRoundBase();
    previewPill.hidden = false;
    const b = previewPill.querySelector("b");
    if (b) b.textContent = String(Math.ceil(L.PREVIEW_MS / 1000));
    hideDock();
    disableInput(true);
    updateTimer(L.ANSWER_MS);
  }
  function renderRoundBase() {
    const p = state.prompts[state.roundIndex];
    if (!p) return;
    promptText.textContent = p.text;
    const lab = "PROMPT " + (state.roundIndex + 1) + " / " + ROUNDS;
    promptRound.textContent = lab;
    hudCount.textContent = lab;
    promptCard.hidden = false;
    promptCard.classList.remove("gone");
    if (cardHideTimer) { clearTimeout(cardHideTimer); cardHideTimer = null; }
    promptCard.style.animation = "none"; void promptCard.offsetWidth; promptCard.style.animation = "";
    landed.hidden = true; landed.innerHTML = "";
    nextWrap.hidden = true;
    reject.classList.remove("show");
    correction.classList.remove("show");
    input.value = "";
    updateDots(); updateHud();
    updateDiveBounds();
  }

  /* ---------------- timer ---------------- */
  function updateTimer(rem) {
    const secs = Math.max(0, Math.ceil(rem / 1000));
    timeDigits.textContent = String(secs);
    const frac = clamp(rem / L.ANSWER_MS, 0, 1);
    fuseFill.style.transform = "scaleX(" + frac + ")";
    const hot = rem <= 8000;
    dock.classList.toggle("hot", hot);
    timeDigits.classList.toggle("hot", hot);
  }
  function tick() {
    if (!isPlaying() || state.pausedAt) return;
    const now = Date.now();
    if (state.phase === "preview") {
      const rem = state.previewEndsAt - now;
      const b = previewPill.querySelector("b");
      if (rem <= 0) startAnswering();
      else if (b) b.textContent = String(Math.ceil(rem / 1000));
    } else if (state.phase === "answering") {
      const rem = state.answerEndsAt - now;
      updateTimer(rem);
      if (rem <= 0) doTimeout();
    }
  }
  function startAnswering() {
    state.phase = "answering";
    state.previewEndsAt = null;
    state.answerEndsAt = Date.now() + L.ANSWER_MS;
    previewPill.hidden = true;
    showDock(true);
    disableInput(false);
    updateTimer(L.ANSWER_MS);
    try { input.focus({ preventScroll: true }); } catch (e) {}
    saveProgress();
  }
  function doTimeout() {
    if (state.phase !== "answering") return;
    const prompt = state.prompts[state.roundIndex];
    const result = {
      promptId: prompt.id, promptText: prompt.text, rawAnswer: null, answer: null,
      tier: "miss", score: 0, gem: prompt.gem, corrected: false,
      quip: "the clock beat you to it.",
    };
    enterFeedback(result);
    sfx("reject");
  }

  /* ---------------- submission ---------------- */
  function submitAnswer(e) {
    if (e) e.preventDefault();
    if (state.phase !== "answering" || submitting || state.pausedAt) return;
    const raw = String(input.value || "").trim();
    if (!raw) return;
    if (raw.length < 2) { showReject("type at least two characters."); return; }
    if (state.answerEndsAt && Date.now() >= state.answerEndsAt) return;
    submitting = true;
    sfx("submit");

    const prompt = state.prompts[state.roundIndex];
    const res = L.findAnswer(raw, prompt.answers);
    if (res.status === "match") {
      const ans = res.answer;
      const result = {
        promptId: prompt.id, promptText: prompt.text, rawAnswer: raw,
        answer: ans.t, tier: ans.tier, score: L.scoreForTier(ans.tier),
        gem: prompt.gem, corrected: !!res.corrected, kind: ans.kind || null,
      };
      enterFeedback(result);
      sfx(ans.tier === "krillion" ? "krillion" : "tier");
    } else {
      showReject(res.reason || "no echo. try again");
      sfx("reject");
      submitting = false;
      return;
    }
    submitting = false;
  }

  function enterFeedback(result) {
    state.results.push(result);
    state.score += result.score;
    state.depth = L.depthForScore(state.score);
    state.phase = "feedback";
    state.answerEndsAt = null;
    state.previewEndsAt = null;
    saveProgress();
    hideDock();
    previewPill.hidden = true;
    reject.classList.remove("show");
    promptCard.classList.add("gone");
    if (cardHideTimer) clearTimeout(cardHideTimer);
    cardHideTimer = setTimeout(function () { promptCard.hidden = true; }, 280);
    showFeedback(result);
    updateDots(); updateHud();
    playPlunge(82);
    blubMascot();
    setDiverAura(L.TIERS[result.tier].color);
    const prev = $("hudScore");
    if (prev) { prev.classList.remove("slam"); void prev.offsetWidth; prev.classList.add("slam"); }
  }

  function showFeedback(result) {
    landed.hidden = false;
    landed.className = "ds-landed" + (result.tier === "miss" ? " miss" : "");
    const t = L.TIERS[result.tier] || L.TIERS.miss;
    landed.style.setProperty("--tc", t.color);
    let html = "";
    if (result.tier !== "miss") {
      const sprite = result.tier === "krillion" ? "krillion" : result.tier;
      html += '<img class="icon" src="assets/' + sprite + '.png" alt="" />';
    }
    html += '<div class="tname">' + esc(t.name) + "</div>";
    if (result.tier === "miss") {
      html += '<div class="tans">no answer in time</div>';
      html += '<div class="tsub">' + esc(result.quip || "the clock beat you to it.") + "</div>";
    } else {
      html += '<div class="tans">' + esc(result.answer) + (result.corrected ? ' <span style="color:var(--color-drift);font-size:14px">(corrected)</span>' : "") + "</div>";
      html += '<div class="tpts"><b>+' + result.score + "</b> pts &middot; " + fmt(result.score * 10) + "m deeper</div>";
      html += '<div class="tsub">' + esc(t.blurb) + "</div>";
      if (result.tier === "krillion") html += '<div class="gemline">\u2605 the krillion. trench floor.</div>';
    }
    landed.innerHTML = html;
    nextWrap.hidden = false;
    nextBtn.textContent = state.roundIndex >= ROUNDS - 1 ? "SURFACE \u25B2" : "DESCEND \u25BC";
  }

  function nextRound() {
    if (state.phase !== "feedback" || state.transitioning) return;
    sfx("sink");
    state.transitioning = true;
    nextWrap.hidden = true;
    playPlunge(150);
    diveMascot();
    const last = state.roundIndex >= ROUNDS - 1;
    setTimeout(function () {
      state.transitioning = false;
      if (last) { finish(); return; }
      state.roundIndex += 1;
      beginRound(state.roundIndex);
    }, 380);
  }

  /* ---------------- finish / done ---------------- */
  function finish() {
    state.phase = "done";
    state.score = state.results.reduce(function (s, r) { return s + (r.score || 0); }, 0);
    state.depth = L.depthForScore(state.score);
    stats.gamesPlayed = (stats.gamesPlayed || 0) + 1;
    stats.bestDepth = Math.max(stats.bestDepth || 0, state.depth);
    if (state.mode === "daily") {
      if (!stats.history) stats.history = {};
      stats.history[state.dateKey] = state.results.slice();
      const today = L.localDateString(new Date());
      if (state.dateKey === today && stats.lastDailyDate !== today) {
        if (stats.lastDailyDate && stats.lastDailyDate === L.addDays(today, -1)) {
          stats.currentStreak = (stats.currentStreak || 0) + 1;
        } else {
          stats.currentStreak = 1;
        }
        stats.lastDailyDate = today;
        stats.maxStreak = Math.max(stats.maxStreak || 0, stats.currentStreak);
      }
    }
    saveStats();
    clearProgress(state.key);
    renderDone();
    showScreen("done");
    sfx(state.score >= L.MAX_DAY_SCORE ? "krillion" : "surface");
  }

  function statBlock(k, v, cls) {
    const d = el("div", "done-stat " + cls);
    d.appendChild(el("div", "k", k));
    d.appendChild(el("div", "v", v));
    return d;
  }

  function renderDone() {
    const inner = $("doneInner");
    inner.innerHTML = "";
    const score = state.score || 0;
    const depth = L.depthForScore(score);
    const band = L.bandFor(score);
    const tc = L.TIERS[band.tier].color;
    const results = state.results || [];

    const head = el("div", "done-head");
    head.appendChild(el("h1", "done-krill", "DIVE COMPLETE"));
    let label = "UNLIMITED DIVE";
    if (state.mode === "daily") label = "DAILY DIVE #" + state.dayNumber;
    else if (state.mode === "artist" && DATA.artistById[state.artistId]) label = DATA.artistById[state.artistId].name.toUpperCase() + " \u00b7 DIVE #" + state.dayNumber;
    head.appendChild(el("p", "done-label", label));
    inner.appendChild(head);

    const total = el("div", "done-total");
    total.appendChild(statBlock("DEPTH", fmt(depth) + "m", "depth"));
    total.appendChild(statBlock("SCORE", score + " / " + L.MAX_DAY_SCORE, "score"));
    inner.appendChild(total);

    inner.appendChild(el("p", "done-verdict", band.verdict));
    const bandEl = el("span", "done-band", band.tier.toUpperCase());
    bandEl.style.color = tc; bandEl.style.textShadow = "0 0 16px " + tc;
    inner.appendChild(bandEl);

    const grid = el("div", "done-grid");
    results.forEach(function (r) {
      const s = el("span", null, L.tierEmoji(r.tier || "miss"));
      s.title = (L.TIERS[r.tier || "miss"] || {}).name || "";
      grid.appendChild(s);
    });
    inner.appendChild(grid);

    const list = el("div", "done-results");
    results.forEach(function (r) {
      const tier = r.tier || "miss";
      const t = L.TIERS[tier] || L.TIERS.miss;
      const row = el("div", "done-row");
      row.style.setProperty("--tc", t.color);
      if (tier !== "miss") {
        const img = document.createElement("img");
        img.className = "ico"; img.alt = "";
        img.src = "assets/" + (tier === "krillion" ? "krillion" : tier) + ".png";
        row.appendChild(img);
      } else {
        row.appendChild(el("div", "ico", ""));
      }
      const body = el("div", "body");
      body.appendChild(el("div", "q", r.promptText || ""));
      body.appendChild(el("div", "a", r.answer || "\u2014"));
      const gem = el("div", "gem");
      const gb = el("b", null, r.gem || "\u2014");
      gem.appendChild(document.createTextNode("gem: "));
      gem.appendChild(gb);
      body.appendChild(gem);
      row.appendChild(body);
      const pts = el("div", "pts");
      pts.appendChild(el("div", "n", "+" + (r.score || 0)));
      pts.appendChild(el("div", "t", t.name));
      row.appendChild(pts);
      list.appendChild(row);
    });
    inner.appendChild(list);

    const actions = el("div", "done-actions");
    const share = el("button", "primary", "SHARE RESULT");
    share.type = "button";
    share.addEventListener("click", shareResult);
    actions.appendChild(share);

    const row2 = el("div", "row2");
    if (state.mode === "daily") {
      const unl = el("button", "quiet", "UNLIMITED");
      unl.type = "button";
      unl.addEventListener("click", function () { startDive("unlimited", { seed: Date.now() >>> 0 }); });
      row2.appendChild(unl);
    } else if (state.mode === "artist") {
      const again = el("button", "quiet", "DIVE AGAIN");
      again.type = "button";
      again.addEventListener("click", function () { startDive("artist", { artistId: state.artistId }); });
      row2.appendChild(again);
    } else {
      const again = el("button", "quiet", "NEXT DIVE");
      again.type = "button";
      again.addEventListener("click", function () { startDive("unlimited", { seed: Date.now() >>> 0 }); });
      row2.appendChild(again);
    }
    const home = el("button", "quiet", "HOME");
    home.type = "button";
    home.addEventListener("click", function () { location.hash = "#/"; });
    row2.appendChild(home);
    actions.appendChild(row2);
    inner.appendChild(actions);

    const note = el("p", "share-note", "");
    note.id = "shareNote";
    inner.appendChild(note);

    if (state.mode === "artist") {
      const change = el("p", "share-note", "");
      const a = el("a", null, "\u2190 dive a different artist");
      a.href = "#/packs";
      change.appendChild(a);
      inner.appendChild(change);
    }
  }

  function shareLabel() {
    if (state.mode === "daily") return "#" + state.dayNumber;
    if (state.mode === "artist" && DATA.artistById[state.artistId]) return DATA.artistById[state.artistId].name + " #" + state.dayNumber;
    return "UNLIMITED";
  }
  function shareResult() {
    const score = state.score || 0;
    const depth = L.depthForScore(score);
    const text = L.buildShareText(state.dayNumber || 0, state.results || [], depth, score, shareLabel());
    const finishShare = function () {
      const note = $("shareNote");
      if (note) note.textContent = "copied to clipboard";
      toast("copied to clipboard");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(finishShare).catch(function () { legacyCopy(text, finishShare); });
    } else {
      legacyCopy(text, finishShare);
    }
  }
  function legacyCopy(text, cb) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select(); document.execCommand("copy");
      document.body.removeChild(ta); cb();
    } catch (e) { toast("could not copy"); }
  }

  /* ---------------- hud ---------------- */
  function updateDots() {
    hudDots.innerHTML = "";
    const doneCount = state.results.length;
    for (let i = 0; i < ROUNDS; i++) {
      const d = document.createElement("i");
      if (i < doneCount) d.className = "done";
      else if (i === state.roundIndex && state.phase !== "feedback" && state.phase !== "done") d.className = "cur";
      hudDots.appendChild(d);
    }
  }
  function updateHud() {
    hudScore.textContent = fmt(state.score || 0);
    hudCount.textContent = "PROMPT " + Math.min(state.roundIndex + 1, ROUNDS) + " / " + ROUNDS;
  }

  /* ---------------- dock/input ui ---------------- */
  function showDock(focus) {
    dock.classList.add("show");
    if (focus) { try { input.focus({ preventScroll: true }); } catch (e) {} }
  }
  function hideDock() { dock.classList.remove("show", "hot"); }
  function disableInput(dis) {
    input.disabled = dis;
    diveBtn.disabled = dis;
  }
  function showReject(msg) {
    reject.textContent = msg;
    reject.classList.remove("show");
    void reject.offsetWidth;
    reject.classList.add("show");
    clearTimeout(rejectTimer);
    rejectTimer = setTimeout(function () { reject.classList.remove("show"); }, 2400);
  }

  /* ---------------- dive effects ---------------- */
  function bubbleBurst(n) {
    if (!fxLayer || (settings && settings.motion)) return;
    for (let i = 0; i < n; i++) {
      const b = document.createElement("span");
      b.className = "fx-bubble";
      const size = 3 + Math.random() * 10;
      b.style.width = size + "px"; b.style.height = size + "px";
      b.style.left = (W * 0.5 + (Math.random() - 0.5) * Math.min(W * 0.8, 520)) + "px";
      b.style.top = (H * 0.72 + Math.random() * 80) + "px";
      b.style.animationDuration = (0.9 + Math.random() * 1.0) + "s";
      b.style.animationDelay = (Math.random() * 0.15) + "s";
      fxLayer.appendChild(b);
      (function (el) { setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2600); })(b);
    }
  }
  function playPlunge(strength) {
    strength = strength || 120;
    plungeActive = performance.now();
    plungeImpulse = strength;
    spawnBubbles(clamp(Math.round(strength / 5), 10, 34), W * 0.5, H * 0.74);
    bubbleBurst(clamp(Math.round(strength / 8), 8, 22));
    if (!fxLayer) return;
    const flash = document.createElement("div");
    flash.className = "plunge-flash";
    fxLayer.appendChild(flash);
    setTimeout(function () { if (flash.parentNode) flash.parentNode.removeChild(flash); }, 620);
  }
  function blubMascot() {
    if (!mascot) return;
    mascot.classList.remove("blub"); void mascot.offsetWidth; mascot.classList.add("blub");
    clearTimeout(mascot._blub);
    mascot._blub = setTimeout(function () { mascot.classList.remove("blub"); }, 540);
  }
  function diveMascot() {
    if (!mascot) return;
    mascot.classList.remove("diving", "blub"); void mascot.offsetWidth; mascot.classList.add("diving");
    clearTimeout(mascot._dive);
    mascot._dive = setTimeout(function () { mascot.classList.remove("diving"); }, 840);
  }
  function resetMascot() {
    if (!mascot) return;
    mascot.classList.remove("diving", "blub");
  }

  /* ---------------- player diver ---------------- */
  function updateDiveBounds() {
    const mobile = W < 560;
    const top = mobile ? Math.max(H * 0.50, 380) : Math.max(H * 0.42, 330);
    const bottom = Math.max(top + 90, Math.min(H - 150, H * 0.86));
    diveBounds = { top: top, bottom: bottom };
  }
  function diverTargetPos() {
    const prog = Math.pow(clamp((state.score || 0) / L.MAX_DAY_SCORE, 0, 1), 0.72);
    return {
      x: W * 0.5,
      y: diveBounds.top + (diveBounds.bottom - diveBounds.top) * prog,
    };
  }
  function applyDiver() {
    if (!diver) return;
    diver.style.transform = "translate3d(" + (diverX - 32) + "px," + (diverY - 32) + "px,0)";
  }
  function resetDiver() {
    if (!diver) return;
    const t = diverTargetPos();
    diverX = t.x; diverY = t.y;
    applyDiver();
    setDiverAura("#ff5d8f");
  }
  function updateDiver(time, dt) {
    if (!diver) return;
    const t = diverTargetPos();
    diverX = t.x + Math.sin(time * 0.0012) * 7;
    diverY += (t.y - diverY) * Math.min(1, dt / 240);
    if (Math.abs(t.y - diverY) < 0.5) diverY = t.y;
    applyDiver();
    if (isPlaying() && Math.abs(t.y - diverY) > 1.5 && Math.random() < 0.24) {
      spawnBubbles(1, diverX + (Math.random() - 0.5) * 18, diverY + 18);
    }
  }
  function setDiverAura(color) {
    if (!mascot) return;
    mascot.style.filter = "drop-shadow(0 0 14px " + color + "aa)";
  }

  /* ---------------- home ---------------- */
  function buildArtistGrid(container, list) {
    container.innerHTML = "";
    list.forEach(function (a) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "artist-card";
      card.style.setProperty("--accent", a.color);
      const emoji = el("span", "artist-emoji", a.emoji);
      const meta = el("span", "artist-meta");
      meta.appendChild(el("span", "artist-name", a.name));
      meta.appendChild(el("span", "artist-genre", a.genre));
      card.appendChild(emoji);
      card.appendChild(meta);
      card.addEventListener("click", function () { startDive("artist", { artistId: a.id }); });
      container.appendChild(card);
    });
  }

  function renderHome() {
    const today = L.localDateString(new Date());
    const day = L.dayNumberFor(today);
    const done = stats.history && stats.history[today];
    homeMeta.textContent = "DAY " + day + " \u00b7 STREAK " + (stats.currentStreak || 0);
    const begin = $("beginDaily");
    if (done) begin.textContent = "\u25BC VIEW TODAY\u2019S DIVE \u25BC";
    else begin.textContent = "\u25BC BEGIN DESCENT \u25BC";
    const note = $("homeNote");
    if (done) {
      const s = done.reduce(function (a, r) { return a + (r.score || 0); }, 0);
      note.textContent = "Today\u2019s dive is complete \u00b7 " + s + " pts \u00b7 " + fmt(L.depthForScore(s)) + "m";
    } else {
      note.textContent = "Seven prompts. Same for everyone. How far down can you go?";
    }
    renderResumeBar();
  }

  function describeRec(rec) {
    if (!rec) return "";
    if (rec.mode === "artist" && DATA.artistById[rec.artistId]) return DATA.artistById[rec.artistId].name + " \u00b7 prompt " + ((rec.roundIndex || 0) + 1) + "/" + ROUNDS;
    if (rec.mode === "unlimited") return "Unlimited \u00b7 prompt " + ((rec.roundIndex || 0) + 1) + "/" + ROUNDS;
    return "Daily dive \u00b7 prompt " + ((rec.roundIndex || 0) + 1) + "/" + ROUNDS;
  }
  function renderResumeBar() {
    let bar = $("resumeBar");
    if (!bar) {
      bar = el("div", "resume-bar");
      bar.id = "resumeBar";
      const txt = el("span", "resume-text"); txt.id = "resumeText";
      const cont = el("button", "resume-continue", "CONTINUE"); cont.type = "button"; cont.id = "resumeBtn";
      const disc = el("button", "resume-discard", "DISCARD"); disc.type = "button"; disc.id = "resumeDiscard";
      bar.appendChild(txt); bar.appendChild(cont); bar.appendChild(disc);
      const note = $("homeNote");
      note.parentNode.insertBefore(bar, note.nextSibling);
      cont.addEventListener("click", function () {
        const rec = getActive();
        if (rec) resumeRec(rec); else renderResumeBar();
      });
      disc.addEventListener("click", function () {
        const rec = getActive();
        if (rec) clearProgress(rec.key);
        renderResumeBar();
        toast("dive discarded");
      });
    }
    const rec = getActive();
    if (!rec) { bar.hidden = true; return; }
    bar.hidden = false;
    $("resumeText").textContent = "DIVE IN PROGRESS \u00b7 " + describeRec(rec);
  }

  function renderPacks() {
    buildArtistGrid($("packsGrid"), DATA.artists);
  }

  function renderArchive() {
    const list = $("archiveList");
    list.innerHTML = "";
    const today = new Date();
    for (let i = 0; i < 21; i++) {
      const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const dateKey = L.localDateString(dt);
      const dayNumber = L.dayNumberFor(dateKey);
      const done = stats.history && stats.history[dateKey];
      const row = document.createElement("button");
      row.type = "button";
      row.className = "archive-row";
      const dateText = dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
      const left = el("div", "archive-date", dateText);
      const day = el("div", "archive-day", "DIVE #" + dayNumber);
      const status = el("div", "archive-status " + (done ? "done" : "todo"), done ? "COMPLETE" : i === 0 ? "TODAY" : "PLAY");
      const arrow = el("div", "archive-arrow", "\u2192");
      row.appendChild(left); row.appendChild(day); row.appendChild(status); row.appendChild(arrow);
      row.addEventListener("click", function () { startDive("daily", { dateKey: dateKey }); });
      list.appendChild(row);
    }
  }

  /* ---------------- menu / settings ---------------- */
  const menu = $("site-menu");
  function openMenu() {
    if (menu.open) return;
    pauseClock();
    try { menu.showModal(); } catch (e) { menu.setAttribute("open", ""); }
  }
  function closeMenu() {
    try { menu.close(); } catch (e) { menu.removeAttribute("open"); }
    resumeClock();
  }
  function applySettingsUI() {
    document.body.classList.toggle("colorblind", settings.contrast);
    document.body.classList.toggle("reduce-motion", settings.motion);
    $("setSound").querySelector("b").textContent = settings.sound ? "on" : "off";
    $("setContrast").querySelector("b").textContent = settings.contrast ? "on" : "off";
    $("setMotion").querySelector("b").textContent = settings.motion ? "on" : "off";
    muteBtn.classList.toggle("off", !settings.sound);
    if (audioCtx) { if (!settings.sound && audioCtx.state === "running") audioCtx.suspend().catch(function () {}); }
  }
  function saveSettings() { lsSet(SETTINGS_KEY, JSON.stringify(settings)); applySettingsUI(); }

  function toast(msg) {
    let t = $("toast");
    if (!t) {
      t = el("div", "toast"); t.id = "toast";
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove("show"); }, 2000);
  }

  /* ---------------- events ---------------- */
  const boot = $("boot");
  const menuBtn = $("menuBtn");
  const muteBtn = $("muteBtn");
  const dock = $("dock");
  const input = $("answerInput");
  const diveBtn = $("diveBtn");
  const timeDigits = $("timeDigits");
  const fuseFill = $("fuseFill");
  const previewPill = $("previewPill");
  const promptCard = $("promptCard");
  const promptText = $("promptText");
  const promptRound = $("promptRound");
  const landed = $("landed");
  const nextWrap = $("nextWrap");
  const nextBtn = $("nextBtn");
  const reject = $("reject");
  const correction = $("correction");
  const hudDots = $("hudDots");
  const hudCount = $("hudCount");
  const hudScore = $("hudScore");
  const homeMeta = $("homeMeta");
  const mascot = $("mascot");
  const diver = $("diver");
  const fxLayer = $("fxLayer");

  function bindEvents() {
    $("beginDaily").addEventListener("click", function () { startDive("daily"); });
    $("beginUnlimited").addEventListener("click", function () { startDive("unlimited", { seed: Date.now() >>> 0 }); });
    dock.addEventListener("submit", submitAnswer);

    nextBtn.addEventListener("click", nextRound);

    menuBtn.addEventListener("click", openMenu);
    menu.querySelector(".site-menu-close").addEventListener("click", closeMenu);
    menu.addEventListener("close", function () { resumeClock(); });
    menu.addEventListener("cancel", function () { /* esc */ });
    menu.querySelectorAll("a[data-nav]").forEach(function (a) {
      a.addEventListener("click", function () { closeMenu(); });
    });

    $("menuSettings").addEventListener("click", function () {
      const p = $("menuSettingsPanel");
      p.hidden = !p.hidden;
    });
    $("setSound").addEventListener("click", function () { settings.sound = !settings.sound; saveSettings(); if (settings.sound) sfx("submit"); });
    $("setContrast").addEventListener("click", function () { settings.contrast = !settings.contrast; saveSettings(); });
    $("setMotion").addEventListener("click", function () { settings.motion = !settings.motion; saveSettings(); });
    muteBtn.addEventListener("click", function () { settings.sound = !settings.sound; saveSettings(); if (settings.sound) sfx("submit"); });

    window.addEventListener("hashchange", route);
    window.addEventListener("resize", resize);

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) pauseClock();
      else if (isPlaying() && !menu.open) resumeClock();
    });

    window.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu.open) { closeMenu(); return; }
      if (e.key !== "Enter") return;
      if (menu.open) return;
      if (!isPlaying()) return;
      if (state.phase === "preview") {
        e.preventDefault();
        startAnswering();
      } else if (state.phase === "answering") {
        e.preventDefault();
        submitAnswer();
      } else if (state.phase === "feedback" && !state.transitioning) {
        e.preventDefault();
        nextRound();
      }
    });
  }

  /* ---------------- preload ---------------- */
  function preloadSprites() {
    ["plankton", "tooclever", "schooler", "rare", "deepcut", "krillion"].forEach(function (t) {
      const i = new Image(); i.src = "assets/" + t + ".png";
    });
  }

  /* ---------------- debug hooks ---------------- */
  window.KM_DEBUG = {
    startDive: startDive,
    getState: function () { return state; },
    renderDone: renderDone,
    showScreen: showScreen,
    submit: function (v) { input.value = v; submitAnswer(); },
    next: nextRound,
  };

  /* ---------------- init ---------------- */
  function init() {
    applySettingsUI();
    resize();
    buildArtistGrid($("artistGrid"), DATA.artists.slice(0, 8));
    buildArtistGrid($("packsGrid"), DATA.artists);
    bindEvents();
    renderHome();
    route();
    requestAnimationFrame(frame);
    setInterval(tick, 100);
    preloadSprites();
    const params = new URLSearchParams(location.search);
    if (params.has("noboot")) {
      boot.hidden = true;
    } else {
      setTimeout(function () {
        boot.classList.add("hide");
        setTimeout(function () { boot.hidden = true; }, 600);
      }, 1150);
    }
    if (params.has("auto")) {
      setTimeout(function () {
        const a = params.get("auto");
        if (a === "daily") startDive("daily");
        else if (a === "artist") startDive("artist", { artistId: params.get("id") || "drake" });
        else if (a === "unlimited") startDive("unlimited", { seed: 123456 });
      }, params.has("noboot") ? 60 : 1200);
    }
    if (params.has("answer")) {
      setTimeout(function () {
        if (state.phase === "answering") {
          input.value = params.get("answer");
          submitAnswer();
        }
      }, params.has("noboot") ? 3400 : 4600);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();


