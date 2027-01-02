# Setting up StormOfShadowss — in stages

Each stage works on its own. Stop after any of them and everything so far keeps working.

> **Where do I set the admin username and password?**
> With one command on your Unraid server (Stage 2). They are *not* in a settings file. The password is typed hidden,
> hashed, and stored in the database. You can change it any time with a second command.

Everything below assumes the folder is at `/mnt/user/appdata/stormofshadowss/` and that you're running commands
in that folder (Unraid: click the `>_` terminal icon, then `cd /mnt/user/appdata/stormofshadowss`).

---

## Stage 1 — Get it running on your home network (15 minutes)

1. Unzip the project into `/mnt/user/appdata/stormofshadowss/`.
2. `cp .env.example .env` then `nano .env` and set:
   - `DB_ROOT_PASSWORD` and `DB_PASSWORD` — two long random values (`openssl rand -base64 24` makes one).
   - `DATA_DIR=/mnt/user/appdata/stormofshadowss/data`
   - For this first test only: `PUBLIC_URL=http://YOUR-UNRAID-IP:3000`, `COOKIE_SECURE=false`, `APP_BIND=0.0.0.0`
3. `docker compose up -d --build`
4. `docker compose logs -f app` — you want to see `migrate: 4 migration(s) applied`, a notice that there is no admin yet,
   then `listening on :3000`. (Press Ctrl-C to stop watching; the site keeps running.)
5. Open `http://YOUR-UNRAID-IP:3000` — you should see the sign-in page.

> If you ran an earlier version of this project, delete `data/mariadb` first and start fresh (nothing real is in it yet).

**Check:** the page loads and `docker compose ps` shows `db`, `app` and `backup` running.

## Stage 2 — Create your GOM login (2 minutes)

```bash
docker compose run --rm app node src/admin-cli.js create
```

Answer the prompts: a username, your email (records only, never used to sign in), a password of **12+ characters**
(a few random words works well), and the password again. Nothing is shown while you type the password.

Then open `http://YOUR-UNRAID-IP:3000/admin.html` and sign in.

| I want to… | Command |
|---|---|
| change my password (or I forgot it) | `docker compose run --rm app node src/admin-cli.js set-password YOURNAME` |
| see who the admins are | `docker compose run --rm app node src/admin-cli.js list` |
| add a second admin (a helper) | the `create` command again |

Good to know: five wrong passwords lock that account for 15 minutes (the lock clears itself, or run `set-password`);
you stay signed in for 12 hours; changing the password signs out every device. Your admin email can't also be a joiner
login. To try the site as a joiner yourself, use a different email in a private/incognito window.

**Check:** you see the GOM screens with tabs **Group Orders · Claims · Payments · Packing · People**, and "Signed in as …" at the bottom.

## Stage 3 — Real email, so people can sign in (10 minutes)

Joiners sign in with an emailed one-time link, so the site needs to be able to send email. Pick any SMTP provider
(Brevo, Resend, Mailgun, a Gmail app password…) and put its details in `.env`:

```
SMTP_HOST=...   SMTP_PORT=587   SMTP_SECURE=false
SMTP_USER=...   SMTP_PASS=...
SMTP_FROM=StormOfShadowss <orders@yourdomain.com>
```

Then `docker compose up -d`. Use a "From" address on a domain you've verified with the provider, or the emails will land in spam.

**Check:** from a private window, request a link to a non-admin email address of yours; it arrives, the button signs you in,
and you can link an Instagram handle. (Until SMTP is set, links appear in `docker compose logs app` instead — fine for
testing, not for real people, because anyone who can read the logs could use them.)

## Stage 4 — Put it on the internet safely (20 minutes)

However you make the site reachable from outside (for example a reverse proxy that serves it over https), set these in `.env` once it's served over **https**: `PUBLIC_URL=https://orders.yourdomain.com`, `COOKIE_SECURE=true`, and — if it sits behind a reverse proxy — `TRUST_PROXY=1`. Keep the database and Unraid itself off the public internet.

**Check:** `https://orders.yourdomain.com/admin.html` loads over https and your login works.

## Stage 5 — Backups (5 minutes — do this before real people use it)

Backups run automatically into `data/backups`. Take one now and check it exists:

```bash
docker compose run --rm -e ONCE=1 backup
ls -la data/backups
```

Copy `data/backups` somewhere off the server regularly (another computer or cloud storage). Practise one restore using the
steps in the README before you need it.

## Stage 6 — Inviting alpha testers

**What the real site can do today:** the sign-in, handle linking and approval, the whole database, payments / credit /
cancellations / blocking, shipping requests and the packing queue — all behind the API and tested.

**What it can do today:** everything for ordinary items, end to end. Joiners browse, claim with just their handle, add an email, sign in, see what they
owe, pay (you verify), add delivery details, request shipping, and confirm arrival. You run the GOM side at `/admin.html`.
**What it can't do yet:** nothing from the original plan is missing. (See "Known limits" in RESUME.md for the small things deliberately left out.) Everything a joiner does, and everything
you do to run an order, is there. **It's ready for an alpha with ordinary items, member sets, fixed claims, and open-part decisions (split the cost and raffle).**

| Stage | What gets built | When alpha testers can… |
|---|---|---|
| **A** (done) | Server, database, sign-in, GOM login, backups, Docker | — |
| **B** (mostly done) | GOM screens on the real API: group orders and items, claims, **payments, packing queue** ✅; blocking and the overdue view (B3) still to come | *you* can run an order without touching the database |
| **C1** (done) | Joiner shop: browse, claim by handle, basket, add your email, sign in, see what you owe | testers can claim ordinary items |
| **C2** (done) | Joiner My Orders: pay, delivery details, request shipping, confirm received | **alpha testers can place and pay for ordinary items** |
| **D** (done) | Member sets, fixed claims, and open-part decisions (mixed prices, all-parts-required, quantity steppers, split + raffle) | …and claim set items |
| **E** | EMS boxes, proxy payments, overdue dashboard, images, shop stock | …the full thing |

Each stage ends with a tested zip and an updated `RESUME.md`, so if a conversation runs out, a new one continues from the file.

### Running the alpha (a practical checklist)

**Before you invite anyone**
1. Finish Stages 1–5 above (running, admin login, real email, HTTPS, a backup taken). Sign in as a joiner from a private window using a different email, to see the site as they will.
2. Add where to send payment: GOM screens → **Payments** → "Where joiners send payment".
3. Create one small, real group order: **Group Orders** → New group order → add 2–3 items. You can include a member set; people claim its parts in the shop and you secure each set from the **Sets** tab. Leave Pay-by dates a week or two out.

**A good first round (3–5 friendly joiners)**
1. Give them the site address and ask them to claim something using their real Instagram handle.
2. They'll be offered "add your email" after claiming. Ask them to do it and tell you if the email arrived and how long it took.
3. In **Claims**, press **Secure all requested** (and, for member sets, secure each set in the **Sets** tab). They should now see an amount owed in **My orders**.
4. Ask them to **make a payment**. In **Payments**, check it and press **Verify**. They should see it counted.
5. Move an item to "ready to pack / on hand" in **Claims**. They add delivery details and **request shipping**.
6. In **Packing**: tick off each item as it goes in the box, and confirm the address, Lomo name and bias name; enter postage and packaging; then **Mark packed** (it unlocks once everything is ticked), **shipped**, and ask them to press **It's arrived**.

**What to watch for and ask them**
- Anything confusing or any wording that felt wrong. Screenshots help.
- Did the sign-in email land in spam? Did the link work from a different device?
- Did any amount look wrong? (Check against **Payments → Credit and tips** and **Claims**.)

**Looking after people's data:** the site holds names, addresses and phone numbers. Keep backups running (Stage 5), keep the host updated, and tell testers it's an early version.

### Email notifications (optional)
Joiners can opt in to emails about their orders (claims secured, payments verified/rejected, parcel shipped, and one overdue-payment reminder) from **My orders → Email notifications**. They are **off unless a joiner turns them on**.
They use the same email setup as sign-in links, so once `SMTP_*` is set in `.env` (see above) they just work. Overdue reminders are checked an hour at a time while the app runs (`REMINDERS_ENABLED`, `REMINDER_EVERY_MINUTES` in `.env`).
**After setting up SMTP, test it:** make a test joiner, turn notifications on, secure a claim for them, and check the email arrives (check spam the first time). Until `SMTP_HOST` is set, emails are printed in the container log instead.

### Pictures (items, shop stock, group orders, artists)
Uploaded pictures are kept in `DATA_DIR/uploads` on the server, so they survive updates and rebuilds. **One-time step on Unraid/Linux:** the app runs as an unprivileged user, so give it that folder:
```
mkdir -p /mnt/user/appdata/stormofshadowss/uploads
chown -R 1000:1000 /mnt/user/appdata/stormofshadowss/uploads
```
(use your own `DATA_DIR` path). If this is missed, the app logs a clear `WARNING: the pictures folder … can't be written to` at start-up and uploads say "the server's uploads folder isn't writable" — fix the permission and restart.
Pictures are included in the nightly backup (`pictures-*.tar.gz` next to the database dumps). To restore: `tar -xzf pictures-<time>.tar.gz -C <DATA_DIR>/uploads`, then fix ownership as above.

### Moving your Notion masterlist across
1. **Back up first** (Stage 5), ideally try the whole thing on a throwaway copy of the site.
2. **GOM sign-in → Import.** In Notion, open the **Claims** database → ••• → Export → CSV, and upload the file ending `_all.csv`. Choose "Ongoing orders only" to start.
3. Work down the three decisions (who is who — tick *Looks right* on each guessed handle, or fix it; which artist each group order belongs to; what any unfamiliar status means), press **Save and preview**, read the preview, then **Import**. If anything looks wrong, **Undo this import** (it can be undone until people have paid against the imported orders).
4. **People tab → Invite people to claim their orders → Make links for everyone without one**, then **Download all as a spreadsheet** and send each person their link by Instagram DM. Links work for 7 days (`INVITE_DAYS` in `.env`); make a new one for anyone who loses theirs.
5. Imported group orders are hidden and closed (nobody can claim from them), but everyone's claims appear in their own **My orders** once they've linked their handle.

**People who signed up before their old claims were imported (e.g. alpha testers):** nothing special is needed. As long as the Notion name is matched to the handle they already use (the People step shows "already signed up" beside it), their old claims are added to their existing account and appear in My orders straight away. If old claims were imported under a different handle by mistake, tick them in the **Claims** tab and use **Move to another person…** — check first, and everything (including money already paid) moves with them.

### Shipping friends' items together
Sometimes joiners who live near each other want one parcel. There are two ways, and both end in the same place — **one parcel, posted to one person's address, with everyone's items in it** (up to **5 people**: the person it's posted to plus 4 friends):
- **They arrange it themselves.** When they request shipping, the person it will be posted to types their friends' handles in *Ship together with friends*. Each friend sees an invitation in My orders (and an email, if they've turned notifications on), chooses which of their own items go in, adds their own bias and Lomo name, and says yes — or no. They can ask more friends later, and take an invitation back. The parcel can't be packed while any invitation is unanswered; you can remove one from the Packing tab.
- **You combine requests.** If people have already requested shipping separately, open one of the parcels in the **Packing** tab, press **Combine with another parcel…**, pick another, and tick that you've checked with everyone. The first parcel's address is used. Repeat to add more people. *Split @x off* takes one person back out.

**How postage and packaging are split.** Automatically: **equally per person for UK postage**, and **by weight for worldwide (WW) postage**, because those prices depend on weight. In the Packing tab, a shared parcel has a **Split** panel where you can switch it either way, and type in what you weighed for each person (in grams). If you leave a weight blank, the site estimates it from the weights and sizes of that person's items — you can set an item's exact weight in the Claims tab. Saving re-shares any fees you've already entered; anyone whose share falls gets the difference back as credit. A person's share is then divided across their own items.

Things to know: everyone needs to have signed in to the site (to be invited); parcels combined by you must ask for the same postage method; the checklist covers *every* person's Lomo and bias names; and the person it's posted to presses **It's arrived**, which completes everyone's items (or you can mark it received for them). **Who is in a parcel can only change before you save postage or packaging** — until then you can add and remove people freely; after that, set the fees back to £0 first.

### When a joiner asks to cancel
In **My orders → Ongoing orders**, a joiner can press **Ask to cancel** on any item that hasn't been received — confirmed or not (so nobody can quietly remove a part from a set) — and give a reason. Nothing changes until you answer. The request appears in a **Cancellation requests** card at the top of the **Claims** tab (and a number on the tab).

For each request you can see the item, where it is, how much they've paid, and their reason. **Approve cancellation** cancels the item and sends back what they paid as credit — and you choose, each time, how much to **keep as a cancellation fee** (type it in the box; it can't be more than they've paid). **Decline** leaves everything as it was; you can add a message they'll see. They're emailed the outcome if they've turned notifications on.

