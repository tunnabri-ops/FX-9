'use strict';
/*
 * FX-9 — a small, safe language with typed effects and value semantics.
 *
 * Every function declares the effects it may perform (!pure, !io, !fs,
 * !clock, !random). The checker infers the effects a function actually
 * uses and rejects the program when the two disagree, so a function
 * marked !pure provably cannot print, read a file, or roll dice.
 * There is no unsafe escape hatch: the word itself is rejected.
 *
 * Values are copied on binding, assignment, argument passing and
 * return, so mutating a list in one place never surprises another.
 *
 * Zero dependencies. Runs in Node.js and in the browser (global FX9).
 */

const VERSION = '1.0.0';
const EFFECTS = ['pure', 'io', 'fs', 'clock', 'random'];

class FxError extends Error {
  constructor(message, line, column) {
    super(line ? `${message} (line ${line}${column ? `, column ${column}` : ''})` : message);
    this.name = 'FxError';
    this.line = line || null;
    this.column = column || null;
  }
}

/* ------------------------------------------------------------------ */
/* Lexer                                                               */
/* ------------------------------------------------------------------ */

const KEYWORDS = new Set([
  'fn', 'let', 'mut', 'return', 'if', 'else', 'while', 'for', 'in',
  'true', 'false', 'and', 'or', 'not',
]);

function tokenize(source) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const col = () => i - lineStart + 1;

  while (i < source.length) {
    const ch = source[i];
    if (ch === '\n') { line++; i++; lineStart = i; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const startLine = line;
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') { line++; lineStart = i + 1; }
        i++;
      }
      if (i >= source.length) throw new FxError('Unterminated block comment', startLine);
      i += 2;
      continue;
    }

    const startCol = col();
    if (/[0-9]/.test(ch)) {
      let text = '';
      let isFloat = false;
      while (i < source.length && /[0-9_]/.test(source[i])) text += source[i++];
      if (source[i] === '.' && /[0-9]/.test(source[i + 1] || '')) {
        isFloat = true;
        text += source[i++];
        while (i < source.length && /[0-9]/.test(source[i])) text += source[i++];
      }
      tokens.push({
        type: 'number', value: Number(text.replace(/_/g, '')),
        isFloat, line, column: startCol,
      });
      continue;
    }
    if (ch === '"') {
      i++;
      let value = '';
      while (i < source.length && source[i] !== '"') {
        if (source[i] === '\n') throw new FxError('Unterminated string', line, startCol);
        if (source[i] === '\\') {
          const esc = source[++i];
          const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '0': '\0' };
          if (!(esc in map)) throw new FxError(`Unknown escape \\${esc}`, line, col());
          value += map[esc];
          i++;
        } else {
          value += source[i++];
        }
      }
      if (i >= source.length) throw new FxError('Unterminated string', line, startCol);
      i++;
      tokens.push({ type: 'string', value, line, column: startCol });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let text = '';
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) text += source[i++];
      if (text === 'unsafe') {
        throw new FxError('FX-9 has no unsafe: every effect must be declared and checked', line, startCol);
      }
      tokens.push({
        type: KEYWORDS.has(text) ? 'keyword' : 'ident',
        value: text, line, column: startCol,
      });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (['->', '==', '!=', '<=', '>='].includes(two)) {
      tokens.push({ type: 'punct', value: two, line, column: startCol });
      i += 2;
      continue;
    }
    if ('(){}[],;:=<>+-*/%!'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch, line, column: startCol });
      i++;
      continue;
    }
    throw new FxError(`Unexpected character ${JSON.stringify(ch)}`, line, startCol);
  }
  tokens.push({ type: 'eof', value: '', line, column: col() });
  return tokens;
}

/* ------------------------------------------------------------------ */
/* Parser                                                              */
/* ------------------------------------------------------------------ */

