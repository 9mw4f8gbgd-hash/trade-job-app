const WORD_NUM = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const ALIASES = [
  [/\b1\s*\/\s*2\s*hp\b|\bhalf\s*hp\b|\b1\/2hp\b/g, ' 1/2 hp '],
  [/\b3\s*\/\s*4\s*hp\b|\b3\/4hp\b/g, ' 3/4 hp '],
  [/\b1\s*hp\b|\b1hp\b/g, ' 1 hp '],
  [/\b40\s*[\/\- ]\s*60\b|\b4060\b/g, ' 40/60 '],
  [/\b30\s*[\/\- ]\s*50\b|\b3050\b/g, ' 30/50 '],
  [/\bpitless(?:\s+adapters?)?\b/g, ' pitless adapter '],
  [/\bwax\s*rings?\b/g, ' wax ring '],
  [/\banode(?:\s+rods?)?\b/g, ' anode rod '],
  [/\btorque\s*arrest[eo]rs?\b/g, ' torque arrestor '],
  [/\bsplice\s*kits?\b/g, ' splice kit '],
  [/\bpressure\s*switch(?:es)?\b/g, ' pressure switch '],
  [/\bpressure\s*tanks?\b/g, ' pressure tank '],
  [/\bsubmersible(?:\s+pumps?)?\b/g, ' submersible pump '],
  [/\b(\d+)\s*(?:gal|gallon)s?\s*(?:pressure\s*)?tanks?\b/g, ' pressure tank $1 gal '],
  [/\bt\s*(?:and|&|n)\s*p(?:\s+valves?)?\b|\btp\s+valves?\b/g, ' t and p valve '],
];

const FOLLOW = /\b(?:might need|may need|should replace|recommend(?:ed)?|next year|follow[- ]?up|keep an eye)\b/i;

