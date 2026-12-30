# Worktable

A web app for planning projects and tracking your team's tasks. It is a Next.js project that keeps its data in a Supabase (Postgres) database through Prisma, and runs on Vercel.

## Put it online

1. **Create the database.** At https://supabase.com, create a project. Choose the **Mumbai (ap-south-1)** region and a database password made of letters and numbers.
2. **Copy the connection string.** In the project, choose **Connect** and copy the **Transaction pooler** string, which uses port 6543. Put your password in place of `[YOUR-PASSWORD]`.
3. **Import the code.** Push this folder to GitHub. At https://vercel.com, choose **Add New > Project** and pick the repository. Don't deploy yet.
4. **Add the environment variables**, on the same page:

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | The string from step 2 |
   | `SETUP_CODE` | Something long that only you know |
   | `CRON_SECRET` | Any long random text |
   | `APP_TIMEZONE` | `Asia/Kolkata`, or your own time zone |

5. **Deploy.** The tables are created during the build.
6. **Create the admin account.** Open the address Vercel shows, and enter the setup code with your details.

The app runs in Mumbai (`bom1` in `vercel.json`). If your database is in another region, change that line to the [nearest Vercel region](https://vercel.com/docs/regions): every click makes several database requests, so distance is noticeable.

Every deployment, including previews, updates the tables of the database it is given. Use a second Supabase project for previews if you plan to change the table design.

## Turn on email

Until email is set up, every invitation gives you a link to copy and send yourself.

1. Sign in as an admin and open **Settings**, then **Email sending**.
2. Enter your provider's details. For Gmail: server `smtp.gmail.com`, port `587`, your full Gmail address, and an **app password**.
3. Send yourself a test email.

Gmail doesn't accept your normal password here. Turn on 2-Step Verification for the Google account, then create an app password at https://myaccount.google.com/apppasswords.

With email on, Worktable sends invitations, password resets, task assignments, mentions and due-date reminders.

## Run it on your computer

It needs [Node.js](https://nodejs.org) 22.13 or newer and a Postgres database, such as a second Supabase project.

1. Copy `.env.example` to `.env` and set `DATABASE_URL`.
2. Run `npm install` once.
3. Run `npm run dev` and open http://localhost:4300. It creates any missing tables first.

If `.env` holds the same `DATABASE_URL` as Vercel, both show the same data.

Don't run the `npm install prisma` commands from Supabase's setup page. They replace the Prisma version this project needs.

## Good to know

- **Live updates** arrive within about 5 seconds while you are working, and 20 seconds when you pause.
- **Reminders** are checked every 15 minutes while anyone has the app open, and once each morning otherwise. Vercel's free plan allows only one scheduled run a day.
- **Files** are stored in the database, up to 25 MB each. Supabase's free plan has limited database space, so keep large files elsewhere and link to them.
- **Free plans** have conditions. Vercel's is for personal, non-commercial use, and Supabase pauses free projects that go unused. Check their current terms before relying on this for a business.

## Who can do what

| Role | Can do |
| --- | --- |
| Admin | Everything, including people, settings and email |
| Member | Create and edit boards and tasks, invite people |
| Viewer | Look at open boards, without changing them |
| Guest | See only the boards they are added to |

Private boards are visible only to the people on them.

## Backups

Supabase's free plan doesn't include downloadable backups. To save a copy, install the Postgres tools and run this with the **Session pooler** string (port 5432):

```
pg_dump "YOUR-CONNECTION-STRING" --schema=public -Fc -f worktable.dump
```

The copy includes uploaded files and the saved email password, so keep it private.

## Changing the code

- `public/` holds the screens, `server/` the rules and database queries, and `app/api` connects them to Next.js.
- `prisma/schema.prisma` describes the tables. After changing it, add a migration with `npx prisma migrate dev`.
- `npm test` builds the app and checks it against a temporary Postgres that it starts itself.
