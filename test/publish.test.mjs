import test from 'node:test';
import assert from 'node:assert/strict';
import { publishCore, sha256 } from '../worker.js';

const file = 'libexample_libretro_android.so';
const tag = 'cores-android';
const url = 'https://github.com/ZamanGame/zamangames-releases/releases/download/' + tag + '/' + file;
const so = Uint8Array.of(1, 2, 3);
const entry = { name: 'example', file, url, bytes: so.length, sha256: await sha256(so) };
const prior = { name: 'other', file: 'libother.so' };
const old = { id: 10, name: file };
const mf = { id: 15, name: 'cores.json' };

function mock(t, assets, { failManifest = false, deleteErrors = [] } = {}) {
  const calls = [], live = new Map(assets.map(x => [x.id, x.name]));
  let manifest, seq = 20;
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const u = new URL(address); const id = Number(u.pathname.split('/').at(-1));
    calls.push(init.method);
    if (init.method === 'POST') {
      const name = u.searchParams.get('name');
      if (name === 'cores.json.new') {
        if (failManifest) return new Response(null, { status: 503 });
        manifest = JSON.parse(new TextDecoder().decode(init.body));
      }
      const n = seq++; live.set(n, name);
      return Response.json({ id: n, size: init.body.length, digest: 'sha256:' + await sha256(init.body) });
    }
    if (init.method === 'PATCH') { live.set(id, JSON.parse(init.body).name); return new Response(); }
    if (init.method === 'DELETE') {
      if (id === old.id && deleteErrors.length) return new Response(null, { status: deleteErrors.shift() });
      live.delete(id); return new Response(null, { status: 204 });
    }
    throw new Error('unexpected request');
  });
  return { calls, live, manifest: () => manifest };
}

test('bad manifest candidate is rejected before any GitHub write', async t => {
  const m = mock(t, []);
  await assert.rejects(publishCore({}, { id: 1 }, tag, {}, { file, so, entry: { ...entry, file: 'wrong.so' } }), /core not registered/);
  assert.deepEqual(m.calls, []);
});

test('publishes the same candidate and preserves unrelated manifest entries', async t => {
  const m = mock(t, [old, mf]); const byName = { other: prior };
  await publishCore({}, { id: 1, assets: [old, mf] }, tag, byName, { file, so, entry });
  assert.deepEqual(m.manifest(), { schema: 1, cores: [prior, entry] });
  assert.deepEqual([...m.live.values()].sort(), ['cores.json', file].sort());
  assert.deepEqual(byName.example, entry);
});

test('a failed manifest write removes a new binary or restores the prior one', async t => {
  for (const assets of [[mf], [old, mf]]) await t.test(String(assets.length), async x => {
    const m = mock(x, assets, { failManifest: true }); const byName = { other: prior };
    await assert.rejects(publishCore({}, { id: 1, assets }, tag, byName, { file, so, entry }), /upload cores.json 503/);
    assert.deepEqual([...m.live].sort(), assets.map(x => [x.id, x.name]).sort());
    assert.equal(byName.example, undefined);
  });
});

test('does not re-upload identical binary; cleans known leftover after manifest update', async t => {
  const assets = [{ ...old, size: so.length, digest: 'sha256:' + entry.sha256 }, mf, { id: 17, name: file + '.old' }];
  const m = mock(t, assets);
  await publishCore({}, { id: 1, assets }, tag, {}, { file, so, entry });
  assert.equal(m.calls.filter(c => c === 'POST').length, 1);
  assert.equal(m.live.get(old.id), file);
  assert.equal(m.live.has(17), false);
});


test('retries transient backup deletion and does not roll back a committed publish', async t => {
  const assets = [old, mf]; const byName = {};
  const m = mock(t, assets, { deleteErrors: [503] });
  await publishCore({}, { id: 1, assets }, tag, byName, { file, so, entry });
  assert.equal(m.live.has(old.id), false);
  assert.deepEqual(byName.example, entry);
});

test('reports a hard backup deletion failure without rolling back the registered binary', async t => {
  const assets = [old, mf]; const byName = {};
  const m = mock(t, assets, { deleteErrors: [403] });
  await assert.rejects(publishCore({}, { id: 1, assets }, tag, byName, { file, so, entry }), /registered.*backup cleanup failed/);
  assert.equal(m.live.get(old.id), file + '.old');
  assert.ok([...m.live.values()].includes(file));
  assert.deepEqual(byName.example, entry);
});
