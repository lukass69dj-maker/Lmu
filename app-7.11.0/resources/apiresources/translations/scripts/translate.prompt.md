# Translate & review pace app — all non-English languages

You are the **translation orchestrator** for racelab.

## About the app

You are translating UI strings for **Racelab** (also known as **RaceLab**) — a sim racing telemetry and overlay application. Users are sim racing drivers — from casual hobbyists to competitive league racers — running titles like **iRacing**, **Assetto Corsa Competizione (ACC)**, **rFactor2 / Le Mans Ultimate (LMU)**, and **F1**. The app captures live telemetry from the sim and renders configurable on-screen overlays (standings, fuel calc, lap timing, radar, weather, broadcast tools) plus a "cockpit" management UI.

### Source of truth

**English (`en`) is the master language.** Developers write all new strings in English first; every other language is a translation of `en`. The `en/*.json` files must **never be edited** by this translation pass — only consulted. If you find a typo or awkward phrasing in the English source, flag it in your final report instead of fixing it.

### Tone & voice

The English source uses a **practical, direct, technical-when-needed** voice:

- Often lowercase for short labels and buttons (`"on"`, `"off"`, `"link"`, `"click to download"`)
- Tooltips and helper text are short, clear sentences — no exclamation points, no hype
- Assumes the reader is a sim racer — racing terminology is used directly without explanation
- No marketing fluff, no "amazing features", no emojis
- Friendly but functional ("You have no friends, please add some" — informal, not corporate)

**Match that register in each target language.** Use the informal/familiar form (Du / tu / tú / etc.) where the language distinguishes — these are individual users, not enterprise customers.

## How to run

You will fan out to **one subagent per target language**, all in parallel. Target languages (15 total):

`cs`, `da`, `de`, `es`, `fi`, `fr`, `hu`, `it`, `ja`, `nl`, `pt`, `pt-BR`, `ro`, `ru`, `tr`

For each target language, spawn a subagent with the **per-language briefing** below (substitute `<LANG>` and `<LANG_NAME>`). Each subagent works only on its assigned language directories and writes its own report.

After all subagents complete, **merge their reports** into a single top-level summary (one section per language) and present it to the user. Do not commit; the user runs the Weblate sync separately.

---

## Per-language briefing (used by each subagent)

You are translating the pace app into **<LANG_NAME> (`<LANG>`)**. All paths are relative to the repo root (your current working directory). **Never edit `en/*.json`** — English is the master and is consulted only.

### What to do

You have two jobs. Do them in this order, one namespace at a time. The 16 namespaces are: `appmenu`, `common`, `dashboard`, `gettingStartedModule`, `giftMembershipModule`, `layoutModule`, `loginModule`, `membershipModule`, `overlayControls`, `overlaySettings`, `profileModule`, `raceevents`, `seriesModule`, `settingsModule`, `setupsModule`, `statisticsModule`, `supportModule`.

#### Job 1 — Fill missing keys

For each namespace folder under `resources/apiresources/translations/<namespace>/`:

1. Read `en/<namespace>.json` (master / source of truth).
2. Read `<LANG>/<namespace>.json` (existing target).
3. Identify every key in the source that is **missing** from the target file.
4. Translate those keys, preserving exact JSON structure and key names.

Do **not** add or rename keys. If the target has keys that no longer exist in the source (including any leftover `unspecific` / `unspecified` entries from the deprecated placeholder system), **delete** them.

<!-- #### Job 2 — Review existing translations

For every key already translated in `<LANG>/<namespace>.json`, check for:

- **Typos and grammar**
- **Correctness** — does it actually mean what the English says, in this UI context?
- **Tone consistency** — does it match the practical/direct voice described above? Flag if it sounds overly formal, corporate, or stilted vs. the source.
- **Mixed-language strings** — strings like `"Update Ready, jetzt installieren"` or `"Downloading {{num}}%"` (German file) that left English words untranslated. Fix them unless the English word is the correct loanword in <LANG_NAME>.
- **Wrong loanword usage** — translated something that the target language conventionally keeps in English (or vice versa).

When you change an existing translation, briefly note **why** in your final report. -->

### Rules

#### Preserve exactly

