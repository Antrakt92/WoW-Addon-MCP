import luaparse from 'luaparse';

function decodeLuaString(raw) {
  const longString = raw.match(/^\[(=*)\[([\s\S]*)\]\1\]$/);
  if (longString) return longString[2].replace(/\r\n|\n\r|\r/g, '\n').replace(/^\n/, '');

  const value = raw.slice(1, -1);
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '\\') {
      result += value[index];
      continue;
    }

    index += 1;
    const escape = value[index];
    const simple = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
    if (simple[escape]) result += simple[escape];
    else if (escape === '\n') result += '\n';
    else if (escape === '\r') {
      if (value[index + 1] === '\n') index += 1;
      result += '\n';
    } else if (escape === 'z') {
      while (/\s/.test(value[index + 1] ?? '')) index += 1;
    } else if (escape === 'x') {
      const hex = value.slice(index + 1, index + 3);
      result += String.fromCharCode(Number.parseInt(hex, 16));
      index += 2;
    } else if (/\d/.test(escape)) {
      const decimal = value.slice(index).match(/^\d{1,3}/)[0];
      result += String.fromCharCode(Number.parseInt(decimal, 10));
      index += decimal.length - 1;
    } else result += escape;
  }
  return result;
}

export function memberName(node) {
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression') {
    const base = memberName(node.base);
    const identifier = memberName(node.identifier);
    return base && identifier ? `${base}${node.indexer}${identifier}` : null;
  }
  if (node.type === 'IndexExpression') {
    const base = memberName(node.base);
    const index = evaluateNode(node.index);
    return base && index != null ? `${base}[${JSON.stringify(index)}]` : null;
  }
  return null;
}

const isLuaTruthy = (value) => value !== false && value !== null;

function evaluateBinary(operator, left, right) {
  switch (operator) {
    case '+': return left + right;
    case '-': return left - right;
    case '*': return left * right;
    case '/': return left / right;
    case '%': {
      const remainder = left % right;
      return (remainder < 0 && right > 0) || (remainder > 0 && right < 0)
        ? remainder + right
        : remainder;
    }
    case '^': return left ** right;
    case '..': return `${left}${right}`;
    default: return { expression: `${left} ${operator} ${right}` };
  }
}

export function evaluateNode(node) {
  if (!node) return null;

  switch (node.type) {
    case 'StringLiteral':
      return node.value ?? decodeLuaString(node.raw);
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return node.value;
    case 'NilLiteral':
      return null;
    case 'Identifier':
      return node.name;
    case 'MemberExpression':
    case 'IndexExpression':
      return memberName(node);
    case 'UnaryExpression': {
      const value = evaluateNode(node.argument);
      if (node.operator === '-' && typeof value === 'number') return -value;
      if (node.operator === '+' && typeof value === 'number') return value;
      if (node.operator === 'not') return !isLuaTruthy(value);
      return { expression: `${node.operator}${value}` };
    }
    case 'LogicalExpression': {
      const left = evaluateNode(node.left);
      if (isLuaTruthy(left) === (node.operator === 'and')) return evaluateNode(node.right);
      return left;
    }
    case 'BinaryExpression':
      return evaluateBinary(node.operator, evaluateNode(node.left), evaluateNode(node.right));
    case 'TableConstructorExpression': {
      const hasNamedFields = node.fields.some((field) => field.type !== 'TableValue');
      if (!hasNamedFields) {
        return node.fields.map((field) => evaluateNode(field.value));
      }

      const result = {};
      let arrayIndex = 1;
      for (const field of node.fields) {
        if (field.type === 'TableValue') {
          result[arrayIndex] = evaluateNode(field.value);
          arrayIndex += 1;
        } else if (field.type === 'TableKeyString') {
          result[field.key.name] = evaluateNode(field.value);
        } else if (field.type === 'TableKey') {
          result[String(evaluateNode(field.key))] = evaluateNode(field.value);
        }
      }
      return result;
    }
    default:
      return { unsupportedNode: node.type };
  }
}

function parse(source, filename) {
  try {
    return luaparse.parse(source, {
      comments: false,
      locations: false,
      luaVersion: '5.1',
      ranges: false,
      scope: false,
    });
  } catch (error) {
    error.message = `${filename}: ${error.message}`;
    throw error;
  }
}

export function parseLuaSource(source, filename = '<source>') {
  try {
    return luaparse.parse(normalizeSourceEscapes(source.replace(/^\uFEFF/, '')), {
      comments: false, locations: true, scope: true, luaVersion: '5.2',
    });
  } catch (error) {
    error.message = `${filename}: ${error.message}`;
    throw error;
  }
}

