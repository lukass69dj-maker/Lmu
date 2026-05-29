#!/usr/bin/env node
// Marks translations changed in a git range as "Needs editing" (state=10) in Weblate.
// Run after committing AI-generated translations so translators see them in the
// review queue instead of as "Translated".
//
// Usage:
//   node scripts/i18n-mark-for-review.js                       # default: HEAD~1..HEAD
//   node scripts/i18n-mark-for-review.js --since origin/main
//   node scripts/i18n-mark-for-review.js --commit <sha>
//   node scripts/i18n-mark-for-review.js --dry-run
//   node scripts/i18n-mark-for-review.js --resume
//
// Env:
//   WEBLATE_API_URL    e.g. https://weblate.racelab.app/api/
//   WEBLATE_API_TOKEN

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const PROJECT_SLUG = "racelab";
const SOURCE_LANG = "en";

// Folder name on disk -> Weblate component slug (Weblate slugs are lowercase).
const componentSlug = (folder) => folder.toLowerCase();
const STATE_NEEDS_EDITING = 10;
const RETRY_BACKOFF_MS = [2000, 5000, 10000];

// Commits made by Weblate (translator edits committed back via Weblate's git daemon)
// are ALREADY reviewed inside Weblate. We must skip them — flagging them would
// undo translator work. Every other commit (manual edits, AI tooling, etc.) is
// what we want to mark for review.
const WEBLATE_COMMIT_RE = /^(Translated|Added translation) using Weblate /;
const REPO_ROOT = path.resolve(__dirname, "..");
const SIDECAR_PATH = path.join(__dirname, ".mark-for-review-pending.json");

const loadDotEnv = () => {
  const candidates = [
    path.resolve(REPO_ROOT, ".env"), // submodule root
    path.resolve(REPO_ROOT, "..", "..", "..", ".env"), // app repo root
    path.resolve(process.cwd(), ".env"), // wherever invoked
  ];

  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;

    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
      if (!m) continue;

      let value = m[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }

      if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }

    return p;
  }

  return null;
};

const dotEnvPath = loadDotEnv();
const apiUrl = (process.env.WEBLATE_API_URL || "").replace(/\/$/, "");
const apiToken = process.env.WEBLATE_API_TOKEN;

const parseArgs = (argv) => {
  const out = { dryRun: false, resume: false, since: null, commit: null };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--resume") out.resume = true;
    else if (a === "--since") out.since = argv[++i];
    else if (a === "--commit") out.commit = argv[++i];
    else {
      console.error(`Unknown argument: ${a}`);
      process.exit(1);
    }
  }

  return out;
};

const git = (...args) => execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8" }).trim();

const resolveRange = ({ since, commit }) => {
  if (commit) {
    const parent = git("rev-parse", `${commit}^`);
    return { oldRef: parent, newRef: commit };
  }

  if (since) {
    const head = git("rev-parse", "HEAD");
    const base = git("rev-parse", since);
    return { oldRef: base, newRef: head };
  }

  const head = git("rev-parse", "HEAD");
  const parent = git("rev-parse", "HEAD~1");
  return { oldRef: parent, newRef: head };
};

const listCommitsInRange = (oldRef, newRef) => {
  const out = git("log", "--no-merges", "--reverse", "--format=%H%x09%s", `${oldRef}..${newRef}`);
  if (!out) return [];

  return out.split(/\r?\n/).map((line) => {
    const tab = line.indexOf("\t");
    return { sha: line.slice(0, tab), message: line.slice(tab + 1) };
  });
};

const listChangedTranslationFilesForCommit = (sha) => {
  const out = git("show", "--pretty=", "--name-only", sha);
  if (!out) return [];

  return out
    .split(/\r?\n/)
    .filter((p) => /^[^/]+\/[^/]+\/[^/]+\.json$/.test(p))
    .map((p) => {
      const [component, lang, file] = p.split("/");
      return { path: p, component, lang, file };
    })
    .filter(({ lang, file, component }) => lang !== SOURCE_LANG && file === `${component}.json`);
};

const readJsonAtRef = (ref, filePath) => {
  try {
    const raw = execFileSync("git", ["-C", REPO_ROOT, "show", `${ref}:${filePath}`], {
      encoding: "utf8",
    });
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

const flatten = (obj, prefix = "") => {
  const out = {};

  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;

    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(out, flatten(v, key));
    } else {
      out[key] = v;
    }
  }

  return out;
};

const diffJson = (oldJson, newJson) => {
  const oldFlat = flatten(oldJson);
  const newFlat = flatten(newJson);
  const changed = [];

  for (const [key, newVal] of Object.entries(newFlat)) {
    if (typeof newVal !== "string") continue;
    if (oldFlat[key] !== newVal) changed.push({ key, value: newVal });
  }

  return changed;
};

