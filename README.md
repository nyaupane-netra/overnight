# Overnight

A private sleep coach that runs in the browser. It works offline with no account and no tracking: everything stays in the browser's local storage on your device. An optional account syncs your diary across devices and lets your iPhone send Apple Watch sleep in on its own.

## Open it

**Live:** https://nyaupane-netra.github.io/overnight/. On iPhone, open it in Safari, tap Share, then **Add to Home Screen**.

Either:

- **Double-click `index.html`.** Everything works except offline install.
- **Serve the folder** to get offline support and "Add to Home Screen":

  ```bash
  python3 -m http.server 4317 --bind 127.0.0.1
  ```

  Then open http://localhost:4317. To use it on your phone, host the folder on any static host with HTTPS (GitHub Pages, Netlify, Cloudflare Pages) and add it to your home screen.

On first run, Diary has a **Load a sample fortnight** button so you can explore Insights and Coach before you have real data. Undo it from the toast, or open **Profile** (the round button at the top right), then **Delete all data**.

## What it does

| Tab | What's in it |
| --- | --- |
| **Tonight** | Bedtimes for a fixed wake time, or wake times for a bedtime. Each option is a whole number of sleep cycles plus the time you take to fall asleep, which it takes from your diary. Tap one to make it tonight's plan, with a live countdown to bed. When a night arrives from your Apple Watch without a rating, it asks how the night felt, answered with one tap. While the coach is active, it also shows your sleep window. |
| **Diary** | A morning sleep diary using the standard prospective fields: into bed, lights out, minutes to fall asleep, awakenings, minutes awake, final waking, out of bed, naps, quality, and whether the next day was free. As you type it shows time in bed, total sleep and sleep efficiency. Tap a night to see it in full, including its sleep stages through the night when it came from the Watch. On a phone, swipe a night left to edit or delete it (with undo). |
| **Insights** | Averages over 7, 14 or 30 nights; a timeline of every night (the signature chart); hours asleep against your goal; efficiency against the 85% mark; the **Sleep Regularity Index**; how much your bedtime and wake time vary; and **chronotype and social jetlag** using the Munich ChronoType method. Each figure shows the change from the same number of nights before. Every chart has hover details, tapping a night opens it in full, and there is a table view. A stages chart shows a Watch night period by period. |
| **Coach** | **CBT-I sleep restriction.** It needs a 7-night baseline. Your starting window is your average sleep time (minimum 5 hours, rounded to 15 minutes), anchored on a fixed rise time. A weekly check-in, after at least 5 logged nights, widens the window by 15 minutes at 90% efficiency or more, holds it at 85–90%, and narrows it by 15 minutes below 85%. With the 65+ option the thresholds are 85% and 80%. A ring shows how far through the week you are. It shows safety screening and the stimulus-control rules, and keeps a history of changes. |
| **Profile** | Your name, age group, sleep goal, usual wake time and 12- or 24-hour clock, which sync across devices. Also the Apple Watch feed, sign-in security, exports and backups, and deleting your data or account. |
| **Wind down** | A breathing pacer (slow 5.5 breaths per minute, box, 4-7-8) and white, pink or brown noise generated live with Web Audio, with a fade-out timer. Also an evening routine checklist that resets each night. |

## Apple Watch

A web page can't read HealthKit directly. Overnight gets your Watch's sleep through the Health app in two ways, both under **Diary → Apple Watch**:

1. **Import Health export (all past nights, once).** On your iPhone, open Health, tap your profile picture, then **Export All Health Data**. Save `export.zip` and choose it in Overnight. The zip is read in the browser and streamed, so large exports work. It keeps only the `HKCategoryTypeIdentifierSleepAnalysis` records. Nothing is uploaded.
2. **Paste from Shortcut (every morning).** Make a Shortcut with these steps:
   - **Find Health Samples** where Type is Sleep and Start Date is in the last 2 days
   - **Repeat with Each**, and inside it a **Text** action: `Start Date | End Date | Value | Source`, with both dates set to ISO 8601 including the time
   - **Combine Text** with new lines
   - **Copy to Clipboard**

   Then tap **Paste from Shortcut**, or paste into the box. You can run it from a Personal Automation such as *When I wake up*. The parser accepts tabs, commas or `|` between fields, and stage names like Core, Deep, REM, Awake, In Bed or Asleep. I haven't run this Shortcut on a device, so if your lines look different, tell me and I'll adjust the parser.

