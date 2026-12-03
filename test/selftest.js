const DATA = require("../data.js");
const GLOB = require("../globals.js");
const CAT = require("../catalog.js");
const MAN = require("../manual.js");
const L = require("../logic.js");

let fails = 0;
function ok(cond, msg){ if(!cond){ fails++; console.log("FAIL: " + msg); } }

const data = L.mergeCatalog({ artists: DATA.artists, artistById: DATA.artistById, global: (GLOB.global || (GLOB.default && GLOB.default.global) || []) }, CAT, MAN);

ok(data.artists.length >= 14, "expected >=14 artists, got " + data.artists.length);
ok(data.global.length >= 6, "expected >=6 global, got " + data.global.length);
console.log("artists:", data.artists.length, "global:", data.global.length);

// tier map
ok(L.tierForPop(95)==="plankton","pop95 plankton");
ok(L.tierForPop(80)==="tooclever","pop80 tooclever");
ok(L.tierForPop(65)==="schooler","pop65 schooler");
ok(L.tierForPop(50)==="rare","pop50 rare");
ok(L.tierForPop(30)==="deepcut","pop30 deepcut");

// normalize / match
function A(t,pop,aliases){return {t,pop,aliases:aliases||[]};}
ok(L.normalize("God's Plan")==="gods plan","norm gods plan: "+L.normalize("God's Plan"));
ok(L.normalize("Notorious B.I.G.")==="notorious big","norm biggie: "+L.normalize("Notorious B.I.G."));
ok(L.normalize("R&B")==="r and b","norm r&b: "+L.normalize("R&B"));
ok(L.normalize("A$AP Rocky")==="asap rocky","norm asap: "+L.normalize("A$AP Rocky"));
let ans=[A("God's Plan",98),A("Passionfruit",88),A("Tuscan Leather",68),A("War",35)];
let m=L.findAnswer("gods plan",ans); ok(m.status==="match" && m.answer.t==="God's Plan","exact gods plan");
m=L.findAnswer("passion fruitt",ans); ok(m.status==="match" && m.answer.t==="Passionfruit","fuzzy passionfruit");
m=L.findAnswer("tuscan leathers",ans); ok(m.status==="match" && m.answer.t==="Tuscan Leather","fuzzy tuscan");
m=L.findAnswer("zzzzzzzz",ans); ok(m.status==="reject","reject garbage");
m=L.findAnswer("war",ans); ok(m.status==="match" && m.answer.t==="War","exact war");

// artist packs
let packFails=[];
for(const a of data.artists){
  const p=L.generateArtistPack(data, a.id, "2026-12-03");
  if(p.length!==7){ packFails.push(a.id+":"+p.length); continue; }
  for(const pr of p){
    if(!pr.answers || pr.answers.length < 3){ packFails.push(a.id+" thin:"+pr.text+" ("+pr.answers.length+")"); }
    const gem = pr.answers.find(x=>x.t===pr.gem);
    if(!gem || gem.tier!=="krillion"){ packFails.push(a.id+" bad gem:"+pr.text); }
    if(!pr.answers.every(x=>x.tier && L.TIERS[x.tier])){ packFails.push(a.id+" bad tier:"+pr.text); }
  }
  // deterministic
  const p2=L.generateArtistPack(data, a.id, "2026-12-03");
  if(JSON.stringify(p.map(x=>x.text))!==JSON.stringify(p2.map(x=>x.text))) packFails.push(a.id+":not deterministic");
  console.log(a.id.padEnd(10), p.map(x=>x.type).join(","), "|", p.map(x=>x.text).join(" || "));
}
ok(packFails.length===0, "artist pack issues: "+packFails.join(" ; "));

// daily
for(let i=0;i<30;i++){
  const d=L.addDays("2026-01-01", i*7);
  const p=L.generateDaily(data, d);
  if(p.length!==7) ok(false,"daily "+d+" len "+p.length);
  const p2=L.generateDaily(data, d);
  if(JSON.stringify(p.map(x=>x.text))!==JSON.stringify(p2.map(x=>x.text))) ok(false,"daily not deterministic "+d);
}
console.log("daily sample:", L.generateDaily(data,"2026-12-03").map(x=>x.text).join(" | "));

// unlimited
for(let s=0;s<20;s++){ const p=L.generateUnlimited(data, s); if(p.length!==7) ok(false,"unlimited len "+p.length); }

// scoring bands
ok(L.bandFor(700).tier==="krillion","band 700");
ok(L.bandFor(0).tier==="plankton","band 0");
ok(L.depthForScore(100)===1000,"depth 100 -> 1000m, got "+L.depthForScore(100));
ok(L.depthForScore(700)===7000,"depth 700 -> 7000m");

console.log(fails===0 ? "\nALL TESTS PASSED" : "\n"+fails+" FAILURES");
process.exit(fails?1:0);
