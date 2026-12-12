import test from 'node:test';
import assert from 'node:assert/strict';
import { publishCore, publishManifest, sha256 } from '../worker.js';

const tag = 'cores-android';
const mk = async (name) => {
  const file = 'lib' + name + '_libretro_android.so';
  const so = Uint8Array.of(name.length, 2, 3);
  return { file, so, entry: { name, file, url: 'https://github.com/ZamanGame/zamangames-releases/releases/download/' + tag + '/' + file, bytes: so.length, sha256: await sha256(so) } };
};
const prior = { name: 'other', file: 'libother.so' };
const mf = { id: 15, name: 'cores.json' };

function mock(t, assets, { failManifest = false } = {}) {
  const posted = [], live = new Map(assets.map(x => [x.id, x.name]));
  let manifest, seq = 100;
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const u = new URL(address);
    const id = Number(u.pathname.split('/').at(-1));
    if (init.method === 'POST') {
      const name = u.searchParams.get('name');
      posted.push(name);
      if (name === 'cores.json.new') {
        if (failManifest) return new Response(null, { status: 503 });
        manifest = JSON.parse(new TextDecoder().decode(init.body));
      }
      const n = seq++; live.set(n, name);
      return Response.json({ id: n, size: init.body.length, digest: 'sha256:' + await sha256(init.body) });
    }
    if (init.method === 'PATCH') { live.set(id, JSON.parse(init.body).name); return new Response(); }
    if (init.method === 'DELETE') { live.delete(id); return new Response(null, { status: 204 }); }
    throw new Error('unexpected request');
  });
  return { posted, live, manifest: () => manifest };
}

test('staging two cores writes no manifest, and one write publishes both', async t => {
  const a = await mk('alpha'), b = await mk('beta');
  const m = mock(t, [mf]);
  const byName = { other: prior };
  await publishCore({}, { id: 1, assets: [mf] }, tag, byName, a, true);
  await publishCore({}, { id: 1, assets: [mf] }, tag, byName, b, true);
  assert.deepEqual(m.posted.filter(n => n === 'cores.json.new'), [], 'no manifest write while staging');
  assert.deepEqual(byName, { other: prior, alpha: a.entry, beta: b.entry });
  await publishManifest({}, { id: 1, assets: [mf] }, byName);
  assert.deepEqual(m.posted.filter(n => n === 'cores.json.new'), ['cores.json.new'], 'exactly one manifest write');
  assert.deepEqual(m.manifest(), { schema: 1, cores: [prior, a.entry, b.entry] });
});

test('a failed manifest write leaves the staged binaries for the caller to undo', async t => {
  const a = await mk('alpha');
  const old = { id: 10, name: a.file };
  const m = mock(t, [old, mf], { failManifest: true });
  const byName = { other: prior };
  const st = await publishCore({}, { id: 1, assets: [old, mf] }, tag, byName, a, true);
  assert.equal(m.live.get(old.id), a.file + '.old', 'prior binary parked as backup');
  await assert.rejects(publishManifest({}, { id: 1, assets: [old, mf] }, byName), /upload cores.json 503/);
  assert.equal(m.live.get(old.id), a.file + '.old', 'nothing cleaned up before the caller decides');
  await st.binary.undo();
  assert.equal(m.live.get(old.id), a.file, 'undo restores the prior binary');
  assert.equal([...m.live.values()].filter(n => n === a.file).length, 1, 'one asset named after the core');
});
