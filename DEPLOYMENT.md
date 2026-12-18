# AXIS: how releases work

GitHub is the single source of truth for AXIS. Everything lives in this repository: the app, the Apps Script backend, the manifest, the service worker, database migrations, tests and release tooling. A push to `main` releases AXIS. Nobody needs to paste code into the Apps Script editor or run setup functions by hand.

| What | Where |
|---|---|
| App (GitHub Pages) | `index.html`, `sw.js`, `manifest.webmanifest`, `assets/`, `icons/`, `ocr/` |
| Backend (Apps Script) | `backend/Code.gs`, `backend/appsscript.json` |
| Database migrations | `AX_SCHEMA` at the bottom of `backend/Code.gs` |
| Release number | `VERSION` |
| Release tooling | `.github/workflows/release.yml`, `deploy/` |
| Tests | `tests/` |

## What happens on every push to `main`

1. **What changed.** Backend files and app files are detected separately. A change to the app alone never redeploys the backend, and a change to the backend alone doesn't republish the app.
2. **Checks and tests** must all pass before anything reaches production:
   - a syntax check of the backend under the Apps Script editor's own rules, plus the app and service worker;
   - a scan for anything that looks like a key, token or password;
   - server tests, migration tests, service-worker tests and deployment tests;
   - browser tests of the real app against the real backend, and of the new app against the previous backend.
3. **Backend**, only if it changed:
   - The code is pushed to the existing Apps Script project and a new version is created.
   - The existing deployment is moved to that version, so the web-app URL stays the same.
   - The pipeline then asks the live web app which build it's running. It must report this exact commit, a fully migrated database and no migration errors.
   - If any of that fails, the deployment and the project code are put back to the previous version automatically, and the release stops.
