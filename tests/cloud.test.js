// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/cloud.js');

const e = (date, updatedAt, extra) => Object.assign({ date, bed: '23:00', lightsOut: '23:00', finalWake: '07:00', outOfBed: '07:00', updatedAt }, extra);

test('newest copy of a night wins, either side', () => {
  const local = { entries: [e('2026-12-01', 10, { notes: 'local' }), e('2026-12-02', 50, { notes: 'local' })] };
  const remote = { entries: [e('2026-12-01', 20, { notes: 'remote' }), e('2026-12-02', 40, { notes: 'remote' }), e('2026-12-03', 5)] };
  const m = C.mergeStates(local, remote);
  const by = Object.fromEntries(m.entries.map((x) => [x.date, x.notes]));
  assert.equal(by['2026-12-01'], 'remote');
  assert.equal(by['2026-12-02'], 'local');
  assert.ok('2026-12-03' in by);
});

test('a deletion on one device removes older copies elsewhere', () => {
  const local = { entries: [], deleted: { '2026-12-01': 30 } };
  const remote = { entries: [e('2026-12-01', 20)] };
  assert.equal(C.mergeStates(local, remote).entries.length, 0);
  // but a night re-added after the deletion survives
  const later = { entries: [e('2026-12-01', 40)] };
  assert.equal(C.mergeStates(local, later).entries.length, 1);
  // tombstones from both sides are kept, newest time
  const m = C.mergeStates({ entries: [], deleted: { a: 1, b: 9 } }, { entries: [], deleted: { a: 5 } });
  assert.deepEqual(m.deleted, { a: 5, b: 9 });
});

test('sections follow their own stamps; device-only fields stay local', () => {
  const local = { entries: [], settings: { target: 420 }, coach: null, plan: { mode: 'wake' }, routine: { date: 'x' }, stamps: { settings: 10, coach: 50 } };
  const remote = { entries: [], settings: { target: 480 }, coach: { tib: 360 }, plan: { mode: 'bed' }, routine: { date: 'y' }, stamps: { settings: 20, coach: 40, plan: 5 } };
  const m = C.mergeStates(local, remote);
  assert.equal(m.settings.target, 480);
  assert.equal(m.coach, null); // local stop is newer
  assert.equal(m.plan.mode, 'bed');
  assert.equal(m.routine.date, 'x');
  assert.deepEqual(m.stamps, { settings: 20, coach: 50, plan: 5 });
});

test('no cloud copy yet: local unchanged', () => {
  const local = { entries: [e('2026-12-01', 1)] };
  assert.equal(C.mergeStates(local, null), local);
});

test('cloudCopy leaves device-only fields out', () => {
  const c = C.cloudCopy({ entries: [], deleted: {}, stamps: {}, settings: {}, coach: null, plan: {}, routine: {}, range: 7, watch: {} });
  assert.deepEqual(Object.keys(c).sort(), ['coach', 'deleted', 'entries', 'plan', 'settings', 'stamps']);
});

/* ---------- the client, against a recorded fake server ---------- */

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const path = url.replace('https://x.supabase.co', '');
    for (const [pattern, reply] of routes) {
      if (path.startsWith(pattern)) {
        const r = typeof reply === 'function' ? reply(path, init) : reply;
        return { ok: r.status < 400, status: r.status, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) };
      }
    }
    return { ok: false, status: 404, text: async () => '{"message":"not found"}' };
  };
  f.calls = calls;
  return f;
}

const SESSION = { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, user: { id: 'u1', email: 'a@b.co' } };

test('sign in, pull, push and inbox send the right requests', async () => {
  const f = fakeFetch([
    ['/auth/v1/token?grant_type=password', { status: 200, body: SESSION }],
    ['/rest/v1/user_data?select', { status: 200, body: [{ data: { entries: [] }, updated_at: 'now' }] }],
    ['/rest/v1/user_data?on_conflict', { status: 201 }],
    ['/rest/v1/watch_inbox?select', { status: 200, body: [{ id: 3, body: 'x' }, { id: 4, body: 'y' }] }],
    ['/rest/v1/watch_inbox?id=in.', { status: 204 }],
    ['/rest/v1/rpc/rotate_sync_token', { status: 200, body: 'abc123' }],
  ]);
  const store = memoryStorage();
  const c = C.createClient({ url: 'https://x.supabase.co/', key: 'KEY', storage: store, fetch: f });
  assert.equal(c.configured, true);
  assert.equal(c.signedIn, false);
  await c.signIn('a@b.co', 'password1');
  assert.equal(c.signedIn, true);
  assert.equal(c.user.email, 'a@b.co');
  assert.equal(f.calls[0].headers.apikey, 'KEY');
  assert.deepEqual(f.calls[0].body, { email: 'a@b.co', password: 'password1' });

  assert.deepEqual(await c.pull(), { entries: [] });
  assert.equal(f.calls[1].headers.Authorization, 'Bearer AT');
  await c.push({ entries: [1] });
  assert.equal(f.calls[2].method, 'POST');
  assert.equal(f.calls[2].headers.Prefer, 'resolution=merge-duplicates,return=minimal');
  assert.equal(f.calls[2].body.user_id, 'u1');
  const rows = await c.inbox();
  await c.clearInbox(rows.map((r) => r.id));
  assert.ok(f.calls[4].url.endsWith('/rest/v1/watch_inbox?id=in.(3,4)'));
  assert.equal(f.calls[4].method, 'DELETE');
  assert.equal(await c.rotateSyncCode(), 'abc123');
  assert.equal(c.ingestUrl, 'https://x.supabase.co/rest/v1/rpc/ingest_sleep');

  // the session survives a reload
  const again = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: store, fetch: f });
  assert.equal(again.signedIn, true);
});