Good to know: **a set can't be secured while one of its parts has a cancellation request waiting** (the part is marked on the Sets tab — answer the request first), and "Secure all" skips anything a joiner has asked to cancel; while a request is waiting, the item can't be put in a parcel or moved to someone else; (changing a *fixed claim* works as before — it's not part of this); an item that's already in a parcel can't be cancelled until the parcel is dealt with; and if you cancel an item yourself while a request is waiting, the request is closed for you.

### Deleting an item or a group order
In **Group Orders**, every group order and every item has a **Delete** button. It checks first, then tells you exactly what will go before you confirm (and does nothing until you do).
- **It can be deleted** when nothing real depends on it. Any unconfirmed requests people had made on it are removed with it (the confirmation tells you how many people that affects), along with its pictures, sizes, members and sets.
- **It can't be deleted** if anyone has a **confirmed** claim on it (those are real orders — cancel them first on the Claims tab), or if any claim on it has had **payments, a parcel or a box** behind it (even if later cancelled — those records have to stay), or if the item was included in a **proxy payment**. It tells you which. In those cases, **close the order and tick private** instead, which hides it from the shop without losing anything.

### Looking at the site as a joiner
The top of the admin page has **View the shop ↗** and **View My orders ↗** links that open the joiner-facing site in a new tab.

### Keeping the server up to date with GitHub
Put the code on GitHub once, and from then on updating the server is one command that **backs up first**, pulls the new code, rebuilds, and checks the site came back.

**Set up (once)**
1. **GitHub → New repository.** Name it `stormofshadowss`, choose **Private**, and leave "Add a README" unticked.
2. **Put this folder in it.** Easiest is **GitHub Desktop** (desktop.github.com): *File → Add local repository* → pick the unzipped folder (let it create the repository) → *Publish repository* → keep *Keep this code private* ticked. The project's `.gitignore` already keeps your `.env`, your data and `node_modules` off GitHub — glance at the list of files and check `.env` isn't in it. (GitHub's website only lets you upload 100 files at a time and this project has about 160, so use GitHub Desktop.)
3. **Make a read-only key for the server.** GitHub → your picture → *Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token*. Name it "StormOfShadowss server"; expiry 1 year (set a reminder); *Repository access → Only select repositories →* `stormofshadowss`; *Repository permissions → Contents → Read-only*. Copy the token — GitHub shows it once.
4. **On the server** (Unraid: the terminal icon):
   ```
   cd /mnt/user/appdata
   git clone https://YOUR_TOKEN@github.com/YOUR_USERNAME/stormofshadowss.git
   cd stormofshadowss
   cp .env.example .env && nano .env
   docker compose up -d --build
   ```
   In `.env` fill in the settings as in Stage 1, and set `DATA_DIR=/mnt/user/appdata/stormofshadowss-data` so your data lives **outside** the code folder. If the terminal says `git: command not found`, run the clone like this instead (nothing to install): `docker run --rm -v /mnt/user/appdata:/git alpine/git clone https://YOUR_TOKEN@github.com/YOUR_USERNAME/stormofshadowss.git`. Then carry on with Stage 2 (creating the admin).

**Every time there's a new version**
1. On your computer, copy the new files over the repository folder (replace the old ones). GitHub Desktop lists what changed; type a short summary, press **Commit to main**, then **Push origin**.
2. On the server:
   ```
   cd /mnt/user/appdata/stormofshadowss
   bash deploy/update.sh
   ```
   It shows what's changing, takes a backup (and **stops without changing anything if the backup fails**), pulls, rebuilds, and waits for the site to answer. If anything goes wrong it prints the exact command to go back.

**Going back to an earlier version:** `bash deploy/update.sh abc1234` (use the 7-character code from the "was …" line). `bash deploy/update.sh` with nothing after it returns to the newest. If an update had changed the database layout and the old version won't start, restore the backup (see Stage 5).

**Good to know**
- Don't edit files on the server — the script refuses to update if you have, so nothing is silently overwritten. Make changes on your computer and push them.
- Your `.env` and your data are never touched by an update.
- When the token expires, make a new one and run `git remote set-url origin https://NEWTOKEN@github.com/YOUR_USERNAME/stormofshadowss.git` in the server folder.
- Updates are deliberately **manual**. The database changes itself when the new version starts, so you choose when to do it (and a backup is taken first), rather than having it happen unattended.

### Fresh install on Unraid with Docker Compose Manager (one YAML + one env box)
The simplest way to run it: no cloning, no terminal. The stack builds the app straight from your GitHub repository, and creates your first admin login from the settings. It uses its own names, folder (`/mnt/user/appdata/sos`), network and port (**2999**), so it won't clash with any other install — you can run it beside an older one and stop the old one when you're happy.

**You need:** Unraid's **Docker Compose Manager** plugin (Community Applications), and this version of the project on GitHub (the build downloads it from there).

1. **Decide how the build reaches GitHub.** *Public repository:* nothing to do. *Private repository:* put a read-only token in the address (step 4).
2. **Docker tab → Compose → Add New Stack.** Name it `sos`.
3. **Compose file:** paste the whole of `deploy/unraid/docker-compose.yml` (open it on GitHub and copy).
4. **Env file:** paste `deploy/unraid/stack.env.example` and fill in the first section:
   - `REPO_URL` — your repository, e.g. `https://github.com/YOUR_USERNAME/stormofshadowss.git#main`. Private: `https://YOUR_TOKEN@github.com/YOUR_USERNAME/stormofshadowss.git#main`.
   - `DB_PASSWORD` — a long random value (in the terminal: `openssl rand -base64 24`).
   - `PUBLIC_URL` — `http://YOUR_UNRAID_IP:2999`.
   - `INITIAL_ADMIN_USERNAME` / `INITIAL_ADMIN_PASSWORD` — your GOM login. The password needs 12+ characters and must not contain the username. (Left as `CHANGE-ME`, no admin is made and the app's log says so.)
   (The labels in the plugin may differ slightly between versions.)
5. **Compose Up.** The first build takes a few minutes. When the `sos-app` container is running, open `http://YOUR_UNRAID_IP:2999/admin.html` and sign in.
6. **Then, in the admin:** add your artists/groups, payment methods, proxies and group orders (or use the Import tab for the Notion masterlist). Once you've signed in, delete the `INITIAL_ADMIN_PASSWORD` line from the env box — it's ignored once an admin exists anyway.

**Updating:** after new files are on GitHub, press **Compose Up** again. It rebuilds from the newest code (instantly from cache if nothing changed) and restarts the app; the database changes itself on start. Nightly backups run automatically; for an extra one just before an update, in the Unraid terminal: `docker exec -e ONCE=1 sos-backup /bin/sh /backup.sh`.

**Where things are:** database, pictures and backups are all under `/mnt/user/appdata/sos`. Containers are `sos-app`, `sos-db`, `sos-backup`. One optional extra, switched on with `COMPOSE_PROFILES=tools` in the env box: a database viewer on port 8081 (this machine only).

**If something's wrong**
- *Build fails with "repository not found":* `REPO_URL` has a typo, or the repository is private and has no token in the address.
- *You can sign in but it signs you straight out:* `COOKIE_SECURE` must be `false` while you use plain `http://`.
- *The page opens but looks bare — no styling, no group cards, just a link or two:* this happens when the site is opened over plain `http://` and the server tells the browser to fetch its stylesheet and scripts over `https://`. It was a bug in earlier versions; update to this version and keep `COOKIE_SECURE=false` in the env box while you use plain `http://` (set it to `true` only once the site is served over https). To check, press F12 → Network, reload, and look for failed requests to `https://…`.
- *Page won't load:* check `sos-app` is running, that nothing else uses port 2999, and the log (`docker logs sos-app`) — it prints `Created the first admin …` or says why not.
- *Forgot the admin password:* in the terminal, `docker exec -it sos-app node src/admin-cli.js set-password gom`.
- Port 2999 on `0.0.0.0` means anyone on your home network can reach the login page over plain http. That's normal for a home server.

### Joiner settings, and deleting an account
On their **My orders** page joiners now have a **My settings** card. It holds:
- **Instagram handles** — add another, or **remove** one (only when it has no orders in progress, nothing owing and no credit). The box that used to sit on the home page moved here; a brand-new person with no handle still sees "Link your Instagram handle" on the home page so they know where to start.
- **Sign-in email** — change it: a confirmation link goes to the **new** address and nothing changes until it's opened there; they're signed out on other devices and the old address is told.
- **Shipping defaults** — a saved bias and Lomo name, pre-filled (never forced) when they ask for shipping or accept a friend's invitation.
- **Emails from us** — leads to the email page, where each kind of email (claims confirmed, payment decisions, parcel posted, friend invitations, cancellation answers, overdue reminders) can be switched on or off.
- **Delete my account** — see below.

**What deleting an account does** (the person is never told this part — the screen just says their account and details are deleted):
- **Blocked while** they owe money on a confirmed order, a payment is waiting to be checked, they've asked to cancel something and you haven't answered, or a parcel is on its way (theirs, or one with their items in it). The Settings page lists exactly what's in the way.
- **If they have no financial record** (no confirmed order, confirmed payment or credit movement): everything about them is erased, including the handle.
- **If they do:** the orders, amounts, payments and dates stay, but their login, email, delivery details, bias/Lomo names, parcel notes, payer names and their handle in your activity log are removed, and they appear to you as **deleted-123**. (A payment's *reference* is kept as the financial identifier; their handle and names are replaced if they typed them into it, but it can't catch anything else typed there.)
- **Their handle is kept instead** if they hold **credit** (so you can settle it — they then appear on the People tab's flagged list) or are **blocked** (so deleting can't shed a block).
- What is kept after deletion is explained in the site's **privacy notice** (below) — deliberately there, not on the delete screen.

### The privacy notice
Every page people order on (the shop, My orders, claim-your-orders) has a **Privacy notice** link at the bottom, and My settings links to it too. The notice is the page `public/privacy.html`: plain-English sections on who runs the site, what is kept and why, cookies, who else sees it, the legal reasons, **how long it's kept** (including what survives when someone deletes their account), people's rights, and the Information Commissioner's Office.

**Please read it once and make it yours.** It's a sensible draft written from what the site actually does — it isn't legal advice. Check especially:
- **Contact:** set `CONTACT_EMAIL` in your env box to an address people can write to (it appears as a link in "Who we are"). Without it the notice says to get in touch the way people normally order.
- **"Who else sees it":** it says delivery details go to postal/courier services only to deliver parcels, and that the site runs on a server you control. Change those lines if that stops being true (for example if a proxy or a friend handles posting).
- **"How long we keep it":** it says financial records are kept "for as long as accounting, tax and dispute rules require". If you know the period that applies to you, put it in.
- Change the **"Last updated"** date whenever you edit it.

The tests that guard it fail if the site starts setting a new cookie, loads something from another company's server, or changes who can delete their account — so the notice can't quietly stop being true.

### Group pages
Each artist/group has **its own page** on the shop. The **home page** is now just the groups that have group orders **open** (each a card with its picture and how many orders are open) plus the Shop card; the orders themselves live on each group's page, at an address like `/#/group/3-stray-kids`. A group page has **tabs along the top** to jump between groups (the groups with orders open, plus the one you're on), that group's open orders, and its **closed orders** tucked into a collapsible list. Private orders appear nowhere.

A group with **nothing open is left off the home page and the tabs** — but its page still works by its link, says "No group orders are open … right now", and shows its closed orders. The moment you open an order for it, it appears on the home page and in everyone's tabs. **Creating a new group** in the admin gives it a page automatically (it just stays off the home page until it has an open order).

Things to know: closed orders are now only reachable from a group's page (the home page no longer lists them), so a quiet group's closed orders can only be found by its link. A group's id is what matters in the link — the name part is just for reading.

**If you've edited `public/site/shop.js`:** the home page and group pages now come from a new file, `public/site/shop-groups.js`, loaded before `shop.js` in `public/index.html`. In `shop.js` three small things change — the end of `route()` hands over to it, the order page's "back" link names the group, and the three item-type pills (`member set`, `pick any members`, `random`) are removed. The home page's intro wording now lives in `public/site/shop-groups.js` (the old `home()` in `shop.js` is only a fallback if that file doesn't load), so edit it there from now on. The order cards on group pages are drawn by `shop-groups.js` too.

### Day-to-day admin tidy-ups
- **Select all.** On the **Claims** tab, *Select all N confirmed claims shown* ticks everything currently listed — narrow with *Group order*, *Stage* or the search box first to select just those. (Each group order and each person also has its own select button.) On the **Warehouse** tab, *Select all*, *Select all in "<group order>"* and *Clear* tick the items going into a box.
- **Packing list.** The "Delivery address checked" tick is gone — it isn't needed to pack. Each item that has a picture shows a small thumbnail: tap it to open the picture under that item, tap again to close it.
- **Parcels on their way.** Joiners now see a highlighted *Parcels on their way* card at the **top** of My orders (and at the top of the Ongoing page), with the *It's arrived* button, instead of at the very bottom.
- **Being your own proxy.** On the **Proxy** tab, *Your proxies* lists each proxy with a *this is me* tick. Orders (or single items) that use a proxy you've ticked never appear in the "to pay a proxy" list, and can't be logged as a proxy payment.

### Cancelling a group order or an item
For something that can't be fulfilled (say a photocard set sold out). On **Group Orders**, press **Cancel…** on the group order's row — or open its **Items** and press **Cancel…** on one item.
1. **See the impact first.** A panel shows how many claims (confirmed and unconfirmed) and how many people are affected, and how much of what they've paid will go back to them as **credit**. Anything in the way — a claim already inside a parcel or a warehouse box — is listed, and the cancel button isn't offered until you've sorted it (it's all-or-nothing: nothing is cancelled if anything is blocked).
2. **Type the name** of the order or item to unlock the button (capitals and spacing don't matter), then press it.
3. **One last "are you sure".** Then every live claim on it is cancelled and the money returned as credit. Claims already **received** are left alone.
- **Nobody is emailed.** You tell people yourself.
- A cancelled **group order** closes and disappears from the shop; a cancelled **item** disappears and can't be claimed. Both stay visible to you in Group Orders, marked *Cancelled*, and are removed from the Sets tab and the proxy "to pay" list. Standing (fixed) claims on them end.
- A blocked handle's payment is **not** credited, as with any cancellation — the panel says so before you confirm.
- Later you can still **Delete** a cancelled order if nothing was ever paid on it; one that had payments on it is kept (its records stay).

### Test data, launching and going live
There's a **Launch** tab (at the end of the tab row) for the move from testing to the real thing.
- **Mark test orders.** When you create or edit a group order, tick **Test order**. It gets a *Test* pill in the list.
- **Delete a test order with everything on it.** On the Launch tab, *Delete…* shows exactly what goes — its claims, the payments made towards them, parcels, boxes, proxy payments, pictures — and puts anyone's credit back to how it was before that order. Type the order's name, then confirm once more. The people stay. It **refuses** (and says why, deleting nothing) if something on it is shared with another order — a payment that also paid for another order, a parcel/box/proxy payment that also holds other orders' items — or if removing it would leave someone's credit negative because that credit was spent elsewhere. In those cases delete the other test orders too, or use Reset.
- **Reset for launch.** Wipes **every** order, item, claim, payment, parcel, box, proxy payment, shop item, picture and log. **Kept:** your artists/groups, payment methods, proxies and your own GOM login. You choose whether to **keep people** (accounts, Instagram handles, delivery details — their orders, payments and credit are still wiped).
  1. **Take a backup first** (the tab shows the command): `docker exec -e ONCE=1 sos-backup /bin/sh /backup.sh`, then tick *I've taken a backup just now*. The site can't check that you did, so this is on you.
  2. Type **RESET**, press the button, confirm once more.
  Do it when nobody is using the site, and **before** the Notion import.
- **Go live.** The last step, once real data is in: type **GO LIVE**. It is **permanent** — resetting and deleting test orders are then switched off for good, so a real order can never be wiped by accident. (If you ever press it by mistake, the only way back is the database: `docker exec -it sos-db mariadb -u sos -p sos` then `UPDATE launch_state SET launched_at = NULL WHERE id = 1;`.)
- **Suggested order:** finish testing → Launch tab: backup, **Reset** → check your groups, payment methods and proxies → Notion import → **Go live**.

### Claims and Payments when there's a lot
- **Claims tab: By person / By item.** The two buttons at the top switch the grouping (your choice is remembered in that browser). *By person* is the familiar view; *By item* shows one block per item — claims, people, stage mix, what's owed — and opening it lists who has it. In either view the tick-box on a person, an item or a merged row selects those claims, and the bar at the top moves them all to a stage in one go.
- **Identical claims are one row.** Several confirmed claims of the same item for the same person (same stage and same costs) show as **"independent item — Felix ×5"**. Change the stage on that row and all five move; *Show the 5* opens the individual claims (to edit costs or cancel one). Claims that differ — a different cost, a request that isn't confirmed yet — stay separate.
- **A collapsed person still tells you where things are:** their claim count, what they owe, and up to three stages with counts.
- **The stage strip** under the filters shows how many claims are at each stage (plus *owing money* and *waiting to be secured*). Click one to show just those; click it again to clear. Combine it with *Select all N confirmed claims shown* and the move bar for "everything that's arrived → ready to pack".
- **Expand all / Collapse all**, and **Show more** (25 people or items at a time per group order). Searching for a handle or item opens every match and is never cut off at 25.
- **Nothing is silently left out.** The list now carries up to 20,000 claims (it used to stop at 1,000, so people late in the alphabet could be missing). If there were ever more, a box at the top says so — narrow with *Group order*.
- **Payments tab.** *Where joiners send payment* is now a collapsed one-line summary ("3 methods: PayPal Friends & Family, Bank Transfer, Wise · click to edit") once you have methods; it opens by itself only when there are none, stays open if you open it, and tucks itself away again after **Save**.

### Open spots in sets
- **New claims fill the earliest open spot — including in a set you've already secured.** A secured set is already bought, so a spot that opens in it (someone's claim was cancelled) is real. The next person to claim that member goes there before a new set is started. Sets you've **cancelled** are never refilled.
- **That claim waits as "requested" until you confirm it.** On the **Sets** tab the secured set shows *N new requests waiting* with a **Confirm** button (the Sets tab badge counts them too); on the **Claims** tab they count as "waiting to be secured" and **Secure all requested** confirms them. Confirming starts what the person owes (their credit is used first) and emails them if they've asked for that. A request in a set still waiting for your decision is still secured with the set, as before.
- **What people see while claiming.** Under each member: *open in Set 1, 3 +2 more*, or *next one starts a new set*. Under the members, a collapsed **"See where the open spots are"** grid lists the sets that have room (first 20; the rest are counted), each part marked *taken* or *open*, with secured sets marked. "Where they'll go" says when a part will join an already-secured set.
- **A deadlock fix (rare, but real):** claiming at the exact moment you secured, cancelled or assigned in the same set could make one request fail with a server error. Every set action now takes its locks in the same order as claiming, so that can't happen.

### The look of the shop (Soft Pop) and light / dark
- **Soft Pop** is the look: white and lavender with an orange accent, soft shadows and rounded cards. It's the same colour scheme in the GOM pages, just tighter (smaller corners, no big shadows, denser rows) so they stay easy to work in.
- **Light / dark.** The footer button *Dark mode* / *Light mode* switches a deep-aubergine dark look; the choice is remembered in that browser only. Dark is optional — light is what everyone sees first.
- **Change the colours** in one place: the first lines of `public/style.css` (`--accent` is the orange; `--accent-ink` is the same orange used for text and links). If you change a colour, run the tests — one checks, with numbers, that every text/background pairing is readable in both looks.
- **Home page.** A single row of round group avatars (scroll sideways), **filter chips** (All / Boy bands / Girl groups / Solos / Duos — only the types you've set on groups appear), and quiet tabs: **Open now**, **Closing soon** (closing within 7 days), **New** (created in the last 7 days). Orders show as picture cards with a small flag.
- **Set a group's type** on the Group Orders tab → *Artist / group pictures and type*. A group with no type only shows under All.
- **Claiming.** The order page shows each item as a compact row (small picture or a coloured tile with its initials, the details, the +/− buttons) under a **1 Choose → 2 Check → 3 Claim** tracker that carries on through the basket and the "claims submitted" page. On a phone a bar along the bottom has **Home, Basket (with a count) and My orders**.

### Part-paid parcels (a heads-up, never a block)
- **How part-payments work.** A person can pay any amount up to what they owe; each payment is verified by you separately and applied to **whatever is due first** — the earliest pay-by date, so anything **overdue is cleared before newer items**, whatever order the claims were created in (a claim with no due date comes last) — and, for equal dates, the older claim first, and within a claim in the order Initials → EMS → Customs → Doms → Packaging. Credit is applied in the same order, and a combined payment across a person's handles is split the same way (what's overdue on any handle first). The claim shows what's left, and flips to paid only when the last pound is verified. A claim stays **overdue** until the whole amount is in (the Overdue tab shows what's still owing, and the reminder email goes out once per claim). If they pay more than they owe they choose credit or tip.
- **On the Packing tab.** If anything is still owing on what's in a parcel, its card shows an amber **Still owing** banner: who (a shared parcel can hold a friend's items), how much, split into items / EMS / customs / postage / packaging — and whether a payment from them is **already waiting for you to verify** (the "paying the last balance together with the postage" case). The **Mark packed** confirmation repeats the figure. It's only a warning: you can still pack, ship and receive. Once the final payment is verified the banner disappears.

### Incoming: orders you place with shops
**Warehouse tab → Incoming** (the *Boxes / Incoming* switch at the top). For when you order yourself — or a proxy does — and have to split an order across shops because of purchase limits or stock, and then need to know what has reached your Korean warehouse and which shop to chase.
- **Save your warehouse address** once (top card) and use *Copy address* at any shop's checkout.
- **+ New store order**: the shop, your order number, a **link** to the order/confirmation page, the date, who placed it (Me, Sam, Yuki…), notes, **what's on it** (item + how many, so "3 of the 12 from this shop, 5 from that one") and **tracking numbers** to your warehouse (add them now or later; any number per order). *Confirmations are kept as a link + number + notes only* — no file uploads.
- **Waiting / Arrived / Cancelled / All** chips list your store orders; *Waiting* is **oldest first**. Each card shows how many days it has been waiting, a **Chase this shop** flag once it's 14+ days old (and not chased in the last week), and *no tracking yet* if there's none. Type **how many have arrived** on each line (it saves as you change it) — the card goes *Waiting → Part arrived → Arrived*. **All arrived** does the lot in one go; **Chased today** records it. Each tracking number has **Copy**, a **Track ↗** link to the carrier's own page (CJ Logistics, Korea Post/EMS, Lotte, Hanjin, Logen, DHL, FedEx, UPS — the site never looks parcels up itself, so your tracking numbers aren't sent anywhere), and **Mark arrived**.
- **By item** chip: for each item, **needed** (confirmed claims, or secured sets) / **ordered** / **arrived**, and what's *still to order*, *on the way*, or *over*. **Mark ordered… / Mark arrived…** work out which claims should move on — **the oldest ones**, up to what you've ordered / what has arrived — show you who, ask first, and then use the ordinary *move stage* action (so it still leaves alone cancelled claims and ones already in a parcel or box). Sets move as whole sets.
- Counts are **per item**, not per size or member — use the note on a line for that ("size L ×2"). An item that's on a store order can't be deleted until you remove it from the order. **Reset for launch** clears store orders (your warehouse address is kept).

### Behind Cloudflare and a reverse proxy: `TRUST_PROXY`
`TRUST_PROXY` tells the site how many proxies are in front of it so it can see each visitor's **real** address. Left at `0` behind a proxy, every visitor looks like one address, so the sign-in-link, claim and admin-login **limits are shared by everyone** (ten people claiming at once can lock each other out). Use **`1`** for one reverse proxy (e.g. Nginx Proxy Manager) and **`2`** for Cloudflare with the orange cloud in front of one. To check it's right: sign in from your phone on mobile data, then run `docker exec -it sos-db mariadb -usos -p sos` and `SELECT created_at, ip FROM sessions ORDER BY id DESC LIMIT 5;` — you should see your phone's public address, not your proxy's.

### The Sets tab at scale
- **One line per set:** its number, a row of dots (one per part: hollow = open, orange = held and waiting, green = confirmed — hover a dot for the part and who holds it), `5/8`, which parts are still open, a status (*ready to secure*, *needs 2 more*, *secured*, *cancelled*) and quick buttons (**Secure**, **Cancel set**, or **Confirm** for new requests that joined a secured set). Click the line to open its parts (add someone, split cost & raffle…). A list of three sets or fewer opens by itself.
- **Grouped under their item,** with counts (sets / ready / to fill / secured), 12 sets at a time with *Show more*.
- **Chips:** *To decide* (the default), *Ready to secure*, *Secured*, *Cancelled*, *All* — each with a count. **Find a handle, member or item** searches (with or without the @) and opens whatever matches. **Open all / Close all.**
- **Secure all N…** (when sets are *ready*: every part held, no price TBC, no pending cancel request): confirms them one after another and tells you if any couldn't be secured. A set that can't be secured yet says why under its line.

