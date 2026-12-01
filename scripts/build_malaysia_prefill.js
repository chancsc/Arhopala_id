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
const { choiceSides, migrate, cpAnswersFrom, walkKey, sidesAlongPath, affirmedLeads } = require('./lib/cp_map')(idKey, questions, legacy);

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
// A group's baseline is the C&P route its members share into it.
// Membership: the group labels on tree.json result nodes (kept in line with
// C&P), plus C&P's own labels for keyed species with no result node. C&P label
// a route with a parenthetical made only of group names, e.g. "(agelastus
// group; alesia subgroup)"; names inside other parentheticals ("except in
// epimuta and agesilaus groups") are not labels, and a label only counts on a
// lead the species actually matches (affirmedLeads).
// Each member's route runs to the step where it matches its group's label; a
// member C&P never labels contributes its whole route bar the final couplet.
// The intersection over members keeps only the answers they all share.
const qByCouplet = new Map(questions.filter(q => q.couplet).map(q => [q.couplet, q]));

function labelsIn(text) {
  const res = [];
  for (const m of (text || '').matchAll(/\(([^()]*)\)/g)) {
    const parsed = m[1].split(/[;,]/).map(p => p.trim()).filter(Boolean).map(p => p.match(/^([a-z]+) (group|subgroup)$/i));
    if (!parsed.length || parsed.some(p => !p)) continue;
    let group = null;
    for (const p of parsed) {
      if (p[2].toLowerCase() === 'group') { group = p[1].toLowerCase(); res.push({ group, subgroup: null }); }
      else res.push({ group, subgroup: p[1].toLowerCase() });
    }
  }
  return res;
}

// For one keyed species: its couplet sides, and the step at which each group /
// subgroup label is first matched.
function routeInfo(bookKey) {
  const leadNums = idKey.species_paths[bookKey];
  const sides = sidesAlongPath(leadNums);
  const labelStep = new Map(); // "group" or "group/subgroup" → step
  let current = null, cpGroup = null, cpSub = null;
  for (const { lead, step } of affirmedLeads(leadNums)) {
    for (const lab of labelsIn(idKey.leads[String(lead)])) {
      const g = lab.group || current;
      if (!g) continue;
      current = g;
      const key = lab.subgroup ? `${g}/${lab.subgroup}` : g;
      if (!labelStep.has(key)) labelStep.set(key, step);
      cpGroup = g; cpSub = lab.subgroup || (lab.group ? null : cpSub);
    }
  }
  return { sides, labelStep, cpGroup, cpSub };
}

function answersTo(info, key) {
  const step = info.labelStep.has(key) ? info.labelStep.get(key) : info.sides.length - 2;
  const answers = {};
  for (const s of info.sides.slice(0, step + 1)) {
    const q = qByCouplet.get(s.coupletId);
    if (q) answers[q.id] = s.side === 'A' ? '0' : '1';
  }
  return answers;
}

function intersect(sets) {
  if (!sets.length) return {};
  const res = { ...sets[0] };
  for (const s of sets.slice(1)) for (const k of Object.keys(res)) if (s[k] !== res[k]) delete res[k];
  return res;
}

const members = new Map(); // bookKey → { name, group, subgroup }
for (const node of Object.values(tree.nodes)) {
  if (node.type !== 'result' || !(node.name || '').startsWith('Arhopala ')) continue;
  if ((node.region || 'Malaysia') !== 'Malaysia') continue;
  const bookKey = bookKeyFor(node.name);
  const m = (node.group || '').match(/^(.+?) group(?: — (.+?) subgroup)?$/);
  if (!bookKey || !m) continue;
  members.set(bookKey, { name: node.name, group: m[1], subgroup: m[2] || null });
}
// Group labels on result nodes must agree with the labels C&P print on the path.
const labelConflicts = [];
for (const [bookKey, m] of members) {
  const { cpGroup, cpSub } = routeInfo(bookKey);
  if (cpGroup && (cpGroup !== m.group || (cpSub && cpSub !== m.subgroup)))
    labelConflicts.push(`${m.name}: tree.json "${m.group}${m.subgroup ? '/' + m.subgroup : ''}" vs C&P "${cpGroup}${cpSub ? '/' + cpSub : ''}"`);
}
for (const bookKey of bookNames) {
  if (members.has(bookKey)) continue;
  const info = routeInfo(bookKey);
  if (info.cpGroup) members.set(bookKey, { name: bookKey, group: info.cpGroup, subgroup: info.cpSub });
}

const byGroup = {};
for (const [bookKey, m] of members) {
  const info = routeInfo(bookKey);
  const g = byGroup[m.group] = byGroup[m.group] || { names: [], routes: [], subgroups: {} };
  g.names.push(m.name);
  g.routes.push(answersTo(info, m.group));
  if (m.subgroup) {
    const s = g.subgroups[m.subgroup] = g.subgroups[m.subgroup] || { names: [], routes: [] };
    s.names.push(m.name);
    s.routes.push(answersTo(info, `${m.group}/${m.subgroup}`));
  }
}

const groupOut = {};
for (const gName of Object.keys(byGroup).sort()) {
  const g = byGroup[gName];
  const entry = { members: g.names.sort(), answers: intersect(g.routes), subgroups: {} };
  for (const sName of Object.keys(g.subgroups).sort()) {
    const s = g.subgroups[sName];
    entry.subgroups[sName] = { members: s.names.sort(), answers: { ...entry.answers, ...intersect(s.routes) } };
  }
  groupOut[gName] = entry;
}
fs.writeFileSync(path.join(ROOT, 'data', 'group_prefill.json'), JSON.stringify(groupOut, null, 2) + '\n');
const nSub = Object.values(groupOut).reduce((a, g) => a + Object.keys(g.subgroups).length, 0);
console.log(`group_prefill.json: ${Object.keys(groupOut).length} groups, ${nSub} subgroups`);
if (labelConflicts.length) {
  // A warning, not a failure: the compile Action runs this after uploads.
  console.warn('WARNING — group labels that disagree with C&P:\n  ' + labelConflicts.join('\n  '));
}
