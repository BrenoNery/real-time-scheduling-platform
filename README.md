# Real-Time Scheduling Platform

[![CI](https://github.com/BrenoNery/real-time-scheduling-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/BrenoNery/real-time-scheduling-platform/actions/workflows/ci.yml)

A portfolio-grade, production-oriented scheduling platform built with TypeScript. The system demonstrates real-world engineering challenges: **Server-Side Rendering (SSR)**, **PostgreSQL concurrency control**, and **asynchronous background job processing**.

---

## Overview

This platform allows service providers to manage time slots and lets clients book appointments in real time. Two users attempting to book the same slot simultaneously must never succeed — concurrency is enforced at the database layer, not only in application logic.

### Core Capabilities

| Capability                   | Description                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------- |
| **Booking Dashboard**        | SSR-powered management UI built with Next.js App Router and Server Components |
| **Concurrency-Safe Booking** | PostgreSQL row-level locking (`SELECT … FOR UPDATE`) and advisory locks       |
| **Async Notifications**      | BullMQ + Redis queue for confirmation emails without blocking the API         |
| **Relational Data Model**    | PostgreSQL managed through Prisma ORM                                         |

---

## Tech Stack

| Layer              | Technology                                            | Rationale                                                                                           |
| ------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Frontend**       | Next.js 15 (App Router), TailwindCSS, shadcn/ui       | SSR/Server Components, modern React patterns, accessible UI primitives                              |
| **Backend**        | Node.js + TypeScript + **Fastify**                    | High-performance HTTP server with first-class TypeScript support and a lightweight plugin ecosystem |
| **Database**       | PostgreSQL 16 + Prisma ORM                            | ACID transactions, native locking primitives, type-safe queries                                     |
| **Queue**          | BullMQ + Redis 7                                      | Reliable background job processing with retries and observability                                   |
| **Infrastructure** | Docker Compose (Mailpit) + DBngin (PostgreSQL, Redis) | Native DB services for daily dev; Docker only where needed                                          |

> **Why Fastify over NestJS?** Fastify offers lower overhead and explicit control over request lifecycle — ideal for demonstrating transaction boundaries and locking semantics. NestJS remains a viable alternative if the project grows into a modular monolith.

---

## Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["Client Browser"]
        UI["Next.js App Router<br/>(React Server Components)"]
    end

    subgraph Frontend["Frontend — Next.js :3000"]
        SC["Server Components<br/>(SSR Data Fetching)"]
        SA["Server Actions<br/>(Mutations)"]
    end

    subgraph Backend["Backend — Fastify API :3333"]
        Routes["REST Routes"]
        BookingSvc["Booking Service"]
        LockMgr["Lock Manager<br/>(FOR UPDATE / Advisory)"]
        QueueProd["Queue Producer"]
    end

    subgraph Data["Data Layer"]
        PG[("PostgreSQL 16<br/>Prisma ORM")]
        Redis[("Redis 7<br/>BullMQ Broker")]
    end

    subgraph Workers["Background Workers"]
        BullWorker["BullMQ Worker"]
        Mailer["Email Service<br/>(Nodemailer / Resend)"]
    end

    UI --> SC
    UI --> SA
    SC -->|"Direct DB read<br/>(Server Component)"| PG
    SA -->|"HTTP POST /api/bookings"| Routes
    Routes --> BookingSvc
    BookingSvc --> LockMgr
    LockMgr -->|"Transaction + Lock"| PG
    BookingSvc --> QueueProd
    QueueProd -->|"Enqueue job"| Redis
    Redis --> BullWorker
    BullWorker --> Mailer
    Mailer -->|"SMTP / API"| Client

    style PG fill:#336791,color:#fff
    style Redis fill:#DC382D,color:#fff
    style Frontend fill:#000,color:#fff
    style Backend fill:#68A063,color:#fff
```

For a deeper breakdown of modules, data flow, and locking strategy, see [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## Project Structure (Planned)

```
real-time-scheduling-platform/
├── apps/
│   ├── web/                  # Next.js frontend (App Router)
│   └── api/                  # Fastify backend
├── packages/
│   ├── database/             # Prisma schema, migrations, client
│   └── shared/               # Shared types, validators (Zod)
├── docker/
│   └── docker-compose.yml    # Mailpit (default); optional full profile for CI
├── README.md
├── ARCHITECTURE.md
└── .cursor/
    └── skills/
        └── next-task/        # "What's the next task?" copilot skill
```

---

## How to Run

> **Note:** Confirmation emails are delivered by the API worker (`npm run worker:dev --workspace=@repo/api`). Start Mailpit, Redis, the API, and the worker, then `POST /bookings` — the message should appear at http://localhost:8025.

### Prerequisites

- [Node.js](https://nodejs.org/) ≥ 20 with **npm** ≥ 10 (included with Node.js)
- [DBngin](https://dbngin.com/) with **PostgreSQL** and **Redis** instances running
- [Docker](https://docs.docker.com/get-docker/) ≥ 24 (Mailpit only)

#### Package manager: npm vs pnpm

**npm and pnpm are not the same tool.** Both manage dependencies, but this project uses **npm workspaces** (built into npm 7+) as the default — no extra install required if you already have Node.js.

|                       | npm (default)                       | pnpm (optional)               |
| --------------------- | ----------------------------------- | ----------------------------- |
| Install               | Included with Node.js               | `brew install pnpm`           |
| Monorepo support      | npm workspaces                      | pnpm workspaces               |
| Install deps          | `npm install`                       | `pnpm install`                |
| Run script in package | `npm run dev --workspace=@repo/api` | `pnpm --filter @repo/api dev` |

pnpm is faster and more disk-efficient in large monorepos, but **you do not need to install it** unless you prefer it. All documentation uses npm commands.

### 1. Clone and configure environment

```bash
git clone https://github.com/BrenoNery/real-time-scheduling-platform.git
cd real-time-scheduling-platform
cp .env.example .env
```

Update `.env` with your DBngin connection strings:

```bash
# .env.example (adjust ports/names to match your DBngin setup)
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/scheduling_platform"
REDIS_URL="redis://localhost:6379"
SMTP_HOST="localhost"
SMTP_PORT="1025"
JWT_SECRET="local-dev-jwt-secret-change-me" # required: the API signs tokens, the web verifies them
BOOKING_RATE_LIMIT_MAX="10"      # optional: POST /bookings per client per window (default 10)
BOOKING_RATE_LIMIT_WINDOW="60000" # optional: window in milliseconds (default 60000 = 1 minute)
WEB_ORIGIN="http://localhost:3000" # optional: the only origin allowed by CORS (default http://localhost:3000)
```

`POST /bookings` is rate limited per authenticated client (in memory, per API process). Beyond the limit it returns `429` with the usual error envelope and code `RATE_LIMITED`; health, slot reads and the provider dashboard reads are not limited. Invalid limit values stop the API at startup.

CORS only allows the web origin in `WEB_ORIGIN` (one `http(s)` origin without path, never `*`; the API refuses to start otherwise). Other browser origins get no `Access-Control-Allow-Origin` header, credentials are not enabled, and requests without an `Origin` header (the Next.js server, curl) work as before.

### 2. Start infrastructure services

**DBngin (PostgreSQL + Redis)** — start both instances in the DBngin app before running the application.

**Mailpit (Docker)** — email capture for development:

```bash
docker compose -f docker/docker-compose.yml up -d mailpit
```

> **Port conflict:** If Mailpit is already running on `localhost:1025` / `8025` (e.g. from another Docker stack), configure `SMTP_HOST` and `SMTP_PORT` in `.env` to match that instance and skip `docker compose ... mailpit` to avoid binding errors.

| Service    | Source | URL                     | Purpose                   |
| ---------- | ------ | ----------------------- | ------------------------- |
| PostgreSQL | DBngin | `localhost:5432`        | Primary database          |
| Redis      | DBngin | `localhost:6379`        | BullMQ broker             |
| Mailpit    | Docker | `http://localhost:8025` | Local email capture (dev) |

> **Alternative:** To run PostgreSQL and Redis via Docker instead of DBngin (e.g. CI or contributors without DBngin), use the optional `full` profile: `docker compose -f docker/docker-compose.yml --profile full up -d`

### 3. Run database migrations

```bash
npm run db:migrate --workspace=@repo/database
npm run db:seed --workspace=@repo/database
```

The seed creates demo users that can log in through `POST /auth/login` with the password `demo-password`: `provider@demo.local` (Provider), `client1@demo.local` and `client2@demo.local` (Clients). Providers sign in at `/login` to open `/dashboard`; clients log in or register (`POST /auth/register`) on `/book`, and can also sign in at `/login` to open `/my-bookings`.

### 4. Start application services

```bash
# Terminal 1 — API
npm run dev --workspace=@repo/api

# Terminal 2 — Web
npm run dev --workspace=@repo/web

# Terminal 3 — Background worker
npm run worker:dev --workspace=@repo/api
```

### 5. Access the application

| Service             | URL                          |
| ------------------- | ---------------------------- |
| Web (Dashboard)     | http://localhost:3000        |
| API (Health)        | http://localhost:3333/health |
| Mailpit (Dev inbox) | http://localhost:8025        |

### Full stack via Docker Compose (CI / alternative setup)

```bash
docker compose -f docker/docker-compose.yml --profile full up --build
```

---

## Engineering Decisions

### 1. Monorepo with npm workspaces

A single repository with `apps/` and `packages/` keeps the Prisma client, shared Zod schemas, and TypeScript types in sync between frontend and backend without publishing internal packages. **npm workspaces** is used by default (no extra tooling required); pnpm remains a supported alternative.

### 2. SSR via Next.js Server Components

The booking dashboard loads data directly from PostgreSQL inside Server Components — no client-side fetch waterfall, no loading spinners for initial paint. Mutations use Server Actions that delegate to the Fastify API, preserving a clear separation between read (SSR) and write (API) paths.

### 3. PostgreSQL-native concurrency control

Application-level checks (`if slot.available`) are insufficient under concurrent load. The booking flow wraps slot selection in a database transaction and acquires a row-level lock (`SELECT … FOR UPDATE`) before updating availability. Bulk slot generation has no single row to lock, so `POST /slots/generate` serializes on a transaction-scoped advisory lock (`pg_advisory_xact_lock`) keyed by service and UTC date, which keeps parallel requests from creating duplicate slots. A GiST exclusion constraint (`time_slots_no_overlap`) rejects overlapping inserts if a writer bypasses that lock. The generate endpoint returns `{ created, slots }` so callers can tell new `AVAILABLE` rows apart from `BOOKED`/`BLOCKED` slots already in the window.

### 4. BullMQ for notification decoupling

Email delivery is slow and unreliable compared to HTTP. Enqueuing a confirmation job after a successful booking keeps API response times under 200 ms while BullMQ handles retries, dead-letter queues, and worker scaling independently.

### 5. Fastify as the API layer

Fastify's schema-based validation (via `@fastify/type-provider-typebox` or Zod) and hook system make it straightforward to enforce transaction boundaries per route. Its performance profile is well-suited for a portfolio project that needs to demonstrate low-latency booking under contention.

### 6. Hybrid local infrastructure (DBngin + Docker)

PostgreSQL and Redis run natively via **DBngin** for fast startup and easy inspection during daily development. Only **Mailpit** runs in Docker, since it has no native macOS equivalent and is lightweight to containerize. A Docker Compose `full` profile remains available for CI pipelines and contributors who prefer an all-container setup.

---

## Development Workflow

### Continuous Integration

GitHub Actions runs on every push to `main` and on pull requests ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)):

