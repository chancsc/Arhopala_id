#!/usr/bin/env node
'use strict';
/**
 * compile_region_profiles.js — convert an exported edit.html profiles JSON into
 * Feature Scoring result nodes and merge them into data/tree.json.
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
 *      result node (does not overwrite existing features).
 *   4. For species not yet in tree.json: creates a new result node and appends
 *      it to tree.nodes. Does NOT wire it into the decision-tree walk (that is a
 *      separate authoring step); Feature Scoring reads all result nodes directly.
 *   5. Writes the updated tree.json.
 *
 */

const fs   = require('fs');
const path = require('path');

const ROOT         = path.resolve(__dirname, '..');
const TREE_PATH    = path.join(ROOT, 'data', 'tree.json');
const QUESTIONS_PATH = path.join(ROOT, 'data', 'edit_questions.json');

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

// Build question lookup: id → { question, choices }
const qMap = new Map(questions.map(q => [q.id, q]));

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

// ── Process each species ───────────────────────────────────────────────────
let created = 0, updated = 0, skipped = 0;

for (const [speciesName, sp] of Object.entries(profiles.species)) {
  const answers = sp.answers || {};

  // Build features from answered questions
  const newFeatures = {};
  for (const [qid, answerIdx] of Object.entries(answers)) {
    if (answerIdx === 'skip') continue;
    const q = qMap.get(qid);
    if (!q) { console.warn(`  WARN: question ${qid} not found in edit_questions.json`); continue; }
    const idx = parseInt(answerIdx, 10);
    if (isNaN(idx) || idx < 0 || idx >= q.choices.length) {
      console.warn(`  WARN: ${speciesName} / ${qid}: invalid answer index "${answerIdx}"`);
      continue;
    }
    newFeatures[q.question] = q.choices[idx];
  }

  if (Object.keys(newFeatures).length === 0) {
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

  if (existing) {
    // Merge: new features fill gaps; existing features are not overwritten
    const [nodeId, node] = existing;
    const before = Object.keys(node.features || {}).length;
    // Existing entries win over incoming ones
    node.features = { ...newFeatures, ...(node.features || {}) };
    const after = Object.keys(node.features).length;
    console.log(`  UPDATE ${nodeId} (${speciesName}): +${after - before} features (${after} total)`);
    updated++;
  } else {
    // Create new result node
    const nodeId = makeNodeId(speciesName, region);
    nodes[nodeId] = {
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
}

// ── Write output ───────────────────────────────────────────────────────────
fs.writeFileSync(TREE_PATH, JSON.stringify(tree, null, 2) + '\n');

console.log(`\nDone: ${created} created, ${updated} updated, ${skipped} skipped.`);