### Folding, overdue and Select all (found while importing real data)
- **My orders (joiners):** *Ongoing* and *Completed orders* are one card per group order that **folds away** (click its name; **Open all / Close all**). A short list (three or fewer) opens by itself; with more, they start folded — **except any group order with something overdue, which stays open**. The header says how many items and what's owed (*£X to pay*) or, in red, *N overdue · £X*.
- **Overdue is red** everywhere: the pill, the item's left edge, "was due 20/09/2026", the cost chip, the order's badge — and the **dashboard** shows a red *You have overdue payments* notice at the very top (the total, how many items, which orders, *Pay now* and *See which items*). It only counts what is still owed and clears once it's paid.
- **Request shipping** has **Select all N** and **Clear** above the item list (also when joining a friend's parcel), shown when there are two or more items.
- **GOM → Claims:** each group order is **one line** (its name, claim counts, what's owed, and *Secure all requested*) until you click it open. Three group orders or fewer open by themselves; **Expand all / Collapse all** work on everything; **searching or choosing a stage / "still owes money" always opens what it found**. Works in *By person* and *By item*.

### Adding a claim for someone (Claims tab → **+ Add a claim**)
For **a gap in an import** (a person who's missing a claim) and for **orders that come by message** (often on a *private* group order). It follows exactly the same rules as when a joiner claims — same prices, same TBC rule, same placement into member sets — except that **you can add to private and closed group orders**.
- **Person:** type their handle (suggestions appear as you type — including people who have no claims yet). If they're not on the site at all, tick **New person** to create them.
- **Group order → item → how many.** A size item asks for the size; a member item asks which members and how many of each; a member set asks which parts (and *keep together*), and says afterwards which set each part went into.
- **Status — you choose every time, there's no default:** **Requested** waits for you to secure it, like a joiner's claim. **Confirmed** counts as owed straight away and uses any credit they hold; it also asks *where it is now* (e.g. already arrived at the warehouse). A set part can't be confirmed until its set is secured, and a TBC-priced item can't be confirmed until the price is set — those stay as requests and the message says so.
- **They see it in My orders like any other claim. No email is sent.** After adding, **Show @handle's claims** takes you to them; you can then record anything already paid with *Edit costs*.
- A **new person** you create has no account yet; when they sign in and add that handle, it asks for your approval (because the handle already has claims) — the usual safety.
- *Not included:* on-hand **Shop** items (those are claimed from the Shop page).

### Fixing a claim (Claims tab → **Fix…** on a claim's row)
For mistakes that come from an import. One panel, three choices:
- **Change what it is** — another group order, item, size or member. If the item changes and its price is different, you're **asked each time** (no default): **Re-price it** (set to the new item's price; what's already paid is kept, so any difference shows as owed or as credit) or **Keep the old price** (only what it's called changes). Same item with another size or member, or an item at the same price, asks nothing. Not possible while it's in a parcel or box, for a cancelled claim, a member-set part, or a claim with a pending cancel request; a claim can't be changed *into* a member-set part (use Sets → Add someone), and a confirmed claim can't move to an item whose price is still TBC. If you've already recorded a proxy payment for the old item, check the Proxy tab.
- **Delete it** — removes it completely, as if it had never been added (no record kept, can't be undone). **Only when nothing would be lost:** nothing paid, not in a parcel or box, no payment applied, no credit history, no pending cancel request, not a member-set part. Otherwise the panel says exactly why — and for anything with money on it, **Cancel** is the right tool (it returns what was paid as credit and keeps the record).
- **Turn into credit** — for a "filler" line that stood for credit rather than a real item (as in a Notion list): adds that credit to the person's account (used on anything they owe straight away, with a reason they can see) and removes the line, in one step. The amount starts as the line's price. Same limits as Delete.
- **Delete several at once:** tick claims (confirmed ones have a tick-box) and use **Delete…** in the bar at the top; it checks first, deletes what it can, and names what it left alone.
- **Wrong quantity:** too many → delete the extras (open the ×N row with *Show the N*, tick them, **Delete…**); too few → **+ Add a claim**.
- A "note to yourself" filler line has nowhere to go (there are no notes on a person) — delete it.

### Closing dates: orders and single items
- **A group order now closes by itself after its closing date** (before, the date was only a label and nothing happened on it — you had to set the status to Closed). Claims are accepted **all through the closing day** and stop from the start of the next day, in **UK time**. A closed order reads as closed everywhere joiners look (not under *Open now*, not counted on the home page, nothing to claim). *Closed by hand* works as before.
- **Imported orders:** any order that is still *Open* but whose closing date is in the past stops taking claims straight away. The Group Orders tab says so: a notice names them and the list shows **Closed (date passed)**. To reopen one, **Edit** it and change or clear its closing date; or set its status to Closed to tidy it up.
- **An item can close before the rest of its group order.** In **Items**, each item has a **Closes** column and a date field in *Add an item* / *Edit* (*"Claims on this item stop after this day"*). Leave it blank and the item simply follows its order. An item can't stay open **longer** than its order (a later date is refused, naming the order's date); an earlier one is fine.
- **Close now / Reopen** (in the Closes column) closes an item by hand, or lets claims back in. *Reopen* on an item whose own date has already passed also clears that date (the confirmation says so) — otherwise it would stay closed.
- **What joiners see:** a closed item stays on the page, its picture and tiles greyed, with **Closed for claims** and nothing to press; an item with a future date shows *closes dd/mm/yyyy* and still takes claims. If something in someone's basket closes before they claim, pressing Claim says *"That item has closed for claims"*, makes nothing (not even the other items in that request) and the closed item is taken out of the basket.
- **You can still add claims yourself** (Claims → **+ Add a claim**) to anything that has closed — an item or an order — and anything already claimed is untouched when something closes.

### The Import tab: "Imports so far" is folded away
When you import one person at a time, the list of earlier imports gets long, so it's a **folded section**: the line you see says how many there are, when the last one was and what it brought in (*"Imports so far (12) — last 14/10/2026, 16:58: 137 claims for 1 person"*), and calls out any **unfinished upload** ("open to resume"). Click it to see the list (with *Undo this import* / *Open* / *Discard*); it stays open while you work and folds again when you reload. The list also used to say **"undefined rows"** and "1 people" — both fixed.

### One person, several handles
A person's Instagram handles are linked by their sign-in email. Everything they do now works **across all of their handles**:
- **One dashboard.** With more than one handle, *My orders* opens on **All my handles** (the *Viewing* menu still lets them pick just one). *What you owe* is the combined total with a small table of each handle's own figures; ongoing and completed orders show every handle's items together, each tagged **@handle**; the overdue notice counts them all.
- **One payment.** *Make a payment* has one form for the combined total. It is **split across the handles by what each owes** (oldest handle first; a blocked handle is left out), stored as one row per handle tied together, so each handle's own books still balance. Paying extra works as before (credit or tip).
  - **GOM → Payments:** a combined payment is **one line** (*@a £10.00, @b £6.00 · one payment, 2 handles*) with **Verify all / Reject all**; the tab badge counts it once; the person gets **one** "payment received" email once every part has been decided. Each part is applied first, and only then are any extra and credit settled (so credit isn't bounced between handles).
- **Shared credit.** Credit pays what its own handle owes first, then what the person's **other handles** owe. When credit moves between handles it is recorded as a pair of ledger entries (*"Credit moved to @b to pay for their items"* / *"Credit moved from @a"*), so each handle's books balance and you can see why a handle's credit changed. Blocked handles are left out.
- **One address.** Delivery details are shared by all of a person's handles: saving it on one gives it to all; a handle added later gets it; people who already had different addresses on two handles converge on the **most recently confirmed** one the first time they look.
- **One parcel.** *Request shipping* lists ready items from every handle; one request puts them in **one parcel**, posted as the handle that owns the first item. Their other handles join automatically (no invitation to answer — the same mechanism as sharing with a friend, marked *their other handle* on your packing screen) and **postage and packaging are split across the handles**. There is **one Lomo-name / bias check** for the person, not one per handle. Pressing *It's arrived* receives everything in it.
- **Still per handle:** a handle's own claims and cancel requests (each action goes to the handle the item belongs to), fixed claims (gathered from every handle, tagged), and shipping defaults (*for the first handle* when viewing everything).
- A **blocked** handle is left out of payments, shared credit and parcels.

### Sending payment details (what joiners see, and double-send protection)
A joiner reported that after sending payment details the form didn't clear, so they sent it twice. The causes were: the form came straight back with the **same full amount filled in** (what they owe doesn't drop until you verify it); the "Thanks!" message appeared at the very top of the page, out of sight on a phone; the button stayed pressable; and the server would record an exact repeat. Now:
- **The form is replaced by a green confirmation** (*"✓ Payment details sent — Thanks! Your £20.00 payment is with the GOM to check…"*) that scrolls into view; the payment is listed under *Your payments* straight away. A button, *"I'm sending a different payment"*, brings the form back if they really do mean to send another.
- **The button locks and says "Sending…"** while it works, so a second tap does nothing; if sending fails it unlocks with the reason shown.
- **A payment already waiting for you to verify counts towards what they owe.** If it covers everything, the page says so and shows no form (only *"I'm sending a different payment"*); if only part is covered, the form is filled in with just the part still to cover.
- **The server recognises an exact repeat** and records it once: the same **transaction ID** (same method and amount) within a week, or a request **identical in everything they typed** (same amount, method, transaction ID or none, payer name) **within two minutes** — a double-tap or a retry; even a burst of simultaneous taps makes one payment. Two payments of the same amount under different transaction IDs or payer names are two payments. The person still sees a normal confirmation (*"You'd already sent this one…nothing was recorded twice"*). A **corrected amount** with the same ID, a different ID or method, a different order, or sending again **after you rejected it** are all treated as new payments. Combined payments across a person's handles are protected the same way.

### Group Orders: open list, a folded "Closed" section, and search
The Group Orders tab got long, so: **open orders** stay in the main table; everything **closed** — closed by hand, past its closing date, or cancelled — is in a **folded "Closed (N)" section** underneath (click to open; it stays as you left it). The **search box** above filters both as you type, by group order name, group name or proxy; if a closed order matches, the Closed section opens by itself.

### What still needs ordering (Warehouse → Incoming → "To order")
A new **To order (N)** chip shows every **secured** claim that is still at *awaiting fulfillment*, counted **per option**: a plain item by its total, a size item per size, a member item or a **member set per member** (e.g. *Photocard set — 1× Bang Chan, 2× Felix, 3× Han*). Switch between **By group order** and **By proxy** (proxies become the headings, with their group orders underneath; *Me* = what you order yourself). **Copy list** copies one group as plain text; **Copy all** copies everything — for pasting into a message to a proxy or a shop's notes. Requests nobody has secured yet, cancelled claims and test orders aren't on it; an order that came by message (private) is.
- **"Log as a store order…"** on each group opens the *New store order* form already filled in: one line per item with **how many**, the **options in the line's note** (e.g. *1× Bang Chan, 2× Felix, 3× Han*, so the store order records exactly what you ordered), and **Placed by** set to the group's proxy (left for you to choose if the group's items have different proxies). Check it, add the store (and order number / date / tracking), and **Save store order**. Saving it does **not** move any claims on by itself — afterwards, use **Mark ordered…** under *By item*, which now works because the copies are logged. (A very long list of options is cut to fit the note's 200 characters.)
- Claims **leave the list when they're moved to "ordered"** (Claims → Stage, or *Mark ordered…* under *By item* once you've logged the store order). That existing button only moves as many claims as you've logged on store orders.

### A payment that fails AFTER you verified it
For a bank transfer that bounces days later: **Payments → Verified → "Payment failed…"** on that payment. It first shows a **preview** of exactly what would change, and nothing changes until you press **Mark as failed** (optionally with a reason for your records):
- **What it paid off is owed again** (the items show unpaid, and overdue again if their pay-by date has passed; an item already in a parcel shows the usual "still owing" warning on the packing screen).
- **Credit it created is taken back** (an overpayment kept as credit); a **tip** is noted as not received. If that credit has **already been spent** on other items (on any of their handles), **those items are owed again too** — the preview names them.
- A **combined payment** across a person's handles fails as one (any part still waiting is rejected). The payment stays on record as *failed after it was received* (filter **Marked as failed**). The person's pay page says it failed and asks for the amount again.
- **No email is sent** — message them yourself. Anything that couldn't be recovered automatically is shown in red, never hidden.

### Shop (on hand) by artist
The joiner **Shop** page now has the same round artist avatars as the home page — **All**, then each artist that has something on the shelf (with how many items), then **Other** — and they **filter in place**: tap an artist to see just their items, tap it again (or *All*) to clear. Items with no artist (and items whose artist is hidden from the home page) are under **Other**; if everything is in one lot there's no avatar row at all.
- **Setting the artist (GOM → Shop):** every item has an **Artist / group** choice in the add and edit forms (*None* = shown under Other), and each item shows its artist (or *no artist yet*).
- **Sorting the stock you already have:** your existing items start with no artist. In **Stock**, pick **Show → "No artist yet (N)"**, press **Tick all shown** (or tick items one by one), choose an artist (or *No artist*) in the bar that appears, and **Apply**. You can also filter the list to one artist to check it.

### Packing: the delivery email
Each parcel on the **Packing** tab now shows the person's **email** under the address and phone (*name · address · Tel · Email*), because tracked shipping often asks for it. **Copy email** copies just the email (for a courier's form); **Copy address** is unchanged — it still copies only the name and address, so a pasted label never carries a phone number or email by accident. If someone has no email on file, the line and the button simply aren't there.

### Claiming a set: the dot map (what joiners see)
Under the member tiles of a **member set**, joiners now always see **Where the open spots are** — a row per set that still has room, laid out like your Sets tab: *Set 1 · [secured] · ○●●○ · 2 of 4 taken · **Open:** Hongjoong and Jongho, Yeosang and Mingi*. A **ringed (orange) dot is an open spot**; a **filled dot is taken** (**red** in a set you've already secured, grey otherwise — never green, which could be misread as "open"; the legend explains it). The dots are in the same order as the member tiles, and hovering/tapping a dot names the member. The first **5** sets with room are shown, then **Show N more sets** (up to 40; **Show fewer sets** folds it back); full and cancelled sets never appear; if every set is full it says a new one starts when they claim.
- It's **display only**: a part always goes in the **earliest set where it's open** (your rule, which keeps sets tidy), so the member tiles and the "where they'll go" line still say which set a claim will land in. It replaces the old folded "See where the open spots are" table.

### Look up a person: what they owe and why, and their dashboard (People tab)
When a joiner questions what their dashboard shows as due: **People → Look up a person**, type their handle (suggestions appear as you type) and press **Look up**. A toggle switches between two views:
- **What they owe** — a short plain-words explanation, then each item. It says what's owed now (across how many items and group orders, and what it's made up of: item cost, EMS, customs, postage, packaging), **what's overdue and since when** ("£60.70 is overdue on 'Skzoo Pop-up': it was due 20/09/2026 (27 days ago)"), and what is **not** counted and why: items they've only *requested*, a payment **still waiting for you to verify** (and what they'd owe once it is), payments you **rejected** or marked **failed**, and any credit they hold. People with several handles are explained across all of them, with each handle's own figures. A table lists each item (group order, owed with its breakdown, paid, due date, overdue flag), and a folded *Recent payments and credit* shows the money history. It uses the same numbers and rules as their dashboard, so the two always agree.
- **Their dashboard** — their real *My orders* page, exactly as they see it (their overdue notice, totals, ongoing and completed orders, shipping, delivery details…), with a yellow banner naming them. **It is read-only: nothing you press there can change anything** — buttons and forms are switched off, and the server itself refuses every change from this view, so it can't be done by accident or any other way. You can still switch handle and fold orders open or shut (they only change what's drawn). *Open it in its own tab* gives the same thing full-size.
- Someone who hasn't signed in yet (an imported handle) gets the explanation but no dashboard (the button says why).
- **It's recorded:** opening someone's dashboard is noted in the activity log (who looked, at whom, when — once per 10 minutes per person), and so is each look-up.

### Re-apply a payment (when a payment went to the wrong items)
Payments used to be applied to the **oldest claim number** first, not the earliest due date — so a person's *new* item could take their money while an older one stayed overdue. That's fixed: from now on a payment (and credit) clears **what is due first**. For payments verified **before** the fix, on **Payments → Verified** a payment has a **Re-apply…** button next to *Payment failed…*:
- It shows a **preview first**: which items would stop counting as paid and which would start (e.g. *Hyunjin magazine — £15.00 no longer counted as paid (owed again) · Lee Know magazine item cost — £10.00 counted as paid · PCs EMS — £5.00 counted as paid*), and nothing changes until you press **Re-apply**.
- **What they owe in total does not change** — only which items are marked paid. The payment itself stays as it is; credit or tips it made are untouched; no email is sent. If you re-apply a payment that's already in the right place it says *Nothing to move*.
- A payment you chose for one group order stays inside that order; a combined payment across several handles is re-applied as one (every verified part). An on-hand item that loses its money goes back from *ready to pack* to waiting.
- It refuses (changing nothing) if what the payment paid has since been edited or cancelled — then fix that by hand — and it only works on verified payments. Each re-apply is recorded in your activity log.
- The *Mark … as received* confirmations now describe the real order ("whatever is due first (overdue before newer items)").

### The store-order item box (Warehouse → Incoming → New store order / Add a line)
The long item dropdown is now a **search box**. **Type to filter**: every word you type must appear in the group order or the item name, in any order and any case (so *pop hood* finds *Hoodie* under *Odd & Fresh Pop-up*). Matches are grouped by group order, newest first, and each says **how many are still waiting** ("Photo Set — 5 waiting"). Use the arrow keys and **Enter** (Enter never saves the form while the list is open), **Esc** to close, or click. Opening it again after choosing shows the whole list so it's easy to change. A very long list shows the first 60 with "…and N more — keep typing".
- **It only offers items that still need ordering**: items with at least one **secured** claim still at **awaiting fulfillment** — exactly the To order list's rule (so claims that are already ordered, arrived, ready to pack or completed don't count, nor do unsecured requests, cancelled claims or test orders). An item with 3 claims waiting and 2 already ordered still appears (3 waiting).
- **"Show all items (even ones with nothing waiting)"** is a small tick under the box (off by default; one tick for every line). Use it for spare copies you ordered, or when you're logging an order after you've already moved the claims on — those items then show as "none waiting".
- Typing without choosing from the list isn't accepted: Save says *Choose "…" from the list* and marks the box. Editing the text after choosing un-chooses the item, so a stale item can never be saved. **Log as a store order…** (from To order) still pre-fills the lines.

