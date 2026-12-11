export function syncEntry({action, source, before, incoming = [], after = before, error = '', warnings = []}) {
  const previous = new Map(before.map(row => [row.tweet_id, row]));
  return {
    time: new Date().toISOString(), action, source,
    status: error ? 'error' : 'success',
    received: error ? null : new Set(incoming.map(row => row.tweet_id)).size,
    added: error ? null : after.filter(row => !previous.has(row.tweet_id)).length,
    updated: error ? null : after.filter(row => {
      const old = previous.get(row.tweet_id);
      return old && old !== row && JSON.stringify(old) !== JSON.stringify(row);
    }).length,
    total: after.length, error, warnings,
  };
}

export function prependHistory(history, entry) {
  return [entry, ...history].slice(0, 500);
}
