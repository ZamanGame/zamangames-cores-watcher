// cores watcher: detect, verify and stage libretro nightly cores into zamangames-releases.
// Env: GITHUB_TOKEN (secret), STATE (KV), TARGET_TAG (var, default "cores"),
// DRY_RUN (var, "1" = never write to GitHub).
const R = "ZamanGame/zamangames-releases";
const NEW_TAGS = { android: "cores-android", windows: "cores-windows" };
const BB = "https://buildbot.libretro.com/nightly/";
const PLAT = {
  android: { dir: "android/latest/arm64-v8a/", suf: "_libretro_android.so", pre: "lib", abi: "arm64-v8a", tag: "cores", key: "state", label: "android arm64-v8a" },
  windows: { dir: "windows/x86_64/latest/", suf: "_libretro.dll", pre: "", abi: "x86_64", tag: "cores-windows", key: "state-windows", label: "windows x86_64" },
};
const CORES = {
  fceumm: { repo: "libretro/libretro-fceumm", re: /\(SVN\) ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["nes"] },
  gambatte: { repo: "libretro/gambatte-libretro", re: /v0\.5\.0-netlink ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["gb", "gbc"] },
  mgba: { repo: "libretro/mgba", re: /0\.11-\d+-([0-9a-f]{7,40})/, license: "MPL-2.0", systems: ["gba"] },
  pcsx_rearmed: { repo: "libretro/pcsx_rearmed", re: /r26 ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["psx"] },
  snes9x: { repo: "libretro/snes9x", re: /1\.63 ([0-9a-f]{7,40})/, license: "Non-commercial", systems: ["snes"] },
  genesis_plus_gx: { repo: "libretro/Genesis-Plus-GX", re: /v1\.7\.4 ([0-9a-f]{7,40})/, license: "Non-commercial", systems: ["genesis", "mastersystem"] },  dolphin: { repo: "libretro/dolphin", re: /\d{4}\.\d+\.\d+\+([0-9a-f]{10})/, reWin: /\b([0-9a-f]{40})\b/, license: "GPL-2.0+", systems: ["gc", "wii"] },
  yabause: { repo: "libretro/yabause", re: /v0\.9\.15 ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["saturn"] },
  play: { repo: "jpd002/Play-", re: /\b\d+\.\d+-\d+-g([0-9a-f]{7,40})/, license: "MIT", systems: ["ps2"] },
  ppsspp: { repo: "hrydgard/ppsspp", noCommit: true, license: "GPL-2.0", systems: ["psp"] },
  flycast: { repo: "flyinghead/flycast", noCommit: true, license: "GPL-2.0", systems: ["dc"] },
  stella: { repo: "stella-emu/stella", noCommit: true, license: "GPL-2.0", systems: ["atari"] },
  melonds: { repo: "libretro/melonds", re: /0\.9\.3 ([0-9a-f]{7,40})/, noCommit: true, license: "GPL-3.0", systems: ["nds"] },
  mupen64plus_next_gles3: { only: "android", repo: "libretro/mupen64plus-libretro-nx", re: /3\.0-Vulkan ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["n64"] },
  mupen64plus_next: { only: "windows", repo: "libretro/mupen64plus-libretro-nx", re: /3\.0-Vulkan ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["n64"] },
  mednafen_psx_hw: { only: "windows", repo: "libretro/beetle-psx-libretro", re: /0\.9\.44\.1 ([0-9a-f]{7,40})/, license: "GPL-2.0", systems: ["psx"] },
  pcsx2: { only: "windows", noCommit: true, license: "GPL-3.0", systems: ["ps2"] },
  azahar: { only: "windows", repo: "azahar-emu/azahar", noCommit: true, license: "GPL-3.0", systems: ["3ds"] },
  xenia_edge: { only: "windows", repo: "has207/xenia-edge", noCommit: true, license: "BSD-3-Clause", systems: ["xbox360"] },
  rpcs3: { manual: true, commit: "df9785c5", license: "GPL-2.0", systems: ["ps3"] },
};
const ids = Object.keys(CORES);
const idsFor = (p) => ids.filter((i) => !CORES[i].only || CORES[i].only === p);