### Purchase limits (a store limit, a bulky item)
Any item can have a **purchase limit**: **at most N across everyone, first come first served**. Set it in the **Add item** or **Edit item** form (*Purchase limit*, blank = none). For items with **members, sizes or sets** you also choose **what the limit counts**: *the whole item together* (e.g. 5 in total, any member/size) or *each member / size separately* (e.g. 2 of each). Plain and random items always count as a whole.
- **Joiners** see it on the card — *Limit 5 in total · 2 left*, *Limit 2 of each* (and each member/size shows how many are left, or *limit reached*), or a **Limit reached** pill — the **+** stops at what's left, and **Claim the whole set** adds nothing if any part is full. If someone takes the last one while they're checking out, their claim is refused with a plain message ("Only 1 left of …"), nothing is taken, and the page refreshes. A basket that no longer fits is trimmed when the page loads, with a message.
- **It's first come first served:** a *request* holds a place the moment it's made (whether or not you've secured it), and **cancelling a claim frees its place**. Two people grabbing the last place at the same moment can't both get it.
- **Your Items list** shows the limit under *Claimed*: *Limit 5 · 2 left*, *full*, *full (1 over)* if you went past it, or *Limit 2 of each · full: Hongjoong*.
- **You can go past a limit knowingly.** **Add a claim**, **Fix a claim** (moving a claim onto a full item or option) and the Sets tab's **Add someone** are refused with the reason, and ask *Add anyway / Don't add*. People claiming normally can never go over.
- **Lowering or removing a limit never cancels claims people already have** — it only affects new ones. Clearing the box removes the limit.
- **Not limited:** the **Import** tab (it records things that already happened, and they still count toward the limit), **raffle wins** (they only choose between claims already counted), and on-hand **Shop** items (they have their own stock numbers).

### Fixed claimers: handle suggestions
In the **Fixed claimers** panel (Group Orders → an item → *Fixed claimers*), the **Instagram handle** box now **suggests people already signed up to the site** as you type — pick one, or keep typing. It works with or without an **@** and in any case (if you type an "@", the suggestions carry it too). **Anyone who isn't on the site is fine** — just type their handle; a short note under the box says *"@name isn't on the site yet — that's fine, they'll be added as a new person"*, and they are. A **blocked** handle is flagged as you type (*"@name is blocked — unblock them on the People tab first"*) and is still refused when you press Add.

### Purchase benefits ("spend £X, get N photocards")
For store promotions like *spend ₩… and get a photocard*: **Group Orders → an order's items → Purchase benefits → + New offer.**
1. **Choose the bonus item.** By default the panel **creates one for you** (*＋ Create a new bonus item*, named *Store benefit photocard* unless you change it): a **free item that is hidden from joiners**, so they can't see it or claim it — only you add it, for people who qualify. You can instead pick an existing free plain item; if it's still visible to joiners the offer says so, with a one-press **Hide it from joiners**.
2. **Make the offer:** a name, **Spend £**, **Get (quantity)**, and **tick the items that count toward the spend** (*Tick all* is there for convenience).
3. **Who qualifies** shows each person's **Spent / Earned / Added / To add**. Press **Add N** next to a person, or **Add everyone** (it asks first). It is **never automatic**.

How it counts (so the numbers are never a surprise):
- **Repeating:** every full amount spent earns the quantity again (£90 on a £30 offer = 3 × the quantity).
- **Per person — all their handles together** — and the bonus is added to the handle that spent most.
- **Only secured claims** on the **ticked** items count, and only the **item cost** (not postage, EMS or fees). A request, or a cancelled claim, doesn't count. It's exact to the penny.
- The bonus is added as a **free, secured claim waiting to be ordered**, so it shows in **To order**, flows through ordering and packing like anything else, and appears in the person's own orders at £0.
- **Pressing Add twice** (or from two screens) can never add it twice — what's owed is rechecked every time. If the bonus item has a **purchase limit** and it's full, or a handle is **blocked**, that person is skipped with the reason and everyone else is still added.
- **If someone's spend later drops** (a claim is cancelled) **nothing is taken away automatically.** They're flagged **"N too many"** (and the summary says so) so you can decide in **Claims**; cancel an extra bonus claim there and they're square again.
- **Edit** an offer any time (it recalculates; what was already added stays). You can only **delete** an offer while nothing has been added from it. **Show everyone with spend** lists people who haven't qualified yet, with how much they have to go.
- Not built: joiners can't see their progress toward the next amount on their own page.

### Duplicate claims ("did my claim go through?")
People who weren't sure their first claim went through used to submit it again. Now:
- **The Claim button locks** while it's sending ("Sending…"), so a second press (or pressing Enter again) does nothing.
- **If their handle already has what they're claiming, the page asks first:** *"You already have 1 × OT8 photocards — claim another?"* with **Yes, claim another** or **No, take it out of my basket** (which removes only the repeats and leaves the rest to claim). "If you were just making sure your claim went through — it did." It checks the same **item** — and for members, sizes and set parts, the same **member / size / part** (a different member is not a repeat) — on live (not cancelled) claims, and for on-hand Shop items too. Nothing is added until they answer. Someone who genuinely wants a second copy just says yes (and will be asked again each time).
- **The confirmation is kept for 30 minutes** (in that browser tab): Back or Refresh no longer loses it. A green **"✓ Your claim went through"** reminder (with a link back to what they claimed, and a ✕ to dismiss it) shows on the other pages — including the empty basket they land on after pressing Back. Their typed Instagram ID is also kept if a claim doesn't go through, so nobody retypes it.
- **Your own tools are unaffected:** *Add a claim*, fixing claims and the Sets tab's *Add someone* never ask. Two identical presses at the same moment (two tabs) make exactly **one** claim.
- A person can see that their handle already has an item by trying to claim it. Anyone can type any handle, so this tells whoever is typing that *that handle* has that item (only the item being claimed, only live claims).

### A note on nearly-full sets (what joiners see)
Every **member set** on the order page now carries a short note under the existing explanation: *"If a set is one member short (for example 7 of 8 claimed), it may still go through. If no buyer is found for the remaining member before the payment deadline, its cost is split amongst everyone in the set and the card is raffled to the set."* It describes what you do on the **Sets tab** — **Secure** a set that's one short, then **Split** the missing member's cost across the claims in the set (to the penny) and **Raffle** the card among them (the winner gets it at no further cost). The explanation that was already there ("Press + on the members you want…") is unchanged.
- **Not shown** on ordinary, member, size or random items, or on the Shop page.
- **Not shown on items marked "all parts required"** — those can't go ahead until every part is claimed, so the note would be untrue; their card already says *"every part must be claimed for it to go ahead"*.
- It's plain text in `public/site/shop.js` (search `data-set-short-note`). If you ever want different wording, say so — or I can make it editable by you.

### Archiving finished group orders
To keep the **Closed** list short: **Group Orders → a closed order → Archive**. Archived orders move to a **folded "Archived (N)" list** underneath (the search box covers it, and a match unfolds it); each has **Items** and **Unarchive**, so nothing is lost and you can put one back at any time.
- **A closed order shows a green "✓ all completed" marker when every claim in it is completed** — that's your cue it's ready. (Cancelled claims are ignored.)
- **Archive is refused until it is true**, with a plain message saying what's left, e.g. *"Can't archive 'Odd & Fresh Pop-up' yet — 3 claims aren't completed: Hoodie — 2 × ready to pack / on hand; Photocards — 1 × awaiting fulfillment."* An **unsecured request** counts as not completed too. An **open** order can't be archived ("close it first"); closed by hand, **past its closing date**, or **cancelled** all count as closed.
- **Cancelled orders can always be archived** (nothing is outstanding).
- **Archived orders disappear from the day-to-day pickers** — the Claims tab's order filter and *Add a claim*, the Sets tab's order filter, and the store-order item picker — and come back when you unarchive. Their claims are untouched (still searchable by person; still in *My orders* for joiners — **joiners see no change at all**).
- **Reopening an archived order, or changing its closing date, brings it back to the normal lists** (it doesn't stay archived underneath). Editing anything else leaves it archived.
- Archiving and unarchiving are recorded in your activity log. It's by hand, one order at a time.

### Hiding an item from joiners
Any item has a **"Hide from joiners"** tick (in the Add item and Edit item forms). A hidden item is **not shown on the public order page** and **nobody but you can claim it** — a joiner who somehow tries is told it isn't available. You see it as normal, marked **"Hidden from joiners"** in the items list, and it still appears wherever you work (To order, packing, the store-order item picker).
- **You add it for people** with *Add a claim* (or a purchase benefit's **Add**); the person then sees that claim in **their own orders** as normal.
- **Claims already on an item stay exactly as they are** when you hide it, and untick it any time to make it public again.
- It's what the **Purchase benefits** panel uses for its bonus photocards (it can create the hidden item for you).

### Group order names on the packing list
On **Packing**, a **"Show group order names"** tick at the top shows **which group order each item comes from** ("from Odd & Fresh Pop-up", or "Shop (on hand)") under every item on the checklist — and next to the items on packed parcels. It's **off by default** and **remembered on that device** — use it when two group orders have an item with the same name and you need to pick the right stock.

### Due dates for EMS, customs, postage and packaging
A fee used to inherit the item's *original* pay-by date, so a fee added weeks later showed as **overdue the moment it appeared**. Now **each fee has its own due date, picked by you when you add it**, and the item cost keeps the claim's pay-by date exactly as before.
- **Where you pick it** (a date box, suggested **14 days ahead**): **Claims → Edit costs** (a *Due by* column — you're asked if you raise a fee without one), **Packing → Save fees** (*Fees due by*), and **Warehouse** (*EMS & customs due by* when creating a box, and *Customs due by* when adding customs later).
- **"Overdue" is now worked out line by line** — so a fee added today is never overdue because of an old item date; it's overdue only once *its own* date passes. This applies everywhere: the joiner's dashboard (each fee shows *"£4.00 to pay by 10/11/2026"* — amber until it's overdue, then red; the red notice counts only what is really overdue), your **Overdue** tab (it says e.g. *"Owed £14.00 (£4.00 of it postage / fees)"*), the **People → Look up** explanation, the overdue **reminder emails**, and **which debt a payment clears first** (an overdue item cost, then whatever is due soonest — each line by its own date).
- **Reminder emails:** an overdue item cost and an overdue fee are reminded about **separately** — one email line each, once per claim, never repeated (fee lines read *"£4.00 in postage / fees still to pay (was due …)"*). A fee that isn't due yet is never mentioned.
- **A fee with no date is never overdue.** To remove a fee's date, clear it in Edit costs. (Fees brought in by the Notion import have none.)
- **Fees you'd already added** were given a fresh due date **14 days after the day this went live**, so nobody was suddenly told they were overdue because of one — change any of them in Edit costs.
- Raising a fee **without** a date (for example by an older tool) keeps the date it already has, or gets **14 days** from that day.

### Storage deadlines (what joiners see)
Your storage rule (an item ready to pack is kept for **60 days if it's XS/S, 30 days if it's M/L/XL** from the day it became ready — or a deadline you set by hand on the claim) used to be visible only to you, in the **Overdue** tab. Joiners now see it too: each item that is **ready to pack** shows **"storage deadline 12/12/2026"** — on **My orders → Ongoing orders** and next to each item on the **Request shipping** page.
- It's **plain** when there's time, **amber** within **7 days** (including the day itself), and **red — "storage deadline passed 12/12/2026"** once the date has gone (a date lives all day, so it only turns red the day after).
- Hovering it explains: *"The GOM keeps items on hand until this date — please request shipping before then."*
- It's **not shown** for items that aren't ready to pack yet, or once an item is **in a parcel** (requested, packed or on its way — the deadline no longer matters), or on completed orders. It always matches what your Overdue tab says for the same item.
- To change a deadline for one item, set its storage deadline on the claim as before (the joiner sees your date).

### Folding the Warehouse item list
On **Warehouse → Boxes**, the long list of items waiting to be boxed now **folds away**: a one-line summary — **"▸ 123 items waiting to be boxed · 3 ticked"** — opens and closes it. It **starts folded** and **remembers how you left it on that device**. The **select-all buttons** (including "Select all in <group order>"), the **EMS / customs form** and the **boxes underneath** stay visible, and **what you've ticked survives folding** — so you can pick a group order with its button, enter the EMS and create the box without ever opening the list.

### Fixing a member's name
Member names used to be fixed once an item was saved. Now **Group Orders → an order's items → Edit** on a **member item** or a **member set** has a **Member names** section with each member in a box — fix a spelling and **Save**.
- **The new name is carried through everywhere it was used:** the item's member list (joiners see the corrected name straight away), **every claim already made on that member** (its member and its label, e.g. *"Pop-up photocards — Hanni"*, including cancelled ones), the **set slots** (who holds which part), and any **fixed claimers**. Purchase limits counted per member keep counting. Prices, set numbers and who holds what don't change. The message after saving says what happened, e.g. *"Saved — “Han” is now “Hanni” (2 claims updated)."*
- **It's rename only.** To add or remove a member, make a new item.
- **It refuses** — with the reason, and **nothing saved** (all or nothing) — a blank name, a name another member already has (capitals ignored), two members given the same name, or swapping two names with each other (rename one to something else first).
- Only the **member** part of a claim's label changes; the item title in an old label is left exactly as it was when the claim was made.
- Each rename is recorded in your activity log.

### Prices for individual sizes (independent items)
A **member item** (type *Independent* — e.g. sleeves in many sizes) can now give **each member its own price**, and it's **actually charged**. Before, typing `70x110=0.70` into the Members box only worked for member *sets*: on an independent item it became part of the **name** and every claim was charged the item's single price.
- **Adding:** in the Members box write **`Name=price`** for any size that costs something different — e.g. `43x67, 70x110=0.70, 80x120=0.90`. A size with no price uses the item's price. Joiners see each size's price on its tile and in the basket, and the claim is charged it.
- **Editing later (Edit item → "Member names and prices"):** each member has a **name box and a price box** (blank = the item's price; the faint number is the item's price). Change a price and **Save**: **unsecured claims on that size switch to it; claims already secured keep the price they were secured at** — the same rule as editing an item's price. The message says what happened, e.g. *"Saved — “70x110” is now £0.80. 2 unsecured claims now use it; secured claims keep theirs."* Editing the **item's** price later still moves every size that has no price of its own.
- **Sizes that already have the price typed into the name** (like your sleeves: `70x110=0.70`, `102x152=1`): the Edit form shows a button **"Move “name=price” into the name and price boxes"**. It fills the boxes for you (nothing is saved until you press Save); the names become `70x110`, `102x152`, the prices apply, and any claims already made on the old names follow the rename and the new price.
- **Price to be confirmed:** a size with its own price is **not** TBC (it can be secured); the others stay TBC until the item has a price.
- **Fix a claim:** moving a claim to another size of the same item whose **price is different** asks the same question as moving to another item — **re-price it** (to the new size's price) or **keep the old price** — you choose each time. A size at the same price just moves.
- Works the same for **member sets** (a part's own price can now be edited after saving, too).

### Adding items to a shipping request (before it's packed)
Sometimes someone asks for shipping and then more of their items arrive. On **My orders → Request shipping**, each request that **hasn't been packed yet** now has an **"Add more items"** form listing their other **ready** items (across all their handles). Tick them, press **Add to this request**, done — the request **keeps its place in the queue**. Once you mark it **packed**, the option disappears (they ask for a new parcel instead).
- **Who can add:** the person the parcel is **posted to**, **and a friend who has joined it** (accepted) — each only their **own** items (never someone else's), and only until you mark it packed. Someone who has only been *invited* (not yet accepted), has declined, or isn't in the parcel can't. A person's **other handles** can add too — that handle joins the parcel automatically, as when they first requested. A **blocked** handle's items can't be added.
- The same checks as a new request apply: the item must be confirmed, **ready to pack**, not already in a parcel, and have no cancel request pending.
- **What you'll see in Packing:** each added item is tagged **"added later"**. If you'd **already entered postage / packaging**, the **same totals are shared out again across all the items** (only the differences move — if the first item's share had been paid, the difference goes to that person's credit), the new items' fees get **the same due date**, and the parcel shows an amber banner: *"Items were added after the postage was set… Check they still cover the parcel — change them below, or **Postage is fine**."* **Saving the fees again** or pressing **Postage is fine** clears it. If you hadn't entered any fees yet there's no banner (just the tags).
- **The joiner is told** (only when fees are already set) that postage and packaging will be shared out again, so what they owe on each item may change. In a **shared** parcel split **by weight** adding items can also move how the cost divides between friends.
- **Different from inviting a friend:** *asking a friend to share a parcel is still refused once fees are set* (that rule is unchanged) — adding **your own** items to a parcel you're already in is allowed (a friend who joined does it from their own card). When a **friend** adds items the postage is shared out again **across everyone in the parcel** by the parcel's split (the owner's share can go down as well as up), your Packing marker is set as before, and the owner isn't emailed.

### Filling the gap when someone drops out of a set
When someone drops out of an **unsecured** member set (you cancel their claim, you approve their cancel request, a fixed claimer gives up their part, …), the spot is a gap for a **specific member**. It's now filled **automatically**: the person holding **that same member in the next later set** moves up into it — and that leaves a gap in *their* set, which is filled the same way from the set after it, and so on down the sets. Earlier sets fill first; the later sets are the ones left incomplete.
- **Who is never moved:** anyone who asked to **keep their parts together in one set**; **fixed claimers**; claims in a **secured** set (people only ever move up from later **unsecured** sets); a claim with a **cancel request waiting**; a **blocked** handle; a claim whose **price is still TBC** can't move into a *secured* set (it couldn't be secured).
- **A gap in a SECURED set is filled too** — from the next later *unsecured* set — and the person who moves in is **secured straight away** (like *Add someone*: same price, and any credit they already had is applied), quietly with no email. Their old set then has the gap, which is filled the same way down the sets.
- **It's quiet:** the person moved isn't emailed; their claim is exactly the same (same price, payments and status) — only its set changes, so their **My orders** shows *"(Set 1)"* instead of *"(Set 3)"*. Your **Claims** tab confirmation says who moved, e.g. *"Cancelled. @amy moved up from Set 2 into Set 1; @bea moved up from Set 3 into Set 2."* Every move is in your activity log.
- **Not done when a whole set, item or group order is cancelled** (nobody is pulled into something being cancelled).
- **"Keep together" is now remembered on the claim** (before, it only decided where the parts landed and was then forgotten). Claims that already existed can't say what was chosen, so anyone holding **two or more parts in the same set** is treated as "keep together" — nobody is split by mistake. (If you'd rather such people could be moved, tell me.)
- **A fixed claimer who swaps to the full set** keeps the full set they get; their old spot is filled afterwards.

#### The "Fill gaps…" button (spots that are open right now)
Gaps are filled **automatically when someone drops out**, but spots that were already open before that (or that you left open) aren't touched. **Sets tab → Fill gaps…** finds **every open spot across all your member sets**, in **unsecured and secured** sets, and **shows you who would move where before anything happens**: *"Move 3 people up? — Skzoo Pop-up photocards — Odd & Fresh Pop-up • @amy — Han: Set 2 → Set 1 (secured straight away) • @bea — Han: Set 3 → Set 2 …"*. **Move them up** does exactly that and says how many moved; **Not yet** changes nothing. Nobody is emailed. Items in **cancelled** or **archived** group orders are left alone, and the same rules as above apply (nobody who asked to stay together, no fixed claimers, no pending cancel requests, no blocked handles, no secured later sets). If there's nothing to fill, it says why. An empty early set is filled from the later ones too. Each move is in your activity log, and the whole action as `sets.fill_gaps`.

### The group order's total on the Claims tab
**Claims → Group order →** choose one (while it says *All* there is no single order, so no summary line — but the cards below show each order's item cost), and a summary line appears above the filters: *"Skzoo Pop-up — item cost **£1,240.50** across 96 secured claims · paid £800.00 · still owed £440.50 · plus £62.00 in 5 requested claims not secured yet"*. It's the **total item cost of the whole group order** (not just what's left to pay), so you can cross-check it against what you actually pay when you buy — conversion rates, or whether a price needs tweaking.
- **Item cost only** — what you pay the store or proxy. **Postage, EMS, customs and packaging are not included** (the line says so).
- **Secured and still-requested are shown separately**: the main figure is the **secured** claims; requests you haven't secured yet are the "plus £… in N requested claims" part. Securing them moves them into the main figure.
- **Cancelled claims never count.** A claim whose **price is still TBC** adds £0 and is flagged (*"3 still price TBC"*). A size with its own price counts at that price; an edited claim cost counts as edited.
- **It's the whole order whatever else you've filtered** — searching for one person or choosing a status doesn't change it. It's shown only when a single group order is chosen (not for *All*). Shop (on hand) items aren't part of any group order, so they're never in it.
- **Every group order's card in the list also shows its item cost** — *"63 claims · 0 waiting to be secured · item cost £812.00 (+£62.00 requested) · owed £15.50"* (it sits next to the *owed* figure, after any "waiting for a price" or "set parts waiting" notes) — so you can scan all of them without choosing one. It's the same figure as the summary line (secured item cost; "+£… requested" appears only when some claims aren't secured yet) and, like it, **doesn't change with the stage chips or the search**.
- Not included: a per-item breakdown (you chose just the summary line).

### The "Ordered" list on the Sets tab
Sets that are finished as far as set management goes now move **off "Secured"**. A set is **Ordered** when it is **secured**, **full** (every part held) and **every claim in it is at "ordered via proxy / warehouse" or any later stage** (arrived at the warehouse, ready to pack, shipped, completed…). The chips are now **To decide · Ready to secure · Secured · Ordered · Cancelled · All**:
- **Secured** = secured and **still waiting to be ordered** — the ones you still need to act on. It shrinks as you order things.
- **Ordered** = the finished ones. They're still in **All**, and each shows a small **ordered** label next to *secured*; the item's heading counts them too (*"4 sets · 1 to fill · 1 secured · 3 ordered"*).
- **It follows the claims' stages by itself** — nothing to press. If you move one claim in an ordered set back to *awaiting fulfillment*, the whole set returns to **Secured**. A set with an **open part** (or a part held for a raffle) never counts as ordered, and neither does a set with a claim still waiting as *requested*, even if everything else is ordered.
- Your **Claims** tab is unchanged.

### Shop items with options (members, sizes, versions)
A **Shop** listing can now offer **choices** — one listing instead of one item per member or size — each with **its own count in stock** and, when it differs, **its own price**.
- **Adding one (Shop tab → Add a shop item):** under **"What can buyers choose?"** pick **Member**, **Size**, **Version** or **Option** (that's what the picker is called for buyers; the single *Quantity* box goes away). Then list them in **one line**: **`Name=how many`** (just a name means 1), and **`@price`** when one costs something different — *`Han=1, Felix=2, Bang Chan`* for photocards, *`L=2, M=1`* for a hoodie, *`Album A=3, Album B=2@18`* for albums. The **Price** above is used for every option without its own. The listing's total in stock is the sum of its options.
- **What joiners see:** the item with a row per option — its name, **how many are left** (or **Sold out**), its own price only if it differs — each with its **own − / + buttons** limited to *that* option's stock; the listing itself shows "from £…" when prices differ. They can take several at once (Han **and** Felix). The basket and the claim carry the option, so the claim reads **"Hoodie — L"** and is charged **that option's price**.
- **Stock is per option:** the last unit of an option goes to **one** person even if several press at once; **cancelling a claim frees that option's unit**; paying makes it ready to pack, like any shop claim; "you already have this — claim another?" is per option (asking for **Han** after **Felix** isn't a repeat).
- **Editing (the item's Edit button):** a **row per option** — name · how many · own price (blank = the listing's price) · Remove — plus an **"Add more"** box for new ones, and you can **rename what the picker is called**. **Renaming an option carries through to claims already made.** A count **can't go below what is already claimed**, and an option **someone has claimed can't be removed** (set its count to what's claimed instead — it then shows as sold out). A **new price only applies to claims made from now on**; claims already made keep theirs.
- **An ordinary item** (one count, nothing to choose) works exactly as before. It can be **turned into one with options only while nobody has claimed it**; an item with options can't go back.
- Needs migration **`037_shop_options.sql`** (a table for the options, the picker's name on the item, and which option a claim took).

### Items that carry no EMS or customs
Some things shouldn't take a share of a box's **EMS** or **customs** — above all the **free bonus cards from purchase benefits**. In a box, EMS follows each item's **weight** and customs follows its **value**; a £0 card already pays no customs, but it did take a small share of the EMS. Now you can leave items out.
- **On the item (standing):** the Add / Edit item form has **"No EMS when boxed"** and **"No customs when boxed"** (small labels *no EMS* / *no customs* then show in the items list). It applies **every time that item is put in a box**.
- **Purchase benefits do it for you:** the free bonus card a benefit creates is **hidden, no EMS and no customs automatically**, and the update **marks the bonus cards you already made** the same way.
- **For one box (Warehouse → New box):** each item in the list has **No EMS / No customs** ticks that **start from the item's own** and can be changed **for this box only** (the item itself is untouched). The preview shows **"not charged"** for those items and re-shares the rest, and what you see is exactly what's created.
- **The others carry it:** an excluded item's share is spread across the rest, so the EMS and customs totals you enter are **always fully charged**. (If **none** of the items in a box can carry an amount — e.g. everything is "no EMS" and you've entered an EMS total — it **refuses and says so** rather than losing the money.)
- **Customs added later** (Update customs total on an existing box) is split **the same way as that box was made** — the box remembers who was left out, even if you've since changed the item's tick.
- Boxes show small *no EMS* / *no customs* labels on the items they left out. Needs migration **`038_no_ems_customs.sql`**.

### Changing the price of several claims at once
For when the price goes up **after** a set is secured (last-minute service fees on the site, etc.) and you don't want to open each claim. **Claims tab → tick the claims** (e.g. *Select all N confirmed claims here* after narrowing by group order or item) → **Change price…** in the bar at the top.
- **Two ways to enter it:** **Set a new price** (each claim's item cost becomes £X) or **Add or take off an amount** (each claim moves by that much from where it is — a minus takes off; claims at different prices stay different).
- **Whatever stage the claims are at** — including ones already ordered (those people simply owe the difference).
- **You see exactly what will happen first:** *"Change the price of 12 claims? • Album — 12 claims: £10.00 → £10.75 (+£0.75 each) — In total +£9.00 across 9 people. 3 are already ordered or further along — they'll owe the difference. 2 people have paid more than the new price — £4.00 goes back to them as credit."* Press **Change the price**, or **Not yet** to change nothing.
- **Money:** only each claim's **item cost** changes (postage, EMS, customs and packaging aren't touched). Anyone who has **already paid more** than the new cost has the difference **returned as credit**; anyone who has paid less owes more, and credit they already had meets it. A claim whose price was **TBC** and is given a price is no longer TBC.
- **The item's own price (for NEW claims) is not changed** — the review reminds you; change that in Group Orders → the item → Edit if new claims should pay more too.
- **All or nothing:** it refuses (changing nothing) if a selected claim is cancelled, if a take-off would take a claim below £0, or if you try to *add* to a claim whose price is still TBC (use *Set a new price* for those).
- **People are emailed** — one email each (per handle) listing every claim, what it was and is, and what they now owe — **if they have emails turned on and haven't switched this kind off** (there's a new tick in their email settings: *"The price of one of my claims changes"*). Untick **Email the people affected** to send none.
- Every change is recorded in your activity log (`claims.price`).

### Moving set parts and fixed claims to another handle
**Claims tab → tick the claims → "Move to another person…"** now moves **parts of member sets and fixed claims** too — so when a joiner **mistypes their handle** you can move *everything* (ordinary claims and set parts) to the right one in one go. Before, set parts were refused ("set parts can't be moved").
- **A set part keeps its place in its set:** same set number, same member, same label — only the person changes. Its **slot moves with it** (so the Sets tab shows the new handle), a **secured set stays secured and full**, nobody is moved up to fill a gap, and the claim's status and stage don't change. A **raffle win** moves with the part.
- **A fixed claim stays a fixed claim:** its standing record moves too, so the new person can give it up or swap it and the old handle can't.
- **The preview tells you:** *"9 can move … 9 are parts of a member set — they keep their place in the set (1 is a fixed claim, which stays fixed)."* Press **Move N claims**, then confirm.
- **Still left where they are (with the reason):** a claim the person has asked to cancel (answer that first), money paid that isn't tied to a payment (e.g. credit was used), a part already belonging to the target, a claim in a parcel being packed — **and a fixed claim when the target already has a fixed claim on that same member of that item** (the rest of the move still goes ahead).
- Money paid follows the claims as before, and the move is in your activity log (including how many were set parts).

### Cards — setting up bundles and boards (slice 1 of 4: the GOM side; buyers can't see it yet)
A new **Cards** tab for selling **single photocards from spread photos**. Run migration **`039_cards.sql`** first.
- **Card types:** a name and a **default price** (POB, lucky draw, album inclusion…). A card **follows its type's price** unless you give it a price of its own; changing a type's price changes every card that follows it (the message says how many). Deleting a type keeps each card's price (it becomes the card's own).
- **Bundles** (like a group order): a name, a **group**, an optional **closing date**, **days to pay** (default 5), a description, and a status — **draft → open → closed** (re-openable). **Publishing needs at least one card on a board.** The **"Not on hand"** tick marks cards that still need ordering (default: on hand). *In this slice it is only saved — claims, the secure step and the ordering stages come in slice 3.*
- **Boards:** a board is **one photo of a spread of cards** (a binder page, or a whole collection laid out). Upload it on the bundle page (JPEG/PNG/WebP/GIF, up to **25 MB**). The site keeps the **full-size photo** (up to 6000 px) so each card can be cropped out sharply, shows a **2400 px** copy on the board, and removes location data. Straight-on, even light and a flat page give the best crops.
- **The box editor** (**Draw boxes** on a board; for a computer, with a mouse):
  - **Drag on the photo** to draw a box round a card. **Click** a box to select it (**Shift-click** adds more), **drag** it to move, drag its **corner** to resize, **arrow keys** nudge (Shift = bigger), **Delete** removes, **Ctrl+A** selects all, **Esc** clears. **Zoom** 100–400% (the photo scrolls).
  - **Grid tool:** click it, **drag over the area that covers all the cards**, say how many **across and down** and the **gap**, and the boxes appear (a live count and preview show first) — **8 × 8 = 64 boxes in one go**. A board can have **up to 400 cards**.
  - **"New cards start as":** pick a type (and optionally a price and copies) before drawing and every new box starts that way. With boxes selected, the panel changes their **type, price, copies and note** at once (**Apply**); **"Use the type's price"** takes a card back to following its type.
  - **Save cards** makes them: each box is **numbered left to right, top to bottom**, and gets **its own cropped picture** cut from the full-size photo. Saving again only re-cuts cards you moved or resized. A card with no type **must have a price**; leaving with unsaved changes asks first.
- **Reset for launch** keeps your card types; bundles, boards and cards are removed (their photo files aren't deleted by the reset).
- **Coming next:** slice 2 — what buyers see (groups and open bundles, the board with prices, an X on taken cards and a fill circle for cards with several copies, the tap pop-up, basket, claim); slice 3 — the not-on-hand flow (claims wait for you to secure them, then the normal ordering stages), your claims view per board and card pictures on the packing list; slice 4 — a filterable grid view, sets sold together, tags.

### Cards — publishing a bundle (slice 2, first half: the engine; the buyer screens come next)
Run migration **`040_cards_orders.sql`** (after 039). Nothing changes for a bundle until you **Publish** it.
- **Publishing creates a real group order behind the bundle, and a real item for every card.** The order has the bundle's name, group and closing date; each card is an item titled **"Bundle — Board — #7"** with the card's price, its **cropped picture**, and **its copies as the purchase limit** (so "copies left" is just the limit minus claims). That is why claims, payments, the Claims tab, packing and the ordering stages all work for cards with no extra setup. **A bundle needs a group to be published.** You can **close** a bundle (the order closes) and **re-open** it, but not turn a published bundle back into a draft.
- **It stays in step as you edit.** Saving a board's cards again updates the items: **price** (people who already claimed keep the price they claimed at), **copies** (a card can't go below what's already claimed), a moved card's **picture**, **new cards** (new items) and **removed cards** (their item goes too). Renaming the bundle, changing its group or its closing date updates the order and the titles.
- **A card or board that has a real claim can't be removed or deleted** — the message says why (cancel the claims first, or close the bundle instead). A bundle, board or card that only has unconfirmed requests (or none) deletes freely, taking its order, items and pictures with it.
- **On hand vs not on hand:**
  - **On hand (the default):** a claim is **confirmed at once** with its **days to pay counted from now** (the bundle's "days to pay"), the person is told what they owe, and any credit they already hold is used — exactly like the Shop. When it's **paid** it becomes **ready to pack**; if the payment is reversed (and it isn't in a parcel) it goes back to waiting.
  - **Not on hand:** claims **wait for you to secure them** like any group order, then follow the normal ordering stages — paying does **not** make them ready to pack (they still have to arrive).
  - You **can't switch** a bundle between on hand and not on hand once it has claims.
- **Card orders are changed only from the Cards tab.** They appear in the **Group Orders** and **Claims** tabs (so you can find claims by bundle), but editing or deleting the order or its items there is refused ("This is a card bundle — change it from the Cards tab"). They **don't appear on the public order pages** or in the artist groups' open-order counts.
- **For a bundle you had already published** before this update: it has no order yet. **Save its details (or any card) once** and the order and items are created.
- **A public Cards API** (`GET /api/cards`, `GET /api/cards/bundles/:id`) now exists for the buyer screens: only open, published bundles that haven't passed their closing date, with copies left per card; **nothing says who claimed what**, and a signed-in person sees only **their own** picks.

### Cards — what buyers see (slice 2, second half)
No migration. Once a bundle is **published**, it appears on the buyers' site:
- **Home page:** a **Photocards** card ("2 open bundles · 14 cards left") appears when at least one bundle is open. Card bundles are **not** shown among the group orders.
- **Cards page** (`#/cards`): a tile for each group that has an open bundle (tap one to show just that group's bundles; "show every group" clears it), and the open bundles with their group, how many cards and how many are left, **"In hand — claim now"** or **"Pre-order"**, and the closing date. Closed and draft bundles aren't listed.
- **A bundle page:** its boards, each a photo with a **tag on every card** (its price).
  - **Taken cards** (every copy claimed) are **dimmed with an X** and can't be tapped. **Nobody's name or picture is ever shown** — the board says nothing about who took what.
  - A card with **several copies** shows a **circle that fills** as they go (2 of 4 taken = half full); the pop-up says "2 of 4 left".
  - **Signed-in buyers see their own picks marked "✓ yours"** (only on their own screen). A card in your basket is outlined and says "in basket".
  - **"Taken cards still visible"** slider (0–100%, default 25%, remembered for the tab) fades the taken ones; **− / +** zoom the boards (100 → 400%).
- **Tapping a card** opens a **pop-up**: the card close up (its own crop), price, copies left, your note if any, and a **stepper** limited to what's left → **Add to basket** (or **Update basket** / **Remove from basket** if it's already there). Esc, the × or tapping outside closes it.
- **The basket and claim are the shop's own:** "Review basket" → give an Instagram handle → submit. **On-hand** cards are **confirmed at once** (they owe straight away, within the bundle's days to pay); **pre-order** cards wait for you to secure them. If someone takes a card first, the claim is refused with the purchase-limit message.
- The card order's own page (`#/order/…`) just points to the cards instead of listing every item.
- **In the Group Orders tab** a card bundle shows with a note that it is managed from the Cards tab, and its add/edit/delete buttons are hidden (the server also refuses those changes).

### Cards — pictures, pay-by dates and who-has-what (polish)
No migration.
- **The buyer's basket shows each card's picture** next to its line (ordinary items are unchanged).
- **The "Claims submitted" page says when to pay** for what was held for them right away — cards that are in hand (and shop items): **"Pay by 14 Nov for what is held for you right away…"**. A pre-order (waiting for you to secure it) shows no date yet.
- **Your Claims tab shows a card's picture** on its row (also on the merged "×2" line); claims on ordinary orders look as before.
- **The Packing list already showed each item's picture** — card claims now show the card itself there too (this is now covered by a test).
- **A bundle's page has a Claims section** (once it is published): **who has which cards** — each person's cards with the card's picture, number and price, a **✓ on the ones they've paid for**, and what they still owe (**"£5.00 owed"**, or **"✓ Paid"** when they're square). A summary line says how many cards are claimed by how many people, how much is paid and owed, and how many are **waiting for you to secure** (pre-orders show a "waiting to be secured" chip and owe nothing yet). With more than one board, a **"Show" menu** narrows it to one board. It is the place to find a card in a binder, chase payment and pack.

### The home page icons
No migration. The **Shop** card and the **Photocards** card on the buyers' home page each now have a small **icon tile** on the left — a **shopping bag** for the Shop and **two overlapping cards** for Photocards — so they're easy to pick out. The words and links are unchanged. The icons are drawn in the theme's own colours, so they read in **light and dark** mode, and a screen reader skips them (it just reads the words). (To add an icon for something else later, put a drawing in `SITE.icons` in `public/site/core.js` and use `SITE.icon('name')`.)

**If a page looks half-updated after an upload** (for example, the new icons appear but huge and unstyled), your browser — or Cloudflare — is still using the **old stylesheet** while it has the new scripts. Purge `style.css` in Cloudflare and hard-refresh (Ctrl+Shift+R). Static files are cached for 5 minutes by the server and longer by Cloudflare. (The icons now carry a fixed size of their own, so even then they stay small.)

### Cards — arrows in the pop-up, tidier price tags, a sturdier X
No migration.
- **The card pop-up has ‹ › arrows** (on the sides of the picture, and the **left/right arrow keys** on a computer) that go to the **previous / next card that's still available**, so a buyer can flick through without closing it each time. **Taken cards are skipped**, it **continues onto the next board**, and **wraps round** at either end. A line under the title says where you are (**"3 of 41 still available"**). Their basket comes with them: a card already in the basket shows its amount and "Update basket". With only one card left there are no arrows.
- **Price tags are smaller and tidier:** a **whole-pound price is just "£5"** (otherwise "£2.50"), the tag is a **small corner label** instead of a bar across the whole card, and on browsers that support it the **tag grows with the card when you zoom** and stays small when the cards are small. (The full price is still in the pop-up.)
- **The X on taken cards is now a small drawing** (two lines) instead of a CSS gradient with a shadow. Some phones dropped the old kind after zooming in, leaving a few taken cards dimmed but without an X. *I can't reproduce phone drawing problems here, so please check this on your phone after the upload: zoom in and out a few times and see whether every taken card keeps its X.*

### Taking an item out of a box or a requested shipping list
No migration. For when you marked something **"on hand"** or **"in the box"** by mistake.
- **Packing tab → "Remove…"** beside each item in a request that's still waiting (not yet packed). Choose **where the item goes back to** — *Arrived at the proxy / warehouse* (the usual), *Ordered via proxy / warehouse*, *Awaiting fulfillment*, *Arrived at the GOM*, *Checking parcel*, or **"Keep as ready to pack (it IS on hand)"** if you only want it out of this request. **Review…** shows exactly what will happen **before anything changes**; **Take it out** does it; **Not yet** (or Cancel / Esc) does nothing.
  - The item's **postage and packaging come off**, and the parcel's totals are **shared out again** across the items left (the totals stay the same). Anything the person had **already paid** towards what came off is **returned as credit**. If postage was set, the parcel is flagged **"check postage"** for you.
  - Moving it back from "on hand" also **resets its storage clock** (it was never really on hand).
  - **A friend's last item** takes the friend out of the parcel. **If it's the only item the whole request is removed.**
  - **Refused (with the reason):** a request that's already **packed**; **the owner's last item** while a friend still shares the parcel (split them first, or take everything out); an item **recorded as being in a box** (take it out of the box first, or pick a later stage).
- **Warehouse tab → "remove"** beside each item in a box — **before or after the box has arrived**. Choose where it goes back to (*Arrived at the proxy / warehouse* by default, *Ordered via proxy / warehouse*, or *Awaiting fulfillment*), review, take it out.
  - Its **EMS and customs come off** (anything paid beyond that comes back as credit). **The box's EMS and customs totals stay fully charged** — they're **shared out again among the items still in the box** (by weight, customs by price; anyone ticked "no EMS" / "no customs" stays out).
  - **The last item takes the box with it.** **Refused** if the item is already in a **shipping request** (take it out of the request first).
- **No email is sent** to the person — you tell them yourself. Everything is recorded in your activity log.

### Adding to an existing request — now at the top of the joiner's shipping page
No migration. On the joiner's **Request shipping** page, the option to **add newly-ready items to a request that is still waiting to be packed** used to sit at the bottom of the parcel's card, below everything else — on a phone people didn't scroll that far and **requested a second package** instead. It is now **a card right under the page heading**, above any friend's invitation, above the new-request form and above "Your parcels":
- **"Add to your existing request"** — *"You've already asked for a parcel to be packed. Got more ready? Add it here instead of requesting a new package — it saves postage, and you can add right up until it's packed."* One block per open request (**"Parcel #36 · In the queue — number 1"**, newest first, with the plural wording if there's more than one), each with **"Tick what to add:"** and the ready items, and **Add to this request**. A friend who has joined a shared parcel sees it for that parcel too.
- It **only appears when it can be used**: when they have ready items not yet in a request **and** a request that can still take items. Once there's nothing left to add (or the request is packed) it disappears. Someone who has only been *invited* to a parcel doesn't see it.
- The **new-request form** now starts with a short note whenever there's an open request: *"This starts a new, separate parcel (its own postage). To put these in the request you already have, use 'Add to your existing request' above."*
- The form is **no longer** inside the parcel's card (it appears once, at the top). Everything else about adding is as before (postage re-shared, flagged for you, etc.).

### Item weights that carry over to the Warehouse
Run migration **`041_item_weight.sql`** (adds the weight to items). For things you order regularly and know the weight of:
- **Group Orders → add or edit an item → "Weight of one (g), optional".** Type what **one** of it weighs in grams (for a set, one part). It shows in the items list as **"120 g each"**. Leave it blank if you don't know — nothing changes for those.
- **It carries over to the Warehouse.** When a claim on that item has arrived, the **Weight (g)** box in the Warehouse table is **already filled in** (in *italics*, with a hint "From the item's weight"). The box's **EMS split uses it as an exact weight** (not a size estimate), and so does the **weight-based postage sharing** for shared worldwide parcels, and the re-share when you take an item out of a box.
- **You can still correct one claim:** type a different number in the Warehouse and **just that claim** uses it (it stops being italic). **Clear the box** and it goes back to the item's weight.
- **If you later change or clear the item's weight**, it reaches **every claim that isn't in a box yet** (a claim with its own typed weight keeps it). **A box that has already been made keeps the shares it was made with.**
- Joiners never see the weight. Photocard bundles aren't affected (their cards have no weight unless you add one).

### Big boxes — up to 1000 items
No migration. A box (Warehouse → Select items → Create box) used to stop at **200 items** with *"claimIds: Array must contain at most 200 element(s)"*, which is awkward when it's a bag of small things. A box can now hold **up to 1000 items**, and **marking a big box's items "ready to pack" / "checking" when it arrives** and **ticking items packed in a big parcel** accept up to 1000 at a time too. Past 1000 the message is plain: *"A box can hold at most 1000 items — split it into two boxes."*

**One thing to know:** a **joiner's own shipping request is still limited to 50 items** (and so is adding items to a request, or a friend joining one) — that limit is separate and unchanged. If joiners with lots of small things hit it, tell me and I can raise it.

### Shop items with options — choose in a pop-up
No migration. On the buyers' **Shop** page, an item with options (members, sizes, versions…) used to show **every option in a long list** with a stepper each — it took over the page and couldn't be folded away. Now it's **just the top-level card**: the picture, the title, the price (**"from £25.00"** if the options differ), how many are left, and one **Add to basket** button. If some of it is already in their basket, a line says so (*"In your basket: L ×2, M ×1"*).
- **Add to basket** opens a **chooser**: *"Choose a **size**"* (or *member*, *version*… whatever you called the options when you listed it). Each option shows how many are left, and its own price only if it differs; sold-out ones are greyed out. **Nothing is chosen for them** — the **Add to basket** button stays off ("Choose a size first") until they pick one. Then a **− / +** appears for how many (limited to what's left, counting what's already in their basket) and the button shows the price: **"Add to basket · £50.00"**.
- **Add to basket** puts it in the basket, closes the chooser and says so. They can open it again for another option. **Cancel**, **×**, tapping outside or Esc close it without adding anything.
- **Changing or removing** amounts is done in the **basket**, as before. Items **without** options keep their simple − / + on the card.

### Cards pop-up: one number
No migration. The Cards pop-up used to show two counters in the same format that meant different things — *"1 of 8 still available"* (where this card sits among all the cards left in the bundle) and, smaller and lower, *"11 of 11 left"* (copies of this card). The first is **gone**. The pop-up now shows **just how many of THIS card are left, bigger, directly under the price — "11 left"** (a single copy says *"Only 1 — first come, first served"*). The ‹ › arrows still go to the next card that's still available (skipping taken ones, across boards, wrapping round).

### Deleting shop listings
Run migration **`042_shop_delete.sql`** (one new empty column). In the **Shop** tab every listing — including hidden ones — now has a **Delete** button next to Edit and Hide (Hide is still there).
- **Nobody has ever claimed it →** *"Delete "X" for good?"* — it is **removed completely**, with its options and its picture. **Keep it** does nothing.
- **It has claims** (a cancelled one still counts, because it still points at the listing) **→** *"Remove "X" from your lists?"* — it can't be erased, so it **disappears from the shop and from your Stock list, even with "Show hidden items" ticked**, but is **kept behind the scenes** so those claims, payments and packing carry on exactly as normal. A toast says how many claims it was kept for.
- **Either way it can't be undone** or brought back, and it can't be edited, un-hidden or claimed afterwards. If an artist's only listing is removed, that artist stops showing on the shop. Everything is recorded in your activity log.

### Hide / Show an item with one click
No migration. In **Group Orders → Items**, you used to have to open **Edit** and tick **"Hide from joiners"** to take a closed item off the joiners' order page. Now:
- A **closed** item (closed by hand, or its closing date has passed) has a **Hide** button beside **Reopen**. **One click, no question** — it goes off the joiners' order page, the row shows the **"Hidden from joiners"** tag, and a toast says *"Hidden from joiners. Claims already on it are untouched."* (They are: hiding never touches claims, and nobody but you can add claims to a hidden item.)
- A **hidden** item has a **Show** button beside its "Hidden from joiners" tag. This one **asks first**, because a hidden item can be something you hide on purpose (a free bonus photocard) — it says what joiners will then see (*"greyed out, saying Closed for claims"* for a closed item, *"able to see it and claim it"* for an open one).
- Hiding is **separate from closing**: **Reopening** a hidden item leaves it hidden (use **Show** to bring it back), and Hide / Show don't change whether it's closed. Open items don't get a Hide button (they have **Close now**); the Edit form's checkbox still works for those.

### Tracking numbers for parcels you send out
Run migration **`043_parcel_tracking.sql`** (one new empty column on parcels). **One tracking number per parcel.**
- **Packing tab → Packed:** each parcel has an optional **Tracking** box next to **Mark shipped**. Type the number there and it goes with the button (*"Marked shipped, tracking saved."*); leave it blank and the parcel just ships.
- **Packing tab → Shipped / Received:** the **Tracking** box is there too, with **Save** (add it, fix it, or **clear the box and Save to remove it** — *"Tracking removed."*), **Copy**, and for **Royal Mail** methods a **Track it ↗** link. For the other methods (InPost, worldwide) you get the number and Copy but **no link** — I only link where the carrier is certain.
- **Numbers** are letters, numbers, spaces and dashes, 4–40 characters (extra spaces are tidied); anything else is explained and nothing is changed — and a bad number can't half-ship a parcel.
- **Joiners see it on their Request shipping page**, on the parcel's card: *"Tracking: AB 1234 5678 GB  Copy  Track it ↗"* — **once the parcel is shipped** (not while it is only packed, even if you've typed it), and it stays after it arrives. A friend sharing the parcel sees it too; nobody else does.
- **It is not emailed** — the "parcel posted" email is unchanged; you still send the number yourself if you want to.
- **Search (Packing tab):** a new box — *"Search parcel #, person or tracking number"* — finds a parcel **whatever its status** (part of the tracking number is enough; a person's @handle finds all their parcels; an exact parcel number comes first). Clear the box to go back to the tab. Cancelled parcels aren't searched.

### Storage deadline for any claim (and finding the ones that lost it)
No migration. A claim's **storage deadline** is **a date you set by hand if there is one**, otherwise **the day it became "ready to pack" plus days for its size**. A claim that is ready to pack but has **neither** (the Notion import left some like that) has **no deadline at all**: it never reaches the Overdue tab and the joiner is shown none. Now, in the **Claims** tab:
- **Every confirmed claim says where it stands**, under its stage: *"Storage until 13/12/2026"* (plus *"· set by you"* when you chose the date), or a **"No storage deadline"** flag when it is ready to pack with nothing to go on. A claim that isn't ready yet says nothing.
- **One claim:** **Edit costs** now has a **Storage deadline** row (it tells you what the normal date would be). Pick a date to set it by hand; **clear it to go back to the normal rule**. Saving only costs leaves the date alone. Works on **any** claim, whatever its stage.
- **Many claims:** tick them (e.g. **Select all … here**) → **Storage deadline…** → pick the date → **Set it…** (or **Clear it…**). It asks first, saying how many and — for a date that has already passed — that **they'll show on the Overdue tab straight away**. Claims already on that date are left alone and cancelled ones are skipped; the message says how many of each.
- **Find the ones that lost it:** a **"no storage deadline"** button in the strip at the top (with how many) and an **"Only ready to pack with no storage deadline"** tick in the filters show **only** those. Tick them all, give them a date, and the button disappears.
- **Joiners** still only see a storage deadline on claims that are **ready to pack**; a date set on a claim that isn't ready yet is kept and starts to matter once it is. The **Overdue** tab lists any claim with a deadline in the past that isn't packed yet.
- **Also fixed:** the server only checked that a date *looked* like `2026-02-31`; an impossible date is now refused with a clear message instead of failing in the database.

### A limit on one option (washi tape: Green 3, Red 2)
Run migration **`044_option_limits.sql`** (two new empty columns). Until now an item could have **one** limit: a total for the whole item, or the **same** number for each option. Now **one option can have its own number**:
- **Group Orders → Items → Edit**, on a **member item** ("Independent — claim any member, any quantity"): beside each member there is a small **limit** box. Type **Green 3** and **Red 2**; leave Blue blank and it has no number of its own. On a **size item** there is a **"Limit for each size"** row. (**Member sets** don't get this — each set takes one of every part, so a number for one part doesn't mean anything.) Numbers go in when you **Edit** an item, not when you first add it.
- **What each number does:** it is **how many of that option can be claimed in total** (requested or secured; a cancelled claim gives its place back). When it's full, a joiner is told *"Sorry — "Washi tape — Green" has reached its purchase limit (limit 3)."*, and if only some are left, *"Only 1 left of "Washi tape — Red" (limit 2) — you asked for 2."*. Nothing is taken from a refused request.
- **With the item's own limit:** an option's own number **replaces** the item's *"each option"* number for that option (options with no number of their own still follow it), and a **whole-item total** still caps everything together — **the stricter of the two wins** (Red might have room of its own while the item's total is used up).
- **Blank = no number of its own.** **Lowering a number never cancels claims already made** — it only stops new ones. You can still add a claim for someone **past** an option's number, knowingly (the same "override the limit" choice as for the item's limit); a joiner never can.
- **What you see:** the items list shows what's left of each, e.g. *"Green 1 left · Red full"* (options with no number aren't listed). **What joiners see:** *"· 2 left"* beside each limited option and a + that stops exactly there; an option with no number says nothing. A saved basket is trimmed to what is left, with the usual message.

### Updates show up by themselves (no more purging Cloudflare)
No migration. After an update you used to have to **purge Cloudflare and hard-refresh** or you'd keep seeing the old screens (that is why the new limit boxes didn't appear). **You don't need to any more.**
- **How it works:** every page is now sent with each of its script and stylesheet links stamped with a short fingerprint of that file — `/gom/orders.js` becomes `/gom/orders.js?v=3fa9c1d2e0`. **When a file changes, its link changes**, so Cloudflare and every browser fetch the new one on their own. A file that hasn't changed keeps the same link and stays cached for a year (fast). The **pages themselves** are always re-checked (a "nothing changed" reply is tiny), so a new version is picked up straight away.
- **To update:** upload, then `docker compose up -d --build`. **That's all** — no purge, no hard refresh. (Joiners and you get the new version the next time a page loads.)
- **To check it's working:** open your site, choose *View page source*, and look at the script lines: they should end in `?v=` and ten letters/numbers. After an update, those characters change for the files that changed.
- **One thing to avoid:** if you ever set Cloudflare to **"Cache Everything"** for your pages (HTML), tell it to skip the `.html` pages — it would hold the old page, which points at the old file links. By default Cloudflare doesn't cache HTML, so you shouldn't have to do anything.
- **The very first time** (this update): a Cloudflare purge of **everything** is no longer needed either, because the pages that name the new links aren't cached; but if a screen still looks old once, a normal hard-refresh will clear it.

### Reorder items, and move an item to another group order
No migration. Until now the only way to change where an item sits was to delete it and add it again (losing its claims). In **Group Orders → Items**:
- **Reorder:** every row has a **⠿ drag handle** and **▲ ▼** arrows in a narrow first column. **Drag** a row and drop it on another — in its **upper half** to go *before* it, in its **lower half** to go *after* it (a line shows where it will land) — or use the **arrows** to move it one place (the first can't go up, the last can't go down). It saves immediately. **This is the order joiners see the items in** on the order page (hidden and cancelled items keep their place in *your* list). **New items go to the end** of the list.
- **While you are editing an item** moving is switched off with a message ("Finish or cancel the edit first, then move items."), so an edit isn't lost. If the list changed while you were looking at it (another tab) you're told and it refreshes, rather than scrambling anything.
- **Move to another group order:** open **Edit** on the item → **"Move to another group order"** → choose one → **Move it…**. It lists your other **open** group orders (not this one, not cancelled or archived ones, not card bundles). It asks first, saying **how many claims move with it** — *nothing is deleted or re-made* — and what changes: the **pay-by date** and the **proxy** follow the new group order **unless the item has its own** (claims already secured keep the pay-by date they were given), and a warning if the new group order is **closed**. The item goes to the **end** of the new list; its claims keep their status, stage, owner and money.
- **Refused, with a reason:** a card bundle (use the Cards tab), a cancelled or archived group order, a cancelled item, and an item that is part of a **purchase benefit** (take it out of the benefit first).
- Everything is recorded in your activity log.

### Quick new item from the Add a claim window
No migration. In **Claims → + Add a claim**, if the item you need isn't in the **Item** list yet, you no longer have to leave and add it in Group Orders:
- Choose a **group order**, then pick **＋ New item…** (the last choice in the Item list). A small form appears: **Title**, **Price (£)** (or tick **Price still TBC**). Press **Create item** (or Enter).
- It makes a **plain item** — one price, any quantity — **in that group order, at the end of its list**, and **selects it for you**, so you carry straight on with **how many** and **Requested / Confirmed**. The person, group order and status you'd already filled in are kept. **Cancel** closes the form and creates nothing.
- **It is hidden from joiners** — it isn't on the order page and only you can add it for people. When you want joiners to see it, **Group Orders → Items → Show** (one click). A price of £0 is fine (a free item); **TBC** works like any item with a price still to be set.
- It isn't offered for a **card bundle** (those are managed in the Cards tab). Sizes and member items still need the normal **Group Orders** form.
- **Also tightened:** the server now refuses to add an item to a **cancelled or archived** group order (it used to allow it), with a plain message — this applies to the normal Group Orders form too.

### Tidy-ups: folding panels and a tidier Group Orders tab
No migration. Four small changes so the busy screens stay out of your way:
- **Proxy → "Your proxies"** folds away. It's **open** until you've ticked which proxy is you (so you can set it up), then it **starts folded** with a one-line summary — *"Your proxies — Me (you)"*. Click the heading to open or fold it; it stays however you leave it.
- **Warehouse → boxes that are En route** fold to **one line**: *"Box #21 En route to GOM — This & That Merch, Ateez Golden Hour Part 6 · 38 items"* (the group orders its items are from, and how many items). Click it for everything inside (items, tracking, customs, Mark arrived, Undo). A box that's still being made, or has arrived, is **not** folded. Which ones you've opened is remembered, and **searching opens the boxes that match**.
- **Group Orders:** the **Items panel now sits directly under the open group orders** — above the Closed and Archived sections, so you no longer scroll past them. The **Add an item** form is **behind a "＋ Add an item" button** instead of always open; it stays open while you add several items, closes when you switch to another group order, and **opens by itself right after you create a new group order** (you're about to add its items).
- **Cards → "Card types"** folds away (folded to begin with, with *"Card types — 7 types, what each usually costs"*). Open it to see or change the list and add a type; it stays as you leave it.

### Store orders now offer to move the claims on (a preview, then you confirm)
No migration. Before, logging a store order — and later marking it arrived — meant going to **By item** and pressing **Mark ordered… / Mark arrived…** for each item. Now the screen **works it out for you and asks first**. In **Warehouse → Incoming**:
- **Log a store order** (from the *To order* list, or *New store order*) → right after it saves you get a **preview**: *"Move 4 claims to “ordered via proxy / warehouse”?"* with each item, its group order and the people — e.g. *• Washi tape (Maijeliisa Fanart GO) — 3 claims: @a, @b, @c*. **Move them** does it; **Not now** leaves everything as it was (the store order is saved either way).
- **Add a line** to a store order → the same preview for that item.
- **All arrived** → it asks its usual question first, then previews the claims that have **arrived at proxy / warehouse**. **Raising a line's "arrived" number** previews exactly that many more (lowering it says nothing).
- **Which claims?** The **oldest secured claims** for each item that haven't reached that stage yet, **up to what you've ordered / what has arrived** across all your open store orders. Order 3 of 5 secured claims and only the oldest 3 are offered (*"3 ordered of 5 needed, so the oldest first"*). Requests nobody has secured and cancelled claims are never offered. A set's parts move together.
- **If there's nothing to move it says nothing** (no pop-up). The moving itself is the ordinary **move stage** action, so it keeps its own safety rules — a claim already in a box or parcel is left alone and you're told how many were.
- **Not changed:** cancelling or deleting a store order never moves claims *back* (it only stops counting as ordered); and the manual **Mark ordered… / Mark arrived…** buttons under *By item* are still there if you'd rather do it that way.

### The Warehouse now has five sub-tabs
No migration. The Warehouse used to switch between **Boxes** and **Incoming**; it now follows the journey of an order, left to right, with a **count on each**:
1. **Unordered** — what's secured and still has to be ordered (the old *To order* list), with **＋ New store order** and the *Log as a store order…* buttons. Logging an order keeps you here and shows the claim preview.
2. **Incoming** — your logged store orders. Filters: **Waiting** · Arrived · Cancelled · All · **By item** (the old *To order* chip is gone — it's the Unordered tab now). Shows *"N to chase"* on the tab when an order is overdue; your warehouse address, *All arrived* and *Chased today* are here.
3. **Arrived** — what's ready to box: the **New box** form (items that have arrived at your proxy) **and the boxes being made** (created, not yet marked en route). **The Warehouse opens on this tab.**
4. **Enroute** — boxes on their way to you, **folded to one line** each (*Box #21 — This & That Merch, Ateez Golden Hour Part 6 · 38 items*); open one for everything inside, including **Mark arrived**.
5. **On hand** — boxes that have **arrived**: **To check** first (with the *ready-to-pack* checklist — the tab shows *"N to check"* while there are any), then **Checked and ready**, the archive of fully checked boxes, folded to one line each. Nothing is deleted: this replaces the old *Archived boxes* fold.
- **Counts:** *Unordered* = copies waiting to be ordered · *Incoming* = store orders waiting · *Arrived* = items waiting to be boxed · *Enroute* = boxes on their way. They refresh whenever you do something on a Warehouse tab.
- **Moving a box along:** *Mark en route* (Arrived → Enroute), *Mark arrived* (Enroute → On hand / To check), *Save ready-to-pack selections* (To check → Checked and ready; anything left unticked stays at "checking parcel" and the box stays under To check). You stay on the tab you were on; the tab counts update straight away.
- **Which tab shows when:** a fresh visit opens on **Arrived**; moving to another main tab and back **keeps the Warehouse sub-tab you were on** for that visit. The box search (number, tracking, person or item) is on Arrived, Enroute and On hand, and opens any folded box that matches.

### Proxy tab: “Ordered from” history and “not via a proxy”
Run migration **`045_proxy_tracking.sql`** (back up first; it adds three columns and dates your existing *paid* payments from when they were logged). Two things for keeping track of proxies:
- **Proxy → “Ordered from”** (a toggle beside **Payments** at the top of the Proxy tab; the toggle shows *"N to chase"*). Every proxy payment you've ever logged, **grouped by proxy** (the one with something to chase first), newest first. Each says what it was for, when you **paid**, and **how much has reached your warehouse since** — *"1 of 2 arrived"*, or *"All 2 arrived"* — and **"What it covered"** lists the items with their own counts. Filters: **All · To chase · Still waiting**.
  - **Chase** = the payment is **paid**, something it covered **still hasn't arrived**, and it was **paid at least 14 days ago** (the same 14 days as store orders). An unpaid payment is never "chase"; a payment where everything has arrived shows **All N arrived** and drops off the chase list.
  - **How "arrived" is worked out:** a payment records *how many* claims of an item it covered, not which, so they're counted **oldest first** — the first payment for an item covers that item's oldest confirmed claims, the next payment the ones after. A claim counts as arrived once it has reached *arrived at proxy / warehouse* or anything after. A **member set** counts as one and has arrived only when **all its parts** have. Claims cancelled since drop out of both numbers.
  - Proxy payments only — your **direct store orders stay in Warehouse → Incoming**.
- **“Not via a proxy”** — a tick, **“Ordered direct / on hand — not via a proxy”**, on the **group order** (hides all its items) and on **each item** (Group Orders → the order's form, and the item's Add / Edit form). Ticked things **never appear in “Log a proxy payment”**, and a payment can't be logged for them. A **“not via a proxy”** marker shows next to the proxy in the group orders and items tables. **Card bundles are never listed** (they're on hand), ticked or not. On the Proxy tab a **“Hidden from this list (n)”** fold shows what you've ticked, with its claim count and a **Show again** button. Payments you'd already logged are not affected.
- **Paid dates:** from now on, marking a payment **Paid** records the date (un-ticking clears it), and that's what the chase days count from. Payments you'd already marked paid are dated from when they were logged.

### An email when more of someone's items are ready (so they can add them to their shipping request)
Run migration **`046_ready_notified.sql`** (back up first; it adds one column and marks everything *already* ready as dealt with, so **nobody is emailed about items they already know about** when you switch this on).
- **What it does:** when claims become **ready to pack / on hand** — however you do it: checking a box, moving claims on, an edit on a claim, a payment that releases stock — each person who has a **shipping request that hasn't been packed yet** gets **one email**: *"Another of your items is now ready with the GOM"* (or *"3 more of your items are…"*), listing the items, with a link to their **shipping page** to add them. It ends *"If you'd rather it went in a later parcel, you don't need to do anything."* **It never mentions postage**, even if you've already set postage on their request.
- **Straight away, one email per person per action:** mark a box's items ready in one go and each person gets a single email listing *their* items from it; do it box by box and they get one for each.
- **Who gets it:** only people who have **turned on email notifications** (as with every email) and haven't switched this kind off. The new kind appears in **their notification settings** as *"More of my items are ready, and I can add them to my shipping request"* — **on by default** once they've enabled emails. It goes to the **owner** of the request and to a **friend who has joined it** (an invitation they haven't accepted doesn't count); it's about the person's **own confirmed claims that aren't already in a parcel**.
- **Each item is only ever announced once:** the moment it becomes ready it's marked as dealt with, whether or not an email went. So an item that was ready *before* someone asked to ship is never announced later, and checking again sends nothing more.
- **How it's triggered:** after **any successful change you make as the GOM** the system checks whether anything has just become ready (so no way of making a claim ready can be missed), plus a **check every minute** on the running server as a safety net for anything that doesn't go through your screens (imports and so on). Reading a page, or a change that is refused, doesn't trigger it.

### Pausing a shipping request
Run migration **`047_pause_shipping.sql`** (back up first; it adds two empty columns). For joiners who are told other items are on the way and want to wait for them:
- **Joiner:** on a shipping request that **hasn't been packed**, **My orders → Request shipping → Your parcels** now has **“Pause this request”**. It asks first (*it leaves the queue, so it won't be packed — your items stay on it and you can still add more; resume whenever you're ready: within 30 days it keeps its place, after that it goes to the end*). A paused request says **“Paused — not in the queue”**, and offers **Resume**. They can **still add items** to it (the “Add to your existing request” box keeps working), and the **“More of your items have arrived”** email still reaches them. **Only the person the parcel is posted to** can pause or resume it; a friend who joined it sees *"@name has paused this parcel"* and has no buttons.
- **The 30-day rule:** resumed **within 30 days** (up to and including day 29) it goes **back to its original place** in the queue; resumed at **30 days or more** it goes to the **end of the queue**. Either way the screen tells them their new number.
- **If they never resume it:** it stays paused, and **after 30 days they get one reminder email** (*“Your shipping request is still paused”* — it says that resuming now puts it at the end of the queue, and that there's no rush). It's a new kind of email in their notification settings, **on by default** once emails are enabled, and it is only ever sent once per pause.
- **You (Packing tab):** a new **Paused (n)** section (second chip) lists parked requests with *"Paused 3 days"* and a note. The **Queue** leaves them out — and they don't count as a place, so everyone behind moves up. A paused request **can't be marked packed** (the button stays off even if you tick the whole checklist) and **can't be combined** with another parcel; it's still found by the search, marked paused. Postage and packaging already set on it, and their due dates, are unchanged while it's paused.

### Cancelled orders and items: a notice for joiners
Run migration **`048_cancel_notices.sql`** (back up first). Until now, when you cancelled a group order or an item, the cancelled claims simply **vanished** from the joiners' My orders and nobody was told. Now:
- **A card on the dashboard** (the My orders page joiners land on, above the shipped-parcel banner): *"Cancelled — you may want to buy these elsewhere"*, with **one row per group order or item you cancelled** (*"Group order: X"* or *"Item: X in Y"*, and when), then **their own items on it and what happened to their money**: *"£10.00 credited to your account"*, *"£10.00 paid, not credited"* (a blocked handle, as always), or *"you hadn't paid anything for it"*. For cancellations from **before** this update (where the amount isn't known) it says *"if you'd paid anything for it, it was credited to your account"*.
- **“Got it”** on a row hides that cancellation **straight away and for good**. Otherwise it **goes after 30 days**. Nothing is deleted — the record is kept. It is **not** shown on the Ongoing or Completed orders pages — the dashboard is where it lives.
- **Which cancellations:** only a **whole group order** or a **single item** that **you cancel** (*"could not go ahead"*). A single claim you cancel for someone, a claim a joiner asked to cancel, and anything already **received** don't make a notice (they already know, or have the item).
- **Money is never counted twice:** each line shows what they had paid *towards that claim* before the cancellation (credit from one claim being reused by the next can't inflate it).
- **The email is opt-in:** there's a **new kind of email** in each person's notification settings — *"A group order or item I claimed is cancelled"* — and it is **unticked for everyone**, even people who have order emails on; **only they can switch it on**. When it's on they get **one email per cancellation** (not one per item) listing their items and what happened to the money, and pointing at the card. Everyone else is only told by the card. (Every other kind of email is still on by default.)
- **Cancellations from the last 30 days are included** when you run the migration, so people affected just before this update see them too. That part is **approximate**: older data doesn't record why a claim was cancelled, so it picks claims cancelled within a minute of their item being cancelled.

### Optional passwords for joiners
Run migration **`049_joiner_passwords.sql`** (back up first; it adds a few columns and changes nothing for anyone who doesn't set a password). Joiners still sign in with the emailed link — **that never changes and always works** — but they can now choose a password too:
- **Setting one:** **My orders → My settings → “Sign in with a password (optional)”** (right under the sign-in email). The rule is **at least 10 characters and not a very common password** — no rules about capitals, numbers or symbols; it also can't be one letter repeated or contain the first part of their email address. “Show it” reveals what they typed. A joiner who has none sees a small card on their **dashboard**, *“Want to skip the email next time? Set a password”*, until they set one or press **No thanks** (remembered; once they've set one — even if they later remove it — they aren't nudged again).
- **Signing in:** the sign-in page still offers **Email me a sign-in link**; a small **“Sign in with a password instead”** reveals email + password fields. A wrong password, an unknown email, an account with no password and a locked account all get the **same** plain message (which points at the email link), so nothing reveals whether someone has an account. After **5 wrong tries** the *password* sign-in is **locked for 15 minutes** (the same as the admin sign-in: `ADMIN_MAX_FAILURES` / `ADMIN_LOCK_MINUTES`); **the emailed link is never affected by the lock**. There's also a per-address limit on attempts (`RATE_JOINER_LOGIN_PER_15MIN`, default 30 — it's a little looser than the admin's because a household or a phone network can share one address; you don't need to set it).
- **Forgotten it?** They use the emailed link, and set a new one in Settings. **Changing or removing a password asks for the current one only if they signed in with their password** (so someone who walks up to an unattended phone can't change it); **after an emailed link it doesn't ask** — they've just proved they own the email, and that is how “I forgot my password” works.
- **Security email:** whenever a password is **set, changed or removed** the joiner is emailed (*“Your StormOfShadowss password was set/changed/removed”* — it never contains the password). It's sent even if they have order emails off, like a sign-in link, and isn't one of the switchable kinds.
- **Safe by design:** passwords are stored **hashed** (never readable, not even by you or me), never emailed or logged. **Your admin sign-in is separate and untouched** — it uses a username, and an admin's email and password can't be used at the joiner sign-in, nor can the joiner screens change an admin's password.

### Price per set (for deals like "£10 a set up to 8 sets, then £15")
Nothing to run by hand — the database change applies when the site restarts. **A set is now bought at one price: every part in a set costs that set's price**, even if you change the item's price afterwards.
- **Changing the price of an item that already has sets:** edit the item (**Group Orders → the item → Edit**) and change **Price**. As soon as the price differs, a small choice appears under it, *"This item already has N sets. Apply the new price to:"*
  - **Only new sets** *(ticked for you — recommended)*: the sets already started **keep the price they have, including sets you haven't secured yet**; only sets that open from now on get the new price. This is what the proxy deal above needs: set the item to £10, and when the 9th set is about to open, change it to £15 choosing *Only new sets*.
  - **Everything that isn't secured yet, including the sets already started:** every set follows the item again, and every claim that isn't secured yet moves to the new price (secured claims never move, as before).
  - The message after saving says what happened (*"Sets already started stay at £10.00; new sets use the new price."*). An item with no sets yet, or an ordinary item, never asks.
- **What costs the set's price:** a new person who takes an **open spot in an older set** (they pay that set's price, not the listed one — a set is bought at one price), **splitting an open part's cost** among the people in a secured set, the **raffle** share that comes from it, and **adding someone to an open part** yourself. **A part that has its own price (a size or member price) still costs that.** Someone who needs a **new** set pays the item's price. Moving a person up from a later set into an empty spot (*Fill the gaps*) still keeps the price they agreed — nothing about money changes there.
- **You'll see it:** a **"£10.00 each"** tag on a set's row on the **Sets** tab — shown only when that set has a price of its own (sets that simply follow the item show nothing) — and the part prices when you open the set.
- **Your existing sets:** when this update starts, each set where **everyone is paying the same price, and it isn't the item's current price**, remembers that price — so sets you fixed by hand at £10 stay at £10. A set where people pay different amounts is left alone (it follows the item, as before). Raffle wins, parts with their own price, TBC claims and cancelled claims aren't counted, and a share of an open part is taken off first.
- **"To be confirmed" items:** if an item goes TBC after its sets were priced, those sets keep their price (an open part can still be split or filled); an item that *was* TBC and then gets a price never pins its sets at the hidden £0.
- **A small accuracy fix:** when you change a price, the message now counts only the claims whose price **really moved** (before, it also counted claims that kept their own price).

### The “In transit” card for joiners
Nothing to run by hand. On a joiner's **dashboard (My orders)** there is now one card, **In transit**, that shows everything travelling in either direction:
- **Parcels on their way to you** — the parcels you've shipped, exactly as before (with the **“It's arrived — mark as received”** button for the person it's posted to).
- **Your items on their way to the GOM** — their items that are in a box you've marked **en route**, grouped by **group order**, **names only**, with a count when the same item appears more than once (*“Album (×2), Photocard”*). They disappear from the card when you mark the box as arrived. **Box tracking numbers are never shown** (they stay internal).
- Each half appears **on its own**; when nothing is travelling there is **no card** at all. It sits above *What you owe*.
- It **replaces the old “Parcels on their way” card on the dashboard only** — the **Ongoing orders** page keeps its own card as before.
- **Several handles:** a person with more than one handle sees all their items together, each tagged with its handle. (While adding this I found that last update's **cancelled-orders card** only showed the *first* handle's notices for people with several handles, and “Got it” couldn't dismiss another handle's — both are fixed.)
- **In “View as”** (People → look up) you see the same card — and **every button is dimmed and can't be clicked on purpose**, because that view is read-only. A dim “It's arrived” button there is not a fault.

### Making a box before you have the EMS quote
Nothing to run by hand. On **Warehouse → Boxes**, the **EMS total** box on the *New box* form can now be **left blank**:
- Tick the items, leave EMS empty, press **Create box**. The items move to **shipping requested** straight away and are in a box, but **nobody is charged EMS yet**. The box card shows an amber **“EMS: waiting for the quote”** tag.
- When the quote arrives, open the box and use **Add EMS total (£)** (with an **EMS due by** date, suggested 14 days) → **Apply EMS split**. It is shared across the items **by the weights remembered when the box was made** (items marked *No EMS* are left out), each person's EMS charge is added with that due date, and credit is applied as usual.
- You can **correct it later** the same way (*Update EMS total*) — it works as a change from what was added before, so anyone who has already paid more than their new share gets the difference back as credit (just like customs).
- **Mark en route is greyed out until the EMS is in** (the server refuses it too), so a box can't leave without everyone being charged. *Undo box* works as before.
- **Joiners:** the **In transit** card on their dashboard gets a third section, **“Boxed up — waiting for the EMS quote”** — item names grouped by group order, no box details. Once the EMS is added and you mark the box en route, those items move to **“Your items on their way to the GOM”** (between those two steps they appear in neither list, as before).

### Seeing and adjusting how a box's EMS and customs are split
Nothing to run by hand. Every box card (**Warehouse → Boxes**, in *Boxes being made*, *En route* and *To check*) now has a **“How the EMS & customs are split”** section. Click it open to see, for every item in the box: its **weight used**, its **EMS share** and its **customs share**, and the *No EMS / No customs* ticks.
- **EMS follows weight; customs follows item value.** So to adjust the EMS, change an item's **weight**; to adjust either, tick or untick **No EMS / No customs** (customs has no weight to edit — it is shared by what each item cost).
- As soon as you change a weight or a tick, the **new amounts are previewed** in the table (the old amount crossed out) with a line saying how many items would change. **Nothing is saved yet.** **Apply split** saves it (you're asked to confirm); **Discard changes** puts it back.
- Applying works like the EMS/customs totals do: only the **change** is added to (or taken off) what each person owes, anyone who has **already paid more than their new share gets the difference back as credit**, and the shares always add up exactly to the box's totals. It also works on a box that is **still waiting for its EMS** — the weights and ticks are saved and the EMS you add later uses them.
- The weight you set is **kept on the item itself**, so if you later take an item out of the box, the re-share starts from your weights.
- It is refused if every item is set to *No EMS* (or *No customs*) while the box has that total — the money would have nowhere to go.

### A set for every member (e.g. each member's pouch + photocard)
**What joiners see:** ONE item (the title you typed) with a section per member, each with its own parts to tap, instead of a separate item per member. There is **no "Claim the whole set" button** on these — the whole thing is normally its own listing, and this is for people who want only part of it. (Sets made this way before this change are grouped automatically when two or more in an order share the same title after the member's name.)

**Where it is:** inside **Add item** — pick **A set for every member** from the **Type** list. The form then shows just what applies (title, members, parts and prices, sizes, dates, proxy) and the button reads *Add a set for each member*.

No migration. When a set is really **one small pair per member** — Bang Chan's pouch + Bang Chan's photocard, Lee Know's pouch + Lee Know's photocard — one big set makes the whole thing wait for every part to be claimed. Instead use **Group Orders → open the order → "Add a set for every member"** (under the Add item form):
- **What it is:** a title, e.g. *Laptop pouch + photocard*.
- **Members:** comma-separated, or **Use the group's members**. Each gets **their own set**, titled *Bang Chan — Laptop pouch + photocard*.
- **The parts and prices:** comma-separated `Name=price`, e.g. `Pouch=8, Photocard=3` — the same two (or more) parts and prices for every member. At least two parts, each with a price.
- **Every part must be claimed** is **ticked by default**, so a member's set only goes ahead once *both* of that member's parts are claimed. **Only that member's own parts depend on each other**: Lee Know's pouch + photocard can be secured and ordered while Bang Chan's pouch is still waiting for its photocard. Untick it if a lone pouch or photocard may go ahead by itself.
- Size, pay-by, closes and proxy are applied to every set. They're **all made together or not at all** (nothing is made if something is wrong, with the reason shown). Afterwards each is an ordinary member set: edit it, secure it in the **Sets** tab, split or raffle an open part, fill gaps, etc.
- **Trade-off:** joiners see **one tile per member** in the shop instead of one grid. Up to 30 members at a time.

### Request items by link (for a shop with too many items to list)
**Needs a migration** (`051_item_link_requests.sql`, runs by itself when you rebuild). For a group order like a US binder-pages-and-sleeves shop, where joiners browse the shop's own site and send you links:

1. **Switch it on for that order:** Group Orders → edit the order → tick **Let joiners request items by pasting product links**.
2. **Joiners** open the order page and see a box, *Can't see what you want? Request it by link*. They paste **one link per line**, optionally with **x2** or a note (`pink, 100 pack`) — every line needs a link (a line without one is stopped, with its line number). No sign-in is needed, only their Instagram ID, like claiming. Nothing is claimed yet; signed-in people also see their list, with its status, and can take a waiting request back.
3. **The site reads each page** for the name, variant and price (Shopify-style shops give the exact variant from the link's `?variant=`; other pages are read for their product data). It says **"price to be checked"** when it isn't certain and **"couldn't read this one"** when it couldn't — you fill those in. Joiners never see the shop's price. The page can show **£ or $** depending on where it's viewed from, so the site records the currency the page states: a **£** price is used as it is, a **$** price is multiplied by your rate, and any other currency suggests nothing (you type it).
4. **You** see **Requests by link** at the top of the **Claims** tab (the tab's badge counts them). Each row has the item name, the page price in $ and a **£ price** worked out from the **$1 = £** rate at the top of the card (kept in your browser; it only refills prices you haven't typed yourself). Change the name or price if you want, then **Approve**: the item is added to the order at your £ price and their claim is made — **confirmed straight away** unless you untick *Confirm claims when approving*. **Decline** lets you leave a message they'll see. **Read the page again** retries a page that couldn't be read.
5. **Requests are grouped by product.** Everyone who asked for the same product sits in one card, with each option counted ("50 Sleeves (1 Pack) × 1 · 100 Sleeves (2 Packs) × 3") and, when the options start with a number, **a total — "You'll need: 400 sleeves in total"** (it says "so far" while some options aren't chosen yet). A link with **no `?variant=`** (the page's first load) doesn't say which option they want, so that row has an **Option** dropdown of the product's variants — preselected from their note if it points at one ("100" → the 100-sleeve option), otherwise you choose. Changing the option updates the name, the price and the totals. **A price you type for an option goes to everyone else on that option.** **Approve all** approves the whole card (it checks every row first and makes nothing if one is incomplete).
6. **Each option is its own item**, remembered by product + option, so a second person asking for the same product and option — however the link was typed (with or without `?variant=`, or via a `/collections/…/products/…` page) — joins that item. The second row shows *Already an item in this order…* and approving just adds their claim at its price.: the second row shows *Already an item in this order…*, and approving just adds their claim at the existing price.
7. **The shop link is kept on each item** (the exact option's link), so you can order by clicking: an **Open in the shop ↗** link sits next to the item in **Group Orders → Items**, and next to each item in the Warehouse's **To order** list. **Copy all** on that list now includes each link after the item, to paste to a proxy. Joiners never see these links.

Good to know: the server only visits ordinary public web addresses (never anything on a private network), gives each page a few seconds, and when it can't read one you simply type it in. If a shop blocks automated reading, every row will say *couldn't read* — it still works, you just enter name and price. **The product picture is copied across** when you approve (migration 053 adds a field for it): the site fetches the picture the shop's page shows — the chosen option's own picture when the page has one, otherwise the product's main picture — and saves it on your server like any picture you upload (shrunk, re-saved, nothing hidden kept). The row says *A picture was found* before you approve. It never stops an approval: if the picture can't be fetched you're told (*add one under Items*) and the item is made without one; an item that already has a picture is left alone, and a later approval gives a picture-less item its picture. Pictures are stored in your uploads folder, so it needs to be writable (it already is for uploads).

### Postage options (editing the shipping methods joiners choose from)
Migration 055. On the **Packing** tab, at the bottom, open **Postage options joiners can choose**. Two boxes, one option per line: **UK postage** and **Outside the UK postage**. Add a line to add an option, delete a line to remove one, reorder by moving lines, then **Save postage options**. Joiners see them as two groups in the *Shipping method* dropdown when they request shipping.
- Outside-the-UK names always start with **WW ** (added for you if you leave it off) — that is how the site asks for a declared value for customs and splits the fees by weight. A UK name can't start with WW.
- Changing the list never changes parcels already requested; they keep the name they were requested with.

### Parts a set doesn't need (extra cards that aren't a full set of members)
Migration 056. **Sets tab → open the set → a part that is still open has a **Not needed** button** next to *Add someone*. Use it for the members you didn't get in the extras you secured. That part then shows *not needed in this set*, stops counting as open (the set reads e.g. 6/6, no "2 open"), nobody can be put in it, joiners can't claim into it and *Fill gaps* leaves it alone — so the set can reach **Ordered** once its other parts are ordered. **Needed after all** puts it back. A part that someone holds can't be marked.

### Securing only some parts of a set
When a full set has been claimed but you could only buy some members: on the **Sets** tab open the set and **tick the parts you've secured**, then press **Secure the N ticked parts only**. Those claims are confirmed (what they owe starts to count); the set becomes *secured*; the other parts **keep their holder and their place, still waiting**, in the order they claimed. When you manage to get another member, press **Secure** beside that part (or confirm it from the Claims tab). The set only counts as *Ordered* once every part is secured and ordered. If you give up on a waiting part, cancel its claim as usual (people behind can then move up with *Fill gaps*).

### Sourcing requests (joiners ask you to find something)
Migration 057. **Joiners:** My orders → **Sourcing requests**. They send a **link**, a **name/description** and/or up to **3 photos** (JPG/PNG/WebP/GIF, up to 8 MB each; stored shrunk, with location data removed), plus an optional note (size, colour, budget…). They must be signed in; up to 20 waiting at a time; they can take a waiting request back.
**You:** the **Sourcing** tab (badge = requests waiting). Each shows who asked, the link, the note and the photos (click to enlarge). **Found it…** takes an optional note, link and price (at least one) — and optionally **Also add it as an item to a group order** (needs a price and a name; it becomes a normal item in that order, which people then claim as usual). **Can't source…** takes an optional note. Answered ones move to **Answered**.
**They're told:** the answer shows on their Sourcing requests page, and they're emailed *if they've turned on email notifications* (a new kind: "The GOM finds — or can't find — something I asked her to source").

### Kuji (Japanese lottery) pulls
Migration 058. **Make it:** on a group order, **Add item → Type → Kuji pulls**. The price is **per pull**; optionally list the prize tiers (A, B, C…) and the Last One prize. Joiners see "£X per pull" and claim a number of pulls — one claim per pull, in the order they claimed — and pay as usual.
**After you draw:** the **Kuji** tab (badge = confirmed pulls still waiting for a result). Pick the kuji and you get one row per pull (who, in claim order). Type each pull's **tier** and **prize**, tick **Last One** on the pull that drew the final ticket, press **Save results**. The prize then names that claim ("Ichiban X — A: Hyunjin figure") wherever it shows, and it ships like any item. Winning the same prize twice is just two lines. Clear a row to undo it; moving Last One to another pull takes it off the first.
**Extra pulls:** in the same tab, list the prizes (tier, name, **how many**, price) and press **Put these up for claim**. Each becomes an ordinary item in that order — "Ichiban X — A: Big figure" — with a total stock limit (how many), claimed like anything else. Prizes nobody claims stay as normal items: hide, re-price or delete them from the order, or add a claim for yourself with *Add a claim for someone*.

## E118 — Kuji prize list and extras stock
- Give a kuji a **prize list** (one `Tier: Prize` per line) when you add it, or edit it any time on the Kuji tab. Recording results and listing extras then use a dropdown grouped by tier ("Something else…" still lets you type one). Migration 059 adds `items.kuji_prizes` and `items.kuji_parent`.
- Extras are put up from the Kuji tab (`POST /api/admin/kuji/:id/extras`): each prize is a normal item with a stock limit; listing the same prize again adds to its stock (price kept). The "Extras still unclaimed" table (`GET /api/admin/kuji/:id/stock`) shows listed / claimed / left. Paid pulls are never stock.

## E119 — Sourcing: add the found item to any group order
- On a sourcing request marked found, "Also add it as a new item" now lists every live group order (closed ones too, marked "(closed)") plus "＋ A new group order…" (name defaults to "Sourcing requests", you choose the artist / group). Next time pick that order from the list.
- The item (name, your price, note + link in its description) is added first, then the request is marked found, so a failure never leaves it marked found without the item. Optional tick: also add it to the requester's claims (as "requested", waiting for your OK).

## E120 — Markup (off by default) — stage 1 of the sole-trader tools
- **Finance tab → Markup:** a percentage and an on/off switch (off until you switch it on). Enter items at what they cost YOU; with markup on, joiners see and pay cost + % as one price (rounded per unit to the penny).
- Each claim remembers the percentage it was charged at (`claim_costs.markup_pct`, migration 060), so changing the percentage or switching markup off never alters claims already made; claims made while it was off stay at plain price. A listing price change re-prices requested claims using each claim's own percentage.
- **Exemptions:** Finance tab → "People who don't pay the markup" (by handle) — they see and pay plain prices from then on. A group order's Edit form has "Markup on this order": follow the site setting / none / its own percentage.
- Never marked up: shipping/EMS/customs/packing fees, the Shop, card orders. Customs shares use the cost price (not the marked-up price). Proxies are always owed the cost price (worked back from the charge with `costPrice()` in `lib/markup.js`).
- Migration 060: `claim_costs.markup_pct`, `joiners.markup_exempt`, `group_orders.markup_mode/markup_pct`. Settings live in `gom_settings` (`markup_enabled`, `markup_pct`).

## E121 — Finance dashboard, money-out records, downloads (stage 2 and 3 of the sole-trader tools)
- **Finance tab** (top of the page): tiles for *Held for proxies*, *Owed to proxies* (at COST price), *Still to be paid by joiners* (items / fees), *Joiner credit you hold* and *Your margin so far*. They cover item money only; shipping/customs fees are shown as owed. Coverage by proxy payments works oldest-claim-first, like the "Ordered from" history; only a payment marked **Paid** counts.
- **Money-out records** (migration 061): an **amount (£)** on each proxy payment (Proxy tab; suggested at cost price), a **fee** on each payment received (Finance → Payment fees), the **postage cost** of each shipped parcel against what was charged (Finance → Postage costs), and an **Expenses** log (Finance → Expenses).
- **Bank check:** type an opening balance and its date once; the site adds payments received (less fees) and takes off proxy payments, expenses and postage since, and compares with the balance you type. A badge appears on the Finance tab if you haven't checked for over a month (only once the check is set up). Refunds of credit paid back aren't tracked — record them as an expense.
- **Downloads** (Finance → Downloads, by date or tax year): summary, payments received, paid to proxies, claims and markup, credit and tips, expenses, postage — CSV, formula-safe.
- **Joiner notice about the service charge:** off by default. Tick it in Finance → Markup (and markup must be on); exempt people never see it.

## E122 — Refunds of credit, and the markup on fees
- **Finance → Refunds of credit:** when you pay someone back credit they had on the site, record it (handle, amount, date, how). It comes off their credit balance (never more than they have unspent), counts as money out in the bank check, and appears in the downloads (`refunds` + the summary). "Undo" puts the credit back. Migration 062.
- **Fees as well (off by default):** Finance → Markup → "Add it to shipping, EMS, customs and packing fees as well". Applies to claims made from then on: their fee lines carry the claim's percentage, every amount later added to a fee (box EMS/customs shares, postage, packaging) is marked up the same, and anything taken off again (box undone, item removed, parcel cancelled) comes off at the same marked-up size. Claims made before keep plain fees.

## E123 — Un-secure a part of a set

On the Sets tab, each secured part (in a secured set) has an **Un-secure** button. It puts that claim back to *requested*, keeping its holder and place in the set; the set stays secured for the other parts, and goes back to "waiting" if no part is secured any more. Anything the person had paid towards that part goes back into their credit (nothing is emailed); securing it again spends the credit as usual. Refused once the claim has moved on (ordered etc.) or the set is on a proxy payment. API: `POST /api/admin/sets/:id/unsecure {claimIds}` (all or nothing). No migration.

## E124 — Fees on payments to proxies

Finance → Payment fees now has a second table, **Fees on payments to proxies**: type what PayPal / the bank charged you when you paid a proxy. The fee counts as money out once that proxy payment is marked paid, so the bank check's expected balance drops by it (new line "Fees on paying proxies"), and it appears in the summary download and as a "Fee" column in the Paid-to-proxies download. Migration 063 adds `proxy_payments.fee`.

## E125 — Give a secured part to someone else

On the Sets tab, a secured part has **Give to someone else** next to Un-secure: type a handle and press *Give it*. It works even when the card has been ordered or is on a proxy payment. The first person's payment on that part goes back into their credit; the part keeps its place, price and stage, becomes the new person's confirmed claim (they owe it, any credit they hold is applied), and nobody is emailed. Refused if the part is in a parcel, has a cancel request waiting, or the handle is blocked/invalid. API: `POST /api/admin/sets/:id/give {claimId, handle}`. No migration.

## E126 — Parcel weight on the packing list

Each parcel card on the Packing tab (any stage except cancelled) has a **Parcel weight** box under the checklist. Type grams (`850`) or kilograms (`1.2kg`); it saves as you leave the box, without redrawing the card, and stays on the parcel after it's packed or shipped so you can use it when you get the postage quote later. The weight also shows as a column in Finance → Postage costs. This is the weight of the whole parcel, separate from the per-person "You weighed (g)" boxes used to split fees on shared parcels. API: `PUT /api/admin/parcels/:id/weight {grams|null}`; migration 064 adds `parcels.package_weight_g`.

## E127 — "On hand" tick on the Proxy page

Proxy → Ordered from → open "What it covered": each line has an **On hand** tick. Tick it when the goods are here even though the claims' stages don't show it (e.g. they were moved along wrongly): everything that line covered counts as arrived, so the payment stops showing "Chase" / "still waiting". It only changes this view — the claims' own stages are not touched. Untick to go back to the computed state. API: `PUT /api/admin/proxy/payments/:id/items/:itemId/on-hand {onHand}`; migration 065 adds `proxy_payment_items.on_hand`.

## E128 — Updates

**Updates** tab in the GOM admin: post how a group order (or one item in it) is getting on — pick the order, optionally one item, a status (Waiting on the supplier, Shipped out by the supplier, On its way to the proxy, Arrived at the proxy, On its way to me, On hand — ready to ship, Delayed, Problem, General update) and an optional note. Tick "Also email the people who have a claim on it" to email everyone with a live claim on that order (or item); it's off by default, goes only to people with emails on, and respects a new per-person switch "The GOM posts an update about a group order or item I claimed". Posted updates can be edited (status/note) or deleted.

Joiners see them on the public **Updates** page (`/updates.html`, filter by order; in the header and phone bottom bar), as "Latest updates" on the group order page, and under **Updates** in My orders (only orders/items they've claimed in, private orders included). Private, hidden-group and cancelled orders never appear on the public page. Migration 066 (`order_updates`); API under `/api/admin/updates`, `/api/updates`, `/api/my/updates`.

### E129 — Automatic updates (one per group order)

Updates also fill themselves in, **one per group order** (never per item), worked out live from the stages of the order's items' confirmed claims: anything **ordered** → "Waiting on the supplier" (stays while any item is still ordered); otherwise **arrived at proxy / warehouse** → "Arrived at the proxy/warehouse"; otherwise **shipping requested / enroute** → "On its way to me". The detail line says how many items are where ("3 items waiting on the supplier · 2 arrived at the proxy/warehouse"). The order drops off as soon as none of its items is in one of those stages. In the admin Updates tab each automatic card has **Add a note / change status**: your own note shows with the update, and a status you pick replaces the automatic one (it stays until you press **Back to automatic**, even if nothing is in those stages any more). Never emailed. Shown on the public page, the group order page and My orders. Migration 068 (`group_orders.auto_status`, `auto_note`); API `PUT /api/admin/updates/auto/:orderId {status|null, note}`. "Arrived at the proxy" / "On its way to the proxy" now read "…proxy/warehouse".

### E130 — Hide a group order from automatic updates

In the admin Updates tab, each automatic card has **Hide this group order from automatic updates** — for orders that hold several different things, so you write their updates by hand. The order's automatic entries disappear from the public page, the order page, My orders (private orders included) and the admin list; a "Hidden from automatic updates" box lists hidden orders with **Show again**. Your own posted updates are never affected. Migration 067 adds `group_orders.hide_auto_updates`; API `PUT /api/admin/updates/auto-hidden/:orderId {hidden}`.

### E131 — Updates board

The joiner-side Updates page (and Updates in My orders) is now a **Kanban-style board**: a column per stage (Waiting on the supplier → Shipped out by the supplier → On its way to the proxy/warehouse → Arrived at the proxy/warehouse → On its way to me; plus On hand, Delayed / problem and Other news columns that appear only when something is in them). Each group order is one small card in the column of its newest order-wide update; tap it to open its notes (status note, item-specific notes, earlier updates). The group order page keeps its short "Latest updates" box. No server change.

### E132 — Updates back end: accordion + search

The admin Updates tab now has: a collapsed **Post an update** box, a **search bar** (matches group order names, item names and notes), and one collapsible section per group order (automatic update with its note/status controls, your posted updates, and a "Post an update for this order" button that fills the form). Completed (every claim completed), archived and cancelled orders are left out of the picker and the list; their old posted updates sit in a folded "Completed, archived or cancelled orders" section. Archived orders' updates no longer show on the public page or in My orders. No migration.

### E133 — Updates: item cards, own names
- Updates you write about a single item now show as their own card on the board, in that status's column.
- Each group order in Admin → Updates has a "Name on the Updates page" box (e.g. "Suiatsu" instead of "Suiatsu Albums"). Orders given the same name (any capitals) share one card; its pop-up lists all their notes. Blank = real title. Only the Updates page changes.
- "Post an update" → "✎ A name of my own…" posts under any heading you type, with no group order. Joiners with a claim in an order of that name see it in My orders, and the optional email goes to them.
- Migration 069 (auto-runs on `docker compose up -d --build`).

### E134 — Updates for private / hidden-group orders
- Private orders and orders in a hidden artist group stay off the public Updates page (only people who claimed see them in My orders). Admin → Updates now says so on that order and has a "Show on the public page" button (migration 070, `group_orders.show_updates_public`).

### E135 — Updates back end: only live orders
- Admin → Updates (list and "Post an update" dropdown) now leaves out cancelled, archived and completed orders AND any closed order (closed, or closing date passed) with nothing still in progress. The "Completed, archived or cancelled" folded section is gone. A closed order that is still being shipped stays.
