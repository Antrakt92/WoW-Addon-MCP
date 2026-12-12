import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.mjs';

const guide = await readFile(new URL('../docs/TECHNICAL_GUIDE.md', import.meta.url), 'utf8');

test('the technical guide covers the default server and its two-channel lookup works', async (t) => {
  const { server, catalogs } = await createServer({ runtimeDataPath: [] });
  const client = new Client({ name: 'guide-test', version: '1' });
  const [consumer, provider] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(provider);
    await client.connect(consumer);
    await t.test('the tool index matches the advertised names', async () => {
      const { tools } = await client.listTools();
      const table = guide.split('The server exposes these tools:')[1]?.trim().split(/\r?\n\r?\n/)[0];
      assert.ok(table, 'missing tool index');
      const names = [...table.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]);
      assert.deepEqual(names.sort(), tools.map((tool) => tool.name).sort());
    });
    await t.test('the example resolves the current catalog in each channel', async () => {
      const examples = [...guide.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map((match) => JSON.parse(match[1]));
      const request = examples.find((example) => Array.isArray(example.targets));
      assert.ok(request, 'missing batch example');
      const reply = await client.callTool({ name: 'lookup_apis', arguments: request });
      assert.ok(!reply.isError, reply.content[0]?.text);
      const { targets } = reply.structuredContent;
      assert.deepEqual(targets.map((target) => target.channel).sort(), ['forever', 'retail']);
      for (const target of targets) {
        const entry = catalogs.get(target.channel).entry();
        assert.equal(target.clientVersion, entry.clientVersion);
        assert.equal(target.commit, entry.commit);
        assert.deepEqual(target.results.map((item) => item.name), request.names);
        for (const result of target.results) {
          assert.equal(result.status, 'found', result.name);
          assert.ok(result.matches.length > 0, result.name);
        }
      }
    });
  } finally {
    await client.close();
    await server.close();
  }
});