function parse(source) {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const at = (value) => peek().value === value
    && (peek().type === 'punct' || peek().type === 'keyword');
  const fail = (msg, tok) => {
    const t = tok || peek();
    throw new FxError(`${msg}, found ${t.type === 'eof' ? 'end of input' : JSON.stringify(t.value)}`, t.line, t.column);
  };
  const expect = (value) => {
    if (!at(value)) fail(`Expected ${JSON.stringify(value)}`);
    return next();
  };
  const expectIdent = (what) => {
    const t = peek();
    if (t.type !== 'ident') fail(`Expected ${what || 'a name'}`);
    return next();
  };

  function parseType() {
    const t = expectIdent('a type name');
    if (t.value === 'list') {
      expect('<');
      const inner = parseType();
      expect('>');
      return `list<${inner}>`;
    }
    if (!['int', 'float', 'bool', 'string', 'void'].includes(t.value)) {
      throw new FxError(`Unknown type ${JSON.stringify(t.value)} (use int, float, bool, string, void, list<T>)`, t.line, t.column);
    }
    return t.value;
  }

  function parseBlock() {
    const open = expect('{');
    const body = [];
    while (!at('}')) {
      if (peek().type === 'eof') fail('Expected "}"');
      body.push(parseStatement());
    }
    expect('}');
    return { kind: 'block', body, line: open.line };
  }

  function parseStatement() {
    const t = peek();
    if (at('let') || at('mut')) {
      next();
      const name = expectIdent('a variable name');
      let annotation = null;
      if (at(':')) { next(); annotation = parseType(); }
      expect('=');
      const value = parseExpr();
      expect(';');
      return { kind: 'let', name: name.value, mutable: t.value === 'mut', annotation, value, line: t.line };
    }
    if (at('return')) {
      next();
      const value = at(';') ? null : parseExpr();
      expect(';');
      return { kind: 'return', value, line: t.line };
    }
    if (at('if')) {
      next();
      expect('(');
      const cond = parseExpr();
      expect(')');
      const then = parseBlock();
      let otherwise = null;
      if (at('else')) { next(); otherwise = parseBlock(); }
      return { kind: 'if', cond, then, otherwise, line: t.line };
    }
    if (at('while')) {
      next();
      expect('(');
      const cond = parseExpr();
      expect(')');
      return { kind: 'while', cond, body: parseBlock(), line: t.line };
    }
    if (at('for')) {
      next();
      const name = expectIdent('a loop variable');
      if (!at('in')) fail('Expected "in"');
      next();
      const iterable = parseExpr();
      return { kind: 'for', name: name.value, iterable, body: parseBlock(), line: t.line };
    }
    if (at('{')) return parseBlock();
    // Assignment: name = expr;  or  name[index] = expr;
    if (t.type === 'ident' && tokens[pos + 1] && tokens[pos + 1].value === '=') {
      next(); next();
      const value = parseExpr();
      expect(';');
      return { kind: 'assign', name: t.value, value, line: t.line };
    }
    if (t.type === 'ident' && tokens[pos + 1] && tokens[pos + 1].value === '[') {
      // Look ahead for the matching ] followed by = without consuming on failure.
      let depth = 0;
      let j = pos + 1;
      let isAssign = false;
      while (j < tokens.length) {
        if (tokens[j].value === '[') depth++;
        if (tokens[j].value === ']') {
          depth--;
          if (depth === 0) { isAssign = tokens[j + 1] && tokens[j + 1].value === '='; break; }
        }
        j++;
      }
      if (isAssign) {
        next(); next();
        const index = parseExpr();
        expect(']');
        expect('=');
        const value = parseExpr();
        expect(';');
        return { kind: 'indexAssign', name: t.value, index, value, line: t.line };
      }
    }
    const expr = parseExpr();
    expect(';');
    return { kind: 'expr', expr, line: t.line };
  }

  function parseExpr() { return parseOr(); }
  function binaryLevel(parseOperand, ops) {
    let left = parseOperand();
    while (ops.includes(peek().value)
      && (peek().type === 'punct' || peek().type === 'keyword')) {
      const op = next();
      const right = parseOperand();
      left = { kind: 'binary', op: op.value, left, right, line: op.line };
    }
    return left;
  }
  const parseOr = () => binaryLevel(parseAnd, ['or']);
  const parseAnd = () => binaryLevel(parseEquality, ['and']);
  const parseEquality = () => binaryLevel(parseComparison, ['==', '!=']);
  const parseComparison = () => binaryLevel(parseAdditive, ['<', '<=', '>', '>=']);
  const parseAdditive = () => binaryLevel(parseMultiplicative, ['+', '-']);
  const parseMultiplicative = () => binaryLevel(parseUnary, ['*', '/', '%']);

  function parseUnary() {
    const t = peek();
    if (at('-') || at('not') || at('!')) {
      next();
      return { kind: 'unary', op: t.value === '!' ? 'not' : t.value, operand: parseUnary(), line: t.line };
    }
    return parsePostfix();
  }

  function parsePostfix() {
    let expr = parsePrimary();
    for (;;) {
      if (at('(')) {
        if (expr.kind !== 'ident') fail('Only a named function can be called');
        next();
        const args = [];
        if (!at(')')) {
          args.push(parseExpr());
          while (at(',')) { next(); args.push(parseExpr()); }
        }
        expect(')');
        expr = { kind: 'call', name: expr.name, args, line: expr.line };
      } else if (at('[')) {
        const open = next();
        const index = parseExpr();
        expect(']');
        expr = { kind: 'index', target: expr, index, line: open.line };
      } else {
        return expr;
      }
    }
  }

  function parsePrimary() {
    const t = peek();
    if (t.type === 'number') { next(); return { kind: 'number', value: t.value, isFloat: t.isFloat, line: t.line }; }
    if (t.type === 'string') { next(); return { kind: 'string', value: t.value, line: t.line }; }
    if (at('true') || at('false')) { next(); return { kind: 'bool', value: t.value === 'true', line: t.line }; }
    if (t.type === 'ident') { next(); return { kind: 'ident', name: t.value, line: t.line }; }
    if (at('(')) {
      next();
      const inner = parseExpr();
      expect(')');
      return inner;
    }
    if (at('[')) {
      next();
      const items = [];
      if (!at(']')) {
        items.push(parseExpr());
        while (at(',')) { next(); items.push(parseExpr()); }
      }
      expect(']');
      return { kind: 'list', items, line: t.line };
    }
    fail('Expected an expression');
    return null; // unreachable
  }

  function parseFunction() {
    const start = expect('fn');
    const name = expectIdent('a function name');
    expect('(');
    const params = [];
    if (!at(')')) {
      for (;;) {
        const p = expectIdent('a parameter name');
        expect(':');
        params.push({ name: p.value, type: parseType() });
        if (!at(',')) break;
        next();
      }
    }
    expect(')');
    let returnType = 'void';
    if (at('->')) { next(); returnType = parseType(); }
    let effects = ['pure'];
    if (at('!')) {
      next();
      effects = [expectIdent('an effect name').value];
      while (at(',')) {
        next();
        if (at('!')) next();
        effects.push(expectIdent('an effect name').value);
      }
    }
    const body = parseBlock();
    return { kind: 'fn', name: name.value, params, returnType, effects, body, line: start.line };
  }

  const functions = [];
  while (peek().type !== 'eof') functions.push(parseFunction());
  if (functions.length === 0) throw new FxError('A program is one or more fn declarations', 1, 1);
  return { kind: 'program', functions };
}

