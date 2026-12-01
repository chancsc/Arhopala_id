#!/usr/bin/env node
'use strict';
/**
 * compile_region_profiles.js — convert an exported edit.html profiles JSON into
 * region-scoped result nodes and merge them into data/tree.json.
 *
 * Usage:
 *   node scripts/compile_region_profiles.js <profiles.json>
 *   node scripts/compile_region_profiles.js data/arhopala-sulawesi-profiles.json
 *
 * What it does:
 *   1. Reads the profiles JSON (exported by edit.html).
 *   2. For each species + answered question, maps the Yes/No answer to the
 *      corresponding C&P lead text using edit_questions.json.
 *   3. For species already in tree.json: merges new features into the existing
 *      result node (uploaded answers overwrite existing ones).
 *   4. For species not yet in tree.json: creates a new result node and appends
 *      it to tree.nodes. Does NOT wire it into the decision-tree walk.
 *   5. Stores the raw answers (edit_answers), tail status (tailed), the C&P
 *      couplet sides they imply (cp_answers) and the resulting C&P key walk
 *      (cp_path, cp_path_end). The species page and C&P+ page read these.
 *   6. Publishes the country's own questions (not C&P) to data/region_questions.json.
 *   7. Writes the updated tree.json.
 *
 */

const fs   = require('fs');
const path = require('path');

const ROOT         = path.resolve(__dirname, '..');
const TREE_PATH    = path.join(ROOT, 'data', 'tree.json');
const QUESTIONS_PATH = path.join(ROOT, 'data', 'edit_questions.json');
const ID_KEY_PATH  = path.join(ROOT, 'data', 'id_key.json');
const LEGACY_PATH  = path.join(ROOT, 'data', 'edit_question_legacy.json');
const REGION_Q_PATH = path.join(ROOT, 'data', 'region_questions.json');

// ── Args ───────────────────────────────────────────────────────────────────
const profilesPath = process.argv[2];
if (!profilesPath) {
  console.error('Usage: node scripts/compile_region_profiles.js <profiles.json>');
  process.exit(1);
}
if (!fs.existsSync(profilesPath)) {
  console.error('File not found:', profilesPath);
  process.exit(1);
}

// ── Load inputs ────────────────────────────────────────────────────────────
const tree      = JSON.parse(fs.readFileSync(TREE_PATH,     'utf8'));
const questions = JSON.parse(fs.readFileSync(QUESTIONS_PATH,'utf8'));
const profiles  = JSON.parse(fs.readFileSync(profilesPath,  'utf8'));

const nodes = tree.nodes;

// ── The country's own questions (not C&P) ─────────────────────────────────
// Published per country in data/region_questions.json so edit mode and the
// species page can show them. Uploaded questions replace earlier versions with
// the same id; deleted_questions removes them. The C&P files are never touched.
const regionQs = fs.existsSync(REGION_Q_PATH) ? JSON.parse(fs.readFileSync(REGION_Q_PATH, 'utf8')) : {};
if (profiles.region && (Array.isArray(profiles.questions) || Array.isArray(profiles.deleted_questions))) {
  const deleted = new Set(profiles.deleted_questions || []);
  const list = (regionQs[profiles.region] || []).filter(q => !deleted.has(q.id));
  for (const q of profiles.questions || []) {
    if (!q || !q.id || !q.question || !Array.isArray(q.choices) || q.choices.length < (q.type === 'identify' ? 1 : 2)) continue;
    const clean = { id: q.id, question: q.question, hint: q.hint || '', choices: q.choices,
      ...(q.species ? { species: q.species } : {}),
      ...(q.type === 'identify' && Array.isArray(q.identifies) ? { type: 'identify', identifies: q.identifies } : {}),
      ...(q.based_on ? { based_on: q.based_on } : {}),
      ...(q.based_on_lead != null ? { based_on_lead: q.based_on_lead } : {}) };
    const i = list.findIndex(x => x.id === q.id);
    if (i >= 0) list[i] = clean; else list.push(clean);
  }
  regionQs[profiles.region] = list;
  console.log(`  ${profiles.region}: ${list.length} own question${list.length === 1 ? '' : 's'} (not C&P)`);
}

// Question lookup: id → { question, choices } — C&P questions plus this country's own.
const qMap = new Map([...questions, ...(regionQs[profiles.region] || [])].map(q => [q.id, q]));

