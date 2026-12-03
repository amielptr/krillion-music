/* Build an expanded catalog from Deezer (no auth needed).
 * Usage: node tools/fetch_catalog.js [--only=drake,ariana] [--max=260]
 * Writes tools/catalog.json and ../catalog.js (extras merged at runtime).
 */
const fs = require("fs");
const path = require("path");
const BASE = require("../data.js");

const CACHE = path.join(__dirname, "cache");
const args = Object.fromEntries(process.argv.slice(2).map(function (a) {
  const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2] || true] : [a, true];
}));
const only = args.only ? String(args.only).split(",").map(s => s.trim()) : null;
const MAX_RELEASES = args.max ? parseInt(args.max, 10) : 300;
const DELAY_MS = 120;

const JUNK_RELEASE = /instrumental|karaoke|commentary|sped up|spedup|slowed|a cappella|acapella|in the style of|tribute|made famous|originally performed|cover version|\bremix(es)?\b|\brmx\b/i;
const JUNK_TRACK = /instrumental|karaoke|commentary|sped up|spedup|slowed|a cappella|acapella|made famous|in the style of|tribute|originally performed|\bremix(es)?\b|\brmx\b/i;
const EDITION_WORDS = /deluxe|edition|version|remaster|anniversary|expanded|bonus|int'?l|international|fomo|scary hours|complete/i;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function stripMarks(s) { return String(s || "").replace(/['’‘`´.]/g, ""); }
function normKey(s) {
  return stripMarks(String(s || "").toLowerCase())
    .replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(feat\.?|ft\.?|featuring)\b.*$/i, " ")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function cleanTitle(t) {
  let s = String(t || "");
  s = s.replace(/\s*[\(\[\{]\s*(?:feat\.?|ft\.?|featuring|with)\s+[^\)\]\}]*[\)\]\}]/ig, "");
  s = s.replace(/\s*[-–—]\s*(?:feat\.?|ft\.?|featuring)\s+.*$/i, "");
  s = s.replace(/\s*[\(\[\{]\s*(?:explicit|album version|bonus track|deluxe(?: edition)?|clean|dirty|radio edit|edited version|remaster(?:ed)?(?:\s+\d{4})?)[^\)\]\}]*[\)\]\}]/ig, "");
  s = s.replace(/\s*[-–—]\s*(?:explicit|album version|bonus track|deluxe(?: edition)?|clean|dirty|radio edit|edited version|remaster(?:ed)?(?:\s+\d{4})?)\s*$/ig, "");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}
function cleanAlbum(t) {
  let s = String(t || "");
  s = s.replace(/\s*[\(\[\{][^\)\]\}]*[\)\]\}]/g, function (m) { return EDITION_WORDS.test(m) ? " " : m; });
  s = s.replace(/\s*[-–—]\s*(?:deluxe(?: edition)?|expanded edition|scary hours edition|bonus track|int'?l version|international version|taylor'?s version|fomo|remaster(?:ed)?)\s*$/ig, "");
  s = s.replace(/\s+(?:deluxe(?: edition)?|expanded edition|scary hours edition|bonus track|int'?l version|international version|taylor'?s version|fomo|remaster(?:ed)?)\s*$/ig, "");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}
function parseFeats(t) {
  const out = [];
  const re = /(?:feat\.?|ft\.?|featuring)\s+([^\)\]\}\(]+)/ig;
  let m;
  while ((m = re.exec(String(t)))) {
    m[1].split(/,|&|\band\b|;|\//i).forEach(function (part) {
      const name = part.replace(/[\(\)\[\]]/g, "").replace(/\s+/g, " ").trim();
      if (name && name.length < 48 && !/^(the )?remix$/i.test(name)) out.push(name);
    });
  }
  return out;
}
function popFromRank(rank) {
  if (!rank || rank <= 0) return null;
  // Deezer rank 0..1,000,000; linear gives an intuitive spread.
  return Math.max(8, Math.min(96, Math.round(rank / 10000)));
}
function hashStr(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }

async function getJSON(url, tries) {
  tries = tries || 0;
  try {
    const r = await fetch(url, { headers: { "User-Agent": "krillion-music-build/1.0" } });
    if (r.status === 429 || r.status === 503) {
      if (tries < 4) { await sleep(1500 * (tries + 1)); return getJSON(url, tries + 1); }
      throw new Error("rate limited");
    }
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } catch (e) {
    if (tries < 2) { await sleep(800); return getJSON(url, tries + 1); }
    throw e;
  }
}
async function cachedAlbum(id) {
  const f = path.join(CACHE, id + ".json");
  if (fs.existsSync(f)) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) {} }
  const d = await getJSON("https://api.deezer.com/album/" + id);
  await sleep(DELAY_MS);
  fs.writeFileSync(f, JSON.stringify(d));
  return d;
}
async function searchArtist(name) {
  const url = "https://api.deezer.com/search/artist?q=" + encodeURIComponent(name) + "&limit=10";
  const r = await getJSON(url);
  await sleep(DELAY_MS);
  const want = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let best = null, bestScore = -1;
  (r.data || []).forEach(function (a) {
    const got = String(a.name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    let score = 0;
    if (got === want) score += 100;
    else if (got.indexOf(want) === 0 || want.indexOf(got) === 0) score += 50;
    score += Math.log10((a.nb_fan || 0) + 10) * 5;
    if (score > bestScore) { bestScore = score; best = a; }
  });
  return best;
}
async function listAlbums(artistId) {
  const out = []; let index = 0;
  while (index < MAX_RELEASES) {
    const r = await getJSON("https://api.deezer.com/artist/" + artistId + "/albums?limit=100&index=" + index);
    await sleep(DELAY_MS);
    if (!r.data || !r.data.length) break;
    out.push.apply(out, r.data);
    index += r.data.length;
    if (!r.next || out.length >= MAX_RELEASES) break;
  }
  return out;
}

const GENERIC_COLLAB = /^(day|night|love|the|a|an|and|with|feat|ft|remix|version|edit|bonus|track|interlude|intro|outro|unknown|various|various artists|n\/a)$/i;

async function buildArtist(artist) {
  const found = await searchArtist(artist.name);
  if (!found) { console.log("  ! no deezer match for", artist.name); return null; }
  console.log("  deezer:", found.name, "(id " + found.id + ", " + found.nb_fan + " fans)");
  let releases = await listAlbums(found.id);
  const all = releases.length;
  releases = releases.filter(function (a) {
    if (!["album", "ep", "single"].includes(a.record_type)) return false;
    if (JUNK_RELEASE.test(a.title)) return false;
    return true;
  });
  const rankType = { album: 0, ep: 1, single: 2 };
  releases.sort(function (a, b) { return (rankType[a.record_type] - rankType[b.record_type]) || String(a.release_date).localeCompare(String(b.release_date)); });
  console.log("  releases:", all, "-> fetching", releases.length);

  const trackMap = {};
  const albumMap = {};
  const collabMap = {};
  const rawTracks = [];
  const selfKey = normKey(artist.name);

  for (let i = 0; i < releases.length; i++) {
    const rel = releases[i];
    let detail;
    try { detail = await cachedAlbum(rel.id); } catch (e) { continue; }
    if (!detail || !detail.tracks || !detail.tracks.data) continue;
    let tracks = detail.tracks.data.slice();
    let next = detail.tracks.next;
    let guard = 0;
    while (next && guard++ < 10) {
      let page;
      try { page = await getJSON(next); } catch (e) { break; }
      await sleep(DELAY_MS);
      if (!page.data) break;
      tracks = tracks.concat(page.data);
      next = page.next;
    }
    const albumTitle = cleanAlbum(detail.title || rel.title);
    const year = parseInt(String(rel.release_date || detail.release_date || "").slice(0, 4), 10) || null;
    const relPop = popFromRank(Math.max.apply(null, tracks.map(t => t.rank || 0))) || 20;

    if ((rel.record_type === "album" || rel.record_type === "ep") && albumTitle && !JUNK_RELEASE.test(albumTitle)) {
      const ak = normKey(albumTitle);
      const prev = albumMap[ak];
      if (!prev || relPop > prev.pop || (year && prev.year && year < prev.year)) {
        albumMap[ak] = { t: albumTitle, year: year || (prev && prev.year) || null, pop: Math.max(relPop, prev ? prev.pop : 0), type: rel.record_type };
      }
    }

    tracks.forEach(function (tr) {
      let title = cleanTitle(tr.title || tr.title_short || "");
      if (!title || JUNK_TRACK.test(tr.title || "")) return;
      const feats = parseFeats(tr.title || "");
      const rank = tr.rank || 0;
      const pop = popFromRank(rank);
      const key = normKey(title);
      if (!key) return;
      rawTracks.push({ key: key, title: title, pop: pop, rank: rank, album: albumTitle, year: year, type: rel.record_type, feats: feats });
      feats.forEach(function (name) {
        const ck = normKey(name);
        if (!ck || ck === selfKey || GENERIC_COLLAB.test(name.trim()) || ck.length < 2) return;
        const cp = pop == null ? 20 : Math.max(18, Math.min(96, pop - 6));
        if (!collabMap[ck] || collabMap[ck].pop < cp) collabMap[ck] = { t: name, pop: cp };
      });
    });
    if ((i + 1) % 25 === 0) console.log("    ...", i + 1, "/", releases.length);
  }

  rawTracks.forEach(function (tr) {
    const prev = trackMap[tr.key];
    if (!prev) { trackMap[tr.key] = tr; return; }
    const rt = { album: 0, ep: 1, single: 2 };
    const betterType = (rt[tr.type] || 3) < (rt[prev.type] || 3);
    if (betterType || ((rt[tr.type] || 3) === (rt[prev.type] || 3) && tr.rank > prev.rank)) trackMap[tr.key] = tr;
  });

  const curatedKeys = {};
  (artist.songs || []).forEach(function (s) { curatedKeys[normKey(s.t)] = true; });
  const songs = [];
  Object.keys(trackMap).forEach(function (k) {
    if (curatedKeys[k]) return;
    const tr = trackMap[k];
    let pop = tr.pop;
    if (pop == null) pop = 10 + (hashStr(k) % 12);
    if (tr.title.length > 90) return;
    songs.push([tr.title, pop, tr.album || null]);
  });
  songs.sort(function (a, b) { return b[1] - a[1]; });

  const curatedAlbumKeys = {};
  (artist.albums || []).forEach(function (a) { curatedAlbumKeys[normKey(a.t)] = true; });
  const albums = [];
  Object.keys(albumMap).forEach(function (k) {
    if (curatedAlbumKeys[k]) return;
    const a = albumMap[k];
    if (!a.year) return;
    albums.push([a.t, a.year, Math.max(12, Math.min(96, a.pop))]);
  });
  albums.sort(function (a, b) { return a[1] - b[1]; });

  const curatedCollabKeys = {};
  (artist.collabs || []).forEach(function (c) { curatedCollabKeys[normKey(c.t)] = true; });
  const collabs = [];
  Object.keys(collabMap).forEach(function (k) {
    if (curatedCollabKeys[k]) return;
    const c = collabMap[k];
    if (!c.t || c.t.length > 48) return;
    collabs.push([c.t, c.pop]);
  });
  collabs.sort(function (a, b) { return b[1] - a[1]; });

  console.log("  -> extras: songs", songs.length, "albums", albums.length, "collabs", collabs.length);
  return { songs: songs, albums: albums, collabs: collabs, deezerId: found.id };
}

(async function main() {
  const out = {};
  const artists = BASE.artists.filter(function (a) { return !only || only.includes(a.id); });
  for (const a of artists) {
    console.log("\n== " + a.name + " ==");
    try { out[a.id] = await buildArtist(a); } catch (e) { console.log("  !! failed:", e.message); }
  }
  fs.writeFileSync(path.join(__dirname, "catalog.json"), JSON.stringify(out));
  const js = "/* Auto-generated by tools/fetch_catalog.js. Extra discography beyond data.js. */\n" +
    "(function(root){\n  var C = " + JSON.stringify(out, null, 0) + ";\n" +
    "  if (typeof module !== 'undefined' && module.exports) module.exports = C;\n" +
    "  else root.MUSIC_CATALOG = C;\n})(typeof globalThis !== 'undefined' ? globalThis : this);\n";
  fs.writeFileSync(path.join(__dirname, "..", "catalog.js"), js);
  let totalSongs = 0, totalAlbums = 0, totalCollabs = 0;
  Object.values(out).forEach(function (x) { if (x) { totalSongs += x.songs.length; totalAlbums += x.albums.length; totalCollabs += x.collabs.length; } });
  console.log("\nDONE. extras ->", totalSongs, "songs,", totalAlbums, "albums,", totalCollabs, "collabs");
})();
