# Worktable

A web app for planning projects and tracking your team's tasks. It runs on your own computer or server, and all data stays there.

## Start it

1. Double-click **Start Worktable.command**, or run `npm start` in this folder. It needs [Node.js](https://nodejs.org) 22.13 or newer.
2. Open http://localhost:4300.
3. Create the first account. It becomes the admin.

Worktable runs only while that window is open and the drive holding this folder is connected.

## Turn on email

Until email is set up, every invitation gives you a link to copy and send yourself.

1. Sign in as an admin and open **Settings**, then **Email sending**.
2. Enter your provider's details. For Gmail: server `smtp.gmail.com`, port `587`, your full Gmail address, and an **app password**.
3. Send yourself a test email.

Gmail doesn't accept your normal password here. Turn on 2-Step Verification for the Google account, then create an app password at https://myaccount.google.com/apppasswords.

With email on, Worktable sends invitations, password resets, task assignments, mentions and due-date reminders.

## Let your team in

**Same office network.** Copy `.env.example` to `.env`, set `HOST=0.0.0.0` and `APP_URL=http://YOUR-COMPUTER-IP:4300`, and restart. This traffic isn't encrypted, so use it only on a network you trust.

**From anywhere.** The simplest way is Render, below. It looks after the server and the secure address for you.

### Put it online with Render

Expect about $8.25 a month: $7 for the server and $1.25 for a 5 GB disk, plus tax. That was the price in December 2026; check https://render.com/pricing. The free plan won't work, because it has no permanent disk and can't send email.

1. **Put the code on GitHub.** Create an account at https://github.com and install [GitHub Desktop](https://desktop.github.com). Choose **File > Add Local Repository**, pick this folder, and accept the offer to create a repository. Commit the files, then choose **Publish repository** and keep the code **private**. Your data, `.env` file and passwords are left out automatically.
2. **Create the server.** Sign up at https://render.com with GitHub and add a card. Choose **New > Blueprint**, connect the repository and choose **Deploy Blueprint**. The settings come from `render.yaml`. Check the region in that file first, because it can't be changed later.
3. **Copy the setup code.** Open the `worktable` service in Render, then **Environment**, and copy the value of `SETUP_CODE`.
4. **Create the admin account.** Open the `https://….onrender.com` address shown at the top of the service, and enter the setup code with your details.
5. **Set up email** as described above, and send yourself a test.

To use your own address, such as `work.example.com`, add it under **Settings > Custom Domains** in Render and follow the steps shown. Then enter it in Worktable under **Settings > Web address used in emailed links**.

Whenever you publish a change to the code on GitHub, Render updates the app. It is unavailable for a few seconds while that happens.

Render keeps a daily snapshot of the whole disk for seven days, and Worktable keeps its own daily database copies in `/var/data/backups`. For database problems, use Worktable's copies: Render warns that restoring a snapshot can damage a database. Both are stored with Render, so if you need a copy elsewhere, download one with Render's [file transfer steps](https://render.com/docs/disks#transferring-files).

### Or run your own server

Use a server that has a permanent disk:

1. Copy this folder to the server without `node_modules`, then run `npm ci --omit=dev` there. A `Dockerfile` is included if you prefer containers; keep its `/data` folder on a permanent volume.
2. In `.env`, set `APP_URL=https://your-address`, `SETUP_CODE`, `TRUST_PROXY=1` and `TZ`.
3. Put a web server with HTTPS in front. With [Caddy](https://caddyserver.com) the whole configuration is:

   ```
   work.example.com {
       reverse_proxy 127.0.0.1:4300 {
           flush_interval -1
       }
   }
   ```
4. Keep it running with a service manager such as systemd, or your host's own.

Hosts that erase the disk on each update, such as serverless platforms, will lose your data. Run one copy only; it isn't built to run on several servers at once.

To bring existing data along, stop Worktable and copy the `data` folder too.

## Who can do what

| Role | Can do |
| --- | --- |
| Admin | Everything, including people, settings and email |
| Member | Create and edit boards and tasks, invite people |
| Viewer | Look at open boards, without changing them |
| Guest | See only the boards they are added to |

Private boards are visible only to the people on them.

## Backups

Everything is in the `data` folder: the database, uploaded files and settings, including the email password. Worktable also saves a daily copy of the database in `data/backups` and keeps the last seven. Those copies are on the same disk and don't include uploaded files, so copy the whole `data` folder somewhere else regularly, with Worktable stopped.

To restore a daily copy, stop Worktable, replace `data/worktable.db` with the copy, and start it again.

## Other settings

`.env.example` lists every option. Run `npm test` to check the app after changing its code.
