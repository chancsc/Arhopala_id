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

// ── Group / subgroup baselines (data/group_prefill.json) ─────────────────────
// Groups are taken from the key itself: C&P label a route with a parenthetical
// made only of group names, e.g. "(agelastus group; alesia subgroup)". (Names
// in other parentheticals, such as "(except in epimuta and agesilaus groups)",
// are not labels.) A species belongs to a group when its C&P path reaches that
// label, and a group's baseline is its members' shared route up to the label.
const qByCouplet = new Map(questions.filter(q => q.couplet).map(q => [q.couplet, q]));
const cpById = new Map(idKey.couplets.map(c => [c.id, c]));

function labelsIn(text) {
  const out = [];
  for (const m of (text || '').matchAll(/\(([^()]*)\)/g)) {
    const parts = m[1].split(/[;,]/).map(p => p.trim()).filter(Boolean);
    const parsed = parts.map(p => p.match(/^([a-z]+) (group|subgroup)$/i));
    if (!parsed.length || parsed.some(p => !p)) continue;
    let group = null;
    for (const p of parsed) {
      if (p[2].toLowerCase() === 'group') { group = p[1].toLowerCase(); out.push({ group, subgroup: null }); }
      else out.push({ group, subgroup: p[1].toLowerCase() });
    }
  }
  return out;
}

const groupData = {}; // group → { routes: [], subgroups: { name → routes[] } }, a route = { species, answers }
for (const [species, leadNums] of Object.entries(idKey.species_paths)) {
  const sides = sidesAlongPath(leadNums);
  const terminal = walkKey(Object.fromEntries(sides.map(s => [s.coupletId, s.side]))).end;
  let currentGroup = null;
  const seen = new Set();
  for (let i = 0; i < sides.length; i++) {
    // The chosen lead, plus any connector leads before the next couplet (or
    // the terminal lead after the last one).
    const lead = leadNums[i];
    const next = sides[i + 1] ? cpById.get(sides[i + 1].coupletId) : null;
    const visit = [];
    const until = next && next.num_a > lead && next.num_a - lead < 6 ? next.num_a : lead + 1;
    for (let n = lead; n < until; n++) visit.push(n);
    if (!next && terminal.lead != null && terminal.lead !== lead) visit.push(terminal.lead);
    for (const n of visit) {
      for (const lab of labelsIn(idKey.leads[String(n)])) {
        const g = lab.group || currentGroup;
        if (!g) continue;
        currentGroup = g;
        const key = lab.subgroup ? `${g}/${lab.subgroup}` : g;
        if (seen.has(key)) continue;
        seen.add(key);
        const answers = {};
        for (const s of sides.slice(0, i + 1)) {
          const q = qByCouplet.get(s.coupletId);
          if (q) answers[q.id] = s.side === 'A' ? '0' : '1';
        }
        const entry = groupData[g] = groupData[g] || { routes: [], subgroups: {} };
        if (lab.subgroup) (entry.subgroups[lab.subgroup] = entry.subgroups[lab.subgroup] || []).push({ species, answers });
        else entry.routes.push({ species, answers });
      }
    }
  }
}

function intersect(sets) {
  if (!sets.length) return {};
  const res = { ...sets[0] };
  for (const s of sets.slice(1)) for (const k of Object.keys(res)) if (s[k] !== res[k]) delete res[k];
  return res;
}

const groupOut = {};
for (const g of Object.keys(groupData).sort()) {
  const d = groupData[g];
  const entry = {
    members: [...new Set(d.routes.map(r => r.species))].sort(),
    answers: intersect(d.routes.map(r => r.answers)),
    subgroups: {},
  };
  for (const sName of Object.keys(d.subgroups).sort()) {
    const rs = d.subgroups[sName];
    entry.subgroups[sName] = {
      members: [...new Set(rs.map(r => r.species))].sort(),
      answers: { ...entry.answers, ...intersect(rs.map(r => r.answers)) },
    };
  }
  groupOut[g] = entry;
}
fs.writeFileSync(path.join(ROOT, 'data', 'group_prefill.json'), JSON.stringify(groupOut, null, 2) + '\n');
const nSub = Object.values(groupOut).reduce((a, g) => a + Object.keys(g.subgroups).length, 0);
console.log(`group_prefill.json: ${Object.keys(groupOut).length} C&P groups, ${nSub} subgroups`);