export function parseCommit(bytes, re) {
  const s = new TextDecoder("latin1").decode(bytes);
  const m = re.exec(s);
  return m ? m[1] : null;
}
export async function unzipFirst(buf) {
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== 0x04034b50) throw new Error("not a zip");
  const method = v.getUint16(8, true), csize = v.getUint32(18, true);
  const nl = v.getUint16(26, true), el = v.getUint16(28, true);
  if (buf.byteLength < 30 + nl + el + csize) throw new Error("truncated zip entry");
  if (method !== 0 && method !== 8) throw new Error("unsupported zip compression method " + method);
  const data = new Uint8Array(buf, 30 + nl + el, csize);
  if (method === 0) return data;
  const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(ds).arrayBuffer());
}
export async function sha256(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function gh(e, path, o = {}, host = "https://api.github.com") {
  return fetch(host + path, { ...o, headers: { Authorization: "Bearer " + e.GITHUB_TOKEN, "User-Agent": "zaman-watcher", Accept: "application/vnd.github+json", ...(o.headers || {}) } });
}
async function fullCommit(e, repo, short) {
  const r = await fetch("https://api.github.com/repos/" + repo + "/commits/" + short, { headers: { "User-Agent": "zaman-watcher", Accept: "application/vnd.github+json", Authorization: "Bearer " + e.GITHUB_TOKEN } });
  if (!r.ok) return null;
  const j = await r.json();
  return /^[0-9a-f]{40}$/.test(j.sha || "") && j.sha.startsWith(short) ? j.sha : null;
}
async function issue(e, title, body) {
  return;
  const l = await (await gh(e, "/repos/" + R + "/issues?state=open&per_page=50")).json();
  const o = Array.isArray(l) ? l.find(i => !i.pull_request && i.title === title) : null;
  if (o) await gh(e, "/repos/" + R + "/issues/" + o.number + "/comments", { method: "POST", body: JSON.stringify({ body }) });
  else await gh(e, "/repos/" + R + "/issues", { method: "POST", body: JSON.stringify({ title, body }) });
}
async function alert(e, title, body) {
  try {
    const l = await (await gh(e, "/repos/" + R + "/issues?state=open&per_page=50")).json();
    const o = Array.isArray(l) ? l.find(i => !i.pull_request && i.title === title) : null;
    if (o) await gh(e, "/repos/" + R + "/issues/" + o.number + "/comments", { method: "POST", body: JSON.stringify({ body }) });
    else await gh(e, "/repos/" + R + "/issues", { method: "POST", body: JSON.stringify({ title, body }) });
  } catch (x) { console.log("alert failed: " + (x && x.message)); }
}
async function getRelease(e, tag) {
  let r = await gh(e, "/repos/" + R + "/releases/tags/" + tag);
  if (r.status === 404) {
    r = await gh(e, "/repos/" + R + "/releases", { method: "POST", body: JSON.stringify({ tag_name: tag, name: tag, prerelease: true, make_latest: "false", body: "Core mirror maintained by the core mirror watcher. See cores.json." }) });
  }
  return r.json();
}
async function putAsset(e, rel, name, bytes, type, retainOld = false) {
  const old = (rel.assets || []).find(a => a.name === name);
  const tmp = name + ".new";
  const stale = (rel.assets || []).find(a => a.name === tmp);
  if (stale) await gh(e, "/repos/" + R + "/releases/assets/" + stale.id, { method: "DELETE" });
  const r = await gh(e, "/repos/" + R + "/releases/" + rel.id + "/assets?name=" + encodeURIComponent(tmp), { method: "POST", body: bytes, headers: { "Content-Type": type } }, "https://uploads.github.com");
  if (!r.ok) throw new Error("upload " + name + " " + r.status);
  const up = await r.json();
  const del = id => gh(e, "/repos/" + R + "/releases/assets/" + id, { method: "DELETE" });
  const rename = (id, newName) => gh(e, "/repos/" + R + "/releases/assets/" + id, { method: "PATCH", body: JSON.stringify({ name: newName }) });
  if (!up || !up.id || up.size !== bytes.length || up.digest !== "sha256:" + await sha256(bytes)) {
    if (up && up.id) await del(up.id);
    throw new Error("uploaded asset size or digest mismatch: " + name);
  }
  let moved = false;
  try {
    const leftover = (rel.assets || []).find(a => a.name === name + ".old");
    if (leftover && !(await del(leftover.id)).ok) throw new Error("cannot clear old backup: " + name);
    if (old) {
      const bk = await rename(old.id, name + ".old");
      if (!bk.ok) throw new Error("backup rename " + name + " " + bk.status);
      moved = true;
    }
    const rn = await rename(up.id, name);
    if (!rn.ok) throw new Error("rename " + name + " " + rn.status);
  } catch (err) {
    const removed = await del(up.id);
    const restored = moved ? await rename(old.id, name) : null;
    if (!removed.ok && removed.status !== 404 || restored && !restored.ok) throw new Error("asset swap rollback failed: " + name + "; " + err.message);
    throw err;
  }
  const finish = async () => {
    if (!old) return;
    await removeBackup(e, old, name);
  };
  const undo = async () => {
    const removed = await del(up.id);
    if (!removed.ok && removed.status !== 404) throw new Error("cannot remove unregistered asset: " + name);
    if (old && !(await rename(old.id, name)).ok) throw new Error("cannot restore prior asset: " + name);
  };
  if (!retainOld) {
    try { await finish(); }
    catch (err) { err.manifestCommitted = name === "cores.json"; throw err; }
  }
  return { finish, undo };
}

// Only call this after the canonical asset and its registration have been verified.
async function removeBackup(e, backup, name) {
  if (!backup) return;
  const path = "/repos/" + R + "/releases/assets/" + backup.id;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await gh(e, path, { method: "DELETE" });
      if (res.ok || res.status === 404) return;
      if (res.status < 500 || attempt === 1) throw new Error("GitHub HTTP " + res.status);
    } catch (err) {
      if (attempt === 1 || /^GitHub HTTP 4/.test(err.message)) {
        throw new Error("registered " + name + " but backup cleanup failed: " + err.message);
      }
    }
  }
}

