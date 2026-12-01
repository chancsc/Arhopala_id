#!/usr/bin/env node
'use strict';
/**
 * build_edit_questions.js — generate data/edit_questions.json strictly from the
 * Corbet & Pendlebury key (notebook_data/keys.txt).
 *
 * One question per C&P couplet in id_key.json, in key order. Like the printed
 * key (and the C&P Key page), each question is the couplet's entry lead stated
 * verbatim: Yes = choice 0 (that lead), No = choice 1 (the alternate lead).
 * Lead text comes from keys.txt, never from id_key.json, which carries some
 * app-side enrichment.
 *
 * Hints are the authored C&P couplet hints (data/id_key_hints.json, the source
 * of the C&P Key page's hints), so both give the same guidance for a couplet.
 *
 * Usage: node scripts/build_edit_questions.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'edit_questions.json');
const idKey = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'id_key.json'), 'utf8'));
const hints = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'id_key_hints.json'), 'utf8'));

// keys.txt lines: "78 (82): text", "79 (80)(81): text", "188 (189, 190): text", "82: text"
const leads = {};
for (const line of fs.readFileSync(path.join(ROOT, 'notebook_data', 'keys.txt'), 'utf8').split('\n')) {
  const m = line.match(/^(\d+)\s*((?:\(\s*\d+(?:\s*,\s*\d+)*\s*\)\s*)*):\s*(.*)$/);
  if (m) leads[m[1]] = m[3].replace(/\s+/g, ' ').trim();
}

const couplets = idKey.couplets.filter(c => !c.cpplus_only);
const gate = idKey.couplets.find(c => c.cpplus_only);
const tailed = new Set(gate ? gate.species_a : []);
const tailless = new Set(gate ? gate.species_b : []);
const all = (list, set) => list.length > 0 && list.every(s => set.has(s));

// Same shape as scripts/apply_id_key_hints.js: a string, or { text, group }.
const hintText = h => (typeof h === 'string' ? h : (h && typeof h.text === 'string' ? h.text : '')).trim();

function section(text) {
  if (/^(♂|♀|male|female)/i.test(text)) return 'Colour & upperside';
  if (/^(underside )?fore ?wing/i.test(text)) return 'Forewing';
  if (/^(underside )?hind ?wing/i.test(text)) return 'Hindwing';
  if (/^under ?side/i.test(text)) return 'Underside';
  return 'Structure';
}

const missing = [];
const questions = couplets.map(c => {
  const a = leads[c.num_a], b = leads[c.num_b];
  if (!a || !b) missing.push(`${c.id}: ${!a ? c.num_a : ''} ${!b ? c.num_b : ''}`.trim());
  const species = [...c.species_a, ...c.species_b];
  const q = {
    id: `q_cp_${c.num_a}`,
    couplet: c.id,
    question: a || '',
    hint: hintText(hints[c.id]) || c.hint || '',
    choices: [a || '', b || ''],
    section: section(a || ''),
    applicable_groups: [],
    applicable_tails: all(species, tailed) ? ['tailed'] : all(species, tailless) ? ['tailless'] : [],
    cp_ref: [c.num_a],
    cp_confidence: 'high',
  };
  // Couplets that split tailed from tailless: which choice means "tailed".
  const textTail = /tail/i.test(a || '') || /tail/i.test(b || '');
  if (textTail && all(c.species_a, tailed) && all(c.species_b, tailless)) q.tailed_choice = '0';
  else if (textTail && all(c.species_a, tailless) && all(c.species_b, tailed)) q.tailed_choice = '1';
  return q;
});

if (missing.length) {
  console.error('Lead text missing from keys.txt for:\n  ' + missing.join('\n  '));
  process.exit(1);
}

fs.writeFileSync(OUT, JSON.stringify(questions, null, 2) + '\n');
console.log(`edit_questions.json: ${questions.length} questions, one per C&P couplet ` +
  `(${questions.filter(q => q.tailed_choice).length} tail couplets)`);
