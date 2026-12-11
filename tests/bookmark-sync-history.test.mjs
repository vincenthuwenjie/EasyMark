import test from 'node:test';
import assert from 'node:assert/strict';
import {syncEntry, prependHistory} from '../extension/sync-history.js';

test('sync counts unique incoming IDs and distinguishes additions from duplicate refreshes', () => {
  const before = [{tweet_id:'1'}];
  const incoming = [{tweet_id:'1'},{tweet_id:'2'},{tweet_id:'2'}];
  const after = [{tweet_id:'1'},{tweet_id:'2'}];
  const entry = syncEntry({action:'手动更新', source:'archive.jsonl', before, incoming, after});
  assert.equal(entry.received,2); assert.equal(entry.added,1); assert.equal(entry.total,2);
  assert.equal(entry.source,'archive.jsonl'); assert.equal(entry.status,'success');
  const again = syncEntry({action:'自动更新',before:after,incoming,after});
  assert.equal(again.added,0);
});
test('failed permission/read/import keeps counts unknown and existing total intact', () => {
  const entry = syncEntry({action:'自动更新',source:'archive.jsonl', before:[{tweet_id:'1'}],error:'permission denied'});
  assert.equal(entry.status,'error'); assert.equal(entry.received,null); assert.equal(entry.added,null);
  assert.equal(entry.total,1); assert.equal(entry.error,'permission denied');
});
test('history keeps latest 500 actual events without modifying old records', () => {
  const history = Array.from({length:500},(_,i)=>({id:i}));
  const entry = {id:'new'};
  const next = prependHistory(history,entry);
  assert.equal(next.length,500); assert.equal(next[0],entry); assert.equal(next.at(-1).id,498);
  assert.equal(history[0].id,0); assert.equal(history.length,500);
});

test('changed existing posts count separately from new or identical posts', () => {
  const before = [{tweet_id:'1', text:'a'}, {tweet_id:'2', text:'b'}];
  const after = [{...before[0]}, {...before[1], translation:'乙'}, {tweet_id:'3', text:'c'}];
  const entry = syncEntry({before, incoming:after, after});
  assert.equal(entry.updated,1);
  assert.equal(entry.added,1);
});
