import {parseImport} from './core.js';

// Remember the selected file, not a server URL or a copy of its old contents.
// Auto-refresh must never open a permission prompt without a user gesture.
async function archiveFile(handle, interactive) {
  let permission = await handle.queryPermission({mode: 'read'});
  if (permission !== 'granted' && interactive) permission = await handle.requestPermission({mode: 'read'});
  if (permission !== 'granted') throw new Error('请点击「从文件更新」重新允许读取归档文件。离线收藏仍可使用。');
  let file;
  try { file = await handle.getFile(); }
  catch (error) {
    if (error.name === 'NotFoundError') throw new Error('归档文件已移动或删除，请在「归档设置」中重新选择文件。');
    throw error;
  }
  return file;
}

export async function readArchive(handle, interactive = false) {
  const file = await archiveFile(handle, interactive);
  return parseImport(await file.text(), file.name);
}

// Compare content: exporters can replace a file without changing its size or timestamp.
export async function checkArchive(handle, interactive, previousDigest) {
  const file = await archiveFile(handle, interactive);
  const bytes = await file.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  if (!interactive && digest === previousDigest) return {digest};
  return {digest, incoming: parseImport(new TextDecoder().decode(bytes), file.name)};
}
