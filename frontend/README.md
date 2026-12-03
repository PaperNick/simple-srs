# Simple SRS - Frontend

React + Vite single-page app that renders the Simple SRS UI: an endless practice mode (any dataset, e.g. the Hangul alphabet) and a spaced-repetition flow for SRS datasets.

## Stack

- **React 18** - UI
- **Vite 6** - dev server + production bundling

## Setup

```bash
npm ci
```

## Run (development)

Simple SRS can run in two modes:

- **Web mode** (default) - frontend only with bundled decks/audio and IndexedDB.
- **Server mode** - frontend against the backend API on `http://localhost:3000`.

### Web mode

```bash
npm run dev:web
```

### Server mode

```bash
npm run dev:server
```

Using the `APP_MODE` environment variable:

```bash
APP_MODE=server npm run dev
```

You can also set it in `frontend/.env` or `frontend/.env.local`:

```ini
APP_MODE=server
```

The default is `web`. Vite serves the app at http://localhost:5173 in both modes.

## Storage modes

The UI talks to one `Store` contract. Vite selects the implementation at build time:

- `src/store/http.ts` (server mode) calls the Express REST API.
- `src/store/local.ts` (web mode) calls `SrsService` with `IndexedDbStorage` and fetches decks from `src/datasets/bundled-source.ts`.

The unused adapter is not bundled. `npm run build` produces the default web build; `npm run build:server` produces the API-backed one.

## Build (production)

Default web build (static, no backend):

```bash
npm run build
```

Server build (served by the backend at http://localhost:3000):

```bash
npm run build:server
```

Preview a build locally on `:4173`:

```bash
npm run preview
npm run preview:server
```

## Tests

Vitest unit tests for the pure functions:

```bash
npm test
# or watch mode
npm run test:watch
```

## Modes

- **Practice** - endless, shuffled grinding of a dataset's items (e.g. the 40 Hangul jamo). No SRS; answer by typing the romanization. Runs until you navigate away. Shows a running tally (answered / correct / wrong / streak).
- **Lesson / Review (SRS)** - teaches new items, then reviews them on a stage-based spaced-repetition schedule. Decks must be added first (check the backend deck scripts).

Cards with no `readings` and no `meanings` are **self-graded**: instead of an input field, the card shows **Missed it** / **Got it** buttons so you decide whether you recalled it.

## Configuration

Dev server port defaults to `5173` and reads from `FRONTEND_PORT` env var. Proxies `/api` requests to `http://localhost:3000` (see `vite.config.js`). Adjust the proxy target via `BACKEND_PORT` env var.

## Keyboard shortcuts

Keyboard shortcuts are centralized in `src/shortcuts.ts` and can be rebound with Vite env vars (only `VITE_`-prefixed vars are exposed to the client). Put them in `frontend/.env`, `frontend/.env.local`, or pass them on the command line when starting Vite.

| Shortcut               | Default | Env override              |
| ---------------------- | ------- | ------------------------- |
| Play audio             | `p`     | `VITE_KEY_PLAY_AUDIO`     |
| Expand details         | `e`     | `VITE_KEY_EXPAND_DETAILS` |
| Missed it              | `1`     | `VITE_KEY_MISSED_IT`      |
| Got it                 | `2`     | `VITE_KEY_GOT_IT`         |
| Submit / Reveal / Next | `Enter` | - (not configurable)      |

Example: bind "play audio" to the space bar and "expand details" to `x`:

```ini
# frontend/.env.local
VITE_KEY_PLAY_AUDIO=space
VITE_KEY_EXPAND_DETAILS=x
```

> Keys are matched case-insensitively against `KeyboardEvent.key`, so `p`, `P`, `' '` (space), `Spacebar`, etc. all work. See `.env.example` for the available overrides.

The on-screen shortcut hints automatically reflect the configured keys.