const collectTuples = (oldRef, newRef) => {
  const commits = listCommitsInRange(oldRef, newRef);
  // Last-write-wins per (component, lang, key) so the value reflects HEAD.
  const tupleMap = new Map();
  let weblateSkipped = 0;

  for (const commit of commits) {
    if (WEBLATE_COMMIT_RE.test(commit.message)) {
      weblateSkipped++;
      continue;
    }

    for (const { path: filePath, component, lang } of listChangedTranslationFilesForCommit(commit.sha)) {
      const oldJson = readJsonAtRef(`${commit.sha}~1`, filePath);
      const newJson = readJsonAtRef(commit.sha, filePath);

      for (const { key, value } of diffJson(oldJson, newJson)) {
        tupleMap.set(`${component}/${lang}/${key}`, { component, lang, key, value });
      }
    }
  }

  return { tuples: [...tupleMap.values()], commitsTotal: commits.length, weblateSkipped };
};

const weblateFetch = async (urlPath, init = {}) => {
  const res = await fetch(`${apiUrl}${urlPath}`, {
    ...init,
    headers: {
      Authorization: `Token ${apiToken}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  return res;
};

const unitsCache = new Map();
const componentLanguagesCache = new Map();
const diagnosticsPrinted = new Set();

const fetchComponentLanguages = async (component) => {
  if (componentLanguagesCache.has(component)) return componentLanguagesCache.get(component);

  const codes = [];
  let urlPath = `/components/${PROJECT_SLUG}/${componentSlug(component)}/translations/?page_size=200`;

  while (urlPath) {
    const res = await weblateFetch(urlPath);
    if (!res.ok) break;
    const json = await res.json();

    for (const t of json.results || []) {
      const code = (t.language && t.language.code) || t.language_code;
      if (code) codes.push(code);
    }

    urlPath = json.next ? json.next.replace(apiUrl, "") : null;
  }

  componentLanguagesCache.set(component, codes);
  return codes;
};

const fetchProjectComponentSlugs = async () => {
  const slugs = [];
  let urlPath = `/projects/${PROJECT_SLUG}/components/?page_size=200`;

  while (urlPath) {
    const res = await weblateFetch(urlPath);
    if (!res.ok) break;
    const json = await res.json();

    for (const c of json.results || []) {
      if (c.slug) slugs.push(c.slug);
    }

    urlPath = json.next ? json.next.replace(apiUrl, "") : null;
  }

  return slugs;
};

const printLangDiagnostic = async (component, attemptedLang) => {
  const key = `${component}`;
  if (diagnosticsPrinted.has(key)) return;
  diagnosticsPrinted.add(key);

  const codes = await fetchComponentLanguages(component);

  if (codes.length === 0) {
    console.error(`  ! Component "${component}" not found in project "${PROJECT_SLUG}" (or no translations listed).`);
    const slugs = await fetchProjectComponentSlugs();

    if (slugs.length === 0) {
      console.error(`    Could not list components for project "${PROJECT_SLUG}" either — verify project slug.`);
    } else {
      const ci = component.toLowerCase();
      const close = slugs.filter(
        (s) => s.toLowerCase() === ci || s.toLowerCase().includes(ci) || ci.includes(s.toLowerCase()),
      );
      console.error(`    Available component slugs in project "${PROJECT_SLUG}":`);
      console.error(`      ${slugs.sort().join(", ")}`);
      if (close.length > 0) console.error(`    Likely match for "${component}": ${close.join(", ")}`);
    }

    return;
  }

  console.error(`  ! Tried lang="${attemptedLang}" for component "${component}", got 404.`);
  console.error(`    Available language codes for this component:`);
  console.error(`      ${codes.sort().join(", ")}`);
};

const fetchAllUnits = async (component, lang) => {
  const cacheKey = `${component}/${lang}`;
  if (unitsCache.has(cacheKey)) return unitsCache.get(cacheKey);

  const map = new Map();
  let urlPath = `/translations/${PROJECT_SLUG}/${componentSlug(component)}/${lang}/units/?page_size=200`;

  while (urlPath) {
    const res = await weblateFetch(urlPath);

    if (res.status === 404) {
      await printLangDiagnostic(component, lang);
      unitsCache.set(cacheKey, null);
      return null;
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching units for ${cacheKey}: ${(await res.text()).slice(0, 200)}`);
    }

    const json = await res.json();

    for (const unit of json.results || []) {
      if (unit.context) map.set(unit.context, unit);
    }

    urlPath = json.next ? json.next.replace(apiUrl, "") : null;
  }

  unitsCache.set(cacheKey, map);
  return map;
};

const lookupUnitId = async ({ component, lang, key }) => {
  const map = await fetchAllUnits(component, lang);

  if (map === null) return { status: "translation-not-found" };

  const unit = map.get(key);
  if (!unit) return { status: "key-not-found" };

  return { status: "ok", unit };
};

