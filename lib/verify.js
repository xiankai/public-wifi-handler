const SUCCESS_BODY = /<BODY>\s*Success\s*<\/BODY>/i;

async function captiveCheckPasses(url) {
  try {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(3000), cache: "no-store" });
    if (response.status !== 200) return false;
    return SUCCESS_BODY.test(await response.text());
  } catch {
    return false;
  }
}

async function waitForOnline(url, timeoutMs, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await captiveCheckPasses(url)) return true;
    if (Date.now() + intervalMs > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

module.exports = { captiveCheckPasses, waitForOnline };