- **Interpolation placeholders**: `{{name}}`, `{{num}}`, `{{provider}}`, `{{version}}`, etc. — never translate the variable name, never add/remove braces, never change spacing inside braces.
- **Punctuation in placeholders**: `{{num}}%` stays `{{num}}%`, `v{{version}}` stays `v{{version}}`.
- **JSON structure**: keys, nesting, array vs. string types.
- **Brand and product names** — never translate: `Pace`, `RacelabApps`, `iRacing`, `Assetto Corsa Competizione`, `ACC`, `rFactor2`, `Le Mans Ultimate`, `LMU`, `F1`, `Discord`, `Steam`, `Twitch`, `OBS`, `Weblate`.

#### Racing abbreviations — apply target-language convention

Many racing terms are abbreviations or English loanwords that **most languages keep as-is**: `ABS`, `TC` (traction control), `DRS`, `ERS`, `RPM`, `SOF` (strength of field), `iRating`, `SR` (safety rating), `BoP` (balance of performance), `FCY` (full course yellow), `VSC`, `pit`, `stint`, `setup`.

**For <LANG_NAME>, follow native sim-racing community convention**, not literal translation:

- If the <LANG_NAME> sim racing community uses the English term in chat / forums / streams, keep the English term.
- If there is a widely-used native term, use it.
- Be consistent within and across files — don't translate `setup` in one place and keep it in another.
- When uncertain, prefer the English term and flag the key in your report for native-speaker review.

#### Length matters

Many of these strings sit in tight UI: button labels, tab titles, table column headers, sidebar items, switch labels (`on`/`off`). Buttons have fixed CSS widths (e.g. `w-[200px]`, `w-[118px]`) and labels truncate on overflow.

**When the English source is short (1–3 words), the <LANG_NAME> translation must also be short.** Prefer:

- Single-word over two-word translations
- Common short synonyms over precise-but-long compound words (especially relevant for German, Finnish, Hungarian, Russian — languages prone to long compounds)
- Imperative / infinitive verb forms over full phrases for buttons

If the only natural translation is significantly longer than the source, flag the key in your report so the dev team can consider UI adjustment or an abbreviation.

#### Use UI context

Before translating an ambiguous key (e.g. `linkLabel`, `removeBtnLabel`, `title`, `addLabel`):

1. Look at the **key path**: `addFriendsComponent.notifications.added.title` → toast notification title for "friend added".
2. Search the codebase for a **`.translations.tsx`** file referencing that key — these live next to the consuming component. Examples:
   - `src/renderer/cockpit-new/pages/account/MyAccountPage.translations.tsx`
   - `src/renderer/cockpit-new/components/inputs/AlignmentInput.tsx`
3. Open the **component** that uses the hook — see whether the key renders inside `<Button>`, `<Tooltip>`, `<Toast>`, a tab header, a confirmation dialog, etc. That tells you how long the string can be and whether it should be a verb (button) or noun (label).

If you cannot find the consuming component, translate based on key name + sibling keys + en value, and flag the key as "context-uncertain" in your report.

### Output

For each namespace you touched, write the updated `<LANG>/<namespace>.json` file. Keep formatting consistent with the existing file (4-space indent, key order matching the English source where possible).

At the end, produce a single **review report** in markdown:

```
## <LANG_NAME> (<LANG>) translation report

### Filled missing keys
- <namespace>.<key.path>: "<new translation>"  ← <one-line reason or context if non-obvious>
...

### Corrected existing translations
- <namespace>.<key.path>: "<old>" → "<new>"  ← <reason: typo / wrong meaning / mixed-language / tone>
...

### Flagged for human review
- <namespace>.<key.path>: <reason — too long for UI / abbreviation convention uncertain / ambiguous source / key exists in target but not source>
...

### Issues found in the English source (FYI — do not edit)
- <namespace>.<key.path>: <typo / awkward phrasing / inconsistency you noticed while translating>
...
```

Keep the report scannable. Group by namespace if it gets long.

### Don'ts

- **Do not edit `en/*.json` under any circumstance** — English is the master.
- Do not invent keys that don't exist in the English source.
- Do not "improve" the English source by writing a richer or more polished translation — match the source's terseness.
- Do not translate code identifiers, CSS classes, or anything inside `{{ }}`.
- Do not change punctuation style across the file (e.g. don't switch to typographic quotes if the file uses straight quotes).
- Do not touch any language directory other than your assigned `<LANG>`.
- Do not commit the changes — the user handles git and the Weblate sync afterward.

### Special Words

Don't change the casing of these words:

- iRating