// Build the exact manifest before any binary write. Register from the same candidate
// used for upload, never from a second list of allowed IDs.
export async function publishCore(e, rel, tag, byName, candidate, deferManifest = false) {
  const { file, so, entry } = candidate;
  const next = { ...byName, [entry.name]: entry };
  const manifest = { schema: 1, cores: Object.values(next) };
  const matches = manifest.cores.filter(c => c.file === file);
  const expectedUrl = "https://github.com/" + R + "/releases/download/" + tag + "/" + file;
  if (matches.length !== 1 || matches[0] !== entry || entry.url !== expectedUrl ||
      entry.bytes !== so.length || entry.sha256 !== await sha256(so)) {
    throw new Error("core not registered with matching file, URL and digest: " + file);
  }
  const encoded = new TextEncoder().encode(JSON.stringify(manifest, null, 1));
  const existing = (rel.assets || []).find(a => a.name === file);
  const unchanged = existing && existing.digest === "sha256:" + entry.sha256 && existing.size === entry.bytes;
  const binary = unchanged ? null : await putAsset(e, rel, file, so, "application/octet-stream", true);
  if (deferManifest) {
    // Two-phase publish: upload the binary now, write one manifest at the end of the run.
    byName[entry.name] = entry;
    return { binary, entry, file, encoded };
  }
  try {
    await putAsset(e, rel, "cores.json", encoded, "application/json");
  } catch (err) {
    // A cleanup error after a successful manifest swap is not a failed manifest swap.
    if (err.manifestCommitted) {
      byName[entry.name] = entry;
      if (binary) await binary.finish();
      throw err;
    }
    if (binary) {
      try { await binary.undo(); }
      catch (rollback) { throw new Error("manifest publish failed and binary rollback failed: " + err.message + "; " + rollback.message); }
    }
    throw err;
  }
  byName[entry.name] = entry;
  if (binary) await binary.finish();
  else if (!manifest.cores.some(c => c.file === file + ".old" || c.url === expectedUrl + ".old")) {
    await removeBackup(e, (rel.assets || []).find(a => a.name === file + ".old"), file);
  }
}