/* ------------------------------------------------------------------ */
/* Checker: types + effects                                            */
/* ------------------------------------------------------------------ */

const BUILTINS = {
  print: { params: ['any'], returns: 'void', effects: ['io'] },
  len: { params: ['any'], returns: 'int', effects: [] },
  push: { params: ['any', 'any'], returns: 'any', effects: [] },
  str: { params: ['any'], returns: 'string', effects: [] },
  range: { params: ['int'], returns: 'list<int>', effects: [] },
  assert: { params: ['bool', 'string'], returns: 'void', effects: [], minArgs: 1 },
  now: { params: [], returns: 'int', effects: ['clock'] },
  randint: { params: ['int', 'int'], returns: 'int', effects: ['random'] },
  read_file: { params: ['string'], returns: 'string', effects: ['fs'] },
  write_file: { params: ['string', 'string'], returns: 'void', effects: ['fs'] },
};

const isNumeric = (t) => t === 'int' || t === 'float';
const isList = (t) => typeof t === 'string' && t.startsWith('list<');
const listInner = (t) => t.slice(5, -1);

function typeMatches(expected, actual) {
  if (expected === 'any' || actual === 'any' || actual === 'unknown') return true;
  if (expected === actual) return true;
  if (expected === 'float' && actual === 'int') return true;
  if (isList(expected) && isList(actual)) return typeMatches(listInner(expected), listInner(actual));
  return false;
}

