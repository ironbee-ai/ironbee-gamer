#!/usr/bin/env node
// Writes a game directory `ibgamer library import` takes (game.json + profiles/v1.json) from one
// JavaScript module, so the page expressions, the extractor and the rules are written as real
// functions instead of JSON strings.
//
//   node write-game.mjs <definition.mjs> <out dir>
//
// The module's default export:
//
//   export default {
//     game: {                       // how to reach, start and measure the game (game.json)
//       id, name, url, goal,
//       perception: { adapter: 'custom', read: () => ({ … }), format: '…' },
//       score: { expression: () => ({ over, score }), label: '…' },
//       start: [ … ], budgets: { gameSeconds, episodes }, …
//     },
//     profile: {                    // how to play it (profiles/v1.json)
//       extract(raw, memory, info) { … },   // or: extract: function (raw, memory, info) { … }
//       teach(state) { … },
//       actions: [{ id, description, keys }, …],
//       instructions: '…',
//       tickMs: 48,                 // optional, default 48
//       decideOn: 'tick',           // optional
//       note: '…',                  // optional
//     },
//   };
//
// `read` and `score.expression` may be functions (they run in the page, so they must not use anything
// from this module) or strings holding one expression. `extract` and `teach` run in ibgamer's sandbox:
// plain JavaScript, no imports, nothing from this module either.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [definitionPath, outDir] = process.argv.slice(2);
if (!definitionPath || !outDir) {
  console.error('usage: node write-game.mjs <definition.mjs> <out dir>');
  process.exit(2);
}

function fail(message) {
  console.error('write-game: ' + message);
  process.exit(1);
}

/** A function's source as a function EXPRESSION: a method written `name(a) { … }` gets its keyword. */
function functionSource(fn, name) {
  if (typeof fn === 'string') return fn;
  if (typeof fn !== 'function') fail(`${name} must be a function (or its source as a string)`);
  const source = fn.toString();
  if (/^(async\s+)?function\b/.test(source) || /^(async\s*)?(\(|[\w$]+\s*=>)/.test(source)) return source;
  // Method shorthand: `extract(raw, memory) { … }`.
  if (/^[\w$]+\s*\(/.test(source)) return 'function ' + source;
  fail(`${name}: cannot tell what kind of function this is`);
}

/** A page expression: a string as it is, a function as a call of it. */
function pageExpression(value, name) {
  if (typeof value === 'string') return value;
  if (typeof value === 'function') return `(${functionSource(value, name)})()`;
  fail(`${name} must be a function or a string holding one expression`);
}

const module = await import(pathToFileURL(resolve(definitionPath)).href);
const definition = module.default;
if (!definition || !definition.game || !definition.profile) fail('the module must default-export { game, profile }');

const { game, profile } = definition;
for (const field of ['id', 'name', 'url', 'goal', 'perception', 'score', 'budgets']) {
  if (game[field] === undefined) fail(`game.${field} is missing`);
}
if (!/^[a-z0-9-]+$/.test(game.id)) fail('game.id must be lowercase letters, digits and dashes');

const gameJson = { ...game, perception: { ...game.perception }, score: { ...game.score } };
if (gameJson.perception.read !== undefined) gameJson.perception.read = pageExpression(game.perception.read, 'game.perception.read');
if (gameJson.score.expression !== undefined) gameJson.score.expression = pageExpression(game.score.expression, 'game.score.expression');

if (!Array.isArray(profile.actions) || profile.actions.length < 1 || profile.actions.length > 32) {
  fail('profile.actions must list 1 to 32 actions');
}
if (typeof profile.instructions !== 'string' || !profile.instructions) fail('profile.instructions is missing');

const profileJson = {
  version: 1,
  createdAt: new Date().toISOString(),
  origin: 'setup',
  note: profile.note ?? 'Written by a coding agent from the page: an extractor, the rules as code and the actions.',
  extractor: functionSource(profile.extract, 'profile.extract'),
  instructions: profile.instructions,
  actions: profile.actions,
  decideOn: profile.decideOn ?? 'tick',
  tickMs: profile.tickMs ?? 48,
  ...(profile.maxHoldMs !== undefined ? { maxHoldMs: profile.maxHoldMs } : {}),
  ...(profile.askWhen !== undefined ? { askWhen: profile.askWhen } : {}),
  ...(profile.teach !== undefined ? { teacher: functionSource(profile.teach, 'profile.teach') } : {}),
  tests: [],
};

// A state value that equals an action id is taken for advice and removed before the rules see it.
const ids = profile.actions.map(a => String(a.id).toLowerCase());
const short = ids.filter(id => id.length <= 2);
if (short.length) {
  console.warn(`write-game: action ids ${short.join(', ')} are very short: a state value equal to an action id is removed ` +
    'from the state (it reads as advice). Prefer ids like "key-a" or "move-left".');
}

mkdirSync(join(outDir, 'profiles'), { recursive: true });
writeFileSync(join(outDir, 'game.json'), JSON.stringify(gameJson, null, 2) + '\n');
writeFileSync(join(outDir, 'profiles', 'v1.json'), JSON.stringify(profileJson, null, 2) + '\n');
console.log(`wrote ${join(outDir, 'game.json')} and profiles/v1.json — next: ibgamer library import ${outDir}`);