// Single manifest write for a whole run. Every binary is already uploaded and verified
// by the time this runs, so a client never sees a manifest pointing at a file that is
// not there yet, and a failed write never leaves an unreferenced binary behind.
export async function publishManifest(e, rel, byName) {
  const manifest = { schema: 1, cores: Object.values(byName) };
  const encoded = new TextEncoder().encode(JSON.stringify(manifest, null, 1));
  await putAsset(e, rel, "cores.json", encoded, "application/json");
  return manifest;
}

const HOLD_ANDROID = ["pcsx_rearmed", "ppsspp", "play"];
// A buildbot build dated before the one already published is not an update: reject it and say so in the log.
// Unparseable dates fall through (nothing proven older), so a format change cannot freeze the manifest.
function olderThanPublished(id, cand, pub) {
  const cd = cand && cand.m ? Date.parse(cand.m) : NaN;
  const pd = pub && pub.build_date ? Date.parse(pub.build_date) : NaN;
  if (isNaN(cd) || isNaN(pd) || !(cd < pd)) return null;
  return id + " buildbot " + cand.m + " is older than published " + pub.build_date;
}

export async function processCore(e, id, meta, P) {
  const c = CORES[id];
  const zr = await fetch(BB + P.dir + id + P.suf + ".zip");
  if (!zr.ok) throw new Error("download " + id + " " + zr.status);
  const so = await unzipFirst(await zr.arrayBuffer());
  const mz = so[0] === 0x4d && so[1] === 0x5a, elf = so[0] === 0x7f && so[1] === 0x45 && so[2] === 0x4c && so[3] === 0x46;
  if (so.length < 100000 || !(P.abi === "x86_64" ? mz : elf)) throw new Error("not a valid " + P.abi + " binary: " + id);
  const re = (P === PLAT.windows && c.reWin) || c.re;
  const short = re ? parseCommit(so, re) : null;
  if (!short && !c.noCommit) throw new Error("no commit string in " + id);
  const commit = short ? await fullCommit(e, c.repo, short) : null;
  if (short && !commit) throw new Error("commit " + short + " not found on GitHub for " + id);
  const file = P.pre + id + P.suf;
  return {
    so, file, entry: {
      name: id, file, abi: P.abi, bytes: so.length, sha256: await sha256(so),
      url: "https://github.com/" + R + "/releases/download/" + P.tag + "/" + file,
      systems: c.systems, commit: commit || "", commit_verified: !!commit,
      source_url: commit ? "https://github.com/" + c.repo + "/tree/" + commit : BB + P.dir + id + P.suf + ".zip",
      ...(!commit && c.repo ? { source_repo: "https://github.com/" + c.repo } : {}),
      license: c.license, build_date: meta.m, built_by: "libretro buildbot nightly " + P.label,
    },
  };
}