const patchUnit = async (id, target) => {
  const res = await weblateFetch(`/units/${id}/`, {
    method: "PATCH",
    body: JSON.stringify({ state: STATE_NEEDS_EDITING, target: [target] }),
  });

  if (!res.ok) {
    return { ok: false, code: res.status, body: await res.text() };
  }

  return { ok: true };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const processTuple = async (tuple) => {
  const { component, lang, key, value } = tuple;
  const label = `${component}/${lang}/${key}`;

  let lookup;

  for (let attempt = 0; attempt <= RETRY_BACKOFF_MS.length; attempt++) {
    lookup = await lookupUnitId({ component, lang, key });
    if (lookup.status !== "translation-not-found") break;

    if (attempt < RETRY_BACKOFF_MS.length) {
      console.log(`  ... ${label}: translation endpoint 404, retrying in ${RETRY_BACKOFF_MS[attempt]}ms`);
      unitsCache.delete(`${component}/${lang}`);
      await sleep(RETRY_BACKOFF_MS[attempt]);
    }
  }

  if (lookup.status === "translation-not-found") {
    return { result: "pending", reason: "translation endpoint 404 (component/lang not imported?)" };
  }

  if (lookup.status === "key-not-found") {
    return { result: "pending", reason: "key not present in Weblate yet (commit not pulled?)" };
  }

  const unit = lookup.unit;

  if (unit.state === STATE_NEEDS_EDITING) {
    return { result: "ok", reason: "already state=10, no-op" };
  }

  const patch = await patchUnit(unit.id, value);

  if (!patch.ok) {
    return { result: "error", reason: `PATCH HTTP ${patch.code}: ${patch.body.slice(0, 200)}` };
  }

  return { result: "ok" };
};

const readSidecar = () => {
  if (!fs.existsSync(SIDECAR_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(SIDECAR_PATH, "utf8"));
  } catch {
    return [];
  }
};

const writeSidecar = (tuples) => {
  if (tuples.length === 0) {
    if (fs.existsSync(SIDECAR_PATH)) fs.unlinkSync(SIDECAR_PATH);
    return;
  }

  fs.writeFileSync(SIDECAR_PATH, JSON.stringify(tuples, null, 2) + "\n", "utf8");
};

const main = async () => {
  if (!apiUrl || !apiToken) {
    console.error("Missing WEBLATE_API_URL or WEBLATE_API_TOKEN.");
    console.error("Set them in your shell, or in a .env file at one of:");
    console.error("  - <submodule>/.env");
    console.error("  - <app-repo>/.env");
    console.error("  - <cwd>/.env");
    if (dotEnvPath) console.error(`(.env was loaded from ${dotEnvPath} but the vars are missing/empty)`);
    process.exit(1);
  }

  const args = parseArgs(process.argv.slice(2));
  let tuples;

  if (args.resume) {
    tuples = readSidecar();

    if (tuples.length === 0) {
      console.log("Nothing to resume.");
      return;
    }

    console.log(`Resuming ${tuples.length} pending tuple(s) from sidecar.`);
  } else {
    const { oldRef, newRef } = resolveRange(args);
    console.log(`Diff range: ${oldRef.slice(0, 8)}..${newRef.slice(0, 8)}`);
    const collected = collectTuples(oldRef, newRef);
    tuples = collected.tuples;
    console.log(
      `Walked ${collected.commitsTotal} commit(s); skipped ${collected.weblateSkipped} Weblate-authored. ` +
        `Found ${tuples.length} non-Weblate translation change(s) across non-en files.`,
    );
  }

  if (tuples.length === 0) return;

  if (args.dryRun) {
    for (const t of tuples) {
      console.log(`  ${t.component}/${t.lang}/${t.key}`);
    }
    console.log("--dry-run: no API calls made.");
    return;
  }

  const stillPending = [];
  let okCount = 0;
  let skipCount = 0;
  let errorCount = 0;

  for (const t of tuples) {
    const label = `${t.component}/${t.lang}/${t.key}`;
    const { result, reason } = await processTuple(t);

    if (result === "ok") {
      okCount++;
      console.log(`  OK    ${label}`);
    } else if (result === "skip") {
      skipCount++;
      console.log(`  SKIP  ${label}  (${reason})`);
    } else if (result === "pending") {
      stillPending.push(t);
      console.log(`  WAIT  ${label}  (${reason}) — queued for --resume`);
    } else {
      errorCount++;
      stillPending.push(t);
      console.error(`  FAIL  ${label}  (${reason})`);
    }
  }

  writeSidecar(stillPending);

  console.log("");
  console.log(`Done. ok=${okCount} skip=${skipCount} error=${errorCount} pending=${stillPending.length}`);

  if (errorCount > 0) process.exit(1);
};

main().catch((err) => {
  console.error("Failed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