// WoW accepts Lua 5.1 string escapes alongside newer statement syntax.
// Normalize unknown short-string escapes without touching comments or long strings.
export function normalizeSourceEscapes(source) {
  let result = '';
  for (let index = 0; index < source.length;) {
    const comment = source.startsWith('--', index);
    const start = index + (comment ? 2 : 0);
    const long = /^\[(=*)\[/.exec(source.slice(start));
    if (long) {
      const close = ']' + long[1] + ']';
      const end = source.indexOf(close, start + long[0].length);
      const next = end < 0 ? source.length : end + close.length;
      result += source.slice(index, next);
      index = next;
    } else if (comment) {
      const end = source.indexOf('\n', index);
      const next = end < 0 ? source.length : end;
      result += source.slice(index, next);
      index = next;
    } else if (source[index] === '"' || source[index] === "'") {
      const quote = source[index++];
      result += quote;
      while (index < source.length) {
        const character = source[index++];
        if (character === '\\' && index < source.length) {
          const escaped = source[index++];
          if (/[abfnrtv\\'"\r\n0-9xz]/.test(escaped)) result += '\\';
          result += escaped;
        } else {
          result += character;
          if (character === quote) break;
        }
      }
    } else {
      result += source[index++];
    }
  }
  return result;
}

export function parseLuaDocumentationSource(source, filename = '<source>') {
  source = source.replace(/^\uFEFF/, '');
  let ast;
  try {
    ast = parse(source, filename);
  } catch (error) {
    // Some historical constant values are C-style casts of identifiers. Only
    // normalize tokens in value positions after the ordinary Lua parse fails.
    luaparse.parse(source, { wait: true, ranges: true, luaVersion: '5.1' });
    const { EOF, Identifier, Punctuator } = luaparse.tokenTypes;
    const tokens = [];
    try {
      for (let token = luaparse.lex(); token.type !== EOF; token = luaparse.lex()) tokens.push(token);
    } catch {
      throw error;
    }
    let normalized = '';
    let offset = 0;
    for (let index = 1; index + 3 < tokens.length; index += 1) {
      const [previous, open, type, close, value] = tokens.slice(index - 1, index + 4);
      if (previous.type !== Punctuator || !['=', '{', ',', ';'].includes(previous.value)
        || open.type !== Punctuator || open.value !== '(' || type.type !== Identifier
        || close.type !== Punctuator || close.value !== ')' || value.type !== Identifier
        || close.range[1] !== value.range[0]) continue;
      normalized += source.slice(offset, open.range[0]);
      offset = close.range[1];
      index += 2;
    }
    if (!offset) throw error;
    ast = parse(normalized + source.slice(offset), filename);
  }
  const candidates = [];

  for (const statement of ast.body) {
    if (statement.type !== 'LocalStatement') continue;
    for (let index = 0; index < statement.variables.length; index += 1) {
      const value = evaluateNode(statement.init[index]);
      const isDocumentationTable = value && typeof value === 'object' && !Array.isArray(value)
        && ['Functions', 'Events', 'Tables'].some((key) => Array.isArray(value[key]));
      if (isDocumentationTable) {
        candidates.push({ Name: statement.variables[index]?.name, Type: 'Constants', ...value });
      }
    }
  }

  if (candidates.length !== 1) {
    throw new Error(`${filename}: expected exactly one documentation table, found ${candidates.length}`);
  }

  return candidates[0];
}

function walk(node, visitor) {
  if (!node || typeof node !== 'object') return;
  visitor(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visitor);
    } else if (value && typeof value === 'object') {
      walk(value, visitor);
    }
  }
}

export function parseLuaMixinsSource(source, filename = '<source>') {
  const ast = parseLuaSource(source, filename);
  const methods = [];
  const inheritance = [];

  walk(ast, (node) => {
    if (node.type === 'FunctionDeclaration' && node.identifier?.type === 'MemberExpression' && node.identifier.indexer === ':') {
      const owner = memberName(node.identifier.base);
      const name = memberName(node.identifier.identifier);
      if (owner && name) {
        methods.push({
          owner,
          name,
          arguments: node.parameters
            .filter((parameter) => parameter.type === 'Identifier')
            .map((parameter) => ({ Name: parameter.name, Type: 'unknown', Nilable: false })),
        });
      }
    }

    if (node.type !== 'AssignmentStatement') return;
    for (let index = 0; index < node.variables.length; index += 1) {
      const target = memberName(node.variables[index]);
      const value = node.init[index];
      if (!target || value?.type !== 'CallExpression' || memberName(value.base) !== 'CreateFromMixins') continue;
      inheritance.push({
        target,
        parents: value.arguments.map(memberName).filter(Boolean),
      });
    }
  });

  return { methods, inheritance };
}
