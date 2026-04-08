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
    console.error(
      "Copy config.example.json to config.json and fill in values"
    );
    process.exit(1);
  }
  const raw = fs.readFileSync(configPath, "utf-8");
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function setPermission(page, resourceParent, permission, level) {
  const mappedLevel = PERMISSION_MAP[level];
  if (!mappedLevel || mappedLevel === "none") return;

  // Step 1: Expand category and click the trigger — all via JS
  const step1 = await page.evaluate(
    ({ parent, perm, lvl }) => {
      // Expand category section
      const section = document.querySelector(
        `section[aria-label="${parent}-permissions"]`
      );
      if (!section) return { error: "section not found" };

      // Open the top-level details
      const topDetails = section.querySelector("details");
      if (topDetails && !topDetails.open) {
        topDetails.querySelector("summary").click();
      }

      // Find the option button
      const optBtn = section.querySelector(
        `button[data-permission="${lvl}"][data-resource="${perm}"][data-resource-parent="${parent}"]`
      );
      if (!optBtn) return { error: `option button not found: ${parent}.${perm}=${lvl}` };

      // Walk up to find the trigger button
      let el = optBtn.parentElement;
      let trigger = null;
      while (el && el !== section) {
        trigger = el.querySelector(':scope > button[aria-haspopup]') ||
                  el.querySelector(':scope > * > button[aria-haspopup]');
        if (trigger) break;
        // Also check if el itself is an action-menu
        if (el.tagName === 'ACTION-MENU') {
          trigger = el.querySelector('button[aria-haspopup]');
          if (trigger) break;
        }
        el = el.parentElement;
      }

      if (!trigger) return { error: `trigger not found for ${perm}` };

      // Click the trigger
      trigger.click();
      return { success: true };
    },
    { parent: resourceParent, perm: permission, lvl: mappedLevel }
  );

  if (step1.error) {
    console.warn(`    Warning: ${step1.error}`);
    return;
  }

  await page.waitForTimeout(500);

  // Step 2: Click the option button via Playwright (should be visible now)
  const optionBtn = page.locator(
    `button[data-permission="${mappedLevel}"][data-resource="${permission}"][data-resource-parent="${resourceParent}"]`
  );

  try {
    await optionBtn.click({ timeout: 5000 });
  } catch {
    // Fallback: click via JS
    await page.evaluate(
      ({ parent, perm, lvl }) => {
        const btn = document.querySelector(
          `button[data-permission="${lvl}"][data-resource="${perm}"][data-resource-parent="${parent}"]`
        );
        if (btn) btn.click();
      },
      { parent: resourceParent, perm: permission, lvl: mappedLevel }
    );
  }

  await page.waitForTimeout(400);
  console.log(`    ${permission} = ${mappedLevel}`);
}

async function applyPermissions(page, permissions) {
  console.log("  Setting permissions...");
  for (const [category, perms] of Object.entries(permissions)) {
    for (const [perm, level] of Object.entries(perms)) {
      await setPermission(page, category, perm, level);
    }
  }
}

