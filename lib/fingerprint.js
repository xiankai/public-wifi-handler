const crypto = require("node:crypto");
const { isCandidateAction } = require("./decide");

function normalizeLabel(label) {
  return String(label || "")
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

function controlKey(target) {
  return target.name || target.id || "";
}

function formShape(scan) {
  return [
    ...scan.inputs.map((input) => `input:${input.type}:${controlKey(input.target)}`),
    ...scan.selects.map((select) => `select:${controlKey(select.target)}`),
    ...scan.checkboxes.map((box) => `checkbox:${controlKey(box.target)}`),
    ...scan.actions.filter(isCandidateAction).map((action) => `action:${action.target.tag}:${normalizeLabel(action.label)}`),
  ];
}

function portalHost(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/[^a-z0-9.-]/g, "_") || "unknown";
  } catch {
    return "unknown";
  }
}

function fingerprintFor(url, scan) {
  const shape = scan ? formShape(scan) : [];
  const hash = crypto.createHash("sha256").update(shape.join("\n")).digest("hex").slice(0, 16);
  return { fingerprint: `${portalHost(url)}-${hash}`, host: portalHost(url), shape };
}

module.exports = { fingerprintFor, formShape };
