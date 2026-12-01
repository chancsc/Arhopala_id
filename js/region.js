// region.js — country/region selection shared by the species page and C&P+.
// Regions come from the `region` field on tree.json result nodes; nodes without
// one belong to the original Malaysian dataset.

const ArRegion = {
  STORAGE_KEY: 'arhopala-region-v1',
  DEFAULT: 'Malaysia',

  of(node) { return (node && node.region) || this.DEFAULT; },

  list(treeData) {
    const set = new Set([this.DEFAULT]);
    for (const n of Object.values((treeData && treeData.nodes) || {}))
      if (n && n.type === 'result' && n.region) set.add(n.region);
    return [...set].sort((a, b) =>
      a === this.DEFAULT ? -1 : b === this.DEFAULT ? 1 : a.localeCompare(b));
  },

  load(regions) {
    let v = null;
    try { v = localStorage.getItem(this.STORAGE_KEY); } catch (e) {}
    return regions.includes(v) ? v : this.DEFAULT;
  },

  save(region) {
    try { localStorage.setItem(this.STORAGE_KEY, region); } catch (e) {}
  },

  // Renders a labelled <select> into `container`; calls onChange(region).
  mount(container, regions, current, onChange) {
    if (!container) return;
    container.innerHTML = '';
    const label = document.createElement('label');
    label.className = 'region-picker';
    const text = document.createElement('span');
    text.className = 'region-picker-label';
    text.textContent = 'Country';
    const select = document.createElement('select');
    select.className = 'region-picker-select';
    for (const r of regions) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r;
      if (r === current) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      this.save(select.value);
      onChange(select.value);
    });
    label.append(text, select);
    container.appendChild(label);
  },
};
