'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx9 = require('../src/fx9');

const runMain = (src, opts) => fx9.run(src, opts);

test('hello world through an effect-declared main', () => {
  const { output } = runMain('fn main() -> void !io { print("hi"); }');
  assert.deepEqual(output, ['hi']);
});

test('pure arithmetic and return value', () => {
  const { value } = runMain('fn main() -> int !pure { return 2 + 3 * 4; }');
  assert.equal(value, 14);
});

test('a !pure function that prints is rejected', () => {
  const report = fx9.check('fn f() -> void !pure { print("x"); } fn main() -> void !io { f(); }');
  assert.equal(report.ok, false);
  assert.match(report.errors[0].message, /!io/);
});

test('undeclared transitive effect is rejected', () => {
  const src = 'fn roll() -> int !random { return randint(1, 6); }'
    + ' fn main() -> void !io { print(str(roll())); }';
  const report = fx9.check(src);
  assert.equal(report.ok, false);
  assert.match(report.errors.map((e) => e.message).join(' '), /!random/);
});

test('declaring the transitive effect passes', () => {
  const src = 'fn roll() -> int !random { return randint(1, 6); }'
    + ' fn main() -> void !io, !random { print(str(roll())); }';
  assert.equal(fx9.check(src).ok, true);
});

test('unsafe is rejected by name', () => {
  const report = fx9.check('fn main() -> void !pure { unsafe { } }');
  assert.equal(report.ok, false);
  assert.match(report.errors[0].message, /no unsafe/);
});

test('unknown effect is rejected', () => {
  const report = fx9.check('fn main() -> void !net { }');
  assert.equal(report.ok, false);
  assert.match(report.errors[0].message, /Unknown effect/);
});

test('type mismatch in return is caught', () => {
  const report = fx9.check('fn f() -> int !pure { return "nope"; }');
  assert.equal(report.ok, false);
});

test('argument type mismatch is caught', () => {
  const report = fx9.check('fn f(n: int) -> int !pure { return n; }'
    + ' fn main() -> int !pure { return f("x"); }');
  assert.equal(report.ok, false);
});

test('immutable binding cannot be reassigned', () => {
  const report = fx9.check('fn main() -> int !pure { let x = 1; x = 2; return x; }');
  assert.equal(report.ok, false);
  assert.match(report.errors[0].message, /immutable/);
});

test('value semantics: mutating a copy leaves the original alone', () => {
  const src = `fn main() -> list<int> !pure {
    let a = [1, 2, 3];
    mut b = a;
    b[0] = 99;
    return a;
  }`;
  assert.deepEqual(runMain(src).value, [1, 2, 3]);
});

test('value semantics: arguments are copied', () => {
  const src = `fn poke(xs: list<int>) -> list<int> !pure {
      mut ys = xs; ys[0] = 99; return ys;
    }
    fn main() -> list<int> !pure {
      let a = [1, 2];
      let b = poke(a);
      assert(b[0] == 99);
      return a;
    }`;
  assert.deepEqual(runMain(src).value, [1, 2]);
});

test('push returns a new list', () => {
  const src = 'fn main() -> list<int> !pure { let a = [1]; let b = push(a, 2);'
    + ' assert(len(a) == 1); return b; }';
  assert.deepEqual(runMain(src).value, [1, 2]);
});

test('loops, conditionals and recursion', () => {
  const src = `fn fib(n: int) -> int !pure {
      if (n < 2) { return n; }
      return fib(n - 1) + fib(n - 2);
    }
    fn main() -> int !pure {
      mut total = 0;
      for i in range(5) { total = total + i; }
      assert(total == 10);
      return fib(10);
    }`;
  assert.equal(runMain(src).value, 55);
});

test('strings: concat, len, index', () => {
  const src = 'fn main() -> string !pure { let s = "fx" + "-9";'
    + ' assert(len(s) == 4); return s[0]; }';
  assert.equal(runMain(src).value, 'f');
});

test('operator-looking string literals stay strings', () => {
  const src = 'fn main() -> string !pure { return "a" + "!" + "+" + ";"; }';
  assert.equal(runMain(src).value, 'a!+;');
});

test('short-circuit logic', () => {
  const src = 'fn main() -> bool !pure { return false and (1 / 0 > 0); }';
  assert.equal(runMain(src).value, false);
});

test('division by zero is a clean error', () => {
  assert.throws(() => runMain('fn main() -> float !pure { return 1 / 0; }'), /Division by zero/);
});

test('index out of range is a clean error', () => {
  assert.throws(() => runMain('fn main() -> int !pure { let a = [1]; return a[5]; }'), /out of range/);
});

test('infinite loop hits the step limit', () => {
  assert.throws(
    () => runMain('fn main() -> void !pure { while (true) { } }', { maxSteps: 5000 }),
    /Step limit/,
  );
});

test('fs effect is capability-gated at run time', () => {
  const src = 'fn main() -> string !fs { return read_file("x.txt"); }';
  assert.throws(() => runMain(src), /not granted/);
  const { value } = runMain(src, { allow: ['fs'], host: { readFile: () => 'contents' } });
  assert.equal(value, 'contents');
});

test('inferred effects are reported per function', () => {
  const report = fx9.check('fn f() -> int !clock { return now(); }'
    + ' fn g() -> int !pure { return 1; }');
  assert.deepEqual(report.functions[0].inferredEffects, ['clock']);
  assert.deepEqual(report.functions[1].inferredEffects, ['pure']);
});

test('compiled JavaScript actually runs', () => {
  const src = `fn double(n: int) -> int !pure { return n * 2; }
    fn main() -> void !io { print(str(double(21))); }`;
  const js = fx9.compile(src);
  const printed = [];
  const fakeConsole = { log: (text) => printed.push(text) };
  new Function('console', 'require', js)(fakeConsole, require);
  assert.deepEqual(printed, ['42']);
});

test('formatter output re-parses and is stable', () => {
  const src = 'fn main()->void !io{let xs=[1,2];for x in xs{print(str(x));}}';
  const once = fx9.format(src);
  assert.equal(fx9.format(once), once);
  assert.deepEqual(runMain(once).output, ['1', '2']);
});

test('parse errors carry a line number', () => {
  const report = fx9.check('fn main() -> void !io {\n  print("x")\n}');
  assert.equal(report.ok, false);
  assert.match(report.errors[0].message, /line 3/);
});

test('all bundled examples check and run', () => {
  const dir = path.join(__dirname, '..', 'examples');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.fx9'))) {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.equal(fx9.check(src).ok, true, file);
    const { output } = fx9.run(src, { host: { randint: () => 4, now: () => 1700000000 } });
    assert.ok(output.length > 0, file);
  }
});

test('stats example keeps the original list untouched', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'examples', 'stats.fx9'), 'utf8');
  const { output } = fx9.run(src);
  assert.deepEqual(output, [
    'sorted: [7, 7, 19, 42, 88]',
    'original, untouched: [42, 7, 19, 7, 88]',
    'sum: 163',
  ]);
});
