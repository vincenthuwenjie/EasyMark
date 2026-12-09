export function syncEntry({action, source, before, incoming = [], after = before, error = '', warnings = []}) {
  const previousIds = new Set(before.map(row => row.tweet_id));
  return {
    time: new Date().toISOString(), action, source,
    status: error ? 'error' : 'success',
    received: error ? null : new Set(incoming.map(row => row.tweet_id)).size,
    added: error ? null : after.filter(row => !previousIds.has(row.tweet_id)).length,
    total: after.length, error, warnings,
  };
}

export function prependHistory(history, entry) {
  return [entry, ...history].slice(0, 500);
}
