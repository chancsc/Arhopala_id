#!/usr/bin/env node
'use strict';
/**
 * build_region_keys.js — generate a C&P+-style dichotomous key for each
 * country from its profiled species (tree.json result nodes whose region is
 * not Malaysia) and the country's own questions (data/region_questions.json).
 *
 * How a key is built for one country:
 *   1. Tailed vs tailless first (C&P+ Key 0), when the country has both.
 *   2. Then the C&P key in book order, keeping only couplets that split the
 *      country's species; a couplet every species answers the same way is
 *      passed through. Kept couplets keep their C&P wording and number.
 *   3. Where the C&P route runs out with several species left, the best split
 *      among the country's own questions (then any other C&P couplet) is used,
 *      until each species stands alone. A question with several answers is
 *      asked as one answer vs the rest; an "identifies a species" question
 *      asks for the description of one species.
 *   A species with no answer to a question used for a split is keyed down
 *   both sides. Species no question separates end in a "not yet separated" set.
 *
 * Output (id_key.json format, walked by C&P+ when the country is selected):
 *   data/keys/<country>.json   couplets, leads, lead_labels, species_paths, report
 *   data/keys/index.json       country → file + summary
 *
 * Usage: node scripts/build_region_keys.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const KEYS_DIR = path.join(DATA, 'keys');
const read = f => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const idKey = read('id_key.json');
const tree = read('tree.json');
const regionQs = fs.existsSync(path.join(DATA, 'region_questions.json')) ? read('region_questions.json') : {};
const DEFAULT_REGION = 'Malaysia';

// ── The C&P key (mirrors ksResolve / ksChoose in js/id_keys.js) ─────────────
const book = idKey.couplets.filter(c => !c.cpplus_only);
const cpByNumA = new Map(book.map(c => [c.num_a, c]));
const isTerminal = t => (idKey.leads[String(t)] || '').includes('Arhopala');
function resolve(t) {
  for (let s = 0; idKey.leads[String(t)] !== undefined && s < 500; s++, t++) {
    if (cpByNumA.has(t)) return { couplet: cpByNumA.get(t) };
    if (isTerminal(t)) return { terminal: t };
  }
  return {};
}
function step(cp, side) {
  if (side === 'A') return isTerminal(cp.num_a) ? { terminal: cp.num_a } : resolve(cp.num_a + 1);
  return resolve(cp.num_b);
}

// Statements must not contain "Arhopala": C&P+ treats such a lead as a result.
const noGenus = t => (t || '').replace(/\bArhopala\b/g, 'A.');
const short = n => n.replace(/^Arhopala /, 'A. ');

// ── Splits ───────────────────────────────────────────────────────────────────
// A split puts each species on side 'A', 'B', or null (not answered).
function sideOf(sp, split) {
  if (split.kind === 'gate') return sp.tailed === true ? 'A' : sp.tailed === false ? 'B' : null;
  if (split.kind === 'cp') return sp.cp[split.cp.id] || null;
  const q = split.q;
  if (q.type === 'identify') return q.identifies[split.j] === sp.name ? 'A' : 'B';
  // A question that belongs to one species describes only that species: every
  // other species is "not as described".
  if (q.species && q.species !== sp.name) return 'B';
  const a = sp.answers[q.id];
  if (a === undefined || a === 'skip') return null;
  return Number(a) === split.j ? 'A' : 'B';
}
function partition(S, split) {
  const A = [], B = [], U = [];
  for (const sp of S) { const s = sideOf(sp, split); (s === 'A' ? A : s === 'B' ? B : U).push(sp); }
  return { A, B, U };
}

function splitTexts(split) {
  if (split.kind === 'gate') {
    const g = idKey.couplets.find(c => c.cpplus_only) || {};
    return { a: g.a_text || 'Hindwing tailed.', b: g.b_text || 'Hindwing tailless.' };
  }
  if (split.kind === 'cp') return { a: split.cp.a_text, b: split.cp.b_text };
  const { q, j } = split;
  if (q.type === 'identify') {
    const others = q.choices.filter((_, i) => i !== j);
    // One description alone: the species it names, or 'not as described'.
    if (!others.length) return { a: q.choices[j], b: 'Not as described above.' };
    return { a: q.choices[j], b: others.length === 1 ? others[0] : `Not as above: ${others.join(' / ')}` };
  }
  const yesNo = q.choices.length === 2 && /^yes$/i.test(q.choices[0]) && /^no$/i.test(q.choices[1]);
  if (q.species) {
    // The owning species' answer vs every other species.
    const a = yesNo ? (j === 0 ? q.question : `Not so: ${q.question}`) : `${q.question} — ${q.choices[j]}`;
    return { a, b: 'Not as described above.' };
  }
  if (yesNo) return j === 0 ? { a: q.question, b: `Not so: ${q.question}` } : { a: `Not so: ${q.question}`, b: q.question };
  const others = q.choices.filter((_, i) => i !== j);
  return { a: `${q.question} — ${q.choices[j]}`, b: `${q.question} — ${others.join(' / ')}` };
}

// Lexicographic "x before y" for score arrays.
function lexLess(x, y) {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

// ── Build one country's key as a tree ────────────────────────────────────────
function buildTree(species, ownQs) {
  const report = { kept_cp: new Set(), own_used: new Set(), keyed_twice: [], unseparated: [], unanswered_route: [] };

  function decision(split, S, nextA, nextB) {
    const { A, B, U } = partition(S, split);
    for (const sp of U) report.keyed_twice.push({ species: sp.name, at: label(split) });
    return {
      split, species: S.map(s => s.name),
      A: build([...A, ...U], nextA), B: build([...B, ...U], nextB),
    };
  }

  function label(split) {
    return split.kind === 'cp' ? `C&P Key ${split.cp.num_a}` : split.kind === 'gate' ? 'Key 0' : `"${split.q.question}"`;
  }

  // nextCp: the C&P couplet the route is at (null once the route has run out)
  function build(S, nextCp) {
    if (S.length === 1) return { leaf: S[0].name };
    let cp = nextCp;
    while (cp) {
      const { A, B, U } = partition(S, { kind: 'cp', cp });
      if (A.length && B.length) {
        report.kept_cp.add(cp.num_a);
        const a = step(cp, 'A'), b = step(cp, 'B');
        return decision({ kind: 'cp', cp }, S, a.couplet || null, b.couplet || null);
      }
      if (!A.length && !B.length) {
        report.unanswered_route.push({ key: cp.num_a, species: U.map(s => s.name) });
        break;
      }
      const r = step(cp, A.length ? 'A' : 'B');
      cp = r.couplet || null;
    }
    // The C&P route has run out: separate with the country's questions first,
    // then any other C&P couplet the species have answered.
    const candidates = [];
    ownQs.forEach((q, qi) => {
      const ownerAns = q.species ? (species.find(sp => sp.name === q.species) || { answers: {} }).answers[q.id] : undefined;
      const js = q.type === 'identify' ? q.choices.map((_, j) => j)
        : q.species ? (ownerAns !== undefined && ownerAns !== 'skip' ? [Number(ownerAns)] : [])
        : q.choices.length === 2 ? [0] : q.choices.map((_, j) => j);
      for (const j of js) candidates.push({ split: { kind: 'own', q, j }, pref: 0, order: qi });
    });
    book.forEach((c, i) => candidates.push({ split: { kind: 'cp', cp: c }, pref: 1, order: i }));
    let best = null;
    for (const c of candidates) {
      const p = partition(S, c.split);
      if (!p.A.length || !p.B.length) continue;
      const score = [p.U.length, -Math.min(p.A.length, p.B.length), c.pref, c.order];
      if (!best || lexLess(score, best.score)) best = { ...c, score };
    }
    if (!best) {
      report.unseparated.push(S.map(s => s.name));
      return { unresolved: S.map(s => s.name) };
    }
    if (best.split.kind === 'own') report.own_used.add(best.split.q.id);
    else report.kept_cp.add(best.split.cp.num_a);
    return decision(best.split, S, null, null);
  }

  const hasTailed = species.some(s => s.tailed === true), hasTailless = species.some(s => s.tailed === false);
  const root = hasTailed && hasTailless
    ? decision({ kind: 'gate' }, species, book[0], book[0])
    : build(species, book[0]);
  return { root, report };
}

// ── Serialise to the id_key.json format C&P+ walks ───────────────────────────
// Serial lead numbering: a couplet at n continues with its A side at n + 1
// (ksChoose 'A' → resolve(n + 1)); its B side starts at num_b. A leaf is a
// lead naming the species; an unresolved set is a couplet flagged unresolved.
function serialise(root) {
  const couplets = [], leads = {}, labels = {};
  let next = 0, own = 0;
  const ownLabel = new Map();

  function displayFor(split) {
    if (split.kind === 'gate') return '0';
    if (split.kind === 'cp') return String(split.cp.num_a);
    const key = `${split.q.id}#${split.j}`;
    if (!ownLabel.has(key)) ownLabel.set(key, `S${++own}`);
    return ownLabel.get(key);
  }

  function emit(node, viaText, viaLabel) {
    const n = next++;
    if (node.leaf) {
      // The branch's description, minus any species C&P name at its end, then the species.
      const desc = noGenus(viaText || '').replace(/\s*\.{2,}\s*(A\.|Arhopala)\s[^.]*$/, '').replace(/\.?\s*$/, '.');
      leads[n] = `${desc === '.' ? '' : desc + ' '}... ${node.leaf}`;
      labels[n] = viaLabel || String(n);
      return n;
    }
    if (node.unresolved) {
      leads[n] = `Not yet separated: ${node.unresolved.map(short).join(', ')}.`;
      labels[n] = viaLabel || String(n);
      couplets.push({
        id: `rk_${n}`, num_a: n, num_b: n, display: labels[n],
        a_text: leads[n], b_text: '', unresolved: node.unresolved,
        species_a: node.unresolved, species_b: [], upperside: false, skippable: false, hint: '',
      });
      return n;
    }
    const t = splitTexts(node.split);
    const disp = displayFor(node.split);
    const src = node.split.kind === 'cp' ? node.split.cp : {};
    const c = {
      id: `rk_${n}`, num_a: n, num_b: null, display: disp,
      a_text: noGenus(t.a), b_text: noGenus(t.b),
      species_a: [], species_b: [],
      upperside: !!src.upperside, skippable: !!src.skippable,
      ...(src.cd_type ? { cd_type: src.cd_type } : {}), ...(src.cd_label ? { cd_label: src.cd_label } : {}),
      hint: node.split.kind === 'own' ? (node.split.q.hint || '') : (src.hint || ''),
      guide_phrase: src.guide_phrase || '', guide_link: src.guide_link || '',
      invert: !!src.invert, statement: src.statement || '',
      ...(node.split.kind === 'gate' ? { cpplus_only: true } : {}),
      source: node.split.kind === 'own' ? { question: node.split.q.id, answer: node.split.j } : node.split.kind === 'cp' ? { cp: src.id } : { gate: true },
    };
    leads[n] = c.a_text;
    labels[n] = disp;
    couplets.push(c);
    const bookLabel = side => node.split.kind === 'cp' ? String(side === 'A' ? src.num_a : src.num_b) : disp;
    emit(node.A, t.a, bookLabel('A'));
    c.num_b = emit(node.B, t.b, bookLabel('B'));
    return n;
  }

  emit(root.leaf ? { unresolved: [root.leaf] } : root, '', '');
  couplets.sort((a, b) => a.num_a - b.num_a);
  return { couplets, leads, labels };
}

// Species lists per couplet side, and each species' path (chosen leads).
function annotate(key, species) {
  const byNum = new Map(key.couplets.map(c => [c.num_a, c]));
  const isTerm = t => (key.leads[String(t)] || '').includes('Arhopala');
  const res = t => {
    for (let s = 0; key.leads[String(t)] !== undefined && s < 2000; s++, t++) {
      if (byNum.has(t)) return { couplet: byNum.get(t) };
      if (isTerm(t)) return { terminal: t };
    }
    return {};
  };
  const qById = new Map(Object.values(regionQs).flat().map(q => [q.id, q]));
  const splitOf = c => c.source && c.source.question
    ? { kind: 'own', q: qById.get(c.source.question), j: c.source.answer }
    : c.source && c.source.cp ? { kind: 'cp', cp: book.find(b => b.id === c.source.cp) } : { kind: 'gate' };

  const paths = {};
  let selfOk = 0;
  const selfFail = [];
  for (const sp of species) {
    // Walk every side the species can go (unanswered → both), collecting its leaves.
    const ends = [];
    const walk = (cp, trail, depth) => {
      if (!cp || depth > 400) return;
      if (cp.unresolved) {
        if (cp.unresolved.includes(sp.name)) ends.push({ trail: [...trail, cp.num_a], name: sp.name, unresolved: true });
        return;
      }
      const s = sideOf(sp, splitOf(cp));
      for (const side of s ? [s] : ['A', 'B']) {
        (side === 'A' ? cp.species_a : cp.species_b).includes(sp.name) || (side === 'A' ? cp.species_a : cp.species_b).push(sp.name);
        const r = side === 'A' ? res(cp.num_a + 1) : res(cp.num_b);
        const lead = side === 'A' ? cp.num_a : cp.num_b;
        if (r.terminal != null) {
          const m = (key.leads[String(r.terminal)] || '').match(/\.\.\. (Arhopala .+)$/);
          ends.push({ trail: [...trail, lead], name: m ? m[1] : '' });
        } else walk(r.couplet, [...trail, lead], depth + 1);
      }
    };
    walk(key.couplets.find(c => c.num_a === 0) || key.couplets[0], [], 0);
    const own = ends.filter(e => e.name === sp.name);
    paths[sp.name] = own.length ? own[0].trail : [];
    if (own.length && ends.every(e => e.name === sp.name)) selfOk++;
    else selfFail.push(`${sp.name} → ${[...new Set(ends.map(e => e.name || '?'))].join(', ')}`);
  }
  // Species lists must cover every species reaching each side, even ones that
  // reach it only through a sibling's route; tidy order for display.
  for (const c of key.couplets) { c.species_a.sort(); c.species_b.sort(); }
  return { paths, selfOk, selfFail };
}

// ── Main ─────────────────────────────────────────────────────────────────────
const byRegion = new Map();
for (const node of Object.values(tree.nodes)) {
  if (!node || node.type !== 'result' || !node.name || !node.cp_answers) continue;
  const region = node.region || DEFAULT_REGION;
  if (region === DEFAULT_REGION) continue;
  if (!byRegion.has(region)) byRegion.set(region, []);
  byRegion.get(region).push({
    name: node.name, cp: node.cp_answers, tailed: typeof node.tailed === 'boolean' ? node.tailed : null,
    answers: node.edit_answers || {},
  });
}

fs.mkdirSync(KEYS_DIR, { recursive: true });
const index = {};
const generated = new Date().toISOString().slice(0, 10);
for (const [region, species] of [...byRegion].sort()) {
  species.sort((a, b) => a.name.localeCompare(b.name));
  const ownQs = (regionQs[region] || []).filter(q => q && Array.isArray(q.choices) && q.choices.length >= (q.type === 'identify' ? 1 : 2));
  const { root, report } = buildTree(species, ownQs);
  const key = serialise(root);
  const { paths, selfOk, selfFail } = annotate(key, species);
  const slug = region.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const out = {
    region, generated, source: 'Generated from edit-mode profiles: C&P couplets in book order, then this country\'s own questions.',
    couplets: key.couplets, leads: key.leads, lead_labels: key.labels, species_paths: paths,
    report: {
      species: species.length,
      couplets: key.couplets.filter(c => !c.unresolved).length,
      cp_couplets_kept: [...report.kept_cp].sort((a, b) => a - b),
      own_questions_used: [...report.own_used],
      unseparated: report.unseparated,
      keyed_twice: report.keyed_twice,
      route_unanswered: report.unanswered_route,
      self_check: { ok: selfOk, of: species.length, failures: selfFail },
    },
  };
  fs.writeFileSync(path.join(KEYS_DIR, `${slug}.json`), JSON.stringify(out, null, 2) + '\n');
  index[region] = {
    file: `keys/${slug}.json`, generated, species: species.length,
    unseparated: report.unseparated.reduce((a, s) => a + s.length, 0),
  };
  console.log(`${region}: ${species.length} species → ${out.report.couplets} couplets ` +
    `(${out.report.cp_couplets_kept.length} from C&P, ${out.report.own_questions_used.length} own questions); ` +
    `self-check ${selfOk}/${species.length}`);
  for (const set of report.unseparated) console.log(`  not yet separated: ${set.map(short).join(', ')} — answer a question that differs, or add one`);
  for (const t of report.keyed_twice) console.log(`  keyed down both sides: ${short(t.species)} at ${t.at} (no answer)`);
  for (const g of report.unanswered_route) console.log(`  C&P Key ${g.key} unanswered by: ${g.species.map(short).join(', ')}`);
  for (const f of selfFail) console.log(`  self-check: ${f}`);
}
fs.writeFileSync(path.join(KEYS_DIR, 'index.json'), JSON.stringify(index, null, 2) + '\n');
if (!byRegion.size) console.log('No profiled species outside Malaysia yet — no country keys to build.');