test('expired session refreshes before the request', async () => {
  const f = fakeFetch([
    ['/auth/v1/token?grant_type=refresh_token', { status: 200, body: Object.assign({}, SESSION, { access_token: 'AT2' }) }],
    ['/rest/v1/user_data?select', { status: 200, body: [] }],
  ]);
  const store = memoryStorage();
  store.setItem('overnight.session', JSON.stringify({ access_token: 'OLD', refresh_token: 'RT', expires_at: Date.now() - 1000, user: { id: 'u1', email: 'a@b.co' } }));
  const c = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: store, fetch: f });
  assert.equal(await c.pull(), null);
  assert.deepEqual(f.calls[0].body, { refresh_token: 'RT' });
  assert.equal(f.calls[1].headers.Authorization, 'Bearer AT2');
});

test('a dead refresh token signs out', async () => {
  const f = fakeFetch([['/auth/v1/token?grant_type=refresh_token', { status: 400, body: { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' } }]]);
  const store = memoryStorage();
  store.setItem('overnight.session', JSON.stringify({ access_token: 'OLD', refresh_token: 'RT', expires_at: 0, user: { id: 'u1' } }));
  const c = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: store, fetch: f });
  await assert.rejects(c.pull(), /Sign in again/);
  assert.equal(c.signedIn, false);
});

test('sign up with email confirmation, and friendly errors', async () => {
  const f = fakeFetch([
    ['/auth/v1/signup', { status: 200, body: { id: 'u1', email: 'a@b.co', confirmation_sent_at: 'now' } }],
    ['/auth/v1/token?grant_type=password', { status: 400, body: { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' } }],
  ]);
  const c = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: memoryStorage(), fetch: f });
  assert.deepEqual(await c.signUp('a@b.co', 'password1'), { confirm: true });
  assert.equal(c.signedIn, false);
  await assert.rejects(c.signIn('a@b.co', 'nope'), /don’t match/);
});

test('returning from an email link takes the session from the fragment', async () => {
  const f = fakeFetch([['/auth/v1/user', { status: 200, body: { id: 'u9', email: 'z@y.co' } }]]);
  const c = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: memoryStorage(), fetch: f });
  assert.equal(await c.takeRedirect('#diary'), null);
  const r = await c.takeRedirect('#access_token=AT&expires_in=3600&refresh_token=RT&token_type=bearer&type=recovery');
  assert.deepEqual(r, { type: 'recovery' });
  assert.equal(c.user.email, 'z@y.co');
  const bad = await c.takeRedirect('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  assert.deepEqual(bad, { error: 'Email link is invalid or has expired' });
});

test('not configured', () => {
  const c = C.createClient({ url: '', key: '', storage: memoryStorage() });
  assert.equal(c.configured, false);
  assert.equal(c.signedIn, false);
});

test('email links, email change, sign out everywhere and account deletion', async () => {
  const f = fakeFetch([
    ['/auth/v1/resend', { status: 200, body: {} }],
    ['/auth/v1/otp', { status: 200, body: {} }],
    ['/auth/v1/user', { status: 200, body: { id: 'u1', email: 'a@b.co', new_email: 'n@b.co' } }],
    ['/auth/v1/logout?scope=global', { status: 204 }],
    ['/rest/v1/rpc/delete_my_account', { status: 204 }],
  ]);
  const store = memoryStorage();
  store.setItem('overnight.session', JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3600e3, user: { id: 'u1', email: 'a@b.co' } }));
  const c = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: store, fetch: f });
  await c.resendSignup('a@b.co');
  assert.deepEqual(f.calls[0].body, { type: 'signup', email: 'a@b.co' });
  await c.sendSignInLink('a@b.co');
  assert.deepEqual(f.calls[1].body, { email: 'a@b.co', create_user: false });
  assert.ok(f.calls[1].url.indexOf('/auth/v1/otp?redirect_to=') !== -1);
  await c.changeEmail('n@b.co');
  assert.equal(f.calls[2].method, 'PUT');
  assert.deepEqual(f.calls[2].body, { email: 'n@b.co' });
  assert.equal(f.calls[2].headers.Authorization, 'Bearer AT');
  await c.signOutEverywhere();
  assert.equal(f.calls[3].headers.Authorization, 'Bearer AT');
  assert.equal(c.signedIn, false);

  store.setItem('overnight.session', JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3600e3, user: { id: 'u1' } }));
  const c2 = C.createClient({ url: 'https://x.supabase.co', key: 'KEY', storage: store, fetch: f });
  await c2.deleteAccount();
  assert.equal(f.calls[4].method, 'POST');
  assert.equal(c2.signedIn, false);
  assert.equal(store.getItem('overnight.session'), null);
});

test('email errors read plainly', () => {
  assert.match(C.friendly('Signups not allowed for otp', 422), /no account with that email/);
  assert.match(C.friendly('email rate limit exceeded', 429), /an hour/);
  assert.match(C.friendly('New password should be different from the old password.', 422), /different from your current/);
});