// ── Helper: derive a node id from a species name + region ─────────────────
function makeNodeId(speciesName, region) {
  // "Arhopala eumolphus" + "sulawesi" → "r_eumolphus_sulawesi"
  // "Arhopala eumolphus maxwelli" + "malaysia" → "r_eumolphus_maxwelli_malaysia"
  const parts = speciesName.trim().split(/\s+/).slice(1); // drop "Arhopala"
  const regionSlug = region ? '_' + region.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const base  = 'r_' + parts.map(p => p.toLowerCase().replace(/[^a-z0-9]/g, '')).join('_') + regionSlug;
  // Avoid collisions with existing ids
  if (!nodes[base]) return base;
  let n = 2;
  while (nodes[base + '_' + n]) n++;
  return base + '_' + n;
}

// ── C&P key mapping ────────────────────────────────────────────────────────
const idKey = JSON.parse(fs.readFileSync(ID_KEY_PATH, 'utf8'));
const legacy = JSON.parse(fs.readFileSync(LEGACY_PATH, 'utf8'));
const { migrate, tailedFrom, cpAnswersFrom, walkKey } = require('./lib/cp_map')(idKey, questions, legacy);

// ── Process each species ───────────────────────────────────────────────────
let created = 0, updated = 0, skipped = 0;

for (const [speciesName, sp] of Object.entries(profiles.species)) {
  // Exports made before the strict C&P question set use older question ids.
  const answers = migrate(sp.answers || {});

  // Build features from answered questions
  const newFeatures = {};
  for (const [qid, answerIdx] of Object.entries(answers)) {
    if (answerIdx === 'skip' || qid === 'q_tail') continue;
    const q = qMap.get(qid);
    if (!q) { console.warn(`  WARN: question ${qid} not found in edit_questions.json`); continue; }
    const idx = parseInt(answerIdx, 10);
    if (isNaN(idx) || idx < 0 || idx >= q.choices.length) {
      console.warn(`  WARN: ${speciesName} / ${qid}: invalid answer index "${answerIdx}"`);
      continue;
    }
    newFeatures[q.question] = q.choices[idx];
  }

  if (Object.keys(newFeatures).length === 0 && !('q_tail' in answers)) {
    console.log(`  SKIP ${speciesName} — no answered questions`);
    skipped++;
    continue;
  }

  const region = profiles.region || null;

  // Find existing result node by name AND region — same species from different
  // regions get separate nodes so their features never mix.
  const existing = Object.entries(nodes).find(
    ([, n]) => n.type === 'result' && n.name === speciesName && (n.region || null) === region
  );

  let nodeId, node;
  if (existing) {
    // Merge: new answers overwrite existing ones (uploaded data wins)
    [nodeId, node] = existing;
    const before = Object.keys(node.features || {}).length;
    node.features = { ...(node.features || {}), ...newFeatures };
    const after = Object.keys(node.features).length;
    console.log(`  UPDATE ${nodeId} (${speciesName}): +${after - before} features (${after} total)`);
    updated++;
  } else {
    nodeId = makeNodeId(speciesName, region);
    node = nodes[nodeId] = {
      type:    'result',
      id:      nodeId,
      name:    speciesName,
      taxon_id: sp.inat_id   || null,
      inat_url: sp.inat_url  || null,
      region,
      features: newFeatures,
    };
    console.log(`  CREATE ${nodeId} (${speciesName}): ${Object.keys(newFeatures).length} features`);
    created++;
  }
  if (!node.taxon_id && sp.inat_id) node.taxon_id = sp.inat_id;
  if (!node.inat_url && sp.inat_url) node.inat_url = sp.inat_url;
  if (sp.group) node.group = `${sp.group} group` + (sp.subgroup ? ` — ${sp.subgroup} subgroup` : '');

  // Raw answers (uploaded wins; 'skip' clears a previous answer) drive the C&P data.
  const editAnswers = migrate(node.edit_answers || {});
  for (const [qid, a] of Object.entries(answers)) {
    if (a === 'skip') delete editAnswers[qid]; else editAnswers[qid] = String(a);
  }
  node.edit_answers = editAnswers;
  node.tailed = tailedFrom(editAnswers);
  node.cp_answers = cpAnswersFrom(editAnswers);
  const walk = walkKey(node.cp_answers);
  node.cp_path = walk.path;
  node.cp_path_end = walk.end;
  const endDesc = walk.end.type === 'terminal'
    ? `ends at lead ${walk.end.lead} (${walk.end.species})`
    : walk.end.type === 'unanswered' ? `stops at unanswered Key ${walk.end.couplet}` : 'dead end';
  console.log(`         C&P: ${Object.keys(node.cp_answers).length} couplets answered; path ${walk.path.length} steps, ${endDesc}`);
}

// ── Write output ───────────────────────────────────────────────────────────
fs.writeFileSync(TREE_PATH, JSON.stringify(tree, null, 2) + '\n');
fs.writeFileSync(REGION_Q_PATH, JSON.stringify(regionQs, null, 2) + '\n');

console.log(`\nDone: ${created} created, ${updated} updated, ${skipped} skipped.`);
