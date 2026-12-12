#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const readline = require('readline');
const fx9 = require('./fx9');

const HELP = `FX-9 ${fx9.VERSION} — a small language with typed effects and value semantics

Usage:
  fx9 check <file.fx9>            Type- and effect-check a program
  fx9 run <file.fx9> [--allow-fs] Run main() (file access needs --allow-fs)
  fx9 compile <file.fx9>          Print equivalent JavaScript
  fx9 fmt <file.fx9>              Print the program, formatted
  fx9 effects <file.fx9>          Show declared vs inferred effects
  fx9 repl                        Evaluate expressions line by line
  fx9 serve [port]                Open the web playground (default 4179)
  fx9 --help                      This help
`;

function readProgram(file) {
  if (!file) throw new Error('Missing file argument');
  return fs.readFileSync(file, 'utf8');
}

function printReport(report) {
  for (const fn of report.functions) {
    console.log(
      `${fn.name}(${fn.params.map((p) => `${p.name}: ${p.type}`).join(', ')})`
      + ` -> ${fn.returnType}  declared !${fn.declaredEffects.join(', !')}`
      + `  inferred !${fn.inferredEffects.join(', !')}`,
    );
  }
  for (const error of report.errors) {
    console.error(`error${error.line ? ` (line ${error.line})` : ''}: ${error.message}`);
  }
}

function serve(port) {
  const root = path.join(__dirname, '..');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.fx9': 'text/plain' };
  const server = http.createServer((req, res) => {
    const urlPath = req.url === '/' ? '/public/index.html' : decodeURIComponent(req.url.split('?')[0]);
    const filePath = path.normalize(path.join(root, urlPath));
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(filePath)] || 'text/plain' });
    fs.createReadStream(filePath).pipe(res);
  });
  server.listen(port, () => console.log(`FX-9 playground: http://localhost:${port}`));
}

function repl() {
  console.log('FX-9 REPL — type an expression, or :quit. Effects: !io is granted.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'fx9> ' });
  rl.prompt();
  rl.on('line', (line) => {
    const input = line.trim();
    if (input === ':quit' || input === ':exit') { rl.close(); return; }
    if (input) {
      const program = `fn main() -> void !io { print(${input}); }`;
      try {
        const { output } = fx9.run(program);
        for (const text of output) console.log(text);
      } catch (err) {
        console.error(err.message);
      }
    }
    rl.prompt();
  });
}

function main(argv) {
  const [command, file, ...rest] = argv;
  try {
    switch (command) {
      case 'check': {
        const report = fx9.check(readProgram(file));
        printReport(report);
        console.log(report.ok ? 'OK — types and effects check out.' : 'FAILED');
        process.exitCode = report.ok ? 0 : 1;
        break;
      }
      case 'effects': {
        const report = fx9.check(readProgram(file));
        printReport(report);
        process.exitCode = report.ok ? 0 : 1;
        break;
      }
      case 'run': {
        const allowFs = rest.includes('--allow-fs') || file === '--allow-fs';
        const allow = ['io', 'clock', 'random', ...(allowFs ? ['fs'] : [])];
        const { value, output } = fx9.run(readProgram(file), {
          allow,
          host: {
            readFile: (p) => fs.readFileSync(p, 'utf8'),
            writeFile: (p, text) => fs.writeFileSync(p, text),
          },
        });
        for (const text of output) console.log(text);
        if (value !== undefined) console.log(`=> ${fx9.display(value)}`);
        break;
      }
      case 'compile':
        process.stdout.write(fx9.compile(readProgram(file)));
        break;
      case 'fmt':
        process.stdout.write(fx9.format(readProgram(file)));
        break;
      case 'repl':
        repl();
        break;
      case 'serve':
        serve(Number(file) || 4179);
        break;
      case '--help': case '-h': case 'help': case undefined:
        console.log(HELP);
        break;
      case '--version': case '-v':
        console.log(fx9.VERSION);
        break;
      default:
        console.error(`Unknown command: ${command}\n\n${HELP}`);
        process.exitCode = 1;
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { main };
