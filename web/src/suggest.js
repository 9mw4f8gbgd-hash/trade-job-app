const RULES = [
  {
    when: (name) => /submersible pump|pump pull|pump replacement/i.test(name),
    want: [/splice kit/i, /torque arrestor/i, /safety rope/i, /submersible (wire|cable)|wire\/submersible|submersible cable/i],
  },
  {
    when: (name) => /pressure switch/i.test(name),
    want: [/pressure gauge/i, /brass nipple/i],
  },
  {
    when: (name) => /water heater|heater element/i.test(name),
    want: [/anode rod/i, /t and p|t&p|relief valve/i],
  },
  {
    when: (name) => /toilet|flapper|fill valve|wax ring/i.test(name),
    want: [/wax ring/i, /closet bolt/i, /supply line/i],
  },
];

export function suggestMissedParts(items, catalog) {
  const used = (items || []).map((i) => String(i?.name || '')).filter(Boolean);
  if (!used.length) return [];
  const have = new Set(used.map((n) => n.toLowerCase()));
  const out = [];
  const seen = new Set();
  for (const rule of RULES) {
    if (!used.some((name) => rule.when(name))) continue;
    for (const pattern of rule.want) {
      const hit = (catalog || []).find((p) => pattern.test(p.name) && !have.has(String(p.name).toLowerCase()));
      if (!hit || seen.has(hit.name)) continue;
      seen.add(hit.name);
      out.push({ name: hit.name, price: Number(hit.price) || 0, id: hit.id || null });
    }
  }
  return out;
}
