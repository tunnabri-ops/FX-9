#!/usr/bin/env node
'use strict';
/* Minimal MCP stdio server: check / run / compile / format FX-9 source.
 * Newline-delimited JSON-RPC 2.0, no dependencies. Run: node src/mcp.js */
const readline = require('readline');
const fx9 = require('./fx9');

const TOOLS = [
  {
    name: 'fx9_check',
    description: 'Type- and effect-check an FX-9 program. Returns errors and declared vs inferred effects per function.',
    inputSchema: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] },
  },
  {
    name: 'fx9_run',
    description: 'Run an FX-9 program main() with !io, !clock and !random granted (never !fs). Returns printed output and return value.',
    inputSchema: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] },
  },
  {
    name: 'fx9_compile',
    description: 'Compile an FX-9 program to readable JavaScript after checking it.',
    inputSchema: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] },
  },
  {
    name: 'fx9_format',
    description: 'Format FX-9 source with canonical indentation.',
    inputSchema: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] },
  },
];

function callTool(name, args) {
  const source = String((args && args.source) || '');
  switch (name) {
    case 'fx9_check': return JSON.stringify(fx9.check(source), null, 2);
    case 'fx9_run': {
      const { value, output } = fx9.run(source);
      return JSON.stringify({ output, value: value === undefined ? null : value }, null, 2);
    }
    case 'fx9_compile': return fx9.compile(source);
    case 'fx9_format': return fx9.format(source);
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`);
  if (msg.method === 'initialize') {
    reply({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'fx9', version: fx9.VERSION },
    });
  } else if (msg.method === 'tools/list') {
    reply({ tools: TOOLS });
  } else if (msg.method === 'tools/call') {
    try {
      const text = callTool(msg.params.name, msg.params.arguments);
      reply({ content: [{ type: 'text', text }] });
    } catch (err) {
      reply({ content: [{ type: 'text', text: err.message }], isError: true });
    }
  } else if (msg.id !== undefined) {
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    })}\n`);
  }
});