| Job                    | Command(s)                                                                                               | Notes                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **lint**               | `npm run lint`, `npm run format:check`                                                                   | ESLint + Prettier                          |
| **type-check**         | `npm run db:generate`, build `@repo/database` + `@repo/shared`, `npm run typecheck`                      | Prisma client + compiled workspace types   |
| **test (unit)**        | `npm run test`                                                                                           | No Postgres required                       |
| **test (integration)** | Docker service containers (PostgreSQL 16 + Redis 7), `prisma migrate deploy`, `npm run test:integration` | Same credentials as Compose `full` profile |
| **build**              | generate + build packages, `npm run build`                                                               | `@repo/web` and `@repo/api`                |

Locally: `npm run test` for unit tests; `npm run test:integration --workspace=@repo/api` with a migrated database for integration tests.

### Project Management (Linear)

All development tasks are tracked as Issues in the Linear project **[Real-Time Scheduling Platform](https://linear.app/breno-nery/project/real-time-scheduling-platform-8335a3f3ee49)**. Issues are categorized by context prefix:

| Prefix       | Domain                                    |
| ------------ | ----------------------------------------- |
| `[DevOps]`   | Docker, CI/CD, environment configuration  |
| `[Backend]`  | Fastify API, Prisma, BullMQ workers       |
| `[Frontend]` | Next.js pages, components, Server Actions |
| `[Database]` | Schema design, migrations, seed data      |
| `[Docs]`     | Documentation and project tooling         |

### "What's the next task?" Copilot

Ask exactly **"Qual a próxima tarefa?"** or **"What's the next task?"** in Cursor to trigger the project management copilot skill. It cross-references implemented code, documentation, and Linear issue status to recommend the next priority task with a ready-to-use implementation prompt.

---

## Initial Roadmap Issues

The following Issues are planned for creation in Linear upon documentation approval. See [ARCHITECTURE.md — Initial Linear Issues](./ARCHITECTURE.md#initial-linear-issues) for full descriptions and acceptance criteria.

| Priority  | Issue                                | Context      |
| --------- | ------------------------------------ | ------------ |
| 🔴 Urgent | Monorepo scaffolding & tooling setup | `[DevOps]`   |
| 🔴 Urgent | Docker Compose infrastructure        | `[DevOps]`   |
| 🔴 Urgent | Prisma schema & initial migration    | `[Database]` |
| 🟠 High   | Fastify API bootstrap & health check | `[Backend]`  |
| 🟠 High   | PostgreSQL locking proof-of-concept  | `[Backend]`  |
| 🟠 High   | Next.js App Router bootstrap         | `[Frontend]` |
| 🟠 High   | Booking dashboard (SSR)              | `[Frontend]` |
| 🟡 Medium | BullMQ queue & email worker          | `[Backend]`  |
| 🟡 Medium | Booking API endpoints (CRUD)         | `[Backend]`  |
| 🟡 Medium | Server Actions integration           | `[Frontend]` |
| 🟢 Low    | Seed data & demo scenarios           | `[Database]` |
| 🟢 Low    | CI pipeline (lint, test, build)      | `[DevOps]`   |

Phases 1–7 of that roadmap are **complete**, including Phase 7 — Ownership & Client Self-Service (BRE-108, BRE-109, BRE-110, BRE-111).

The active milestone is **Phase 8 — Provider Schedule Management**:

| Priority  | Issue                                                     | Context      | Linear  |
| --------- | --------------------------------------------------------- | ------------ | ------- |
| 🟠 High   | Reject bookings on slots that have already started        | `[Backend]`  | BRE-127 |
| 🟠 High   | Provider services API: list, create and edit own services | `[Backend]`  | BRE-129 |
| 🟡 Medium | Document Phase 8 as the active roadmap                    | `[Docs]`     | BRE-128 |
| 🟡 Medium | Analyze showing times in the user's local timezone        | `[Docs]`     | BRE-130 |
| 🟡 Medium | Dashboard services page                                   | `[Frontend]` | BRE-131 |
| 🟡 Medium | Dashboard slots page: generate, block and unblock         | `[Frontend]` | BRE-132 |

BRE-127 and BRE-129 are implemented. The agreed order is BRE-127 → BRE-128 → BRE-129 → BRE-131 → BRE-130 → BRE-132. Deleting services, `COMPLETED` transitions, reminder jobs, password reset, attempt limits on login and registration, production deploy, SMS, and webhooks are not part of this phase.

Planned next (issues not created yet, except BRE-81):

- **Phase 9 — Booking Lifecycle:** `COMPLETED` transitions and `REMINDER` emails, with scheduled work in the BullMQ worker.
- **Phase 10 — Production Readiness:** password reset by email, attempt limits on login and registration, production deploy, and BRE-81.

BRE-81 (removing the `deepmerge-ts` override) no longer waits for a release: `@prisma/config` 7.10.1 depends on `deepmerge-ts` 8.0.2, but the project is on Prisma 6.19.3, so removing the override needs a major Prisma upgrade.

---

## License

MIT
