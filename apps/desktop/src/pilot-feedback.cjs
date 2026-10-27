"use strict";

// Feedback is an explicitly reviewed, bounded document, never a database dump.
const CATEGORIES = new Set(["usability", "import", "validation", "reporting", "performance", "other"]);
const FIELDS = ["category", "description", "steps", "expected", "diagnosticsApproved"];
const MAX_BYTES = 16384;

// This is a defense in depth check, not a way to identify every secret in free text.
// The user must still inspect the exact preview before choosing to save it.
const SENSITIVE = /(?:\b(?:password|passwd|secret|token|api[_ -]?key|пароль|токен|құпиясөз)\s*[:=]|\bBearer\s+\S+|\b(?:gh[opsu]_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|\b[A-Za-z]:[\\/]|\\\\[^\s\\]+[\\/]|(?:^|\s)\/(?:home|users|tmp|etc|var|private|mnt)\/|\bfile:\/\/|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i;

function text(value, max, required = false) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) throw Error("feedback.invalidRequest");
  const result = value.trim();
  if (required && !result) throw Error("feedback.invalidRequest");
  if (SENSITIVE.test(result)) throw Error("feedback.sensitiveText");
  return result;
}

function serializeFeedback(input, metadata) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).length !== FIELDS.length || FIELDS.some(field => !Object.hasOwn(input, field)) ||
      Object.keys(input).some(field => !FIELDS.includes(field)) || !CATEGORIES.has(input.category) ||
      typeof input.diagnosticsApproved !== "boolean") throw Error("feedback.invalidRequest");
  const description = text(input.description, 500, true), steps = text(input.steps, 2000), expected = text(input.expected, 2000);
  // Only trusted values passed by the main process are used; renderer extras are never copied.
  const safe = (value, pattern) => typeof value === "string" && pattern.test(value) ? value : "unknown";
  const payload = {
    format: "izdar-pilot-feedback-v1",
    application_version: safe(metadata.version, /^[A-Za-z0-9.+_-]{1,64}$/),
    desktop: { electron: safe(metadata.electron, /^[A-Za-z0-9.+_-]{1,64}$/), architecture: safe(metadata.arch, /^(?:x64|arm64|ia32|arm)$/) },
    os_family: safe(metadata.platform, /^(?:win32|darwin|linux)$/),
    language: safe(metadata.language, /^(?:ru|kk|en)$/),
    category: input.category,
    diagnostics_approved: input.diagnosticsApproved,
    description, reproduction_steps: steps, expected_behavior: expected,
  };
  const preview = JSON.stringify(payload, null, 2) + "\n";
  if (Buffer.byteLength(preview, "utf8") > MAX_BYTES) throw Error("feedback.invalidRequest");
  return preview;
}

module.exports = { serializeFeedback, MAX_BYTES };