async function applyEvents(page, events) {
  if (!events?.length) return;
  console.log("  Subscribing to events...");
  for (const event of events) {
    const checkbox = page.locator(
      `input[name="integration[default_events][]"][value="${event}"]`
    );
    if ((await checkbox.count()) > 0) {
      await checkbox.evaluate((el) => {
        el.checked = true;
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      console.log(`    Subscribed: ${event}`);
    } else {
      console.warn(`    Warning: Event not found: ${event}`);
    }
  }
}

function getAppSlug(appName) {
  return appName.toLowerCase().replace(/\s+/g, "-");
}

async function waitForAuth(page, context, targetUrl, storageStatePath) {
  await page.goto(targetUrl, { waitUntil: "load", timeout: 60000 });

  const isAuthPage = () => {
    const url = page.url();
    return (
      url.includes("/login") ||
      url.includes("/session") ||
      url.includes("/sessions/") ||
      url.includes("/password") ||
      url.includes("accounts.google.com") ||
      !url.includes("github.com")
    );
  };

  if (isAuthPage()) {
    console.log(
      "Authentication required. Please complete login/2FA in the browser..."
    );
    const loginTimeout = Date.now() + 10 * 60 * 1000;
    while (isAuthPage()) {
      if (Date.now() > loginTimeout) {
        throw new Error("Login timed out after 10 minutes");
      }
      await page.waitForTimeout(2000);
    }
    await page.waitForLoadState("load");
    await page.waitForTimeout(2000);
  }

  await context.storageState({ path: storageStatePath });
  console.log("Session verified and saved");
}

async function fillBasicInfo(page, config) {
  const { appName, description, homepageUrl } = config;

  await page.fill('input[name="integration[name]"]', appName);
  console.log(`  Name: ${appName}`);

  if (description) {
    await page.fill('textarea[name="integration[description]"]', description);
    console.log(`  Description: ${description}`);
  }

  if (homepageUrl) {
    await page.fill('input[name="integration[url]"]', homepageUrl);
    console.log(`  Homepage: ${homepageUrl}`);
  }
}

async function fillWebhook(page, config) {
  const { webhookUrl, webhookSecret } = config;

  if (webhookUrl) {
    await page.fill(
      'input[name="integration[hook_attributes][url]"]',
      webhookUrl
    );
    console.log(`  Webhook URL: ${webhookUrl}`);

    if (webhookSecret) {
      await page.fill(
        'input[name="integration[hook_attributes][secret]"]',
        webhookSecret
      );
      console.log(`  Webhook secret: ***`);
    }
  } else {
    const webhookCheckbox = page.getByRole("checkbox", { name: "Active" });
    if (
      (await webhookCheckbox.count()) > 0 &&
      (await webhookCheckbox.isChecked())
    ) {
      await webhookCheckbox.uncheck();
      console.log(`  Webhook: disabled`);
    }
  }
}

async function extractAppDetails(page) {
  return await page.evaluate(() => {
    const text = document.body.innerText;
    const appIdMatch = text.match(/App ID[:\s]*(\d+)/);
    // Client ID is like "Iv1.abc123..." or "Iv23_abc123..."
    const clientIdMatch = text.match(/Client ID[:\s]*(Iv[\w._]+)/);
    return {
      appId: appIdMatch?.[1] || null,
      clientId: clientIdMatch?.[1] || null,
    };
  });
}

async function generateClientSecret(page) {
  // The "Generate a new client secret" is a form submit input
  const btn = page.locator(
    'xpath=/html/body/div[1]/div[6]/main/div/div/div[2]/div[3]/div[1]/div/form/input[1]'
  );
  if ((await btn.count()) === 0) {
    // Fallback: find by value attribute
    const fallback = page.locator('input[type="submit"][value*="Generate a new client secret"]');
    if ((await fallback.count()) > 0) {
      await fallback.click();
    } else {
      console.warn("    Warning: Generate client secret button not found");
      return null;
    }
  } else {
    await btn.click();
  }

  await page.waitForTimeout(5000);

  // The secret is shown once — grab it
  const secret = await page.evaluate(() => {
    // Look for code/mono elements with hex-like content
    const codeEls = document.querySelectorAll("code, .text-mono, .flash-body code, #new-oauth-token");
    for (const el of codeEls) {
      const t = el.textContent.trim();
      if (t.length > 20 && /^[a-f0-9]+$/i.test(t)) return t;
    }
    // Check for readonly input
    const input = document.querySelector('input[name*="client_secret"], input.form-control[readonly]');
    if (input && input.value) return input.value;
    // Check for any element that appeared with a long hex string
    const allMono = document.querySelectorAll('[class*="mono"], [class*="token"], dd code');
    for (const el of allMono) {
      const t = el.textContent.trim();
      if (t.length > 20) return t;
    }
    return null;
  });
  return secret;
}

async function generatePrivateKey(page, appName, outputDir) {
  const credDir = getCredentialsDir(outputDir, appName);

  // The "Generate a private key" is a form submit input
  const btn = page.locator(
    'xpath=/html/body/div[1]/div[6]/main/div/div/div[2]/div[7]/div/div/div[3]/form/input[1]'
  );
  const fallback = page.locator('input[type="submit"][value*="Generate a private key"]');

  const target = (await btn.count()) > 0 ? btn : ((await fallback.count()) > 0 ? fallback : null);

  if (!target) {
    console.warn("    Warning: Generate private key button not found");
    return null;
  }

  // Set up download listener before clicking
  const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
  await target.click();

  try {
    const download = await downloadPromise;
    const keyFileName = "private-key.pem";
    const keyPath = path.join(credDir, keyFileName);
    await download.saveAs(keyPath);
    console.log(`    Private key saved: ${keyPath}`);
    return keyFileName;
  } catch {
    console.warn("    Warning: Could not download private key");
    return null;
  }
}

function getCredentialsDir(outputDir, appName) {
  const slug = getAppSlug(appName);
  const dir = path.join(outputDir, "credentials", slug);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

async function saveAppDetails(config, details, outputDir) {
  const credDir = getCredentialsDir(outputDir, config.appName);
  const outputFile = path.join(credDir, "app.json");

  const entry = {
    appName: config.appName,
    orgName: config.orgName,
    slug: getAppSlug(config.appName),
    ...details,
    updatedAt: new Date().toISOString(),
  };

  // Merge with existing if present
  let existing = {};
  if (fs.existsSync(outputFile)) {
    existing = JSON.parse(fs.readFileSync(outputFile, "utf-8"));
  }

  const merged = { ...existing, ...entry };
  fs.writeFileSync(outputFile, JSON.stringify(merged, null, 2));
  console.log(`  App details saved to ${outputFile}`);
}

async function createApp(page, config, outputDir) {
  const { orgName, appName, permissions, events } = config;

  console.log(`  Creating GitHub App: ${appName} under ${orgName}`);

  if (!page.url().includes("/settings/apps/new")) {
    await page.goto(
      `${GITHUB_URL}/organizations/${orgName}/settings/apps/new`,
      { waitUntil: "load", timeout: 60000 }
    );
  }

  // Handle sudo/re-auth
  const isOnAuthPage = () => {
    const url = page.url();
    return (
      url.includes("/login") ||
      url.includes("/session") ||
      url.includes("/password") ||
      url.includes("accounts.google.com") ||
      !url.includes("github.com")
    );
  };

  if (isOnAuthPage()) {
    console.log(
      "  Re-authentication required. Please complete it in the browser..."
    );
    const authTimeout = Date.now() + 5 * 60 * 1000;
    while (isOnAuthPage()) {
      if (Date.now() > authTimeout) {
        throw new Error("Re-authentication timed out");
      }
      await page.waitForTimeout(2000);
    }
    await page.waitForLoadState("load");
  }

  await fillBasicInfo(page, config);
  await fillWebhook(page, config);

  if (permissions) {
    await applyPermissions(page, permissions);
  }

  if (events) {
    await applyEvents(page, events);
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
  const submitBtn = page.locator("input.js-integration-submit");
  await submitBtn.click();

  // Wait for navigation
  await page.waitForURL((url) => !url.href.includes("/apps/new"), {
    timeout: 60000,
  });
  await page.waitForLoadState("load");
  await page.waitForTimeout(2000);

  const currentUrl = page.url();

  // Check for visible error banner
  const errorText = await page.evaluate(() => {
    const banner = document.querySelector(
      ".Banner--error.Banner--full, .flash-full.flash-error"
    );
    if (banner && banner.offsetParent !== null) {
      return banner.textContent.trim();
    }
    return null;
  });

  if (errorText) {
    console.error(`  Error: ${errorText}`);
    return { success: false, appName, error: errorText };
  }

  if (currentUrl.includes("/apps/new")) {
    return {
      success: false,
      appName,
      error: "Form submission did not navigate away",
    };
  }

  console.log(`  Created! URL: ${currentUrl}`);

  // Extract app details from the settings page
  const details = await extractAppDetails(page);
  console.log(`  App ID: ${details.appId}, Client ID: ${details.clientId}`);

  // Generate client secret
  const clientSecret = await generateClientSecret(page);
  if (clientSecret) {
    details.clientSecret = clientSecret;
    console.log(`  Client secret generated`);
  }

  // Generate and download private key
  const keyFile = await generatePrivateKey(page, appName, outputDir);
  if (keyFile) {
    details.privateKeyFile = keyFile;
  }

  // Save to apps.json
  await saveAppDetails(config, details, outputDir);

  return { success: true, appName, url: currentUrl, action: "created" };
}

async function updateApp(page, config, appSlug, outputDir) {
  const { orgName, appName, permissions, events } = config;

  console.log(`  Updating existing GitHub App: ${appName}`);

  const editUrl = `${GITHUB_URL}/organizations/${orgName}/settings/apps/${appSlug}`;
  await page.goto(editUrl, { waitUntil: "load", timeout: 60000 });

  await fillBasicInfo(page, config);
  await fillWebhook(page, config);

  const saveButton = page.locator("input.js-integration-submit");
  if ((await saveButton.count()) > 0) {
    await saveButton.click();
    await page.waitForTimeout(3000);
    console.log("  Saved basic settings");
  }

  // Navigate to permissions page
  const permissionsUrl = `${GITHUB_URL}/organizations/${orgName}/settings/apps/${appSlug}/permissions`;
  await page.goto(permissionsUrl, { waitUntil: "load", timeout: 60000 });

  if (permissions) {
    await applyPermissions(page, permissions);
  }

  if (events) {
    await applyEvents(page, events);
  }

  const permSaveButton = page.locator("input.js-integration-submit");
  if ((await permSaveButton.count()) > 0) {
    await permSaveButton.click();
    await page.waitForTimeout(3000);
    console.log("  Saved permissions");
  }

  // Go back to main settings to extract details and generate credentials
  await page.goto(editUrl, { waitUntil: "load", timeout: 60000 });
  const details = await extractAppDetails(page);
  console.log(`  App ID: ${details.appId}, Client ID: ${details.clientId}`);

  // Generate client secret if not already present
  const clientSecret = await generateClientSecret(page);
  if (clientSecret) {
    details.clientSecret = clientSecret;
    console.log(`  Client secret generated`);
  }

  // Generate and download private key
  const keyFile = await generatePrivateKey(page, appName, outputDir);
  if (keyFile) {
    details.privateKeyFile = keyFile;
  }

  await saveAppDetails(config, details, outputDir);

  console.log(`  Updated! URL: ${editUrl}`);
  return { success: true, appName, url: editUrl, action: "updated" };
}

async function upsertApp(page, config, outputDir) {
  const { orgName, appName } = config;
  const slug = getAppSlug(appName);

  console.log(`\nProcessing: ${appName} under ${orgName}`);

  // Check if app exists by navigating to its edit page
  const editUrl = `${GITHUB_URL}/organizations/${orgName}/settings/apps/${slug}`;
  await page.goto(editUrl, { waitUntil: "load", timeout: 60000 });

  const isEditPage = page.url().includes(`/settings/apps/${slug}`);
  const is404 = await page.evaluate(() =>
    document.title.includes("Page not found") || document.body.innerText.includes("Not Found")
  );

  if (isEditPage && !is404) {
    console.log(`  App exists, updating...`);
    return await updateApp(page, config, slug, outputDir);
  } else {
    console.log(`  App not found, creating...`);
    return await createApp(page, config, outputDir);
  }
}

async function main() {
  const configs = await loadConfig();
  console.log(`Found ${configs.length} app(s) to process`);

  const projectDir = path.join(__dirname, "..");
  const outputDir = projectDir;
  const storageStatePath = path.join(projectDir, "storage-state.json");
  const hasSession = fs.existsSync(storageStatePath);

  const browser = await chromium.launch({
    headless: false,
    slowMo: 100,
  });

  const context = await browser.newContext(
    hasSession ? { storageState: storageStatePath } : {}
  );
  const page = await context.newPage();

  // Auth
  const firstOrg = configs[0].orgName;
  await waitForAuth(
    page,
    context,
    `${GITHUB_URL}/organizations/${firstOrg}/settings/apps/new`,
    storageStatePath
  );

  const results = [];
  for (const config of configs) {
    try {
      const result = await upsertApp(page, config, outputDir);
      results.push(result);
    } catch (err) {
      console.error(`Failed to process ${config.appName}: ${err.message}`);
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
    const action = r.action || "";
    console.log(
      `  [${status}] ${r.appName} (${action}) ${r.url || r.error || ""}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
