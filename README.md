# playwright-create-github-app

Automate GitHub App creation and configuration using Playwright. Supports creating/updating multiple apps from a single config file. Extracts and saves all credentials (App ID, Client ID, Client Secret, Private Key).

## Setup

```bash
npm install
npx playwright install chromium
```

## Quick Start

1. Copy the example config:

```bash
cp config.example.json config.json
```

2. Edit `config.json` with your app details (see [Config Format](#config-format))

3. Run:

```bash
npm run create
```

A browser window opens. Log in to GitHub (session is saved for future runs). The script will:
- Create the app if it doesn't exist
- Update it if it already exists (upsert mode)
- Set permissions and event subscriptions
- Generate and save Client Secret + Private Key

## Config Format

`config.json` is an array of app definitions:

```json
[
  {
    "orgName": "your-org",
    "appName": "your-app-name",
    "description": "What your app does",
    "homepageUrl": "https://github.com/your-org/your-repo",
    "webhookUrl": "https://smee.io/your-channel",
    "webhookSecret": "optional-secret",
    "permissions": {
      "repository": {
        "contents": "read",
        "pull_requests": "read_write",
        "issues": "read_write",
        "checks": "read_write",
        "metadata": "read",
        "statuses": "read_write"
      },
      "organization": {
        "members": "read"
      }
    },
    "events": [
      "pull_request",
      "push",
      "issue_comment",
      "check_run",
      "check_suite"
    ]
  }
]
```

### Permission Levels

| Config Value   | GitHub Level   |
|----------------|----------------|
| `read`         | Read-only      |
| `read_write`   | Read and write |
| `write`        | Read and write |
| `admin`        | Admin          |

### Webhook Proxy (for local development)

Install [smee-client](https://github.com/probot/smee-client) to forward GitHub webhooks to your local machine:

```bash
npm install -g smee-client
smee -u https://smee.io/your-channel -t http://localhost:3000/webhook
```

## Output

Credentials are saved per app under `credentials/{app-slug}/`:

```
credentials/
  your-app-name/
    app.json          # App ID, Client ID, Client Secret, etc.
    private-key.pem   # RSA private key for JWT auth
```

Example `app.json`:

```json
{
  "appName": "your-app-name",
  "orgName": "your-org",
  "slug": "your-app-name",
  "appId": "123456",
  "clientId": "Iv1.abc123def456",
  "clientSecret": "abc123...",
  "privateKeyFile": "private-key.pem",
  "updatedAt": "2024-01-01T00:00:00.000Z"
}
```

## Custom Config Path

```bash
node src/create-github-app.js /path/to/custom-config.json
```

## What's Gitignored

All sensitive data is excluded from version control:
- `config.json` (contains webhook secrets)
- `credentials/` (contains secrets and private keys)
- `storage-state.json` (browser session)

Only `config.example.json` is committed as a reference.