function check(source) {
  let program;
  try {
    program = typeof source === 'string' ? parse(source) : source;
  } catch (err) {
    return { ok: false, errors: [{ message: err.message, line: err.line }], functions: [] };
  }

  const errors = [];
  const err = (message, line) => errors.push({ message, line: line || null });
  const fnTable = new Map();

  for (const fn of program.functions) {
    if (fnTable.has(fn.name)) err(`Duplicate function ${fn.name}`, fn.line);
    if (BUILTINS[fn.name]) err(`${fn.name} is a built-in and cannot be redefined`, fn.line);
    fnTable.set(fn.name, fn);
    for (const effect of fn.effects) {
      if (!EFFECTS.includes(effect)) {
        err(`Unknown effect !${effect} in ${fn.name} (use ${EFFECTS.join(', ')})`, fn.line);
      }
    }
    if (fn.effects.includes('pure') && fn.effects.length > 1) {
      err(`${fn.name} cannot be both !pure and effectful`, fn.line);
    }
    const seen = new Set();
    for (const p of fn.params) {
      if (seen.has(p.name)) err(`Duplicate parameter ${p.name} in ${fn.name}`, fn.line);
      seen.add(p.name);
    }
  }

  const summaries = [];

  for (const fn of program.functions) {
    const inferred = new Set();
    const scopes = [new Map(fn.params.map((p) => [p.name, { type: p.type, mutable: false }]))];
    const lookup = (name) => {
      for (let s = scopes.length - 1; s >= 0; s--) {
        if (scopes[s].has(name)) return scopes[s].get(name);
      }
      return null;
    };

    function exprType(node) {
      switch (node.kind) {
        case 'number': return node.isFloat ? 'float' : 'int';
        case 'string': return 'string';
        case 'bool': return 'bool';
        case 'ident': {
          const binding = lookup(node.name);
          if (!binding) { err(`Undefined name ${node.name}`, node.line); return 'unknown'; }
          return binding.type;
        }
        case 'list': {
          if (node.items.length === 0) return 'list<any>';
          const first = exprType(node.items[0]);
          for (const item of node.items.slice(1)) {
            const t = exprType(item);
            if (!typeMatches(first, t) && !typeMatches(t, first)) {
              err(`List items must share one type, found ${first} and ${t}`, item.line);
            }
          }
          return `list<${first}>`;
        }
        case 'index': {
          const target = exprType(node.target);
          const index = exprType(node.index);
          if (index !== 'int' && index !== 'unknown') err(`Index must be int, found ${index}`, node.line);
          if (target === 'string') return 'string';
          if (isList(target)) return listInner(target);
          if (target !== 'unknown' && target !== 'any') err(`Cannot index a ${target}`, node.line);
          return 'unknown';
        }
        case 'unary': {
          const t = exprType(node.operand);
          if (node.op === 'not') {
            if (t !== 'bool' && t !== 'unknown') err(`not needs a bool, found ${t}`, node.line);
            return 'bool';
          }
          if (!isNumeric(t) && t !== 'unknown') err(`Unary - needs a number, found ${t}`, node.line);
          return t;
        }
        case 'binary': {
          const left = exprType(node.left);
          const right = exprType(node.right);
          if (node.op === 'and' || node.op === 'or') {
            if ((left !== 'bool' && left !== 'unknown') || (right !== 'bool' && right !== 'unknown')) {
              err(`${node.op} needs bools, found ${left} and ${right}`, node.line);
            }
            return 'bool';
          }
          if (node.op === '==' || node.op === '!=') {
            if (!typeMatches(left, right) && !typeMatches(right, left)) {
              err(`Cannot compare ${left} with ${right}`, node.line);
            }
            return 'bool';
          }
          if (['<', '<=', '>', '>='].includes(node.op)) {
            const ok = (isNumeric(left) && isNumeric(right)) || (left === 'string' && right === 'string')
              || left === 'unknown' || right === 'unknown';
            if (!ok) err(`Cannot order ${left} and ${right} with ${node.op}`, node.line);
            return 'bool';
          }
          if (node.op === '+' && left === 'string' && right === 'string') return 'string';
          if (node.op === '+' && isList(left) && typeMatches(left, right)) return left;
          if (!isNumeric(left) || !isNumeric(right)) {
            if (left !== 'unknown' && right !== 'unknown') {
              err(`${node.op} needs numbers, found ${left} and ${right}`, node.line);
            }
            return 'unknown';
          }
          if (node.op === '/') return 'float';
          if (node.op === '%') {
            if (left !== 'int' || right !== 'int') err('% needs ints', node.line);
            return 'int';
          }
          return left === 'float' || right === 'float' ? 'float' : 'int';
        }
        case 'call': {
          const argTypes = node.args.map(exprType);
          const builtin = BUILTINS[node.name];
          const callee = fnTable.get(node.name);
          const sig = builtin
            ? { params: builtin.params, returns: builtin.returns, effects: builtin.effects, minArgs: builtin.minArgs }
            : callee
              ? {
                params: callee.params.map((p) => p.type),
                returns: callee.returnType,
                effects: callee.effects.filter((e) => e !== 'pure'),
              }
              : null;
          if (!sig) { err(`Undefined function ${node.name}`, node.line); return 'unknown'; }
          const min = sig.minArgs ?? sig.params.length;
          if (node.args.length < min || node.args.length > sig.params.length) {
            err(`${node.name} takes ${min === sig.params.length ? min : `${min}-${sig.params.length}`} argument(s), got ${node.args.length}`, node.line);
          }
          argTypes.forEach((t, idx) => {
            const expected = sig.params[idx];
            if (expected && !typeMatches(expected, t)) {
              err(`Argument ${idx + 1} of ${node.name} must be ${expected}, found ${t}`, node.args[idx].line);
            }
          });
          if (node.name === 'len') {
            const t = argTypes[0];
            if (t && t !== 'string' && !isList(t) && t !== 'unknown') err(`len needs a string or list, found ${t}`, node.line);
          }
          for (const effect of sig.effects) inferred.add(effect);
          if (node.name === 'push' && isList(argTypes[0])) {
            if (argTypes[1] && !typeMatches(listInner(argTypes[0]), argTypes[1])) {
              err(`push item must be ${listInner(argTypes[0])}, found ${argTypes[1]}`, node.line);
            }
            return argTypes[0];
          }
          return sig.returns;
        }
        default:
          return 'unknown';
      }
    }

    function checkBlock(block) {
      scopes.push(new Map());
      for (const stmt of block.body) checkStmt(stmt);
      scopes.pop();
    }

    function checkStmt(stmt) {
      switch (stmt.kind) {
        case 'block': checkBlock(stmt); break;
        case 'let': {
          const t = exprType(stmt.value);
          if (stmt.annotation && !typeMatches(stmt.annotation, t)) {
            err(`${stmt.name} is annotated ${stmt.annotation} but the value is ${t}`, stmt.line);
          }
          if (lookup(stmt.name) && scopes[scopes.length - 1].has(stmt.name)) {
            err(`${stmt.name} is already declared in this scope`, stmt.line);
          }
          scopes[scopes.length - 1].set(stmt.name, { type: stmt.annotation || t, mutable: stmt.mutable });
          break;
        }
        case 'assign': {
          const binding = lookup(stmt.name);
          const t = exprType(stmt.value);
          if (!binding) err(`Cannot assign to undefined name ${stmt.name}`, stmt.line);
          else if (!binding.mutable) err(`${stmt.name} is immutable; declare it with mut to reassign`, stmt.line);
          else if (!typeMatches(binding.type, t)) err(`${stmt.name} is ${binding.type}, cannot assign ${t}`, stmt.line);
          break;
        }
        case 'indexAssign': {
          const binding = lookup(stmt.name);
          const index = exprType(stmt.index);
          const t = exprType(stmt.value);
          if (!binding) err(`Cannot assign into undefined name ${stmt.name}`, stmt.line);
          else if (!binding.mutable) err(`${stmt.name} is immutable; declare it with mut to change its items`, stmt.line);
          else if (!isList(binding.type)) err(`${stmt.name} is ${binding.type}, not a list`, stmt.line);
          else if (!typeMatches(listInner(binding.type), t)) {
            err(`Items of ${stmt.name} are ${listInner(binding.type)}, cannot store ${t}`, stmt.line);
          }
          if (index !== 'int' && index !== 'unknown') err(`Index must be int, found ${index}`, stmt.line);
          break;
        }
        case 'return': {
          if (fn.returnType === 'void') {
            if (stmt.value) { exprType(stmt.value); err(`${fn.name} returns void but returns a value`, stmt.line); }
          } else if (!stmt.value) {
            err(`${fn.name} must return a ${fn.returnType}`, stmt.line);
          } else {
            const t = exprType(stmt.value);
            if (!typeMatches(fn.returnType, t)) {
              err(`${fn.name} must return ${fn.returnType}, found ${t}`, stmt.line);
            }
          }
          break;
        }
        case 'if': {
          const t = exprType(stmt.cond);
          if (t !== 'bool' && t !== 'unknown') err(`if condition must be bool, found ${t}`, stmt.line);
          checkBlock(stmt.then);
          if (stmt.otherwise) checkBlock(stmt.otherwise);
          break;
        }
        case 'while': {
          const t = exprType(stmt.cond);
          if (t !== 'bool' && t !== 'unknown') err(`while condition must be bool, found ${t}`, stmt.line);
          checkBlock(stmt.body);
          break;
        }
        case 'for': {
          const t = exprType(stmt.iterable);
          let itemType = 'unknown';
          if (isList(t)) itemType = listInner(t);
          else if (t === 'string') itemType = 'string';
          else if (t !== 'unknown') err(`for needs a list or string, found ${t}`, stmt.line);
          scopes.push(new Map([[stmt.name, { type: itemType, mutable: false }]]));
          for (const inner of stmt.body.body) checkStmt(inner);
          scopes.pop();
          break;
        }
        case 'expr': exprType(stmt.expr); break;
        default: break;
      }
    }

    for (const stmt of fn.body.body) checkStmt(stmt);

    const declared = fn.effects.filter((e) => e !== 'pure');
    const missing = [...inferred].filter((e) => !declared.includes(e));
    if (missing.length > 0) {
      err(
        `${fn.name} is declared !${fn.effects.join(', !')} but uses ${missing.map((e) => `!${e}`).join(', ')} — add the effect or remove the call`,
        fn.line,
      );
    }
    summaries.push({
      name: fn.name,
      params: fn.params,
      returnType: fn.returnType,
      declaredEffects: fn.effects,
      inferredEffects: inferred.size ? [...inferred].sort() : ['pure'],
      line: fn.line,
    });
  }

  return { ok: errors.length === 0, errors, functions: summaries };
}

