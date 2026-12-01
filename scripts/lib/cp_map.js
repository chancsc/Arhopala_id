'use strict';
// Maps edit-question answers onto C&P couplet sides and walks the C&P key.
// Each edit-question choice is the text of one C&P lead. A lead can be both the
// "No" side (num_b) of one couplet and the entry statement (num_a) of the next,
// so a choice may imply a side at more than one couplet; the couplet named in
// the question's cp_ref is primary and wins over implied sides.

module.exports = function makeCpMap(idKey, questions) {
  const keyCps = idKey.couplets.filter(c => !c.cpplus_only);
  const leads = idKey.leads;
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const leadByText = new Map(Object.entries(leads).map(([n, t]) => [norm(t), Number(n)]));
  const cpByNumA = new Map(keyCps.map(c => [c.num_a, c]));
  const qMap = new Map(questions.map(q => [q.id, q]));

  function choiceSides(q, idx) {
    const refs = new Set(q.cp_ref || []);
    const lead = leadByText.get(norm(q.choices[idx]));
    const out = [];
    if (lead != null) {
      for (const c of keyCps) {
        if (c.num_a === lead) out.push({ coupletId: c.id, side: 'A', primary: refs.has(c.num_a) });
        if (c.num_b === lead) out.push({ coupletId: c.id, side: 'B', primary: refs.has(c.num_a) });
      }
    }
    if (!out.some(s => s.primary)) {
      // id_key.json lead text can be enriched beyond keys.txt; fall back to cp_ref.
      const cp = cpByNumA.get((q.cp_ref || [])[0]);
      if (cp && q.choices.length === 2)
        out.push({ coupletId: cp.id, side: idx === 0 ? 'A' : 'B', primary: true });
    }
    return out;
  }

  // C&P re-asks tailed vs tailless at several couplets; edit.html asks it once
  // (q_tail: "0" tailed, "1" tailless). Same detection as ksGateRedundantIds in
  // js/id_keys.js: one side all tailed, the other all tailless, text about tails.
  const gate = idKey.couplets.find(c => c.cpplus_only);
  const tailSides = new Map(); // coupletId → side that means "tailed"
  if (gate) {
    const tailed = new Set(gate.species_a), tailless = new Set(gate.species_b);
    for (const c of keyCps) {
      if (!c.species_a?.length || !c.species_b?.length) continue;
      if (!/tail/i.test(c.a_text || '') && !/tail/i.test(c.b_text || '')) continue;
      const all = (list, set) => list.every(s => set.has(s));
      if (all(c.species_a, tailed) && all(c.species_b, tailless)) tailSides.set(c.id, 'A');
      else if (all(c.species_a, tailless) && all(c.species_b, tailed)) tailSides.set(c.id, 'B');
    }
  }

  // editAnswers: { questionId: "choiceIndex" } → { coupletId: 'A' | 'B' }
  function cpAnswersFrom(editAnswers, label, warn = console.warn) {
    const primary = {}, implied = {};
    if (editAnswers.q_tail === '0' || editAnswers.q_tail === '1') {
      for (const [id, tailedSide] of tailSides)
        implied[id] = editAnswers.q_tail === '0' ? tailedSide : (tailedSide === 'A' ? 'B' : 'A');
    }
    for (const [qid, a] of Object.entries(editAnswers)) {
      const q = qMap.get(qid);
      const idx = parseInt(a, 10);
      if (!q || isNaN(idx) || idx < 0 || idx >= q.choices.length) continue;
      for (const s of choiceSides(q, idx)) {
        const tgt = s.primary ? primary : implied;
        if (s.primary && tgt[s.coupletId] && tgt[s.coupletId] !== s.side)
          warn(`  WARN: ${label}: conflicting answers for couplet ${s.coupletId} (${qid})`);
        tgt[s.coupletId] = s.side;
      }
    }
    return { ...implied, ...primary };
  }

  // Mirrors ksResolve/ksChoose in js/id_keys.js.
  const isTerminal = t => (leads[String(t)] || '').includes('Arhopala');
  function resolve(t) {
    for (let s = 0; leads[String(t)] !== undefined && s < 500; s++, t++) {
      if (cpByNumA.has(t)) return { couplet: cpByNumA.get(t) };
      if (isTerminal(t)) return { terminal: t };
    }
    return {};
  }
  function step(cp, side) {
    if (side === 'A') return isTerminal(cp.num_a) ? { terminal: cp.num_a } : resolve(cp.num_a + 1);
    return resolve(cp.num_b);
  }

  // Walk from Key 1 using cpAnswers. path is a list of chosen leads, the same
  // format as id_key.json species_paths.
  function walkKey(cpAnswers) {
    const path = [];
    let cp = keyCps[0];
    for (let guard = 0; cp && guard < 500; guard++) {
      const side = cpAnswers[cp.id];
      if (!side) return { path, end: { type: 'unanswered', couplet: cp.num_a } };
      path.push(side === 'A' ? cp.num_a : cp.num_b);
      const r = step(cp, side);
      if (r.terminal != null) {
        const m = (leads[String(r.terminal)] || '').match(/\bArhopala\s+\w+(?:\s+\w+)?/);
        return { path, end: { type: 'terminal', lead: r.terminal, species: m ? m[0] : '' } };
      }
      cp = r.couplet;
    }
    return { path, end: { type: 'dead' } };
  }

  // Couplet sides taken along a stored species_paths lead list, in order.
  function sidesAlongPath(leadNums) {
    const out = [];
    let cp = keyCps[0];
    for (const lead of leadNums) {
      if (!cp) break;
      const side = lead === cp.num_a ? 'A' : lead === cp.num_b ? 'B' : null;
      if (!side) break;
      out.push({ coupletId: cp.id, side });
      const r = step(cp, side);
      if (r.terminal != null || !r.couplet) break;
      cp = r.couplet;
    }
    return out;
  }

  return { keyCps, choiceSides, cpAnswersFrom, walkKey, sidesAlongPath };
};
