import process from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const [name, ...existingArgs] = args.filter(arg => arg !== '--hash');
// Blank entries are skipped, as the Worker skips them; a malformed non-empty one is refused.
const existing = existingArgs.flatMap(arg => arg.split(/[\n,]/).map(entry => entry.trim()).filter(Boolean));
if (!name || !/^[a-z0-9-]{1,32}$/.test(name) || existing.some(entry => !/^[a-z0-9-]{1,32}:[a-f0-9]{64}$/.test(entry))) {
  console.error('Usage: node scripts/new-api-key.mjs <name> [--hash] [existing-name:hash ...]');
  process.exitCode = 1;
} else {
  let key;
  if (args.includes('--hash')) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    key = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
    if (!key || /[^\x21-\x7e]/.test(key)) {
      console.error('Supply one non-empty key on stdin. Use printable ASCII without spaces.');
      process.exitCode = 1;
    }
  } else {
    key = randomBytes(32).toString('base64url');
  }
  if (!process.exitCode) {
    const retained = existing.filter(entry => !entry.startsWith(name + ':'));
    const digest = createHash('sha256').update(key).digest('hex');
    if (retained.some(entry => entry.split(':')[1] === digest)) {
      console.error('This credential is already registered under another name.');
      process.exit(1);
    }
    if (retained.length !== existing.length) console.error('Replaced the existing ' + name + ' entry.');
    console.log([...retained, name + ':' + digest].join(','));
    if (!args.includes('--hash')) {
      console.error('Key (shown once): ' + key);
      console.error('stdout holds only the secret line. Pipe it, do not paste it, from packages/api:');
      console.error('  node scripts/new-api-key.mjs ' + name + ' <existing name:hash entries> | npx wrangler secret put API_KEYS');
      console.error('Pass every existing entry, or the new secret revokes those keys.');
      console.error('Send the key by a one-time link with a passphrase sent another way, never plain email.');
    }
  }
}