/* ------------------------------------------------------------------ */
/* Interpreter (value semantics + capability-gated effects)            */
/* ------------------------------------------------------------------ */

function deepCopy(value) {
  if (Array.isArray(value)) return value.map(deepCopy);
  return value;
}

function display(value) {
  if (value === undefined || value === null) return 'void';
  if (Array.isArray(value)) return `[${value.map(display).join(', ')}]`;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

class ReturnSignal {
  constructor(value) { this.value = value; }
}

function run(source, options) {
  const opts = options || {};
  const program = typeof source === 'string' ? parse(source) : source;
  const report = check(program);
  if (!report.ok) {
    throw new FxError(`Check failed:\n${report.errors.map((e) => `  line ${e.line}: ${e.message}`).join('\n')}`);
  }
  const fnTable = new Map(program.functions.map((f) => [f.name, f]));
  if (!fnTable.has('main')) throw new FxError('No main function to run');

  const output = [];
  const host = Object.assign({
    print: (text) => output.push(text),
    now: () => Math.floor(Date.now() / 1000),
    randint: (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1)),
    readFile: () => { throw new FxError('read_file is not available in this host'); },
    writeFile: () => { throw new FxError('write_file is not available in this host'); },
  }, opts.host || {});
  const allowed = new Set(opts.allow || ['io', 'clock', 'random']);
  const maxSteps = opts.maxSteps || 1000000;
  let steps = 0;
  const tick = (line) => {
    if (++steps > maxSteps) throw new FxError(`Step limit (${maxSteps}) exceeded — possible infinite loop`, line);
  };

  function callBuiltin(name, args, line) {
    const effect = BUILTINS[name].effects[0];
    if (effect && !allowed.has(effect)) {
      throw new FxError(`Effect !${effect} is not granted to this run (needed by ${name})`, line);
    }
    switch (name) {
      case 'print': host.print(display(args[0])); return undefined;
      case 'len': return args[0].length;
      case 'push': return [...deepCopy(args[0]), deepCopy(args[1])];
      case 'str': return display(args[0]);
      case 'range': {
        if (args[0] < 0) throw new FxError('range needs a non-negative count', line);
        return Array.from({ length: args[0] }, (_, i) => i);
      }
      case 'assert':
        if (!args[0]) throw new FxError(args[1] || 'Assertion failed', line);
        return undefined;
      case 'now': return host.now();
      case 'randint': {
        if (args[1] < args[0]) throw new FxError('randint needs low <= high', line);
        return host.randint(args[0], args[1]);
      }
      case 'read_file': return host.readFile(args[0]);
      case 'write_file': host.writeFile(args[0], args[1]); return undefined;
      default: throw new FxError(`Unknown built-in ${name}`, line);
    }
  }

  function callFunction(fn, args) {
    const scopes = [new Map(fn.params.map((p, i) => [p.name, deepCopy(args[i])]))];
    const lookup = (name, line) => {
      for (let s = scopes.length - 1; s >= 0; s--) {
        if (scopes[s].has(name)) return scopes[s];
      }
      throw new FxError(`Undefined name ${name}`, line);
    };

    function evalExpr(node) {
      tick(node.line);
      switch (node.kind) {
        case 'number': case 'string': case 'bool': return node.value;
        case 'ident': return lookup(node.name, node.line).get(node.name);
        case 'list': return node.items.map((item) => deepCopy(evalExpr(item)));
        case 'index': {
          const target = evalExpr(node.target);
          const index = evalExpr(node.index);
          if (index < 0 || index >= target.length) {
            throw new FxError(`Index ${index} out of range (length ${target.length})`, node.line);
          }
          return deepCopy(target[index]);
        }
        case 'unary':
          return node.op === 'not' ? !evalExpr(node.operand) : -evalExpr(node.operand);
        case 'binary': {
          if (node.op === 'and') return evalExpr(node.left) && evalExpr(node.right);
          if (node.op === 'or') return evalExpr(node.left) || evalExpr(node.right);
          const left = evalExpr(node.left);
          const right = evalExpr(node.right);
          switch (node.op) {
            case '==': return JSON.stringify(left) === JSON.stringify(right);
            case '!=': return JSON.stringify(left) !== JSON.stringify(right);
            case '<': return left < right;
            case '<=': return left <= right;
            case '>': return left > right;
            case '>=': return left >= right;
            case '+':
              if (Array.isArray(left)) return [...deepCopy(left), ...deepCopy(right)];
              return left + right;
            case '-': return left - right;
            case '*': return left * right;
            case '/':
              if (right === 0) throw new FxError('Division by zero', node.line);
              return left / right;
            case '%':
              if (right === 0) throw new FxError('Division by zero', node.line);
              return left % right;
            default: throw new FxError(`Unknown operator ${node.op}`, node.line);
          }
        }
        case 'call': {
          const args2 = node.args.map((a) => deepCopy(evalExpr(a)));
          if (BUILTINS[node.name]) return callBuiltin(node.name, args2, node.line);
          return deepCopy(callFunction(fnTable.get(node.name), args2));
        }
        default: throw new FxError(`Cannot evaluate ${node.kind}`, node.line);
      }
    }

    function execBlock(block) {
      scopes.push(new Map());
      try {
        for (const stmt of block.body) execStmt(stmt);
      } finally {
        scopes.pop();
      }
    }

    function execStmt(stmt) {
      tick(stmt.line);
      switch (stmt.kind) {
        case 'block': execBlock(stmt); break;
        case 'let':
          scopes[scopes.length - 1].set(stmt.name, deepCopy(evalExpr(stmt.value)));
          break;
        case 'assign':
          lookup(stmt.name, stmt.line).set(stmt.name, deepCopy(evalExpr(stmt.value)));
          break;
        case 'indexAssign': {
          const list = lookup(stmt.name, stmt.line).get(stmt.name);
          const index = evalExpr(stmt.index);
          if (index < 0 || index >= list.length) {
            throw new FxError(`Index ${index} out of range (length ${list.length})`, stmt.line);
          }
          list[index] = deepCopy(evalExpr(stmt.value));
          break;
        }
        case 'return':
          throw new ReturnSignal(stmt.value ? deepCopy(evalExpr(stmt.value)) : undefined);
        case 'if':
          if (evalExpr(stmt.cond)) execBlock(stmt.then);
          else if (stmt.otherwise) execBlock(stmt.otherwise);
          break;
        case 'while':
          while (evalExpr(stmt.cond)) { tick(stmt.line); execBlock(stmt.body); }
          break;
        case 'for': {
          const iterable = evalExpr(stmt.iterable);
          for (const item of iterable) {
            tick(stmt.line);
            scopes.push(new Map([[stmt.name, deepCopy(item)]]));
            try {
              for (const inner of stmt.body.body) execStmt(inner);
            } finally {
              scopes.pop();
            }
          }
          break;
        }
        case 'expr': evalExpr(stmt.expr); break;
        default: throw new FxError(`Cannot execute ${stmt.kind}`, stmt.line);
      }
    }

    try {
      for (const stmt of fn.body.body) execStmt(stmt);
    } catch (signal) {
      if (signal instanceof ReturnSignal) return signal.value;
      throw signal;
    }
    return undefined;
  }

  const value = callFunction(fnTable.get('main'), opts.args || []);
  return { value, output };
}

