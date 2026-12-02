import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateNode, parseLuaDocumentationSource, parseLuaMixinsSource } from '../scripts/lib/lua-doc-parser.mjs';

test('parses generated documentation tables without executing Lua', () => {
  const result = parseLuaDocumentationSource(`
    local Example = {
      Name = "Example",
      Type = "System",
      Functions = {
        { Name = "GetValue", Type = "Function", Documentation = { "Unicode: café" }, SecretArguments = "NotAllowed" },
      },
      Events = {},
      Tables = {},
    }
    APIDocumentation:AddDocumentationTable(Example)
  `);

  assert.equal(result.Name, 'Example');
  assert.equal(result.Functions[0].Documentation[0], 'Unicode: café');
  assert.equal(result.Functions[0].SecretArguments, 'NotAllowed');
});

test('uses the local name for constants-only documentation tables', () => {
  const result = parseLuaDocumentationSource('local ExampleConstants = { Tables = {} }');
  assert.equal(result.Name, 'ExampleConstants');
  assert.equal(result.Type, 'Constants');
});

test('accepts C-style casts emitted in historical constants tables', () => {
  const result = parseLuaDocumentationSource(`
    local PetConstants = {
      Tables = {
        { Name = "PetConsts", Type = "Constants", Values = {
          { Name = "SLOT", Type = "number", Value = (int)MAX_PETS },
        } },
      },
      Documentation = { "Preserve the literal (int)MAX_PETS", [=[Preserve (int)MAX_PETS here too]=] },
    }
  `);
  assert.equal(result.Tables[0].Values[0].Value, 'MAX_PETS');
  assert.deepEqual(result.Documentation, ['Preserve the literal (int)MAX_PETS', 'Preserve (int)MAX_PETS here too']);
});

test('preserves cast-like examples in valid generated Lua and accepts a Windows UTF-8 BOM', () => {
  const source = '\uFEFF' + 'local Example = { Tables = {}, Documentation = { "Example (type)Name" } }';
  assert.deepEqual(parseLuaDocumentationSource(source).Documentation, ['Example (type)Name']);
});

test('normalizes Lua long-string newlines independently of checkout line endings', () => {
  for (const newline of ['\n', '\r\n', '\n\r', '\r']) {
    const source = `local Example = { Tables = {}, Documentation = {
      [=[${newline}First${newline}${newline}Last]=],
      [[First${newline}Last${newline}]],
    } }`;
    assert.deepEqual(parseLuaDocumentationSource(source).Documentation, ['First\n\nLast', 'First\nLast\n']);
  }
});

test('evaluates logical operators and signed modulo with Lua semantics', () => {
  const result = parseLuaDocumentationSource(`
    local Example = {
      Tables = {{
        Values = {
          0 and 5, 0 or 7, "" and 5, "" or 7, not 0, not "",
          false and 5, false or 7, nil and 5, nil or 7, not false, not nil,
          -3 % 5, 3 % -5, -3 % -5, 3 % 5,
        },
      }},
    }
  `);
  assert.deepEqual(result.Tables[0].Values, [
    5, 0, 5, '', false, false,
    false, 7, null, 7, true, true,
    2, -2, -3, 3,
  ]);
});

test('does not visit the unused operand of a Lua logical expression', () => {
  for (const [operator, left] of [
    ['or', { type: 'NumericLiteral', value: 0 }],
    ['and', { type: 'BooleanLiteral', value: false }],
  ]) {
    assert.equal(evaluateNode({
      type: 'LogicalExpression',
      operator,
      left,
      get right() {
        assert.fail('short-circuited operand was evaluated');
      },
    }), left.value);
  }
});

test('extracts public mixin methods and inheritance', () => {
  const result = parseLuaMixinsSource(`
    ChildMixin = CreateFromMixins(ParentMixin)
    function ChildMixin:SetUnit(unit, filter) end
    while true do break; end
  `);

  assert.deepEqual(result.inheritance, [{ target: 'ChildMixin', parents: ['ParentMixin'] }]);
  assert.deepEqual(result.methods[0], {
    owner: 'ChildMixin',
    name: 'SetUnit',
    arguments: [
      { Name: 'unit', Type: 'unknown', Nilable: false },
      { Name: 'filter', Type: 'unknown', Nilable: false },
    ],
  });
});