**How samples become a night:** samples less than 90 minutes apart form one session. When a session has Apple Watch stages, they are used over iPhone estimates. Sleep onset is the first sleep sample and the final waking is the last one. Time awake in the night is the gaps between them. *Into bed* and *out of bed* come from the In Bed samples when there are any. Otherwise into bed is the same as sleep onset, so time to fall asleep is 0. Daytime sessions under 3 hours count as naps. Nights you typed in yourself are kept unless you tick *Also replace nights I typed in myself*. Your own quality rating, notes and free-day choice are always kept. Each night also keeps its stage periods, in order, for the stages chart. Nights imported before that was added have stage totals only; import them again to get the chart. Insights shows average deep, core and REM sleep.

Wearables tend to underestimate how long you take to fall asleep. CBT-I relies on your own diary, so adjust the minutes from memory if they look wrong.

## Accounts and automatic Apple Watch sync

Accounts are optional. Without them, everything stays on one device. With them:
- your diary, settings and coach plan sync across devices
- your iPhone can send each night's Watch sleep straight to your account, with no copying and pasting

Accounts run on a free [Supabase](https://supabase.com) project, which you create and own.

**Switch them on (one time, about 5 minutes):**
1. On supabase.com, sign up for the free plan and create a project. Save the database password it asks for.
2. In **SQL Editor**, open a new query, paste all of [supabase/schema.sql](supabase/schema.sql), and click **Run**. This creates:
   - the tables, which row-level security limits so each person can reach only their own data
   - the sync-code function
   - the endpoint the Shortcut calls
   - the function that deletes an account with everything stored for it
3. In **Authentication → URL Configuration**, set **Site URL** to `https://nyaupane-netra.github.io/overnight/`. Add the same address under **Redirect URLs**, so the confirmation and password-reset emails link back to the app.
4. In **Project Settings → API**, copy the **Project URL** and the **anon** (or **publishable**) key into [js/config.js](js/config.js). That key is meant to be public. **Never** use the `service_role` or secret key.

**Signing in:** with a password or a one-time link sent by email. Once signed in, the round button at the top right opens a menu with your sync status, and **Profile** lets you change your email or password, sign out on every device, or delete the account (type DELETE to confirm). Supabase's built-in email sender only sends a few emails an hour per project, which is fine for one person. For more users, connect your own email provider under **Authentication → Emails**.

**How sync works:**
- Every change is stamped. Each night keeps the copy that changed most recently, and a deleted night stays deleted on every device.
- Settings, the coach plan and the Tonight planner each follow their own latest change.
- The evening checklist and the chart range stay per device.
- Sync runs at sign-in, when the app is opened or comes back into view, and a moment after each change.

**The automatic Watch feed:**
- **Profile → Apple Watch** shows your private **sync code**, the endpoint address and the `apikey` header.
- The Shortcut sends the night's sleep lines to `ingest_sleep` with the code. Overnight imports them on its next sync and empties the inbox.
- iOS only lets Shortcuts read Health data while the phone is in use, so a "When I wake up" automation runs the first time you pick up the phone.
- Making a new code stops the old one working.

## The science, and where each formula comes from

- **Sleep efficiency** = total sleep time ÷ time in bed × 100. Total sleep = (final waking − lights out) − minutes to fall asleep − minutes awake in the night. This follows the Consensus Sleep Diary (Carney et al., *Sleep* 2012).
- **Sleep restriction titration** uses the 85/90% bands with 15-minute steps described in standard CBT-I protocols (Spielman; Perlis et al.). Behavioural sleep medicine protocols lower them to 80/85% for older adults.
- **Chronotype (MCTQ)**: mid-sleep on free days, corrected for catch-up sleep: `MSFsc = MSF − (SDF − SDweek) / 2`, applied only when free-day sleep is longer, with `SDweek = (SDW × workdays + SDF × free days) / 7`. **Social jetlag** = |MSF − MSW|. Sources: Roenneberg et al. 2003 and 2012; Wittmann et al. 2006. Labels: before 04:00 is early, 04:00–04:59 is intermediate, 05:00 or later is late. These cut-points depend on the population.
- **Sleep Regularity Index** (Phillips et al., *Scientific Reports* 2017): the probability of being in the same state 24 hours apart, scaled from −100 to 100. `SRI = −100 + 200 / (M(N−1)) × Σ matches`, at 1-minute epochs over the latest run of at least 7 consecutive nights. A diary doesn't record when you were awake during the night, so each night is treated as one block of sleep from sleep onset to final waking.
- **Sleep cycles** average about 90 minutes but range from roughly 70 to 120. The app says plainly that the calculator is a rough guide and that total sleep matters more (AASM/SRS consensus: adults need 7 hours or more).
- **Pink noise** uses Paul Kellet's filter. **Brown noise** is leaky-integrated white noise. The app notes that evidence for noise improving sleep is mixed.
- **Routine items**: caffeine taken 6 hours before bed still reduced sleep (Drake et al., 2013), and writing a to-do list helped people fall asleep faster (Scullin et al., 2018).

References used while building:
- [Penn CBT-I chapter (Muench)](https://www.med.upenn.edu/cbti/assets/user-content/uploads/MUENCH%20Chapter%20-%20Standard%20CBT-I%20in%20Chapter%20Adapting%20CBT-I%20Book%20reduced.pdf)
- [Spielman chapter on sleep restriction therapy](https://www.med.upenn.edu/cbti/assets/user-content/documents/BTSD%20Spielman%20Chapter%20on%20SRT.pdf)
- [Sleep Foundation: sleep restriction](https://www.sleepfoundation.org/articles/sleep-restriction)
- [The Consensus Sleep Diary (Carney et al. 2012)](https://pubmed.ncbi.nlm.nih.gov/22294820/)
- [Munich ChronoType Questionnaire](https://en.wikipedia.org/wiki/Munich_Chronotype_Questionnaire)
- [Social jetlag (Wittmann et al. 2006)](https://pubmed.ncbi.nlm.nih.gov/16687322/)
- [Measuring sleep regularity (Fischer et al. 2021)](https://pmc.ncbi.nlm.nih.gov/articles/PMC8503839)

## Not medical advice

Overnight is a self-help tool, not a medical device. Sleep restriction is not suitable for everyone, including people with bipolar disorder, seizure disorders, untreated sleep apnea or parasomnias, people in safety-critical jobs, and people who are pregnant. The Coach tab says so before it starts.

## Code

```
index.html            the app shell, five views, no framework
css/tokens.css        design tokens (Midnight theme)
css/base.css          base rules
css/app.css           the app's styles
js/sleep.js           all calculations, pure functions (runs in the browser and in Node)
js/config.js          Supabase project URL and public key (empty means this device only)
js/cloud.js           accounts and sync over Supabase's REST APIs, and the merge rules
js/health.js          Apple Health import: zip and XML streaming, Shortcut text, samples to nights
js/charts.js          SVG charts drawn at the container's real width, with tooltips
js/sound.js           Web Audio noise generator
js/app.js             state, routing, views
sw.js                 service worker (network first, cache fallback)
manifest.webmanifest  install metadata
tests/sleep.test.js   tests for every calculation
tests/health.test.js  tests for the Health import
tests/cloud.test.js   tests for the merge rules and the account client
supabase/schema.sql   database setup: tables, row-level security, sync code and Shortcut endpoint
tests/make-fixture.js builds tests/fixtures/export.zip, a fake 14-night Health export for trying the import
```

There are no dependencies and no build step. Run the tests with:

```bash
node --test tests/*.test.js
```
