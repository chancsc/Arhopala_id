# Edit Tool — Post-Export Workflow

How to profile species in edit mode, upload them, and what the GitHub Action builds from them. This is a copy of the live document: [Edit Tool — Post-Export Workflow](https://claude.ai/artifact/CnzwuP7iYD52Fpayi9iQgk).

## 1. Complete species profiles in edit.html

Each question is one Corbet & Pendlebury couplet: 110 in total, in key order, worded exactly as in `keys.txt`. Answer **Yes** if the specimen matches the statement, **No** if it matches the alternate lead.

1. Open **edit.html** and set the **Country** (region), e.g. Sulawesi.
2. Add a species with **+ Add species**, or load the region preset.
3. Pick its **Group** and **Subgroup** in the species header. The lists are the groups C&P name in the key (25 groups, 17 subgroups). Choosing one fills the still-unanswered questions with the key's route into that group, e.g. agelastus › alesia fills 13 answers up to Key 168. It never overwrites an answer you gave; switching group removes the previous group's unchanged answers, and **Clear group prefill** undoes it.
4. A species whose name matches a Malaysian species is also pre-filled from the Malaysian C&P data (`data/malaysia_prefill.json`), including any answers uploaded for it before.
5. Review the **Pre-filled — review these first** section at the top: every pre-filled question, in key order, with where it came from.
6. Work through the rest of the key below it. Once tail status is known (from a tail couplet such as Key 97), questions only for the other kind are hidden. Use **Skip — not applicable** where a couplet does not apply.
7. Each card is labelled as in the book, e.g. **C&P 48 (49)**: lead 48 is the statement (Yes), lead 49 the alternative (No), shown in full under the buttons. Search accepts a key number (`49`, `key 49`, `C&P 49`) and finds the card holding that lead on either side.
8. Progress saves automatically in the browser (`localStorage`). Answers saved under the older question set are converted to the new questions when the page opens or a file is imported.

### Each species' own questions (not C&P)

Below the C&P key, each species has its own questions, e.g. **Own questions for A. alesia (not in C&P)**. In the question form, **Applies to** sets who is asked it: the species you are profiling (the default; other species do not see it) or all species of the country. **Edit question** can change it later; narrowing a shared question to one species removes the other species' answers to it. The C&P key itself is never changed.

1. Click **+ Add a question** (or **+ Add question** in the top bar). Write the question and its answers, then **Save**, or **Save and add another** to go straight on to the next.
2. To start from the book, use **Copy C&P 48** or **Copy C&P 49 as new question** on any card. The copy is tagged "Edited from C&P 49".
3. Choose **Identifies a species** for a question whose answers each describe and name one species, like a C&P closing couplet. One description is enough for a species with no close relative in the country. The species defaults to the one you are profiling and is answered automatically.
4. **Edit question** and **Delete** change only that species' question (a shared one changes for every species). Deleting a species deletes its own questions too.

Uploaded questions come back in later sessions on any device, and the species page lists each species' answers under "&lt;country&gt; characters (not in C&P)".

## 2. Export the profiles JSON

When all species are answered, click **Export JSON for this region** (bottom of the page or top-bar button).

This downloads `arhopala-<region>-profiles.json`:

```json
{
  "region": "Sulawesi",
  "generated": "2026-12-01",
  "questions": [
    {
      "id": "r_sulawesi_underside_ground_colour",
      "question": "Underside ground colour",
      "choices": ["Pale grey-brown", "Hair brown"],
      "species": "Arhopala alesia"
    },
    {
      "id": "r_sulawesi_identifies_a_alesia",
      "question": "Identifies A. alesia",
      "choices": ["Underside pale grey-brown; FW postdiscal band almost black"],
      "species": "Arhopala alesia",
      "type": "identify",
      "identifies": ["Arhopala alesia"]
    }
  ],
  "deleted_questions": [],
  "species": {
    "Arhopala alesia": {
      "inat_id": 12345,
      "inat_url": "https://www.inaturalist.org/observations?taxon_id=12345",
      "group": "agelastus",
      "subgroup": "alesia",
      "answers": {
        "q_cp_1": "0",
        "q_cp_2": "1",
        "q_cp_168": "0",
        "r_sulawesi_underside_ground_colour": "0",
        "r_sulawesi_identifies_a_alesia": "0"
      }
    }
  }
}
```

Each C&P answer is keyed by its couplet: `q_cp_168` = C&P Key 168. `"0"` = Yes (the couplet's statement), `"1"` = No (the alternate lead), `"skip"` = not applicable. Answers to the country's own questions (`r_…`) are the position of the chosen answer. `questions` carries the species' own questions (species = the species it belongs to); `deleted_questions` removes any deleted since the last upload.

## 3. Upload to GitHub — Action compiles automatically

No computer or terminal needed after export.

1. Export JSON from `edit.html` — file downloads as `arhopala-sulawesi-profiles.json`.
2. Go to GitHub repo → `data/` folder → **Add file → Upload files** → upload the JSON → Commit to `main`.
3. The Action runs automatically: it compiles the profiles, builds each country's key, rebuilds the pre-fills, and commits `data/tree.json`, `data/region_questions.json`, `data/keys/`, `data/malaysia_prefill.json` and `data/group_prefill.json` back.

For each uploaded species the compile step stores its answers and group, walks the C&P key with them, and saves the resulting key path. After the Action finishes:

- **Species page:** the species is listed under its country, with its C&P path marked "(from profile)". If C&P key that route out to another species, a note says so.
- **C&P+:** with the country selected, C&P+ walks that country's generated key (below). The species' answers to the country's own questions also appear on the Species page.

You can upload a few species at a time. To change a species later, edit and re-upload it: uploaded answers replace the earlier ones for the same species and country. Malaysian species reopen pre-filled with their latest uploaded answers; for other countries, use **Import JSON** with your last export first.

### The country key in C&P+

Every upload regenerates a dichotomous key for each country with profiled species (`data/keys/<country>.json`), built in this order:

1. Tailed vs tailless (Key 0), if the country has both.
2. The C&P couplets in book order, keeping only those that split the country's species. Kept couplets keep their C&P wording and number.
3. Where the C&P route runs out with several species left, the species' own questions separate them, shown as Key S1, S2 … A question owned by one species asks for that species' answer; every other species counts as "not as described".

The Action log and the key file report what still needs work: species **not yet separated** (answer or add a question that differs) and species **keyed down both sides** because they have no answer to a question the key uses. C&P+ shows when the key was generated and how many species it covers.

## 4. Validation (optional, for local runs)

```bash
# Validate the C&P key tree after any manual edit to data/tree.json
npm run validate-key

# Regenerate the 110 edit-mode questions from notebook_data/keys.txt,
# then the Malaysian and group pre-fills (after keys.txt or hint changes)
npm run build-questions

# Rebuild only the pre-fills (after editing group labels in tree.json)
npm run build-prefill

# Rebuild every country's key from tree.json and region_questions.json
npm run build-region-keys
```

The pre-fill build checks that all 111 C&P-keyed Malaysian species reproduce their book path, and warns if a species' group label in `tree.json` disagrees with the label C&P print on its path.

## 5. Commit and push (GitHub Action only — automatic)

```
The GitHub Action commits data/tree.json, data/region_questions.json,
data/keys/, data/malaysia_prefill.json and data/group_prefill.json back to
main automatically. No manual git steps needed.
```

## Current state (December 2026)

| Step | Status |
| --- | --- |
| edit.html authoring tool | Done |
| Sulawesi preset (16 species) | Done |
| Export JSON | Done |
| Compilation script | Done |
| GitHub Action auto-compile + commit | Done |
| Questions follow the C&P key strictly (110 couplets, key order) | Done |
| Group / subgroup picker with C&P route pre-fill | Done |
| Pre-filled questions shown first for review | Done |
| Country selector on Species page and C&P+ | Done |
| Uploaded species get a C&P path (Species page, C&P+) | Done |
| Country's own questions (add, copy a C&P lead, edit, delete) | Done |
| "Identifies a species" questions (one or more descriptions) | Done |
| Generated country key walked in C&P+ | Done |
| Search by key number; No lead shown on each card | Done |