4. **App**, published to GitHub Pages only after the backend step has passed (or wasn't needed). The site is built from the app files only, stamped with the release number and commit. The service worker's cache name changes with each release, so phones pick up the update. Finally the live site is checked to confirm it's serving this build.

Only one release runs at a time, and a running release is never cancelled part-way through.

### Database migrations

- **When they run:** automatically, on the first request after a backend release. They run under a lock, so two requests never run them twice.
- **Safe to repeat:** every migration can run more than once without harm.
- **Tracking:** each migration is numbered and logged.
- **Backups:** a migration marked `backup: true` first copies the AXIS Store spreadsheet into the AXIS Drive folder. The newest 5 copies are kept.
- **If one fails:**
  - Nothing after it runs.
  - The error is recorded, and the app keeps working on the data it already has.
  - The migration is retried after 10 minutes.
  - The release is rolled back, because the pipeline sees the error during verification.

To add one, append `{ id: <next number>, name: '…', run: function () { … } }` to `AX_SCHEMA`. Make it additive: add columns, tabs or properties. Never delete or rewrite user data in a migration.

### Older apps keep working

Backend changes are additive. New operations are added and existing ones aren't changed, so a phone still running an older copy of the app keeps working. The app hides newer features when it's talking to an older backend.

## Pioneer Planner (v62, server API 5)

The planner keeps everything personal in the person's own encrypted documents (`settings.pp` and one `pp-YYYY-MM` document per month), so it needs no new spreadsheet tabs and no migration. The backend gained three additive pieces:

- `cal_put` and `cal_del` (owner only): put an approved session on Google Calendar, or remove it. Every event carries its own reference (`pp:<id>`) in the description. Updates and deletes only touch events with that reference, so nothing else on the calendar can be changed, and a retry never creates a duplicate.
- Family events with `auto: 'pioneer'`: approved ministry times shared as **Busy** only. The server strips titles, places and notes, and only the owner can change or delete them.
- `hello` reports `api: 5`. Until the live backend reports 5, the app adds new sessions with the older `create` operation and asks you to move or remove changed ones in Google Calendar by hand. Family sharing waits for the update.

## Household displays (v63, server API 6)

A shared screen, such as the AXIS Home iPad on the kitchen wall, can show family information without anyone's Google sign-in on it. The backend gained five additive operations and no new tabs, so there is no migration:

- `display_pair` (administrators): makes a 6-digit code, valid once for 5 minutes. In AXIS: **More › Account & family › Household displays › Pair a display**.
- `display_claim` (no session): the display trades the code for its own **display session**, valid for a year. Guessing is limited the same way as device pairing.
- `display_feed` (display session only): a household-safe snapshot, filtered on the server:
  - first names, calendar colours and roles (adult, teen or child);
  - shared events from yesterday to six weeks ahead, with repeats worked out. Busy events stay Busy: no title, place or kind. Shift days are marked as shifts. Notes and reminders are left out;
  - today's chores, showing whose turn it is and whether they're done, with no allowance amounts or details;
  - shopping lists, without item notes;
  - current announcements, leaving out ones addressed to particular people.
  It never includes emails, admin or minor flags, allowance, pay, goals, assignments, notifications or anyone's private encrypted data.
- `display_list` and `display_revoke` (administrators): see paired displays and remove one. Removal signs it out at once.

A display session isn't a member session. Every member operation refuses it, a member session can't read the display feed, and member sign-outs don't affect displays. `hello` reports `api: 6`. Older apps keep working because nothing existing changed.

## System status (owner only)

Go to **More › System status**. Only the owner sees it; the server refuses the request for anyone else. It shows:

- the app version on this device and its offline copy
- the server version, last deployment time and connection
- the database schema and migration history
- the notification timer and registered devices
- whether email is enabled
- anything that needs your attention

## One-time setup (Kevin)

The pipeline needs permission to update your Apps Script project. Google doesn't let a robot account do this for Apps Script, so the pipeline acts as you, using a long-lived refresh token that is stored only as an encrypted GitHub secret.

### 1. Google Cloud: API and OAuth client

Use the Google Cloud project that holds the AXIS sign-in client: console.cloud.google.com, with that project selected.

1. **APIs & Services › Library** → search **Apps Script API** → **Enable**.
2. **APIs & Services › OAuth consent screen** (or **Google Auth Platform › Audience**). If the status is **Testing**, click **Publish app** → **Confirm**. A refresh token made in Testing mode stops working after 7 days. Google may call the app "unverified"; that's expected for your own private use.
3. **APIs & Services › Credentials › Create credentials › OAuth client ID**:
   - Application type: **Web application**
   - Name: `AXIS deploy`
   - Authorized redirect URI: `https://developers.google.com/oauthplayground`
   - Click **Create**, then copy the **Client ID** and **Client secret**.

### 2. Turn on the Apps Script API for your account

Go to script.google.com/home/usersettings and switch **Google Apps Script API** to **On**. Use the account that owns the AXIS script.

### 3. Get the refresh token

1. Open developers.google.com/oauthplayground.
2. Click the **gear** (top right), tick **Use your own OAuth credentials**, and paste the Client ID and Client secret from step 1.3.
3. In the box under the list on the left (**Input your own scopes**), paste this line:
   `https://www.googleapis.com/auth/script.projects https://www.googleapis.com/auth/script.deployments`
4. Click **Authorize APIs**. Sign in with the account that owns the AXIS script. If Google shows "unverified app", click **Advanced › Go to …**, then **Allow**.
5. Click **Exchange authorization code for tokens**. Copy the **Refresh token**. Keep it private; it's as sensitive as a password.

### 4. Find the deployment ID

In the Apps Script editor, go to **Deploy › Manage deployments**, select the active web-app deployment, and copy its **Deployment ID**. It's the long code in your current web-app URL, `https://script.google.com/macros/s/<DEPLOYMENT ID>/exec`. Use the existing deployment. Don't create a new one.

### 5. Add four GitHub secrets

In GitHub, open this repository and go to **Settings › Secrets and variables › Actions › New repository secret**. Add each of these:

| Name | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | Client ID from step 1.3 |
| `GOOGLE_CLIENT_SECRET` | Client secret from step 1.3 |
| `GOOGLE_REFRESH_TOKEN` | Refresh token from step 3 |
| `AXIS_DEPLOYMENT_ID` | Deployment ID from step 4 |

GitHub encrypts secrets. They never appear in the site, the browser or the repository, and they're masked in logs.

### 6. Let the pipeline publish the site

Go to **Settings › Pages › Build and deployment › Source** and choose **GitHub Actions**. The current site stays live until the first release replaces it.

### 7. First release

Go to **Actions › Release › Run workflow** and set:

- **What to do:** `release`
- **deploy the backend even if backend/ didn't change:** ticked

Then click **Run workflow**. The first release:

- runs the database migrations (store columns, push-device storage, the reminder timer);
- moves the old shared key out of the code and into Script Properties. It's taken from Google's own copy of the code and never passes through GitHub.

When the run is green, open **More › System status** in AXIS to confirm it.

## Changes that need the owner

A robot can't grant new Google permissions. If a release adds a scope to `backend/appsscript.json`, the pipeline stops before changing anything and says which permission is new. To allow it:

1. In the Apps Script editor, go to **Project Settings** and tick **Show "appsscript.json" manifest file in editor**. Open `appsscript.json`, add the new scope to `oauthScopes` exactly as it appears in the repository, and save.
2. Select `setupAxis`, click **Run**, and approve the new permission.
3. In GitHub, go to **Settings › Secrets and variables › Actions › Variables**, add `ALLOW_NEW_SCOPES` = `1`, and re-run the release.
4. Delete the variable afterwards.

**Email notifications (optional)** need the `https://www.googleapis.com/auth/script.send_mail` permission. It's deliberately left out for now, so email stays off and the app says so. To turn it on, add that scope to `backend/appsscript.json` and follow the four steps above.

## Rolling back

- **Backend:** go to **Actions › Release › Run workflow** and choose `rollback-backend`. Leave the version blank to go back one release, or enter an Apps Script version number. This moves the same deployment, so the URL doesn't change, and restores the project code.
- **App:** go to **Actions › Release › Run workflow**, choose `redeploy-frontend`, and enter the commit or tag to publish. Or revert the commit on `main`.
- **Data:** a rollback never reverses database migrations, because that could lose data. Migrations only add things, so older backend versions work with the newer database. If data ever needs restoring, the AXIS Drive folder holds the automatic backups.

## Limitations

- Push notification delivery still has to be confirmed on a real phone. Automated tests can't show a notification on a lock screen.
- The refresh token belongs to Kevin's Google account. If the password changes or access is revoked at myaccount.google.com › Security › Third-party access, the release fails with a clear message. Redo step 3 and update `GOOGLE_REFRESH_TOKEN`.
- Apps Script keeps at most 200 versions per project. Old versions can be deleted in the editor (**Project history**) if that limit is ever reached.
