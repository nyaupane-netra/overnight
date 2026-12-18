/*
 * Overnight: accounts and sync through Supabase, using its REST APIs directly
 * (no SDK, so the app stays dependency free and works offline).
 *
 *   Auth:  {url}/auth/v1/...   sign up, sign in, email links, refresh, sign out,
 *                              password reset, email and password changes
 *   Data:  {url}/rest/v1/...   user_data (one JSON document per person),
 *                              watch_inbox (sleep sent by the iPhone Shortcut),
 *                              rpc/rotate_sync_token, rpc/delete_my_account
 *
 * mergeStates is pure and shared with the Node tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Cloud = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- merging two copies of the app state ---------- */

  const SECTIONS = ['settings', 'coach', 'plan'];

  /**
   * Merge the copy on this device with the copy in the cloud.
   *  - Nights: per date, the one changed most recently wins (entry.updatedAt).
   *  - Deletions: a tombstone (deleted[date] = time) removes any copy of that
   *    night older than the deletion.
   *  - Settings, coach plan and the Tonight planner: whole section, most recent
   *    change wins (stamps[section]).
   *  - The evening routine checklist and chart range stay per device.
   */
  function mergeStates(local, remote) {
    if (!remote || typeof remote !== 'object') return local;
    const out = Object.assign({}, local);
    const deleted = Object.assign({}, remote.deleted || {});
    for (const [d, t] of Object.entries(local.deleted || {})) deleted[d] = Math.max(t, deleted[d] || 0);

    const byDate = new Map();
    const consider = (e) => {
      if (!e || !e.date) return;
      const cur = byDate.get(e.date);
      if (!cur || (e.updatedAt || 0) > (cur.updatedAt || 0)) byDate.set(e.date, e);
    };
    (remote.entries || []).forEach(consider);
    (local.entries || []).forEach(consider); // on a tie, this device wins
    out.entries = Array.from(byDate.values()).filter((e) => !(deleted[e.date] >= (e.updatedAt || 0)));
    out.deleted = deleted;

    const ls = local.stamps || {};
    const rs = remote.stamps || {};
    out.stamps = Object.assign({}, ls);
    for (const k of SECTIONS) {
      if ((rs[k] || 0) > (ls[k] || 0)) {
        out[k] = remote[k] === undefined ? null : remote[k];
        out.stamps[k] = rs[k];
      }
    }
    return out;
  }

  /** The part of the state that goes to the cloud. */
  function cloudCopy(state) {
    const c = {};
    for (const k of ['entries', 'deleted', 'stamps', 'settings', 'coach', 'plan']) c[k] = state[k];
    return c;
  }

  /* ---------- the client ---------- */

  function createClient(opts) {
    const url = (opts.url || '').replace(/\/+$/, '');
    const key = opts.key || '';
    const store = opts.storage;
    const doFetch = opts.fetch || ((...a) => fetch(...a));
    const SKEY = 'overnight.session';
    const configured = !!(url && key);

    let session = null;
    try { session = JSON.parse(store.getItem(SKEY) || 'null'); } catch (e) { session = null; }

    function setSession(s) {
      session = s;
      if (s) store.setItem(SKEY, JSON.stringify(s));
      else store.removeItem(SKEY);
    }

    function fromAuthResponse(j) {
      if (!j || !j.access_token) return null;
      const expiresAt = j.expires_at ? j.expires_at * 1000 : Date.now() + (j.expires_in || 3600) * 1000;
      return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: expiresAt, user: j.user ? { id: j.user.id, email: j.user.email } : (session && session.user) };
    }

    async function call(path, init) {
      const headers = Object.assign({ apikey: key, 'Content-Type': 'application/json' }, init && init.headers);
      let res;
      try {
        res = await doFetch(url + path, Object.assign({}, init, { headers }));
      } catch (e) {
        throw new CloudError('Could not reach the server. Check your connection.', 0);
      }
      const text = await res.text();
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch (e) { body = text; }
      if (!res.ok) {
        const msg = body && (body.msg || body.error_description || body.message || body.error);
        throw new CloudError(friendly(msg, res.status), res.status, body && (body.error_code || body.code));
      }
      return body;
    }

    async function authed(path, init) {
      await ensureFresh();
      if (!session) throw new CloudError('Sign in first.', 401);
      const headers = Object.assign({ Authorization: 'Bearer ' + session.access_token }, init && init.headers);
      try {
        return await call(path, Object.assign({}, init, { headers }));
      } catch (e) {
        if (e.status === 401) {
          // The token may have been revoked early; try one refresh.
          await refresh();
          const h2 = Object.assign({}, headers, { Authorization: 'Bearer ' + session.access_token });
          return call(path, Object.assign({}, init, { headers: h2 }));
        }
        throw e;
      }
    }

    async function refresh() {
      if (!session || !session.refresh_token) { setSession(null); throw new CloudError('Your session ended. Sign in again.', 401); }
      try {
        const j = await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: session.refresh_token }) });
        setSession(fromAuthResponse(j));
      } catch (e) {
        if (e.status >= 400 && e.status < 500) setSession(null);
        throw e.status >= 400 && e.status < 500 ? new CloudError('Your session ended. Sign in again.', 401) : e;
      }
    }

    async function ensureFresh() {
      if (session && session.expires_at - Date.now() < 60000) await refresh();
    }

    const redirect = () => (typeof location !== 'undefined' ? location.origin + location.pathname : '');

    return {
      configured,
      get user() { return session && session.user; },
      get signedIn() { return !!session; },

      /** Returns { session: true } when signed straight in, or { confirm: true } when an email must be confirmed first. */
      async signUp(email, password) {
        const j = await call('/auth/v1/signup?redirect_to=' + encodeURIComponent(redirect()), { method: 'POST', body: JSON.stringify({ email, password }) });
        const s = fromAuthResponse(j);
        if (s) { setSession(s); return { session: true }; }
        return { confirm: true };
      },

      async signIn(email, password) {
        const j = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email, password }) });
        setSession(fromAuthResponse(j));
      },

      async signOut() {
        const s = session;
        setSession(null);
        if (s) {
          try { await call('/auth/v1/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token } }); } catch (e) { /* signed out locally either way */ }
        }
      },

      /** Send the sign-up confirmation email again. */
      async resendSignup(email) {
        await call('/auth/v1/resend?redirect_to=' + encodeURIComponent(redirect()), { method: 'POST', body: JSON.stringify({ type: 'signup', email }) });
      },

      /** Email a one-tap sign-in link to an existing account. */
      async sendSignInLink(email) {
        await call('/auth/v1/otp?redirect_to=' + encodeURIComponent(redirect()), { method: 'POST', body: JSON.stringify({ email, create_user: false }) });
      },

      /** Start an email change; it takes effect once the confirmation link is opened. */
      async changeEmail(email) {
        await authed('/auth/v1/user?redirect_to=' + encodeURIComponent(redirect()), { method: 'PUT', body: JSON.stringify({ email }) });
      },

      /** End every session for this account, on every device, then this one. */
      async signOutEverywhere() {
        await authed('/auth/v1/logout?scope=global', { method: 'POST' });
        setSession(null);
      },

      /** Delete the account and everything stored with it (the database cascades), then sign out here. */
      async deleteAccount() {
        await authed('/rest/v1/rpc/delete_my_account', { method: 'POST', body: '{}' });
        setSession(null);
      },

      async resetPassword(email) {
        await call('/auth/v1/recover?redirect_to=' + encodeURIComponent(redirect()), { method: 'POST', body: JSON.stringify({ email }) });
      },

      async updatePassword(password) {
        await authed('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password }) });
      },

      /**
       * After confirming an email or following a reset link, Supabase sends the
       * person back with the session in the URL fragment. Returns the link type
       * ('signup', 'recovery', ...) or null, or { error } when the link failed.
       */
      async takeRedirect(hash) {
        if (!hash || hash.indexOf('access_token=') === -1 && hash.indexOf('error') === -1) return null;
        const p = new URLSearchParams(hash.replace(/^#/, ''));
        if (p.get('error')) return { error: (p.get('error_description') || p.get('error')).replace(/\+/g, ' ') };
        const s = fromAuthResponse({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: Number(p.get('expires_in')) || 3600, expires_at: Number(p.get('expires_at')) || 0 });
        setSession(s);
        try {
          const u = await authed('/auth/v1/user', { method: 'GET' });
          s.user = { id: u.id, email: u.email };
          setSession(s);
        } catch (e) { /* keep the session; the user details fill in later */ }
        return { type: p.get('type') || 'signin' };
      },

      async pull() {
        const rows = await authed('/rest/v1/user_data?select=data,updated_at', { method: 'GET' });
        return rows && rows[0] ? rows[0].data : null;
      },

      async push(data) {
        if (!session.user || !session.user.id) {
          const u = await authed('/auth/v1/user', { method: 'GET' });
          session.user = { id: u.id, email: u.email };
          setSession(session);
        }
        await authed('/rest/v1/user_data?on_conflict=user_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({ user_id: session.user.id, data, updated_at: new Date().toISOString() }),
        });
      },

      async syncCode() {
        const rows = await authed('/rest/v1/sync_tokens?select=token', { method: 'GET' });
        return rows && rows[0] ? rows[0].token : null;
      },

      async rotateSyncCode() {
        return authed('/rest/v1/rpc/rotate_sync_token', { method: 'POST', body: '{}' });
      },

      async inbox() {
        return (await authed('/rest/v1/watch_inbox?select=id,body&order=id.asc&limit=200', { method: 'GET' })) || [];
      },

      async clearInbox(ids) {
        if (!ids.length) return;
        await authed('/rest/v1/watch_inbox?id=in.(' + ids.map(Number).join(',') + ')', { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      },

      ingestUrl: url + '/rest/v1/rpc/ingest_sleep',
      key,
    };
  }

  function CloudError(message, status, code) {
    this.message = message;
    this.status = status;
    this.code = code;
  }
  CloudError.prototype = Object.create(Error.prototype);
  CloudError.prototype.name = 'CloudError';

  /** Turn server messages into plain sentences. */
  function friendly(msg, status) {
    const m = String(msg || '').toLowerCase();
    if (m.indexOf('invalid login') !== -1) return 'That email and password don’t match an account.';
    if (m.indexOf('email not confirmed') !== -1) return 'Confirm your email first: open the link we sent you.';
    if (m.indexOf('already registered') !== -1 || m.indexOf('already exists') !== -1) return 'There is already an account with that email. Sign in instead.';
    if (m.indexOf('password') !== -1 && (m.indexOf('least') !== -1 || m.indexOf('weak') !== -1 || m.indexOf('short') !== -1)) return 'Choose a longer password: at least 8 characters.';
    if (m.indexOf('email rate limit') !== -1) return 'Too many emails sent for now. Try again in an hour.';
    if (m.indexOf('for security purposes') !== -1) return 'Wait a minute before asking for another email.';
    if (m.indexOf('rate limit') !== -1 || status === 429) return 'Too many tries. Wait a minute and try again.';
    if (m.indexOf('signups not allowed for otp') !== -1 || m.indexOf('user not found') !== -1) return 'There’s no account with that email yet. Create one first.';
    if (m.indexOf('different from the old password') !== -1) return 'Choose a password that’s different from your current one.';
    if (m.indexOf('reauthentication') !== -1) return 'For safety, sign out and sign in again, then change your password.';
    if (m.indexOf('valid email') !== -1 || m.indexOf('invalid email') !== -1 || m.indexOf('unable to validate email') !== -1) return 'Enter a valid email address.';
    if (status >= 500) return 'The server had a problem. Try again in a moment.';
    return msg ? String(msg) : 'Something went wrong (' + status + ').';
  }

  return { mergeStates, cloudCopy, createClient, CloudError, friendly };
});
