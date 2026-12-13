import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readArchive, checkArchive} from '../extension/file-source.js';
import {mergeRecords, parseImport} from '../extension/core.js';

function fileHandle(permission = 'granted', granted = 'granted') {
  let text = JSON.stringify({tweet_id: '1', text: 'first', captured_at: '2026-10-08'});
  const calls = [];
  return {name: 'bookmark_archive.jsonl', calls, setText(value) {text = value;},
    async queryPermission(options) {calls.push(['query', options.mode]); return permission;},
    async requestPermission(options) {calls.push(['request', options.mode]); return granted;},
    async getFile() {calls.push(['read']); return {name: this.name, text: async () => text};}};
}

test('reads a single-record JSONL file and preserves its source without any network', async () => {
  const handle = fileHandle();
  const result = await readArchive(handle);
  assert.equal(result.records[0].text, 'first');
  assert.equal(result.records[0].source, 'bookmark_archive.jsonl');
  assert.deepEqual(result.sources, ['bookmark_archive.jsonl']);
  assert.deepEqual(handle.calls, [['query', 'read'], ['read']]);
});
test('refresh gets a new file snapshot, including appended bookmarks', async () => {
  const handle = fileHandle();
  const first = await readArchive(handle);
  handle.setText(JSON.stringify({tweet_id:'1', text:'first'}) + '\n' + JSON.stringify({tweet_id:'2', text:'new'}));
  const second = await readArchive(handle);
  assert.equal(first.records.length, 1);
  assert.equal(second.records.length, 2);
});
test('automatic refresh never prompts when permission has expired', async () => {
  const handle = fileHandle('prompt');
  await assert.rejects(readArchive(handle), /从文件更新/);
  assert.deepEqual(handle.calls, [['query', 'read']]);
});
test('user refresh can request only read permission and handles denial', async () => {
  const allowed = fileHandle('prompt');
  assert.equal((await readArchive(allowed, true)).records.length, 1);
  assert.deepEqual(allowed.calls, [['query','read'], ['request','read'], ['read']]);
  const denied = fileHandle('prompt', 'denied');
  await assert.rejects(readArchive(denied, true), /离线收藏仍可使用/);
  assert.deepEqual(denied.calls, [['query','read'], ['request','read']]);
});
test('moved file gives a recovery instruction, partial writes do not replace the cache', async () => {
  const missing = fileHandle();
  missing.getFile = async () => {throw new DOMException('Missing', 'NotFoundError');};
  await assert.rejects(readArchive(missing), /重新选择文件/);
  const partial = fileHandle();
  const old = await readArchive(partial);
  partial.setText('{"tweet_id":"2","text":"unfinished');
  await assert.rejects(readArchive(partial), /无法解析/);
  assert.equal(old.records[0].tweet_id, '1');
});
test('switching from bridge data to direct file retains existing translations', () => {
  const old = parseImport(JSON.stringify([{tweet_id:'1', text:'hello', translation:'你好'}])).records;
  const incoming = parseImport(JSON.stringify([{tweet_id:'1', text:'hello'}])).records;
  assert.equal(mergeRecords(old, incoming)[0].translation, '你好');
});
test('archive remains local; extension needs no translation network permission', async () => {
  const root = new URL('../extension/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  assert.equal(manifest.version, '1.6.2');
  assert.deepEqual(manifest.permissions, ['nativeMessaging']);
  assert.deepEqual(manifest.host_permissions, []);
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none';/);
  for (const name of ['library.js','file-source.js','library.html']) {
    const source = await readFile(new URL(name, root), 'utf8');
    assert.doesNotMatch(source, /127\.0\.0\.1|localhost|\/api\/|\bfetch\(/);
  }
});

test('auto checks skip only identical bytes, manual checks always parse, and invalid changes can be retried', async () => {
  let text = '{"tweet_id":"1","text":"one"}';
  const handle = {queryPermission: async () => 'granted', getFile: async () => new File([text], 'archive.jsonl', {lastModified:1})};
  const first = await checkArchive(handle, true);
  assert.equal((await checkArchive(handle, false, first.digest)).incoming, undefined);
  assert.equal((await checkArchive(handle, true, first.digest)).incoming.records[0].text, 'one');
  text = text.replace('one','two');
  assert.equal((await checkArchive(handle, false, first.digest)).incoming.records[0].text, 'two');
  text = '{';
  await assert.rejects(checkArchive(handle, false, first.digest));
  text = '{"tweet_id":"2","text":"new"}';
  assert.equal((await checkArchive(handle, false, first.digest)).incoming.records[0].tweet_id, '2');
});