export async function check(e, plat = "android") {
  const isNew = true;
  const P = isNew ? { ...PLAT[plat], tag: NEW_TAGS[plat], key: PLAT[plat].key + "-new" } : PLAT[plat], tag = (!isNew && plat === "android" && e.TARGET_TAG) || P.tag, dry = e.DRY_RUN === "1";
  const p = JSON.parse((await e.STATE.get(P.key)) || "{}"), n = {}, changed = [];
  const stale = [];
  for (const id of idsFor(plat)) {
    let m = null, c = null;
    try { const rs = await fetch(BB + P.dir + id + P.suf + ".zip", { method: "HEAD" }); if (rs.ok) { m = rs.headers.get("last-modified"); c = rs.headers.get("content-length"); } } catch (x) {}
    if (!m && !c) { n[id] = p[id] || null; continue; }
    n[id] = { m, c };
    const q = p[id];
    if (CORES[id].manual) { if (q && (q.m !== m || q.c !== c)) stale.push(id); continue; }
    if (!q || q.m !== m || q.c !== c) changed.push(id);
  }
  const done = [], failed = [];
  if ((changed.length || e.FORCE === "1") && !dry) {
    const rel = await getRelease(e, tag);
    const mf = rel.assets && rel.assets.find(a => a.name === "cores.json");
    let cur = { schema: 1, cores: [] };
    if (mf) { const mr = await fetch(mf.browser_download_url); if (!mr.ok) throw new Error("cannot read existing cores.json, aborting to keep it intact: " + mr.status); cur = await mr.json(); if (!Array.isArray(cur.cores)) throw new Error("existing cores.json malformed, aborting"); }
    const byName = Object.fromEntries((cur.cores || []).map(x => [x.name, x]));
    // Held cores stay on the published build until they are tested on a real arm64 device (decision 9 Dec 2026):
    // an untested core must not reach the mirror just because it is newer.
    const held = plat === "android" ? HOLD_ANDROID : [];
    for (const id of held) if (changed.includes(id)) n[id] = p[id] || null;
    // Oldest published build first, never-published first: a fixed order starved cores behind three that rebuild daily.
    const age = i => (byName[i] && Date.parse(byName[i].build_date)) || 0;
    const todo = idsFor(plat).filter(i => !CORES[i].manual && !held.includes(i) && (changed.includes(i) || !byName[i])).sort((x, y) => age(x) - age(y));
    const MAXPER = 3;
    for (const id of todo.slice(MAXPER)) n[id] = p[id] || null;
    const rejected = [], alerts = [];
    // Phase 1: upload every binary for this run, nothing is registered yet.
    const staged = [], before = { ...byName };
    for (const id of todo.slice(0, MAXPER)) {
      try {
        const older = olderThanPublished(id, n[id], byName[id]);
        if (older) {
          const cand = (n[id] && n[id].m) || "an older build";
          const streak = ((p[id] && p[id].rb) || 0) + 1;
          n[id] = { ...(p[id] || {}), rb: streak };
          rejected.push(older + " (run " + streak + " in a row)");
          console.log("REJECT older build: " + older + " streak=" + streak);
          if (streak === 2) alerts.push(id + ": buildbot is still on " + cand + " while published is " + (byName[id] && byName[id].build_date) + " (second run in a row)");
          continue;
        }
        const r = await processCore(e, id, n[id], P);
        const st = await publishCore(e, await getRelease(e, tag), tag, byName, r, true);
        staged.push({ id, r, st });
      } catch (x) { failed.push(id + ": " + x.message); n[id] = p[id] || null; }
    }
    // Phase 2: one manifest write for the whole run, only after every binary is in place.
    if (staged.length) {
      try {
        await publishManifest(e, await getRelease(e, tag), byName);
      } catch (err) {
        // Restore the whole registration map, not just the new keys: a partial undo leaves
        // updated cores pointing at entries that no longer match what is on the release.
        for (const k of Object.keys(byName)) delete byName[k];
        Object.assign(byName, before);
        const stuck = [];
        for (const s of staged) {
          if (!s.st.binary) continue;
          try { await s.st.binary.undo(); } catch (rollback) { stuck.push(s.r.file + ": " + rollback.message); }
        }
        if (stuck.length) {
          await alert(e, "cores: publish rollback failed (" + plat + ")", "The manifest write failed and rolling back the uploaded binaries failed too, so a binary may sit on the release with no manifest entry pointing at it:\n\n" + stuck.join("\n") + "\n\nManifest write error: " + err.message + "\nRelease: " + tag);
        }
        for (const s of staged) { failed.push(s.id + ": manifest publish failed: " + err.message); n[s.id] = p[s.id] || null; }
        staged.length = 0;
      }
    }
    for (const s of staged) {
      if (s.st.binary) { try { await s.st.binary.finish(); } catch (err) { console.warn("backup cleanup failed for " + s.r.file + ": " + err.message); } }
      done.push(s.id + "@" + (s.r.entry.commit ? s.r.entry.commit.slice(0, 7) : "unverified"));
    }
    if (alerts.length) await alert(e, "cores: buildbot going backwards (" + plat + ")", "The mirror refused a build older than the published one on two runs in a row:\n\n" + alerts.join("\n") + "\n\nPublished manifest left unchanged. Check buildbot before the next run.");
    await issue(e, "cores update (" + plat + ")", "Run " + new Date().toISOString() + " into release '" + tag + "'. Published: " + (done.join(", ") || "none") + ". Failed: " + (failed.join("; ") || "none") + ". Rejected (build older than published): " + (rejected.join("; ") || "none") + ".");
    await e.STATE.put(P.key, JSON.stringify(n));
    return { plat, changed, done, failed, rejected, stale, dry };
  }
  await e.STATE.put(P.key, JSON.stringify(n));
  return { plat, changed, done, failed, rejected: [], stale, dry };
}

