'use strict';
// Maps edit-question answers onto C&P couplet sides and walks the C&P key.
// Each edit question is one C&P couplet (q.couplet): choice 0 = its entry lead
// (side A, "Yes"), choice 1 = the alternate lead (side B, "No").
// Answers saved under question ids from before the strict C&P question set are
// translated through data/edit_question_legacy.json.

module.exports = function makeCpMap(idKey, questions, legacy = {}) {
  const keyCps = idKey.couplets.filter(c => !c.cpplus_only);
  const leads = idKey.leads;
  const cpByNumA = new Map(keyCps.map(c => [c.num_a, c]));
  const qMap = new Map(questions.map(q => [q.id, q]));

  function choiceSides(q, idx) {
    if (!q.couplet || (idx !== 0 && idx !== 1)) return [];
    return [{ coupletId: q.couplet, side: idx === 0 ? 'A' : 'B', primary: true }];
  }

  // Rename legacy question ids and remap their choice indices.
  function migrate(editAnswers) {
    const out = {};
    for (const [qid, a] of Object.entries(editAnswers || {})) {
      const m = legacy[qid];
      if (!m) { if (!(qid in out)) out[qid] = a; continue; }
      if (a === 'skip') { if (!(m.id in out)) out[m.id] = 'skip'; continue; }
      if (m.choices[a] != null && !(m.id in editAnswers)) out[m.id] = m.choices[a];
    }
    return out;
  }

  // Tail status: an answered couplet that splits tailed from tailless
  // (q.tailed_choice), else the C&P+ Key 0 value q_tail ("0" tailed / "1" tailless).
  function tailedFrom(editAnswers) {
    for (const q of questions) {
      const a = editAnswers[q.id];
      if (q.tailed_choice != null && (a === '0' || a === '1')) return a === q.tailed_choice;
    }
    if (editAnswers.q_tail === '0') return true;
    if (editAnswers.q_tail === '1') return false;
    return null;
  }

  const tailCouplets = questions.filter(q => q.couplet && q.tailed_choice != null);

  // editAnswers: { questionId: "choiceIndex" } → { coupletId: 'A' | 'B' }
  function cpAnswersFrom(editAnswers) {
    const out = {};
    const tailed = tailedFrom(editAnswers);
    if (tailed !== null) {
      // The key re-asks tailed vs tailless; one answer settles every such couplet.
      for (const q of tailCouplets)
        out[q.couplet] = (tailed === (q.tailed_choice === '0')) ? 'A' : 'B';
    }
    for (const [qid, a] of Object.entries(editAnswers)) {
      const q = qMap.get(qid);
      const idx = parseInt(a, 10);
      if (!q || isNaN(idx)) continue;
      for (const s of choiceSides(q, idx)) out[s.coupletId] = s.side;
    }
    return out;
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

  // Leads a species actually matches along a species_paths lead list, as
  // [{ lead, step }] (step = index into the path). A lead counts when it is the
  // statement answered Yes, a connector passed through, or the terminal. Being
  // sent to a lead by a "No" does not count when that lead is itself the next
  // couplet's statement — that couplet decides.
  function affirmedLeads(leadNums) {
    const out = [];
    const isConnector = t => leads[String(t)] !== undefined && !cpByNumA.has(t) && !isTerminal(t);
    let cp = keyCps[0];
    for (let i = 0; i < leadNums.length && cp; i++) {
      const lead = leadNums[i];
      const side = lead === cp.num_a ? 'A' : lead === cp.num_b ? 'B' : null;
      if (!side) break;
      let t;
      if (side === 'A') {
        out.push({ lead: cp.num_a, step: i });
        if (isTerminal(cp.num_a)) break;
        t = cp.num_a + 1;
      } else {
        t = cp.num_b;
      }
      for (let s = 0; isConnector(t) && s < 500; s++, t++) out.push({ lead: t, step: i });
      if (isTerminal(t) && !cpByNumA.has(t)) { out.push({ lead: t, step: i }); break; }
      cp = cpByNumA.get(t);
    }
    return out;
  }

  return { keyCps, choiceSides, migrate, tailedFrom, cpAnswersFrom, walkKey, sidesAlongPath, affirmedLeads };
};
