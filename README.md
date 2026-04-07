# playwright-create-github-app

Automate GitHub App creation using Playwright. Supports creating multiple apps from a single config file.

## Setup

```bash
npm install
npx playwright install chromium
```

## Usage

1. Copy the example config and fill in your values:
```bash
cp config.example.json config.json
```

2. Edit `config.json` — it's an array so you can define multiple apps:
```json
[
  {
    "orgName": "your-org",
    "appName": "YourApp-Production",
    "description": "...",
    "homepageUrl": "https://...",
    "webhookUrl": "https://...",
    "webhookSecret": "secret",
    "permissions": {
      "repository": { "contents": "read", "pull_requests": "read_write" },
      "organization": { "members": "read" }
    },
    "events": ["pull_request", "push"]
  }
]
```

3. Run:
```bash
npm run create
# or with a custom config path:
node src/create-github-app.js path/to/config.json
```

On first run, a browser opens for you to log in to GitHub. The session is saved for subsequent runs.

## Permission levels

- `read` — read-only access
- `read_write` — read and write access
- `admin` — admin access

## Config file

`config.json` is gitignored. Only `config.example.json` is committed.
