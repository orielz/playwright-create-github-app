const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const GITHUB_URL = "https://github.com";

const PERMISSION_MAP = {
  read: "read",
  read_write: "write",
  write: "write",
  admin: "admin",
};

async function loadConfig() {
  const configPath =
    process.argv[2] || path.join(__dirname, "..", "config.json");
  if (!fs.existsSync(configPath)) {
    console.error(`Config file not found: ${configPath}`);
    console.error("Copy config.example.json to config.json and fill in values");
    process.exit(1);
  }
  const raw = fs.readFileSync(configPath, "utf-8");
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function setPermission(page, category, permission, level) {
  const mappedLevel = PERMISSION_MAP[level];
  if (!mappedLevel || mappedLevel === "none") return;

  // GitHub permission selects follow pattern: integration[<category>_<permission>]
  const selectName = `integration[${category}_${permission}]`;
  const select = page.locator(`select[name="${selectName}"]`);

  if ((await select.count()) > 0) {
    await select.selectOption(mappedLevel);
    console.log(`  Set ${category}.${permission} = ${mappedLevel}`);
    // Wait for any dynamic content to load after permission change
    await page.waitForTimeout(500);
  } else {
    console.warn(`  Warning: Permission select not found: ${selectName}`);
  }
}

async function createApp(page, config) {
  const {
    orgName,
    appName,
    description,
    homepageUrl,
    webhookUrl,
    webhookSecret,
    permissions,
    events,
  } = config;

  console.log(`\nCreating GitHub App: ${appName} under ${orgName}`);

  // Navigate to new app page
  const newAppUrl = `${GITHUB_URL}/organizations/${orgName}/settings/apps/new`;
  await page.goto(newAppUrl, { waitUntil: "networkidle" });

  // Check if we're on the right page
  if (page.url().includes("/login")) {
    console.error("Not logged in. Please log in to GitHub first.");
    console.error("Run with: GITHUB_SESSION=true to use saved session");
    process.exit(1);
  }

  // Fill basic info
  await page.fill('input[name="integration[name]"]', appName);
  console.log(`  Name: ${appName}`);

  if (description) {
    await page.fill(
      'textarea[name="integration[description]"]',
      description
    );
    console.log(`  Description: ${description}`);
  }

  if (homepageUrl) {
    await page.fill(
      'input[name="integration[url]"]',
      homepageUrl
    );
    console.log(`  Homepage: ${homepageUrl}`);
  }

  // Webhook configuration
  if (webhookUrl) {
    await page.fill(
      'input[name="integration[webhook_url]"]',
      webhookUrl
    );
    console.log(`  Webhook URL: ${webhookUrl}`);

    if (webhookSecret) {
      await page.fill(
        'input[name="integration[webhook_secret]"]',
        webhookSecret
      );
      console.log(`  Webhook secret: ***`);
    }
  } else {
    // Disable webhook if no URL provided
    const webhookCheckbox = page.locator(
      'input[name="integration[webhook_active]"]'
    );
    if ((await webhookCheckbox.count()) > 0 && (await webhookCheckbox.isChecked())) {
      await webhookCheckbox.uncheck();
      console.log(`  Webhook: disabled`);
    }
  }

  // Set permissions
  if (permissions?.repository) {
    console.log("  Setting repository permissions...");
    for (const [perm, level] of Object.entries(permissions.repository)) {
      await setPermission(page, "repository", perm, level);
    }
  }

  if (permissions?.organization) {
    console.log("  Setting organization permissions...");
    for (const [perm, level] of Object.entries(permissions.organization)) {
      await setPermission(page, "organization", perm, level);
    }
  }

  if (permissions?.account) {
    console.log("  Setting account permissions...");
    for (const [perm, level] of Object.entries(permissions.account)) {
      await setPermission(page, "account", perm, level);
    }
  }

  // Subscribe to events
  if (events?.length) {
    console.log("  Subscribing to events...");
    for (const event of events) {
      const checkbox = page.locator(
        `input[name="integration[events][]"][value="${event}"]`
      );
      if ((await checkbox.count()) > 0) {
        if (!(await checkbox.isChecked())) {
          await checkbox.check();
        }
        console.log(`    Subscribed: ${event}`);
      } else {
        console.warn(`    Warning: Event checkbox not found: ${event}`);
      }
    }
  }

  // Set to "Any account" installation
  const anyAccountRadio = page.locator(
    'input[name="integration[public]"][value="true"]'
  );
  if ((await anyAccountRadio.count()) > 0) {
    await anyAccountRadio.check();
    console.log("  Installation: Any account");
  }

  // Submit
  await page.click('button[type="submit"]');
  await page.waitForNavigation({ waitUntil: "networkidle" });

  // Extract app ID from URL
  const currentUrl = page.url();
  console.log(`  Created! URL: ${currentUrl}`);

  // Check for errors
  const errorBanner = page.locator(".flash-error");
  if ((await errorBanner.count()) > 0) {
    const errorText = await errorBanner.textContent();
    console.error(`  Error: ${errorText.trim()}`);
    return { success: false, appName, error: errorText.trim() };
  }

  return { success: true, appName, url: currentUrl };
}

async function main() {
  const configs = await loadConfig();
  console.log(`Found ${configs.length} app(s) to create`);

  const storageStatePath = path.join(__dirname, "..", "storage-state.json");
  const hasSession = fs.existsSync(storageStatePath);

  const browser = await chromium.launch({
    headless: false,
    slowMo: 100,
  });

  const context = await browser.newContext(
    hasSession ? { storageState: storageStatePath } : {}
  );
  const page = await context.newPage();

  // If no saved session, navigate to login and wait
  if (!hasSession) {
    console.log("No saved session found. Please log in to GitHub...");
    await page.goto(`${GITHUB_URL}/login`, { waitUntil: "networkidle" });
    // Wait for user to log in manually
    await page.waitForURL("**/github.com/**", {
      timeout: 120000,
      waitUntil: "networkidle",
    });
    // Ensure we're past the login page
    while (page.url().includes("/login") || page.url().includes("/session")) {
      await page.waitForTimeout(2000);
    }
    // Save session for reuse
    await context.storageState({ path: storageStatePath });
    console.log("Session saved for future runs");
  }

  const results = [];
  for (const config of configs) {
    try {
      const result = await createApp(page, config);
      results.push(result);
    } catch (err) {
      console.error(`Failed to create ${config.appName}: ${err.message}`);
      results.push({
        success: false,
        appName: config.appName,
        error: err.message,
      });
    }
  }

  await browser.close();

  // Summary
  console.log("\n--- Summary ---");
  for (const r of results) {
    const status = r.success ? "OK" : "FAILED";
    console.log(`  [${status}] ${r.appName} ${r.url || r.error || ""}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
