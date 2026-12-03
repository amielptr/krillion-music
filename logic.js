/* Core game logic for KRILLION MUSIC. Pure, testable, no DOM. */
(function (root) {
  "use strict";

  const TIERS = {
    plankton: { id: "plankton", name: "Plankton", score: 10, depth: 0.08, color: "#8fa3c4", emoji: "\u2B1C", blurb: "The answer everyone blurts out." },
    tooclever: { id: "tooclever", name: "Too Clever", score: 15, depth: 0.18, color: "#ff9f43", emoji: "\uD83D\uDFE7", blurb: "A famously \u201cobscure\u201d pick. Everyone reaches for it." },
    schooler: { id: "schooler", name: "Schooler", score: 30, depth: 0.36, color: "#4de3ff", emoji: "\uD83D\uDFE6", blurb: "Solid \u2014 swims with the school." },
    rare: { id: "rare", name: "Rare", score: 60, depth: 0.6, color: "#ff5252", emoji: "\uD83D\uDFE5", blurb: "Genuinely uncommon. Nice pull." },
    deepcut: { id: "deepcut", name: "Deep Cut", score: 85, depth: 0.82, color: "#9d7bff", emoji: "\uD83D\uDFEA", blurb: "True obscurity. Few go this deep." },
    krillion: { id: "krillion", name: "One in a Krillion", score: 100, depth: 0.97, color: "#ffd166", emoji: "\uD83D\uDFE8", blurb: "The designated gem. Trench floor." },
    miss: { id: "miss", name: "Miss", score: 0, depth: 0, color: "#3d4f6e", emoji: "\u2B1B", blurb: "never made it onto the reef." },
  };

  const SCORE_BANDS = [
    { min: 0, tier: "plankton", range: "0\u2013150", verdict: "Plankton. Plenty of ocean left down there." },
    { min: 151, tier: "schooler", range: "151\u2013250", verdict: "Schooler. Swimming with the school." },
    { min: 251, tier: "rare", range: "251\u2013350", verdict: "Rare. Below the thermocline. Nice." },
    { min: 351, tier: "deepcut", range: "351\u2013449", verdict: "Deep cut. Seriously deep dive." },
    { min: 450, tier: "krillion", range: "450+", verdict: "One in a krillion. Trench dweller. Absurd." },
  ];

  const ROUNDS_PER_DAY = 7;
  const MAX_DAY_SCORE = 700;
  const MAX_ANSWER_LENGTH = 256;
  const ANSWER_MS = 25000;
  const PREVIEW_MS = 3000;
  const MAX_DEPTH = 7000;
  const EPOCH_DATE = "2026-01-01";

  function tierForPop(pop) {
    if (pop >= 90) return "plankton";
    if (pop >= 78) return "tooclever";
    if (pop >= 60) return "schooler";
    if (pop >= 42) return "rare";
    return "deepcut";
  }

  function scoreForTier(tier) {
    return (TIERS[tier] || TIERS.miss).score;
  }

  function depthForScore(score) {
    return Math.round((score / MAX_DAY_SCORE) * MAX_DEPTH / 10) * 10;
  }

  function bandFor(score) {
    for (let i = SCORE_BANDS.length - 1; i >= 0; i--) {
      if (score >= SCORE_BANDS[i].min) return SCORE_BANDS[i];
    }
    return SCORE_BANDS[0];
  }

  function normalize(str) {
    if (str == null) return "";
    let s = String(str).toLowerCase();
    try { s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); } catch (e) { /* ignore */ }
    s = s.replace(/\$/g, "s");
    s = s.replace(/&/g, " and ");
    s = s.replace(/[.'\u2018\u2019`\u00b4]/g, "");
    s = s.replace(/[^a-z0-9]+/g, " ");
    s = s.replace(/\b(feat|featuring|ft)\b.*$/, "");
    s = s.replace(/^the /, "");
    s = s.replace(/\s+/g, " ").trim();
    return s;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const al = a.length, bl = b.length;
    if (al === 0) return bl;
    if (bl === 0) return al;
    let prev = new Array(bl + 1);
    let cur = new Array(bl + 1);
    for (let j = 0; j <= bl; j++) prev[j] = j;
    for (let i = 1; i <= al; i++) {
      cur[0] = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= bl; j++) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev; prev = cur; cur = tmp;
    }
    return prev[bl];
  }

  function toleranceFor(len) {
    if (len <= 3) return 0;
    if (len <= 6) return 1;
    if (len <= 12) return 2;
    if (len <= 20) return 3;
    return 4;
  }

  function answerKeys(answer) {
    const keys = new Set();
    keys.add(normalize(answer.t));
    (answer.aliases || []).forEach(function (a) { keys.add(normalize(a)); });
    return keys;
  }

  function findAnswer(input, answers) {
    const raw = String(input == null ? "" : input).trim();
    const q = normalize(raw);
    if (!q) return { status: "empty", reason: "the clock beat you to it." };

    // exact
    for (let i = 0; i < answers.length; i++) {
      const keys = answerKeys(answers[i]);
      if (keys.has(q)) return { status: "match", answer: answers[i], corrected: false, raw: raw };
    }

    // years must be exact (2011 should not autocorrect to 2010)
    const exactOnly = answers.length > 0 && answers.every(function (a) { return a.kind === "year"; });
    if (exactOnly) return { status: "reject", reason: "\u201c" + raw + "\u201d: no echo. try again" };

    // fuzzy
    let best = null;
    let bestDist = Infinity;
    let tie = false;
    for (let i = 0; i < answers.length; i++) {
      const keys = answerKeys(answers[i]);
      for (const key of keys) {
        const d = levenshtein(q, key);
        if (d <= toleranceFor(Math.max(q.length, key.length))) {
          if (d < bestDist) { bestDist = d; best = answers[i]; tie = false; }
          else if (d === bestDist && best !== answers[i]) { tie = true; }
        }
      }
    }
    if (best) {
      // prefer the more likely (higher pop) answer if fuzzily ambiguous
      if (tie) {
        let bestTie = best;
        for (let i = 0; i < answers.length; i++) {
          const keys = answerKeys(answers[i]);
          for (const key of keys) {
            if (levenshtein(q, key) === bestDist && answers[i].pop > bestTie.pop) bestTie = answers[i];
          }
        }
        best = bestTie;
      }
      return { status: "match", answer: best, corrected: true, raw: raw };
    }
    return { status: "reject", reason: "\u201c" + raw + "\u201d: no echo. try again" };
  }

  /* ---------------- seeded rng ---------------- */
  function hashString(str) {
    let h = 2166136261 >>> 0;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ---------------- date helpers ---------------- */
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function localDateString(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function parseDate(str) {
    const p = String(str).split("-").map(Number);
    return { y: p[0], m: p[1], d: p[2] };
  }
  function dayNumberFor(dateStr) {
    const a = parseDate(dateStr), b = parseDate(EPOCH_DATE);
    return Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d)) / 86400000) + 1;
  }
  function addDays(dateStr, n) {
    const p = parseDate(dateStr);
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return dt.getUTCFullYear() + "-" + pad2(dt.getUTCMonth() + 1) + "-" + pad2(dt.getUTCDate());
  }

  /* ---------------- prompt building ---------------- */
  function wordCount(title) {
    const t = String(title).replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ");
    return normalize(t).split(" ").filter(Boolean).length;
  }

  const NUMBER_WORDS = /(^|\s)(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)(\s|$)/i;
  function hasNumber(title) {
    return /\d/.test(String(title)) || NUMBER_WORDS.test(String(title));
  }

  function songAns(s) {
    return { t: s.t, pop: s.pop, aliases: s.aliases || [], kind: "song", album: s.album || null, feat: s.feat || [] };
  }
  function albumAns(a) {
    return { t: a.t, pop: a.pop, aliases: a.aliases || [], kind: "album", year: a.year };
  }
  function collabAns(c) {
    return { t: c.t, pop: c.pop, aliases: c.aliases || [], kind: "collab" };
  }

  function makePrompt(text, rawAnswers, meta, rng) {
    let answers = rawAnswers.map(function (a) {
      return {
        t: a.t,
        pop: typeof a.pop === "number" ? a.pop : 50,
        aliases: (a.aliases || []).slice(),
        kind: a.kind || null,
        album: a.album || null,
        feat: a.feat || [],
        year: a.year || null,
      };
    });
    // de-dupe by normalized title
    const seen = {};
    answers = answers.filter(function (a) {
      const k = normalize(a.t);
      if (seen[k]) return false;
      seen[k] = 1;
      return true;
    });
    answers.forEach(function (a) { a.tier = tierForPop(a.pop); });

    let gemPool;
    const songish = answers.filter(function (a) { return a.kind === "song"; });
    if (answers.length >= 12 && songish.length) {
      // large catalogue: pick a fun, findable deep cut rather than the most
      // obscure noise. (Krillion also picks its gem for fun, not pure rarity.)
      gemPool = songish.filter(function (a) { return a.pop >= 18 && a.pop <= 42 && a.album; });
      if (!gemPool.length) gemPool = songish.filter(function (a) { return a.pop >= 18 && a.pop <= 42; });
      if (!gemPool.length) gemPool = answers.filter(function (a) { return a.pop >= 18 && a.pop <= 42; });
      if (!gemPool.length) gemPool = answers;
    } else {
      const minPop = answers.reduce(function (m, a) { return Math.min(m, a.pop); }, 100);
      gemPool = answers.filter(function (a) { return a.pop <= minPop + 3; });
      if (!gemPool.length) gemPool = answers;
    }
    const gem = gemPool[Math.floor(rng() * gemPool.length)] || answers[0];
    gem.tier = "krillion";

    const out = {
      text: text,
      answers: answers,
      gem: gem.t,
      gemAnswer: gem,
    };
    Object.keys(meta || {}).forEach(function (k) { out[k] = meta[k]; });
    return out;
  }

  function groupByFirstLetter(songs) {
    const map = {};
    songs.forEach(function (s) {
      const ch = String(s.t).trim().charAt(0).toUpperCase();
      if (!/[A-Z]/.test(ch)) return;
      (map[ch] = map[ch] || []).push(s);
    });
    return map;
  }

  function article(name) {
    const n = String(name || "").trim();
    if (/^(u2|uni|use|one|once)/i.test(n)) return "a";
    return /^[aeiou]/i.test(n) ? "an" : "a";
  }

  function buildArtistSpecs(artist) {
    const specs = [];
    const songs = artist.songs || [];
    const albums = artist.albums || [];
    const collabs = artist.collabs || [];
    const A = article(artist.name);
    const N = artist.name;
    const P = /^the\s+/i.test(N) ? N.replace(/^the\s+/i, "") : N;

    function push(type, text, answers, min) {
      if (answers.length >= (min || 4)) specs.push({ type: type, text: text, answers: answers });
    }

    push("songs", "Name " + A + " " + P + " song", songs.map(songAns), 6);
    push("albums", "Name " + A + " " + P + " album", albums.map(albumAns), 3);
    push("collabs", "Name an artist " + N + " has collaborated with", collabs.map(collabAns), 4);

    const oneWord = songs.filter(function (s) { return wordCount(s.t) === 1; });
    push("oneword", "Name a one-word " + P + " song", oneWord.map(songAns), 4);
    const twoWord = songs.filter(function (s) { return wordCount(s.t) === 2; });
    push("twoword", "Name a two-word " + P + " song", twoWord.map(songAns), 4);
    const featured = songs.filter(function (s) { return s.feat && s.feat.length; });
    push("featured", "Name " + A + " " + P + " song that features another artist", featured.map(songAns), 3);
    const numbered = songs.filter(function (s) { return hasNumber(s.t); });
    push("number", "Name " + A + " " + P + " song with a number in the title", numbered.map(songAns), 3);

    const byLetter = groupByFirstLetter(songs);
    Object.keys(byLetter).sort().forEach(function (L) {
      if (byLetter[L].length >= 6) {
        push("letter", "Name " + A + " " + P + " song starting with \u201c" + L + "\u201d", byLetter[L].map(songAns), 6);
      }
    });

    albums.forEach(function (al) {
      const tracks = songs.filter(function (s) { return s.album === al.t; });
      if (tracks.length >= 5) {
        push("fromalbum", "Name a song from " + N + "'s \u201c" + al.t + "\u201d", tracks.map(songAns), 5);
      }
    });

    const decades = {};
    albums.forEach(function (al) {
      const d = Math.floor(al.year / 10) * 10;
      (decades[d] = decades[d] || []).push(al);
    });
    Object.keys(decades).sort().forEach(function (d) {
      if (decades[d].length >= 3) {
        push("albumdecade", "Name " + A + " " + P + " album from the " + d + "s", decades[d].map(albumAns), 3);
      }
    });

    const yearMap = {};
    albums.forEach(function (al) { yearMap[al.year] = Math.max(yearMap[al.year] || 0, al.pop); });
    const years = Object.keys(yearMap).map(function (y) {
      return { t: String(y), pop: yearMap[y], aliases: [], kind: "year" };
    });
    if (years.length >= 4) push("year", "Name a year " + N + " released an album", years, 4);

    return specs;
  }

  function chooseArtistPrompts(artist, rng, count) {
    count = count || ROUNDS_PER_DAY;
    const specs = buildArtistSpecs(artist);
    const buckets = {};
    specs.forEach(function (s) { (buckets[s.type] = buckets[s.type] || []).push(s); });
    const picks = [];
    const usedText = {};

    function take(type) {
      const b = buckets[type];
      if (!b || !b.length) return false;
      let spec = null;
      while (b.length) {
        const cand = b.shift();
        if (!usedText[cand.text]) { spec = cand; break; }
      }
      if (!spec) return false;
      usedText[spec.text] = 1;
      picks.push(spec);
      return true;
    }

    // core prompts first
    take("songs"); take("albums"); take("collabs");

    const variety = ["oneword", "featured", "fromalbum", "year", "albumdecade", "letter", "number", "twoword"];
    for (let i = 0; i < variety.length && picks.length < count; i++) take(variety[i]);

    // fill from anything left
    let guard = 0;
    while (picks.length < count && guard++ < 200) {
      let found = false;
      const types = Object.keys(buckets);
      for (let i = 0; i < types.length; i++) {
        if (take(types[i])) { found = true; break; }
      }
      if (!found) break;
    }

    const ordered = shuffle(picks, rng).map(function (spec) {
      const p = makePrompt(spec.text, spec.answers, { category: "artist", artistId: artist.id, type: spec.type }, rng);
      return p;
    });
    return ordered;
  }

  function artistPromptOfType(artist, rng, preferType) {
    const specs = buildArtistSpecs(artist);
    if (!specs.length) return null;
    let spec = null;
    for (let i = 0; i < specs.length; i++) {
      if (specs[i].type === preferType) { spec = specs[i]; break; }
    }
    if (!spec) {
      ["songs", "albums", "collabs"].some(function (t) {
        for (let i = 0; i < specs.length; i++) { if (specs[i].type === t) { spec = specs[i]; return true; } }
        return false;
      });
    }
    if (!spec) spec = specs[0];
    return makePrompt(spec.text, spec.answers, { category: "artist", artistId: artist.id, type: spec.type }, rng);
  }

  function makeGlobalPrompt(g, rng) {
    const answers = g.answers.map(function (a) {
      return { t: a[0], pop: a[1], aliases: a[2] || [], kind: "global" };
    });
    return makePrompt(g.text, answers, { category: "global", globalId: g.id, type: "global" }, rng);
  }

  function finalize(prompts) {
    prompts.forEach(function (p, i) { p.id = "p" + (i + 1); });
    return prompts;
  }

  const ROTATION = ["songs", "collabs", "oneword", "albums", "featured", "year", "fromalbum", "number", "letter", "albumdecade", "twoword"];

  function generateArtistPack(data, artistId, dateKey) {
    const artist = data.artistById[artistId];
    if (!artist) return [];
    const rng = mulberry32(hashString("artist|" + artistId + "|" + dateKey));
    return finalize(chooseArtistPrompts(artist, rng, ROUNDS_PER_DAY));
  }

  function generateDaily(data, dateKey) {
    const seed = hashString("daily|" + dateKey);
    const rng = mulberry32(seed);
    const artists = shuffle(data.artists, rng).slice(0, 5);
    const globals = shuffle(data.global || [], rng).slice(0, 2);
    const prompts = [];
    artists.forEach(function (a, i) {
      const prefer = ROTATION[i % ROTATION.length];
      const p = artistPromptOfType(a, rng, prefer);
      if (p) prompts.push(p);
    });
    globals.forEach(function (g) { prompts.push(makeGlobalPrompt(g, rng)); });
    while (prompts.length < ROUNDS_PER_DAY) {
      const a = data.artists[Math.floor(rng() * data.artists.length)];
      const p = artistPromptOfType(a, rng, ROTATION[Math.floor(rng() * ROTATION.length)]);
      if (p) prompts.push(p);
    }
    return finalize(shuffle(prompts, rng).slice(0, ROUNDS_PER_DAY));
  }

  function generateUnlimited(data, seed, artistId) {
    const rng = mulberry32(seed >>> 0);
    const prompts = [];
    if (artistId && data.artistById[artistId]) {
      const artist = data.artistById[artistId];
      const prefer = ROTATION[Math.floor(rng() * ROTATION.length)];
      const p = artistPromptOfType(artist, rng, prefer);
      if (p) prompts.push(p);
    }
    const artists = shuffle(data.artists, rng);
    const globals = shuffle(data.global || [], rng);
    let gi = 0;
    while (prompts.length < ROUNDS_PER_DAY) {
      if (gi < 2 && (prompts.length % 3 === 2 || !artists.length)) {
        prompts.push(makeGlobalPrompt(globals[gi++ % globals.length], rng));
      } else if (artists.length) {
        const a = artists.shift();
        const prefer = ROTATION[Math.floor(rng() * ROTATION.length)];
        const p = artistPromptOfType(a, rng, prefer);
        if (p) prompts.push(p);
      } else {
        prompts.push(makeGlobalPrompt(globals[gi++ % globals.length], rng));
      }
    }
    return finalize(shuffle(prompts, rng).slice(0, ROUNDS_PER_DAY));
  }

  function albumKey(t) {
    let s = String(t || "").toLowerCase();
    s = s.replace(/\([^)]*\)/g, function (m) {
      return /deluxe|edition|version|remaster|anniversary|expanded|bonus|intl|international|fomo|scary|taylor|complete/.test(m) ? " " : m;
    });
    s = s.replace(/\[[^\]]*\]/g, function (m) {
      return /deluxe|edition|version|remaster|bonus/.test(m) ? " " : m;
    });
    s = s.replace(/\b(scary hours edition|deluxe edition|deluxe|expanded edition|bonus track|intl version|international version|taylors version|fomo|remastered|remaster)\b/g, " ");
    return normalize(s);
  }

  function mergeCatalog(base, catalog, manual) {
    catalog = catalog || {};
    manual = manual || {};
    const artists = (base.artists || []).map(function (a) {
      return {
        id: a.id, name: a.name, emoji: a.emoji, color: a.color, genre: a.genre, blurb: a.blurb,
        songs: (a.songs || []).map(function (s) { return { t: s.t, pop: s.pop, album: s.album || null, aliases: (s.aliases || []).slice(), feat: (s.feat || []).slice() }; }),
        albums: (a.albums || []).map(function (al) { return { t: al.t, year: al.year, pop: al.pop, aliases: (al.aliases || []).slice() }; }),
        collabs: (a.collabs || []).map(function (c) { return { t: c.t, pop: c.pop, aliases: (c.aliases || []).slice() }; }),
      };
    });
    const byId = {};
    artists.forEach(function (a) { byId[a.id] = a; });
    const baseById = base.artistById || {};

    artists.forEach(function (a) {
      const baseArtist = baseById[a.id] || {};
      const curatedSongKeys = {};
      (baseArtist.songs || []).forEach(function (s) { curatedSongKeys[normalize(s.t)] = 1; });
      const curatedAlbumKeys = {};
      (baseArtist.albums || []).forEach(function (al) { curatedAlbumKeys[albumKey(al.t)] = 1; });
      const curatedCollabKeys = {};
      (baseArtist.collabs || []).forEach(function (c) { curatedCollabKeys[normalize(c.t)] = 1; });

      const songKeys = {}; a.songs.forEach(function (s) { songKeys[normalize(s.t)] = s; });
      const albumKeys = {}; a.albums.forEach(function (al) { albumKeys[albumKey(al.t)] = al; });
      const collabKeys = {}; a.collabs.forEach(function (c) { collabKeys[normalize(c.t)] = c; });

      function addSong(entry, allowOverride) {
        if (!entry || !entry[0]) return;
        const key = normalize(entry[0]); if (!key) return;
        const existing = songKeys[key];
        if (existing) {
          if (allowOverride) {
            existing.pop = entry[1];
            if (entry[2]) existing.album = entry[2];
            if (entry[3]) existing.aliases = entry[3].slice();
            if (entry[4]) existing.feat = [].concat(entry[4]);
          }
          return;
        }
        const s = { t: entry[0], pop: entry[1], album: entry[2] || null, aliases: (entry[3] || []).slice(), feat: entry[4] ? [].concat(entry[4]) : [] };
        a.songs.push(s); songKeys[key] = s;
      }
      function addAlbum(entry, allowOverride) {
        if (!entry || !entry[0]) return;
        const key = albumKey(entry[0]); if (!key) return;
        const existing = albumKeys[key];
        if (existing) {
          if (allowOverride) {
            if (entry[2] != null) existing.pop = entry[2];
            if (entry[1]) existing.year = entry[1];
          }
          return;
        }
        const al = { t: entry[0], year: entry[1], pop: entry[2], aliases: (entry[3] || []).slice() };
        a.albums.push(al); albumKeys[key] = al;
      }
      function addCollab(entry, allowOverride) {
        if (!entry) return;
        if (typeof entry === "string") entry = [entry, 60];
        if (!entry[0]) return;
        const key = normalize(entry[0]); if (!key) return;
        const existing = collabKeys[key];
        if (existing) { if (allowOverride && entry[1] != null) existing.pop = entry[1]; return; }
        const c = { t: entry[0], pop: entry[1] == null ? 60 : entry[1], aliases: (entry[2] || []).slice() };
        a.collabs.push(c); collabKeys[key] = c;
      }

      const cat = catalog[a.id] || {};
      (cat.songs || []).forEach(function (e) { addSong(e, false); });
      (cat.albums || []).forEach(function (e) { addAlbum(e, false); });
      (cat.collabs || []).forEach(function (e) { addCollab(e, false); });

      const man = manual[a.id] || {};
      (man.songs || []).forEach(function (e) { addSong(e, !curatedSongKeys[normalize(e[0])]); });
      (man.albums || []).forEach(function (e) { addAlbum(e, !curatedAlbumKeys[albumKey(e[0])]); });
      (man.collabs || []).forEach(function (e) { addCollab(e, !curatedCollabKeys[normalize(typeof e === "string" ? e : e[0])]); });
    });

    return { artists: artists, artistById: byId, global: base.global || [] };
  }

  /* Share grid emoji per tier */
  function tierEmoji(tier) {
    return (TIERS[tier] || TIERS.miss).emoji || "\u2B1C";
  }

  function buildShareText(dayNumber, results, depth, score, label) {
    const grid = results.map(function (r) { return tierEmoji(r.tier || "miss"); }).join("");
    return "KRILLION MUSIC " + (label || ("#" + dayNumber)) + " \uD83C\uDFB5\n" +
      grid + "\n" +
      depth.toLocaleString() + "m \u00b7 " + score + "/" + MAX_DAY_SCORE + " pts";
  }

  const API = {
    TIERS: TIERS,
    SCORE_BANDS: SCORE_BANDS,
    ROUNDS_PER_DAY: ROUNDS_PER_DAY,
    MAX_DAY_SCORE: MAX_DAY_SCORE,
    MAX_ANSWER_LENGTH: MAX_ANSWER_LENGTH,
    ANSWER_MS: ANSWER_MS,
    PREVIEW_MS: PREVIEW_MS,
    MAX_DEPTH: MAX_DEPTH,
    EPOCH_DATE: EPOCH_DATE,
    tierForPop: tierForPop,
    scoreForTier: scoreForTier,
    depthForScore: depthForScore,
    bandFor: bandFor,
    normalize: normalize,
    levenshtein: levenshtein,
    findAnswer: findAnswer,
    hashString: hashString,
    mulberry32: mulberry32,
    shuffle: shuffle,
    localDateString: localDateString,
    dayNumberFor: dayNumberFor,
    addDays: addDays,
    wordCount: wordCount,
    hasNumber: hasNumber,
    makePrompt: makePrompt,
    mergeCatalog: mergeCatalog,
    generateArtistPack: generateArtistPack,
    generateDaily: generateDaily,
    generateUnlimited: generateUnlimited,
    tierEmoji: tierEmoji,
    buildShareText: buildShareText,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else root.KM_LOGIC = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
