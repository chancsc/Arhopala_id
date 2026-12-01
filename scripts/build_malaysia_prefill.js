#!/usr/bin/env node
'use strict';
/**
 * build_malaysia_prefill.js — regenerate data/malaysia_prefill.json, the answers
 * edit.html pre-fills when a species matches a Malaysian result node.
 *
 * Answers are derived from each species' C&P book path (id_key.json
 * species_paths), so they are in edit_questions.json choice order and agree
 * with the key by construction. Each prefill is round-tripped through the same
 * mapping the compile step uses and must reproduce the book path.
 *
 * Species with no C&P path (not keyed in Corbet & Pendlebury) keep only their
 * tail status; their other answers must be entered in edit.html. Answers already
 * uploaded through edit.html (node.edit_answers) overlay the derived ones.
 *
 * Usage: node scripts/build_malaysia_prefill.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const tree = read('tree.json');
const idKey = read('id_key.json');
const questions = read('edit_questions.json');
const legacy = read('edit_question_legacy.json');
const { choiceSides, migrate, cpAnswersFrom, walkKey, sidesAlongPath } = require('./lib/cp_map')(idKey, questions, legacy);

const bookNames = Object.keys(idKey.species_paths);
const gate = idKey.couplets.find(c => c.cpplus_only);

function bookKeyFor(name) {
  if (idKey.species_paths[name]) return name;
  const nw = name.split(' ');
  const subseq = bookNames.filter(k => {
    let i = 0;
    for (const w of k.split(' ')) { while (i < nw.length && nw[i] !== w) i++; if (i++ >= nw.length) return false; }
    return true;
  });
  // Prefer the most specific book name (e.g. "alaconia f. kempi" over "alaconia").
  subseq.sort((a, b) => b.split(' ').length - a.split(' ').length);
  return subseq[0] || null;
}

// Tail status from the decision tree: which root (q_tail) branch reaches the
// node by the shorter route. Branches cross-link deeper down, so plain
// reachability is ambiguous.
function depths(startId) {
  const dist = new Map([[startId, 0]]), queue = [startId];
  while (queue.length) {
    const id = queue.shift();
    for (const c of (tree.nodes[id] || {}).choices || []) {
      if (!c.next || dist.has(c.next) || /cannot determine/i.test(c.label || '')) continue;
      dist.set(c.next, dist.get(id) + 1);
      queue.push(c.next);
    }
  }
  return dist;
}
const rootChoices = (tree.nodes[tree.start] || {}).choices || [];
const tailedDist = depths((rootChoices.find(c => /tailed/i.test(c.label) && !/tailless/i.test(c.label)) || {}).next);
const taillessDist = depths((rootChoices.find(c => /tailless/i.test(c.label)) || {}).next);
function tailFromTree(id) {
  const t = tailedDist.get(id) ?? Infinity, l = taillessDist.get(id) ?? Infinity;
  return t < l ? '0' : l < t ? '1' : null;
}

const out = {};
let roundTripOk = 0;
const failures = [], unkeyed = [];

for (const node of Object.values(tree.nodes)) {
  if (node.type !== 'result' || !(node.name || '').startsWith('Arhopala ')) continue;
  if ((node.region || 'Malaysia') !== 'Malaysia') continue;
  const name = node.name;
  const bookKey = bookKeyFor(name);
  const answers = {};

  const tailFromBook = bookKey && gate
    ? (gate.species_a.includes(bookKey) ? '0' : gate.species_b.includes(bookKey) ? '1' : null)
    : null;
  const tail = tailFromBook
    ?? (node.tailed === true ? '0' : node.tailed === false ? '1' : null)
    ?? tailFromTree(node.id);
  if (tail != null) answers.q_tail = tail;

  if (!bookKey) {
    unkeyed.push(name);
    out[name] = { ...answers, ...migrate(node.edit_answers || {}) };
    continue;
  }

  const sides = sidesAlongPath(idKey.species_paths[bookKey]);
  const order = new Map(sides.map((s, i) => [s.coupletId, i]));
  const sideOf = new Map(sides.map(s => [s.coupletId, s.side]));
  const picked = [];
  for (const q of questions) {
    const hits = [];
    q.choices.forEach((_, idx) => {
      const prim = choiceSides(q, idx).filter(s => s.primary);
      const hit = prim.find(s => sideOf.get(s.coupletId) === s.side);
      if (hit) hits.push({ idx, pos: order.get(hit.coupletId) });
    });
    if (hits.length === 1) picked.push({ id: q.id, ...hits[0] });
  }
  picked.sort((a, b) => a.pos - b.pos);
  for (const p of picked) answers[p.id] = String(p.idx);

  const walked = walkKey(cpAnswersFrom(answers)).path;
  if (JSON.stringify(walked) === JSON.stringify(idKey.species_paths[bookKey])) roundTripOk++;
  else failures.push(`${name} [${bookKey}]: book ${JSON.stringify(idKey.species_paths[bookKey])} vs prefill walk ${JSON.stringify(walked)}`);

  // Answers uploaded through edit.html (compiled onto the node) take precedence.
  out[name] = { ...answers, ...migrate(node.edit_answers || {}) };
}

fs.writeFileSync(path.join(ROOT, 'data', 'malaysia_prefill.json'), JSON.stringify(out, null, 2) + '\n');

const keyed = Object.keys(out).length - unkeyed.length;
console.log(`malaysia_prefill.json: ${Object.keys(out).length} species (${keyed} from C&P paths)`);
console.log(`Round-trip: ${roundTripOk}/${keyed} prefills reproduce their C&P book path`);
if (unkeyed.length) console.log(`Not keyed in C&P (tail only): ${unkeyed.join(', ')}`);
if (failures.length) { console.log('Round-trip failures:\n  ' + failures.join('\n  ')); process.exitCode = 1; }