export async function pushManual(e, id) {
  const P = PLAT.android, c = CORES[id], tag = NEW_TAGS.android;
  if (!c || !c.manual) throw new Error("not a manual core: " + id);
  const zr = await fetch(BB + P.dir + id + P.suf + ".zip");
  if (!zr.ok) throw new Error("download " + id + " " + zr.status);
  const lm = zr.headers.get("last-modified");
  const rel = await getRelease(e, tag);
  const mf0 = rel.assets && rel.assets.find(a => a.name === "cores.json");
  let cur = { schema: 1, cores: [] };
  if (mf0) {
    const res = await fetch(mf0.browser_download_url);
    if (!res.ok) throw new Error("cannot read existing cores.json: " + res.status);
    cur = await res.json();
    if (!Array.isArray(cur.cores)) throw new Error("existing cores.json malformed, aborting");
    const older = olderThanPublished(id, { m: lm }, cur.cores.find(x => x.name === id));
    if (older) throw new Error("rejected, " + older);
  }
  const so = await unzipFirst(await zr.arrayBuffer());
  const file = id + P.suf;
  const entry = {
    name: id, file, abi: P.abi, bytes: so.length, sha256: await sha256(so),
    url: "https://github.com/" + R + "/releases/download/" + tag + "/" + file,
    systems: c.systems, commit: c.commit, commit_verified: false,
    source_url: BB + P.dir + id + P.suf + ".zip",
    license: c.license, build_date: lm, built_by: "libretro buildbot nightly " + P.label,
  };
  const byName = Object.fromEntries(cur.cores.map(x => [x.name, x]));
  await publishCore(e, rel, tag, byName, { file, so, entry });
  await issue(e, "cores update (android)", "Manual push of " + id + " into release '" + tag + "' at " + new Date().toISOString() + ". Source commit " + c.commit + " from buildbot index, unverified (source repo not publicly readable). sha256 " + entry.sha256 + ".");
  return entry;
}
async function checkAll(e) {
  const out = [];
  for (const pl of ["android", "windows"]) {
    try { out.push(await check(e, pl)); } catch (err) { out.push({ plat: pl, error: String(err && err.stack || err) }); }
  }
  return out;
}
export default {
  async scheduled(v, e, x) {
    x.waitUntil((async () => {
      let r;
      const pl = ["17 6 * * *", "17 12 * * *", "17 18 * * *"].includes(v.cron) ? ["android"] : v.cron === "27 6 * * *" ? ["windows"] : [Math.floor(v.scheduledTime / 300000) % 2 ? "windows" : "android"];
      try { r = []; for (const q of pl) { try { r.push(await check(e, q)); } catch (err) { r.push({ plat: q, error: String(err && err.stack || err) }); } } } catch (err) { r = { error: String(err && err.stack || err) }; }
      await e.STATE.put("last", JSON.stringify({ at: new Date().toISOString(), r }));
    })());
  },
  async fetch(req, e) {
    const u = new URL(req.url);
    if ((u.pathname === "/run" || u.pathname === "/push") && ["4182a7def3b55ea6fe8bbda01142bf4fcc14d9ea4d32a2f9f2d80049bbd5a889", "7260a9f7cdf73c4c0857a04dcad5ba48c100352536ca80b2e742d0a98993246b"].includes(await sha256(new TextEncoder().encode(u.searchParams.get("k") || "")))) {
      let r;
      try { const pp = u.searchParams.get("p"); if (u.pathname === "/push") { r = await pushManual(e, pp); } else { r = PLAT[pp] ? await check(e, pp) : await checkAll(e); } } catch (err) { r = { error: String(err && err.stack || err) }; }
      await e.STATE.put("last", JSON.stringify({ at: new Date().toISOString(), r }));
      return new Response(JSON.stringify(r), { headers: { "content-type": "application/json" } });
    }
    return new Response("core mirror watcher. Runs daily. guard=manifest-required-v2 order=oldest-first hold=pcsx_rearmed,ppsspp,play runs=3");
  },
};


