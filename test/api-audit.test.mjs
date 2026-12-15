import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.mjs';
import { loadCatalog } from '../src/data-store.mjs';

test('named restricted events precede related callables before applying the combined limit', async () => {
  const { server } = await createServer({ runtimeDataPath: [] });
  const client = new Client({ name: 'restriction-priority', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(right);
    await client.connect(left);
    for (const channel of ['retail', 'forever']) {
      const { clientVersion: version } = (await loadCatalog(undefined, { channel })).entry();
      const names = async (query, limit, kind) => {
        const result = await client.callTool({ name: 'search_restrictions', arguments: { channel, version, query, limit, kind } });
        assert.ok(!result.isError, result.content[0]?.text);
        return [...result.content[0].text.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading);
      };
      for (const [query, event] of [[' UnitAura ', 'UNIT_AURA'], ['readycheck', 'READY_CHECK']]) {
        const related = await names(query, 1, 'function');
        assert.equal(related.length, 1);
        assert.deepEqual(await names(query, 1), [event]);
        assert.deepEqual(await names(query, 2), [event, ...related]);
      }
      assert.deepEqual(await names('UnitHealth', 1), ['UnitHealth']);
    }
  } finally {
    await client.close();
    await server.close();
  }
});
