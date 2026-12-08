import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

async function main() {
  const { values, positionals } = parseArgs({
    options: { json: { type: 'boolean' } },
    allowPositionals: true,
  });
  if (positionals.length > 1) throw new Error('Provide at most one manifest path.');
  const input = path.resolve(positionals[0] ?? 'data/manifest.json');
  const { schemaVersion, channel, default: defaultVersion, versions } = JSON.parse(await readFile(input, 'utf8'));
  console.log(JSON.stringify({ schemaVersion, channel, default: defaultVersion, versions }, null, values.json ? 0 : 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
