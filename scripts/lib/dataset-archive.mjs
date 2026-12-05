import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';

function encodeArchive(dataset) {
  const compressed = gzipSync(Buffer.from(`${JSON.stringify(dataset)}\n`), { level: 9, mtime: 0 });
  // Preserve the archive convention across Windows and Linux zlib builds.
  compressed[9] = 0x0a;
  return compressed;
}

export async function writeArchiveBytes(output, compressed) {
  await mkdir(path.dirname(output), { recursive: true });
  const temporary = `${output}.tmp`;
  const handle = await open(temporary, 'wx');
  const failures = [];
  await handle.writeFile(compressed).catch((error) => failures.push(error));
  await handle.close().catch((error) => failures.push(error));
  if (!failures.length) {
    await link(temporary, output).catch(async (error) => {
      if (error.code !== 'EEXIST') throw error;
      if (!(await readFile(output)).equals(compressed)) throw new Error(`Archive content conflicts at ${output}`, { cause: error });
    }).catch((error) => failures.push(error));
  }
  await unlink(temporary).catch((error) => {
    if (error.code !== 'ENOENT') {
      failures.push(new Error(`Could not remove temporary archive ${temporary}: ${error.message}`, { cause: error }));
    }
  });
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, failures.map((error) => error.message).join('; '));
  return compressed.length;
}

export async function prepareCatalogArchive({ output, previous, dataset, explicit, validatePath }) {
  const compressed = encodeArchive(dataset);
  const readExisting = async (candidate) => {
    await validatePath(candidate);
    return readFile(candidate).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
  };
  const preferred = !explicit && previous ? previous : output;
  const existing = await readExisting(preferred);
  if (!existing || existing.equals(compressed)) return { path: preferred, compressed, write: !existing };
  if (explicit) throw new Error(`Output archive already contains different data: ${preferred}. Choose a new --output path.`);

  // Keep the currently published manifest readable until the final manifest rename.
  const digest = createHash('sha256').update(compressed).digest('hex').slice(0, 20);
  const next = output.replace(/\.json\.gz$/, `-${digest}.json.gz`);
  const priorAttempt = await readExisting(next);
  if (priorAttempt && !priorAttempt.equals(compressed)) throw new Error(`Archive content conflicts at ${next}`);
  return { path: next, compressed, write: !priorAttempt };
}
