# EduMesh AI

EduMesh AI is a demonstration of a trusted multi-agent network for K-12 education. The deployed app is a Next.js dashboard and API with PostgreSQL persistence, deterministic output verification, optional Groq enrichment, and Ed25519 security demonstrations.

The Next.js app contains both the frontend and API; no separate Python backend is required to run or deploy it. The legacy Python code is not part of the deployed runtime.

## Run locally

Requirements: Node.js 20+ and a PostgreSQL database.

1. Create `frontend/.env.local` with your PostgreSQL connection string and local admin details:

   ```dotenv
   DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require
   JWT_SECRET_KEY=replace-with-a-random-secret-at-least-32-bytes-long
   ADMIN_EMAIL=admin@edumesh.local
   ADMIN_PASSWORD=Admin123!
   GROQ_API_KEY=
   GROQ_MODEL=openai/gpt-oss-120b
   ```

   Use your database provider's connection string for `DATABASE_URL`. Groq is optional; without `GROQ_API_KEY`, deterministic demo output is used.

2. Install dependencies and start the app:

   ```powershell
   Set-Location .\frontend
   npm ci
   npm run dev
   ```

3. Open `http://localhost:3000`. The home page is the admin sign-in/dashboard. For the local credentials above, sign in with:

   - Email: `admin@edumesh.local`
   - Password: `Admin123!`

The database schema and synthetic demo data are initialized automatically on the first API request. For an empty production database, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first request. Never use the development password in production. For an existing database, setting `ADMIN_EMAIL` and `ADMIN_PASSWORD` updates that admin account's password.

## Deploy to Vercel

1. Import the repository into Vercel and set **Root Directory** to `frontend`.
2. Configure these environment variables in the Vercel project:
   - `DATABASE_URL`: a PostgreSQL connection string (use the SSL option required by your provider).
   - `JWT_SECRET_KEY`: a random secret of at least 32 bytes.
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD`: your initial administrator credentials.
   - `GROQ_API_KEY` and `GROQ_MODEL` (optional).
3. Deploy. Vercel builds and serves the Next.js UI and API together.

A persistent PostgreSQL database is still required; it is configured as a service rather than deployed with the Next.js app. No Python service is needed.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `JWT_SECRET_KEY` | Yes in production | Signs admin access tokens; use at least 32 bytes |
| `ADMIN_EMAIL` | First production startup | Initial admin email |
| `ADMIN_PASSWORD` | First production startup | Initial admin password; also updates the matching admin on an existing database |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | No | Token lifetime; defaults to 30 minutes |
| `GROQ_API_KEY` | No | Enables Groq-generated enrichment |
| `GROQ_MODEL` | No | Groq model; defaults to `openai/gpt-oss-120b` |

Keep `.env.local` and production credentials private; do not commit secrets. Use only synthetic student data and do not enter personally identifiable student information.

## Demo workflow

1. Sign in as the admin and review or edit the synthetic assessment scores.
2. Create and run an assessment task. The API discovers eligible agents, calculates and verifies classroom metrics, creates a lesson plan, and drafts parent updates.
3. Review the results. Parent updates remain drafts until approved by an admin.
4. Use **Agents** to manage agents, **Trust** for reputation and reviews, and **Security** for the security demonstrations.

Groq-generated text is optional enrichment and is not treated as verified assessment data. The deterministic calculations remain the source of verified metrics.

## API

The API is served by the same Next.js deployment under `/api/v1`; the health endpoint is `/health`.

- Authentication: `/auth/register`, `/auth/login`, `/auth/me`
- Agents and discovery: `/agents`, `/agents/register`, `/discovery/search`
- Assessment data: `GET/PUT /tasks/sample-data`
- Tasks: `/tasks`, `/tasks/{task_id}`, `/tasks/{task_id}/start`, `/tasks/{task_id}/approve`
- Dashboard: `/dashboard/overview`, `/dashboard/agents`, `/dashboard/tasks`, `/dashboard/security`
- Security demos: `/security/demo/impersonation`, `/security/demo/fake-review`, `/security/demo/bad-work`

Registration is closed after the initial admin is created. Authenticated API requests require a bearer token.

## Checks

```powershell
Set-Location .\frontend
npm run typecheck
npm run build
```
