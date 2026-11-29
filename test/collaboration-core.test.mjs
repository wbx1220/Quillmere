import assert from 'node:assert/strict';
import test from 'node:test';
import TextOperation from 'ot/lib/text-operation.js';
import { Collaboration } from '../collaboration.mjs';

const project = 'test-project';
const path = 'chapters/讨论.tex';
function setup(initial, options = {}) {
  const files = new Map([[path, initial]]);
  const events = [];
  const collaboration = new Collaboration({
    read: async (_, name) => files.get(name),
    write: async (_, name, content) => files.set(name, content),
    onCommit: (_, name, entry) => events.push({ name, entry }),
    ...options,
  });
  return {
    files, events,
    get: since => collaboration.get(project, path, since),
    submit: (base, clientId, sequence, operation) => collaboration.submit(project, path, {
      epoch: base.epoch, revision: base.revision, clientId, sequence, operation,
    }),
  };
}

test('clients editing the same position converge on durable text in committed order', async () => {
  const { get, submit, files, events } = setup('a😀b');
  const base = await get();
  await submit(base, 'A', 1, [3, '甲', 1]);
  const reply = await submit(base, 'B', 1, [3, '乙', 1]);
  assert.equal(files.get(path), 'a😀甲乙b');
  assert.deepEqual(events.map(event => event.entry.epoch), [base.epoch, base.epoch]);
  assert.deepEqual(reply.operations.map(op => op.revision), [1, 2]);
  let applied = base.content;
  for (const entry of reply.operations) applied = TextOperation.fromJSON(entry.operation).apply(applied);
  assert.equal(applied, files.get(path));
  assert.deepEqual(await get(base), reply);
  assert.deepEqual((await get(reply)).operations, []);
});

test('concurrent deletion preserves newly inserted text inside the deleted range', async () => {
  for (const deleteFirst of [true, false]) {
    const { get, submit, files } = setup('abcdef');
    const base = await get();
    const edits = [[2, -2, 2], [3, '!', 3]];
    if (!deleteFirst) edits.reverse();
    await submit(base, 'first', 1, edits[0]);
    await submit(base, 'second', 1, edits[1]);
    assert.equal(files.get(path), 'ab!ef');
  }
});

test('a lost submit response can be retried, including subsequent edits from a peer', async () => {
  const { get, submit, files, events } = setup('');
  const base = await get();
  const first = await submit(base, 'a', 1, ['first']);
  await submit(first, 'b', 1, [5, ' second']);
  assert.deepEqual(await submit(base, 'a', 1, ['first']), await get(base));
  assert.equal(files.get(path), 'first second');
  assert.equal(events.length, 2);
  await assert.rejects(submit(base, 'a', 1, ['different']), error =>
    error.status === 409 && error.snapshot.content === 'first second');
});

test('expired history, changed disk contents and restarted sessions give the current snapshot', async () => {
  const { get, submit, files } = setup('x', { maxHistory: 1 });
  const old = await get();
  const first = await submit(old, 'a', 1, [1, 'A']);
  await submit(first, 'b', 1, [2, 'B']);
  const current = await get(old);
  assert.deepEqual(current, { epoch: old.epoch, revision: 2, content: 'xAB' });
  await assert.rejects(submit(old, 'c', 1, ['lost ', 1]), error => error.status === 409);
  files.set(path, 'updated on disk');
  const replaced = await get(current);
  assert.notEqual(replaced.epoch, old.epoch);
  assert.equal(replaced.content, 'updated on disk');
  await assert.rejects(submit(current, 'c', 2, [3, '!']), error =>
    error.status === 409 && error.snapshot.epoch === replaced.epoch);
  const restarted = setup(files.get(path));
  await assert.rejects(restarted.submit(replaced, 'c', 3, [15, '!']), error =>
    error.status === 409 && error.snapshot.content === replaced.content);
  assert.equal(files.get(path), 'updated on disk');
});

test('failed persistence does not advance the revision, consume the token or publish', async () => {
  let stored = 'abc', fail = true;
  const { get, submit, events } = setup(stored, {
    read: async () => stored,
    write: async (_, _path, content) => {
      if (fail) throw new Error('write failed');
      stored = content;
    },
  });
  const base = await get();
  await assert.rejects(submit(base, 'a', 1, [3, '!']), /write failed/);
  assert.equal((await get()).revision, 0);
  assert.equal(events.length, 0);
  fail = false;
  assert.equal((await submit(base, 'a', 1, [3, '!'])).revision, 1);
  assert.equal(stored, 'abc!');
  assert.equal(events.length, 1);
});

test('incompatible operations and invalid or oversized UTF-8 results leave the file intact', async () => {
  const { get, submit, files, events } = setup('😀');
  const base = await get();
  await assert.rejects(submit(base, 'a', 1, [1]), error => error.status === 409);
  await assert.rejects(submit(base, 'a', 1, [-1, 1]), error => error.status === 409);
  await assert.rejects(submit(base, 'a', 1, [2, '\0']), error => error.status === 400);
  await assert.rejects(submit(base, 'a', 1, [2, 'a'.repeat(4 * 1024 * 1024)]), error => error.status === 413);
  assert.equal(files.get(path), '😀');
  assert.equal(events.length, 0);
});
