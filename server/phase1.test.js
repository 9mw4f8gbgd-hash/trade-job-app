import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from './index.js';
import { q } from './db.js';
import { hashPassword } from './auth.js';
import { parseVisitNote } from './parse.js';
import { suggestMissedParts } from '../web/src/suggest.js';

async function boot() {
  delete process.env.DATABASE_URL;
  delete process.env.OPENAI_API_KEY;
  const server = await start(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const send = async (path, { body, token, method } = {}) => {
    const r = await fetch(base + path, {
      method: method || (body !== undefined ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await r.json().catch(() => ({}));
    return { status: r.status, json };
  };
  const login = async (email) => (await send('/auth/login', { body: { email, password: 'demo1234' } })).json.token;
  return { server, send, login, token: await login('owner@demo.test') };
}

const SAMPLE = 'Replaced 1hp submersible pump, 40-60 pressure switch, pitless adapter, 2.5 hours labor, tank looks old might need a 44 gal tank next year';

describe('phase 1 visit parse, suggestions, money summary, and nudges', { concurrency: false }, () => {
  test('keyless parser matches catalog slang, labor hours, and keeps notes', async () => {
    const { server, send, token } = await boot();
    try {
      const unauth = await send('/visits/parse', { body: { text: SAMPLE } });
      assert.equal(unauth.status, 401);

      const empty = await send('/visits/parse', { body: { text: '   ' }, token });
      assert.equal(empty.status, 400);

      const parsed = await send('/visits/parse', { body: { text: SAMPLE }, token });
      assert.equal(parsed.status, 200);
      assert.equal(parsed.json.source, 'fallback');
      assert.equal(parsed.json.labor_hours, 2.5);
      const names = parsed.json.items.map((i) => i.name);
      assert.ok(names.includes('Submersible pump 1 HP'), names.join(', '));
      assert.ok(names.includes('Pressure switch 40/60'), names.join(', '));
      assert.ok(names.includes('Pitless adapter 1 in'), names.join(', '));
      assert.equal(names.includes('Pressure tank 44 gal'), false);
      assert.equal(parsed.json.items.find((i) => i.name === 'Submersible pump 1 HP').qty, 1);
      assert.equal(parsed.json.items.find((i) => i.name === 'Submersible pump 1 HP').price, 789);
      assert.match(parsed.json.notes, /tank looks old/i);
      assert.match(String(parsed.json.follow_up_note || ''), /44 gal/i);

      const slang = await send('/visits/parse', {
        body: { text: 'Used 2 wax rings, anode rod, 40 60 switch, torque arrestor, splice kit, 1.5 hrs' },
        token,
      });
      assert.equal(slang.status, 200);
      const slangNames = slang.json.items.map((i) => i.name);
      assert.ok(slangNames.includes('Wax ring'));
      assert.equal(slang.json.items.find((i) => i.name === 'Wax ring').qty, 2);
      assert.ok(slangNames.includes('Anode rod'));
      assert.ok(slangNames.includes('Pressure switch 40/60'));
      assert.ok(slangNames.includes('Torque arrestor'));
      assert.ok(slangNames.includes('Splice kit'));
      assert.equal(slang.json.labor_hours, 1.5);

      const local = parseVisitNote('pitless and pressure tank', [
        { name: 'Pitless adapter 1 in', price: 79 },
        { name: 'Pressure tank 44 gal', price: 449 },
      ]);
      assert.ok(local.items.some((i) => i.name === 'Pitless adapter 1 in'));
      assert.ok(local.items.some((i) => i.name === 'Pressure tank 44 gal'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('visit parse stays inside the shop catalog', async () => {
    const { server, send, token } = await boot();
    try {
      const shop2 = (await q("INSERT INTO shops (name, trade) VALUES ('Other Wells', 'well') RETURNING id"))[0];
      await q('INSERT INTO users (shop_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,$5)', [
        shop2.id, 'other-parse@demo.test', 'Other', hashPassword('demo1234'), 'owner',
      ]);
      await q("INSERT INTO parts (shop_id, name, price, trade) VALUES ($1, 'Shop B mystery widget', 12, 'well')", [shop2.id]);
      const token2 = (await send('/auth/login', { body: { email: 'other-parse@demo.test', password: 'demo1234' } })).json.token;

      const demo = await send('/visits/parse', { body: { text: 'installed shop b mystery widget and a splice kit' }, token });
      assert.equal(demo.status, 200);
      assert.equal(demo.json.items.some((i) => i.name === 'Shop B mystery widget'), false);
      assert.ok(demo.json.items.some((i) => i.name === 'Splice kit'));

      const other = await send('/visits/parse', { body: { text: 'installed shop b mystery widget and a splice kit' }, token: token2 });
      assert.equal(other.status, 200);
      assert.ok(other.json.items.some((i) => i.name === 'Shop B mystery widget'));
      assert.equal(other.json.items.some((i) => i.name === 'Splice kit'), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('missed-parts helper suggests catalog consumables only after a tap-ready match', () => {
    const catalog = [
      { name: 'Submersible pump 1 HP', price: 789 },
      { name: 'Splice kit', price: 14 },
      { name: 'Torque arrestor', price: 18 },
      { name: 'Safety rope per ft', price: 0.45 },
      { name: 'Submersible wire 12/2 per ft', price: 1.6 },
      { name: 'Pressure switch 40/60', price: 38 },
      { name: 'Pressure gauge', price: 12 },
      { name: 'Water heater element', price: 28 },
      { name: 'Anode rod', price: 39 },
      { name: 'T and P valve', price: 24 },
      { name: 'Toilet flapper', price: 9 },
      { name: 'Wax ring', price: 7 },
      { name: 'Supply line toilet', price: 8 },
    ];
    const pump = suggestMissedParts([{ name: 'Submersible pump 1 HP', qty: 1 }], catalog);
    const pumpNames = pump.map((p) => p.name);
    assert.ok(pumpNames.includes('Splice kit'));
    assert.ok(pumpNames.includes('Torque arrestor'));
    assert.ok(pumpNames.includes('Safety rope per ft'));
    assert.ok(pumpNames.includes('Submersible wire 12/2 per ft'));
    assert.equal(pumpNames.includes('Submersible pump 1 HP'), false);

    const already = suggestMissedParts([
      { name: 'Submersible pump 1 HP', qty: 1 },
      { name: 'Splice kit', qty: 1 },
    ], catalog);
    assert.equal(already.some((p) => p.name === 'Splice kit'), false);

    const sw = suggestMissedParts([{ name: 'Pressure switch 40/60' }], catalog).map((p) => p.name);
    assert.ok(sw.includes('Pressure gauge'));
    assert.equal(sw.includes('Brass nipple'), false);

    const heater = suggestMissedParts([{ name: 'Water heater element' }], catalog).map((p) => p.name);
    assert.ok(heater.includes('Anode rod'));
    assert.ok(heater.includes('T and P valve'));

    const toilet = suggestMissedParts([{ name: 'Toilet flapper' }], catalog).map((p) => p.name);
    assert.ok(toilet.includes('Wax ring'));
    assert.ok(toilet.includes('Supply line toilet'));
    assert.equal(toilet.includes('Closet bolts'), false);

    const none = suggestMissedParts([{ name: 'Kitchen faucet' }], catalog);
    assert.deepEqual(none, []);
  });

  test('weekly money summary breaks down collections, unpaid totals, and waiting quotes', async () => {
    const { server, send, token } = await boot();
    try {
      const makePaid = async (customer, method, daysAgo, price) => {
        const job = (await send('/jobs', { body: { customer_name: customer, phone: '555-0100' }, token })).json;
        await send('/visits', { body: { client_id: 'sum-' + customer, job_id: job.id, labor_hours: 0, items: [{ name: 'Wax ring', price, qty: 1 }] }, token });
        await send(`/jobs/${job.id}/quote`, { body: {}, token });
        const detail = (await send(`/jobs/${job.id}`, { token })).json;
        await send(`/jobs/${job.id}/used`, { body: { items: detail.used.items.map((i) => ({ ...i, used: true })), labor_hours: 0 }, token, method: 'PUT' });
        await send(`/jobs/${job.id}/invoice`, { body: { days: 14 }, token });
        const inv = (await send(`/jobs/${job.id}`, { token })).json.invoice;
        await send(`/invoices/${inv.id}/paid`, { body: { method, note: '' }, token });
        if (daysAgo) await q(`UPDATE invoices SET paid_at = now() - interval '${daysAgo} days' WHERE id = $1 AND shop_id = $2`, [inv.id, detail.job.shop_id || 1]);
        return inv;
      };

      await makePaid('Check Week', 'check', 1, 10);
      await makePaid('Cash Week', 'cash', 2, 20);
      await makePaid('Venmo Week', 'venmo', 0, 30);
      await makePaid('Card Old', 'card', 20, 40);

      const unpaidJob = (await send('/jobs', { body: { customer_name: 'Old Unpaid', phone: '555-0111' }, token })).json;
      await send('/visits', { body: { client_id: 'sum-unpaid', job_id: unpaidJob.id, labor_hours: 0, items: [{ name: 'Anode rod', price: 39, qty: 1 }] }, token });
      await send(`/jobs/${unpaidJob.id}/quote`, { body: {}, token });
      let d = (await send(`/jobs/${unpaidJob.id}`, { token })).json;
      await send(`/jobs/${unpaidJob.id}/used`, { body: { items: d.used.items.map((i) => ({ ...i, used: true })), labor_hours: 0 }, token, method: 'PUT' });
      await send(`/jobs/${unpaidJob.id}/invoice`, { body: { days: 1 }, token });
      d = (await send(`/jobs/${unpaidJob.id}`, { token })).json;
      await q("UPDATE invoices SET created_at = now() - interval '12 days', due_date = CURRENT_DATE - 5 WHERE id = $1", [d.invoice.id]);

      const waitJob = (await send('/jobs', { body: { customer_name: 'Waiting Quote' }, token })).json;
      await send('/visits', { body: { client_id: 'sum-quote', job_id: waitJob.id, labor_hours: 1, items: [{ name: 'Wax ring', price: 7, qty: 1 }] }, token });
      await send(`/jobs/${waitJob.id}/quote`, { body: {}, token });

      const money = await send('/money', { token });
      assert.equal(money.status, 200);
      const week = money.json.week;
      assert.ok(week);
      assert.ok(week.by_method.check > 0);
      assert.ok(week.by_method.cash > 0);
      assert.ok(week.by_method.venmo > 0);
      assert.equal(week.by_method.card || 0, 0);
      assert.ok(week.collected > 0);
      assert.ok(money.json.collected.by_method.card > 0);
      assert.ok(money.json.collected.total >= week.collected);
      assert.ok(money.json.unpaid.amount > 0);
      assert.ok(money.json.overdue.amount > 0);
      assert.ok(money.json.quotes_waiting.count >= 1);
      assert.ok(money.json.quotes_waiting.amount > 0);
      assert.equal(money.json.oldest_unpaid.customer_name, 'Old Unpaid');
      assert.ok(money.json.oldest_unpaid.days >= 12);
      assert.ok(money.json.oldest_unpaid.amount > 0);

      const shop2 = (await q("INSERT INTO shops (name) VALUES ('Money Other') RETURNING id"))[0];
      await q('INSERT INTO users (shop_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,$5)', [
        shop2.id, 'money-other@demo.test', 'Other', hashPassword('demo1234'), 'owner',
      ]);
      const token2 = (await send('/auth/login', { body: { email: 'money-other@demo.test', password: 'demo1234' } })).json.token;
      const other = (await send('/money', { token: token2 })).json;
      assert.equal(other.week.collected, 0);
      assert.equal(other.quotes_waiting.count, 0);
      assert.equal(other.oldest_unpaid, null);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('nudges are owner-only, shop-scoped, and honor a 7-day cooldown', async () => {
    const { server, send, token, login } = await boot();
    try {
      const quoteJob = (await send('/jobs', { body: { customer_name: 'Quote Wait', phone: '555-0144' }, token })).json;
      await send('/visits', { body: { client_id: 'nudge-q', job_id: quoteJob.id, labor_hours: 1, items: [{ name: 'Wax ring', price: 7, qty: 1 }] }, token });
      await send(`/jobs/${quoteJob.id}/quote`, { body: {}, token });
      const quote = (await send(`/jobs/${quoteJob.id}`, { token })).json.quote;
      await q("UPDATE quotes SET created_at = now() - interval '4 days' WHERE id = $1", [quote.id]);

      const invJob = (await send('/jobs', { body: { customer_name: 'Invoice Late', phone: '555-0155' }, token })).json;
      await send('/visits', { body: { client_id: 'nudge-i', job_id: invJob.id, labor_hours: 1, items: [{ name: 'Anode rod', price: 39, qty: 1 }] }, token });
      await send(`/jobs/${invJob.id}/quote`, { body: {}, token });
      let detail = (await send(`/jobs/${invJob.id}`, { token })).json;
      await send(`/public/quote/${detail.quote.token}/approve`, { body: {} });
      await send(`/jobs/${invJob.id}/used`, { body: { items: detail.used.items.map((i) => ({ ...i, used: true })), labor_hours: 1 }, token, method: 'PUT' });
      await send(`/jobs/${invJob.id}/invoice`, { body: { days: 1 }, token });
      detail = (await send(`/jobs/${invJob.id}`, { token })).json;
      await q("UPDATE invoices SET due_date = CURRENT_DATE - 3, created_at = now() - interval '10 days' WHERE id = $1", [detail.invoice.id]);

      const freshJob = (await send('/jobs', { body: { customer_name: 'Fresh Quote', phone: '555-0166' }, token })).json;
      await send('/visits', { body: { client_id: 'nudge-fresh', job_id: freshJob.id, labor_hours: 1, items: [{ name: 'Wax ring', price: 7, qty: 1 }] }, token });
      await send(`/jobs/${freshJob.id}/quote`, { body: {}, token });

      const tech = await login('tech@demo.test');
      assert.equal((await send('/nudges', { token: tech })).status, 403);
      assert.equal((await send('/nudges', { body: { kind: 'quote', id: quote.id }, token: tech })).status, 403);

      const list = await send('/nudges', { token });
      assert.equal(list.status, 200);
      const quoteRow = list.json.items.find((i) => i.kind === 'quote' && i.id === quote.id);
      const invRow = list.json.items.find((i) => i.kind === 'invoice' && i.id === detail.invoice.id);
      assert.ok(quoteRow);
      assert.ok(invRow);
      assert.equal(list.json.items.some((i) => i.customer_name === 'Fresh Quote'), false);
      assert.match(quoteRow.message, /Demo Well and Plumbing/);
      assert.match(quoteRow.message, /Quote Wait/);
      assert.match(quoteRow.message, /#\/q\//);
      assert.match(invRow.message, /Invoice Late/);
      assert.match(invRow.message, /#\/i\//);
      assert.equal(quoteRow.phone, '555-0144');

      const logged = await send('/nudges', { body: { kind: 'quote', id: quote.id }, token });
      assert.equal(logged.status, 200);
      assert.ok(logged.json.last_nudged_at);
      const after = (await send('/nudges', { token })).json.items.find((i) => i.kind === 'quote' && i.id === quote.id);
      assert.equal(after, undefined);

      const again = await send('/nudges', { body: { kind: 'quote', id: quote.id }, token });
      assert.equal(again.status, 409);

      await q("UPDATE quotes SET last_nudged_at = now() - interval '8 days' WHERE id = $1", [quote.id]);
      const cooled = (await send('/nudges', { token })).json.items.find((i) => i.kind === 'quote' && i.id === quote.id);
      assert.ok(cooled);
      assert.ok(cooled.nudged_days >= 8);

      const shop2 = (await q("INSERT INTO shops (name) VALUES ('Nudge Other') RETURNING id"))[0];
      await q('INSERT INTO users (shop_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,$5)', [
        shop2.id, 'nudge-other@demo.test', 'Other', hashPassword('demo1234'), 'owner',
      ]);
      const token2 = (await send('/auth/login', { body: { email: 'nudge-other@demo.test', password: 'demo1234' } })).json.token;
      assert.equal((await send('/nudges', { body: { kind: 'invoice', id: detail.invoice.id }, token: token2 })).status, 404);
      assert.equal((await send('/nudges', { token: token2 })).json.items.length, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('nudge migration is idempotent on pg-mem', async () => {
    const sql = fs.readFileSync(new URL('./migrations/006_nudges.sql', import.meta.url), 'utf8');
    assert.match(sql, /IF NOT EXISTS/i);
    const { newDb } = await import('pg-mem');
    const { Pool } = newDb().adapters.createPg();
    const pool = new Pool();
    const runFile = (name) => pool.query(fs.readFileSync(new URL('./migrations/' + name, import.meta.url), 'utf8'));
    await runFile('001_init.sql');
    await runFile('002_paid_note.sql');
    await runFile('003_complete_and_logo.sql');
    await runFile('004_trade.sql');
    await runFile('005_user_role.sql');
    await pool.query(sql);
    await pool.query(sql);
    const shop = (await pool.query("INSERT INTO shops (name) VALUES ('Nudge Shop') RETURNING id")).rows[0];
    const job = (await pool.query('INSERT INTO jobs (shop_id, customer_name) VALUES ($1,$2) RETURNING id', [shop.id, 'Pat'])).rows[0];
    await pool.query(
      'INSERT INTO quotes (shop_id, job_id, token, items, labor_hours, hourly_rate, tax_rate, total) VALUES ($1,$2,$3,$4,1,95,0,10)',
      [shop.id, job.id, 'qt', '[]'],
    );
    await pool.query(
      'INSERT INTO invoices (shop_id, job_id, token, items, labor_hours, hourly_rate, tax_rate, total, due_date) VALUES ($1,$2,$3,$4,1,95,0,10,$5)',
      [shop.id, job.id, 'inv', '[]', '2026-12-01'],
    );
    await pool.query("UPDATE quotes SET last_nudged_at = now() WHERE token = 'qt'");
    await pool.query("UPDATE invoices SET last_nudged_at = now() WHERE token = 'inv'");
    assert.ok((await pool.query("SELECT last_nudged_at FROM quotes WHERE token = 'qt'")).rows[0].last_nudged_at);
    assert.ok((await pool.query("SELECT last_nudged_at FROM invoices WHERE token = 'inv'")).rows[0].last_nudged_at);
    await pool.end();
  });
});