export function normalizeSpeech(text) {
  let s = String(text || '').toLowerCase().replace(/['’]/g, '');
  for (const [re, to] of ALIASES) s = s.replace(re, to);
  return s.replace(/[^a-z0-9/.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function laborHours(text) {
  const s = String(text || '');
  const patterns = [
    /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr)\s*(?:of\s+)?labor/i,
    /labor(?:\s+hours?)?\s*[:=]?\s*(\d+(?:\.\d+)?)/i,
    /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

function splitFollowUp(text) {
  const raw = String(text || '').trim();
  const m = raw.match(FOLLOW);
  if (!m) return { usedText: raw, follow_up_note: null };
  const idx = Math.max(0, raw.toLowerCase().lastIndexOf(',', m.index) + 1) || m.index;
  const cut = raw.slice(0, idx).replace(/[,\s]+$/, '').trim() || raw.slice(0, m.index).trim();
  return { usedText: cut || raw, follow_up_note: raw.slice(idx || m.index).trim() };
}

function phrasesFor(part) {
  const name = normalizeSpeech(part.name);
  const phrases = new Set([name]);
  if (/pitless/.test(name)) phrases.add('pitless adapter');
  if (/40\/60/.test(name)) { phrases.add('40/60'); phrases.add('40/60 switch'); phrases.add('pressure switch 40/60'); phrases.add('40/60 pressure switch'); }
  if (/30\/50/.test(name)) { phrases.add('30/50'); phrases.add('30/50 switch'); phrases.add('pressure switch 30/50'); phrases.add('30/50 pressure switch'); }
  if (/wax ring/.test(name)) phrases.add('wax ring');
  if (/anode rod/.test(name)) phrases.add('anode rod');
  if (/torque arrestor/.test(name)) phrases.add('torque arrestor');
  if (/splice kit/.test(name)) phrases.add('splice kit');
  if (/pressure tank/.test(name)) {
    const gal = name.match(/(\d+)\s*gal/);
    if (gal) { phrases.add(`pressure tank ${gal[1]} gal`); phrases.add(`${gal[1]} gal`); }
    else phrases.add('pressure tank');
  }
  if (/submersible pump/.test(name)) {
    if (/1\/2 hp/.test(name)) { phrases.add('1/2 hp submersible pump'); phrases.add('submersible pump 1/2 hp'); }
    else if (/3\/4 hp/.test(name)) { phrases.add('3/4 hp submersible pump'); phrases.add('submersible pump 3/4 hp'); }
    else if (/\b1 hp\b/.test(name)) { phrases.add('1 hp submersible pump'); phrases.add('submersible pump 1 hp'); }
    phrases.add('submersible pump');
  }
  if (/t and p valve/.test(name)) phrases.add('t and p valve');
  return [...phrases].filter((p) => p.length >= 3).sort((a, b) => b.length - a.length);
}

function qtyBefore(hay, start) {
  const before = hay.slice(0, start).trim().split(' ').filter(Boolean);
  const last = before[before.length - 1];
  if (!last) return 1;
  if (/^\d+(?:\.\d+)?$/.test(last) && !String(before[before.length - 2] || '').includes('hp')) return Number(last);
  if (WORD_NUM[last]) return WORD_NUM[last];
  return 1;
}

function pickPump(parts, hay) {
  const pumps = parts.filter((p) => /submersible pump/i.test(p.name));
  if (!pumps.length || !/\bsubmersible pump\b/.test(hay)) return null;
  if (/\b1\/2 hp\b/.test(hay)) return pumps.find((p) => /1\/2/.test(p.name)) || null;
  if (/\b3\/4 hp\b/.test(hay)) return pumps.find((p) => /3\/4/.test(p.name)) || null;
  if (/\b1 hp\b/.test(hay)) return pumps.find((p) => /\b1 HP\b/i.test(p.name) || /\b1 hp\b/i.test(p.name)) || null;
  return pumps.length === 1 ? pumps[0] : null;
}

export function parseVisitNote(text, parts = []) {
  const raw = String(text || '').trim();
  const { usedText, follow_up_note } = splitFollowUp(raw);
  const hay = ` ${normalizeSpeech(usedText)} `;
  const items = [];
  const taken = [];
  const overlaps = (start, end) => taken.some(([a, b]) => start < b && end > a);

  const ranked = [];
  for (const part of parts) {
    for (const phrase of phrasesFor(part)) ranked.push({ part, phrase });
  }
  ranked.sort((a, b) => b.phrase.length - a.phrase.length);

  for (const { part, phrase } of ranked) {
    if (items.some((i) => i.name === part.name)) continue;
    const needle = ` ${phrase} `;
    const idx = hay.indexOf(needle);
    if (idx < 0) continue;
    const start = idx + 1;
    const end = idx + needle.length - 1;
    if (overlaps(start, end)) continue;
    if (/submersible pump/.test(phrase) && phrase === 'submersible pump') continue;
    taken.push([start, end]);
    items.push({
      name: part.name,
      price: Number(part.price) || 0,
      qty: qtyBefore(hay, start),
      part_id: part.id || null,
    });
  }

  const pump = pickPump(parts, hay);
  if (pump && !items.some((i) => i.name === pump.name)) {
    items.push({ name: pump.name, price: Number(pump.price) || 0, qty: 1, part_id: pump.id || null });
  }

  if (!items.some((i) => /pressure tank/i.test(i.name)) && /\bpressure tank\b/.test(hay)) {
    const tanks = parts.filter((p) => /pressure tank/i.test(p.name));
    const gal = hay.match(/pressure tank (\d+) gal/);
    const pick = (gal && tanks.find((p) => p.name.includes(gal[1]))) || (tanks.length === 1 ? tanks[0] : tanks.find((p) => /44/.test(p.name))) || tanks[0];
    if (pick) items.push({ name: pick.name, price: Number(pick.price) || 0, qty: 1, part_id: pick.id || null });
  }

  return {
    items,
    labor_hours: laborHours(raw),
    notes: raw,
    follow_up_note,
    source: 'fallback',
  };
}

function matchCatalogName(name, parts) {
  const want = normalizeSpeech(name);
  if (!want) return null;
  return parts.find((p) => normalizeSpeech(p.name) === want)
    || parts.find((p) => {
      const n = normalizeSpeech(p.name);
      return n.includes(want) || want.includes(n);
    })
    || null;
}

async function parseWithOpenAI(text, parts) {
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const catalog = parts.map((p) => p.name).join('; ');
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Extract a field visit into JSON: items (array of {name, qty} using catalog names only), labor_hours (number or null), notes (string), follow_up_note (string or null). Do not invent catalog items. Future recommendations go in follow_up_note, not items.',
        },
        { role: 'user', content: `Catalog: ${catalog}\nVisit note: ${text}` },
      ],
    }),
  });
  if (!r.ok) throw new Error('OpenAI request failed');
  const data = await r.json();
  const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');
  const items = [];
  for (const row of parsed.items || []) {
    const part = matchCatalogName(row.name, parts);
    const qty = Number(row.qty);
    if (!part || !Number.isFinite(qty) || qty <= 0) continue;
    items.push({ name: part.name, price: Number(part.price) || 0, qty, part_id: part.id || null });
  }
  const labor = parsed.labor_hours == null || parsed.labor_hours === '' ? null : Number(parsed.labor_hours);
  return {
    items,
    labor_hours: Number.isFinite(labor) ? labor : laborHours(text),
    notes: String(parsed.notes || text).trim() || String(text).trim(),
    follow_up_note: parsed.follow_up_note ? String(parsed.follow_up_note) : splitFollowUp(text).follow_up_note,
    source: 'openai',
  };
}

export async function parseVisit(text, parts) {
  if (process.env.OPENAI_API_KEY) {
    try {
      return await parseWithOpenAI(text, parts);
    } catch {
      // Fall back to the local parser. Do not log request credentials.
    }
  }
  return parseVisitNote(text, parts);
}
