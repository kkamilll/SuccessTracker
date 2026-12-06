# SuccessTracker

Minimalist goal-tracking web application built with Node.js and the native SQLite module (`node:sqlite`), with zero external dependencies.

## Features

- Dual view: classic list (with collapsible yearly archives and search) and monthly calendar
- Daily scheduled goals alongside undated general goals
- Inline editing, undo on delete, progress tracking, and one-click JSON backup export
- Automatic light/dark theme and optional HTTP Basic Authentication

## Quick Start

Requires **Node.js >= 22.13**.

```bash
npm start
```

The server listens on `http://localhost:3000` by default (health check endpoint: `GET /health`).

## Configuration

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP server port |
| `HOST` | `0.0.0.0` | Network interface to bind |
| `DB_PATH` | `./goals.db` | Path to the SQLite database file |
| `APP_PASSWORD` | none | Access password (recommended for public deployments) |

## Deployment

SuccessTracker runs directly via `npm start` on any VPS or Node.js PaaS with persistent disk storage (such as Render, Railway, or Fly.io):

1. Set a strong password in `APP_PASSWORD`.
2. Point `DB_PATH` to a persistent volume path when deploying on container platforms.
3. Serve the application exclusively over HTTPS.

## License

Released under the [MIT License](LICENSE). Author: [Kamil](https://github.com/kkamilll).