/* ------------------------------------------------------------------ */
/* Compiler: FX-9 -> readable JavaScript                               */
/* ------------------------------------------------------------------ */

function compile(source) {
  const program = typeof source === 'string' ? parse(source) : source;
  const report = check(program);
  if (!report.ok) {
    throw new FxError(`Check failed:\n${report.errors.map((e) => `  line ${e.line}: ${e.message}`).join('\n')}`);
  }
  const lines = [
    '// Generated by FX-9. Effects were checked before compilation:',
    ...report.functions.map((f) => `//   ${f.name}: !${f.declaredEffects.join(', !')}`),
    "'use strict';",
    'const __copy = (v) => (Array.isArray(v) ? v.map(__copy) : v);',
    'const __display = (v) => (Array.isArray(v) ? `[${v.map(__display).join(", ")}]` : String(v));',
    'const __print = (v) => console.log(__display(v));',
    'const __len = (v) => v.length;',
    'const __push = (list, item) => [...__copy(list), __copy(item)];',
    'const __str = (v) => __display(v);',
    'const __range = (n) => Array.from({ length: n }, (_, i) => i);',
    'const __assert = (ok, msg) => { if (!ok) throw new Error(msg || "Assertion failed"); };',
    'const __now = () => Math.floor(Date.now() / 1000);',
    'const __randint = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));',
    'const __read_file = (p) => require("fs").readFileSync(p, "utf8");',
    'const __write_file = (p, text) => require("fs").writeFileSync(p, text);',
    '',
  ];

  function expr(node) {
    switch (node.kind) {
      case 'number': return String(node.value);
      case 'string': return JSON.stringify(node.value);
      case 'bool': return node.value ? 'true' : 'false';
      case 'ident': return node.name;
      case 'list': return `[${node.items.map(expr).join(', ')}]`;
      case 'index': return `${expr(node.target)}[${expr(node.index)}]`;
      case 'unary': return node.op === 'not' ? `!(${expr(node.operand)})` : `-(${expr(node.operand)})`;
      case 'binary': {
        const op = { and: '&&', or: '||', '==': '===', '!=': '!==' }[node.op] || node.op;
        return `(${expr(node.left)} ${op} ${expr(node.right)})`;
      }
      case 'call': {
        const name = BUILTINS[node.name] ? `__${node.name}` : node.name;
        return `${name}(${node.args.map((a) => `__copy(${expr(a)})`).join(', ')})`;
      }
      default: throw new FxError(`Cannot compile ${node.kind}`, node.line);
    }
  }

  function stmtLines(stmt, indent) {
    const pad = '  '.repeat(indent);
    switch (stmt.kind) {
      case 'block': return stmt.body.flatMap((s) => stmtLines(s, indent));
      case 'let': return [`${pad}${stmt.mutable ? 'let' : 'const'} ${stmt.name} = __copy(${expr(stmt.value)});`];
      case 'assign': return [`${pad}${stmt.name} = __copy(${expr(stmt.value)});`];
      case 'indexAssign': return [`${pad}${stmt.name}[${expr(stmt.index)}] = __copy(${expr(stmt.value)});`];
      case 'return': return [`${pad}return${stmt.value ? ` __copy(${expr(stmt.value)})` : ''};`];
      case 'if': {
        const out = [`${pad}if (${expr(stmt.cond)}) {`];
        out.push(...stmt.then.body.flatMap((s) => stmtLines(s, indent + 1)));
        if (stmt.otherwise) {
          out.push(`${pad}} else {`);
          out.push(...stmt.otherwise.body.flatMap((s) => stmtLines(s, indent + 1)));
        }
        out.push(`${pad}}`);
        return out;
      }
      case 'while': return [
        `${pad}while (${expr(stmt.cond)}) {`,
        ...stmt.body.body.flatMap((s) => stmtLines(s, indent + 1)),
        `${pad}}`,
      ];
      case 'for': return [
        `${pad}for (const ${stmt.name} of ${expr(stmt.iterable)}) {`,
        ...stmt.body.body.flatMap((s) => stmtLines(s, indent + 1)),
        `${pad}}`,
      ];
      case 'expr': return [`${pad}${expr(stmt.expr)};`];
      default: throw new FxError(`Cannot compile ${stmt.kind}`, stmt.line);
    }
  }

  for (const fn of program.functions) {
    const params = fn.params.map((p) => p.name).join(', ');
    lines.push(`function ${fn.name}(${params}) { // -> ${fn.returnType} !${fn.effects.join(', !')}`);
    for (const stmt of fn.body.body) lines.push(...stmtLines(stmt, 1));
    lines.push('}', '');
  }
  if (program.functions.some((f) => f.name === 'main')) lines.push('main();', '');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Formatter                                                           */
/* ------------------------------------------------------------------ */

function format(source) {
  const program = typeof source === 'string' ? parse(source) : source;

  function expr(node) {
    switch (node.kind) {
      case 'number': return node.isFloat && Number.isInteger(node.value) ? `${node.value}.0` : String(node.value);
      case 'string': return JSON.stringify(node.value);
      case 'bool': return node.value ? 'true' : 'false';
      case 'ident': return node.name;
      case 'list': return `[${node.items.map(expr).join(', ')}]`;
      case 'index': return `${expr(node.target)}[${expr(node.index)}]`;
      case 'unary': return node.op === 'not' ? `not ${expr(node.operand)}` : `-${expr(node.operand)}`;
      case 'binary': return `(${expr(node.left)} ${node.op} ${expr(node.right)})`;
      case 'call': return `${node.name}(${node.args.map(expr).join(', ')})`;
      default: return '';
    }
  }

  function stmtLines(stmt, indent) {
    const pad = '    '.repeat(indent);
    switch (stmt.kind) {
      case 'block': return stmt.body.flatMap((s) => stmtLines(s, indent));
      case 'let':
        return [`${pad}${stmt.mutable ? 'mut' : 'let'} ${stmt.name}${stmt.annotation ? `: ${stmt.annotation}` : ''} = ${expr(stmt.value)};`];
      case 'assign': return [`${pad}${stmt.name} = ${expr(stmt.value)};`];
      case 'indexAssign': return [`${pad}${stmt.name}[${expr(stmt.index)}] = ${expr(stmt.value)};`];
      case 'return': return [`${pad}return${stmt.value ? ` ${expr(stmt.value)}` : ''};`];
      case 'if': {
        const out = [`${pad}if (${expr(stmt.cond)}) {`];
        out.push(...stmt.then.body.flatMap((s) => stmtLines(s, indent + 1)));
        if (stmt.otherwise) {
          out.push(`${pad}} else {`);
          out.push(...stmt.otherwise.body.flatMap((s) => stmtLines(s, indent + 1)));
        }
        out.push(`${pad}}`);
        return out;
      }
      case 'while': return [
        `${pad}while (${expr(stmt.cond)}) {`,
        ...stmt.body.body.flatMap((s) => stmtLines(s, indent + 1)),
        `${pad}}`,
      ];
      case 'for': return [
        `${pad}for ${stmt.name} in ${expr(stmt.iterable)} {`,
        ...stmt.body.body.flatMap((s) => stmtLines(s, indent + 1)),
        `${pad}}`,
      ];
      case 'expr': return [`${pad}${expr(stmt.expr)};`];
      default: return [];
    }
  }

  return program.functions.map((fn) => {
    const params = fn.params.map((p) => `${p.name}: ${p.type}`).join(', ');
    const head = `fn ${fn.name}(${params}) -> ${fn.returnType} !${fn.effects.join(', !')} {`;
    return [head, ...fn.body.body.flatMap((s) => stmtLines(s, 1)), '}'].join('\n');
  }).join('\n\n') + '\n';
}

const api = { VERSION, EFFECTS, FxError, tokenize, parse, check, run, compile, format, display };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.FX9 = api;
