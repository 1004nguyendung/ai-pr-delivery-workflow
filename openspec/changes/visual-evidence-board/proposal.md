# Upgrade Visual Evidence Output & Vibe-Code Console Settings

## Why
The Local Control Console's Visual Evidence tab previously displayed cramped 200px image thumbnails with raw filenames (`AC-1.png`), lacked AC descriptions and video jump-to-timestamp navigation, and overwhelmed vibe-coding developers with 14 upfront configuration inputs.

## What Changes
- Export structured `evidence-meta.json` from `VisualVerifyDriver` containing each AC's caption, pass/fail status, video capture timestamp (`videoTimeSec`), and full step subtitle timeline (`cues`).
- Redesign the `Visual Evidence Output` tab with an executive split layout: poster-backed video player + clickable step timeline on the left, and full-width readable AC evidence cards (status badge, AC description, Jump-to-timestamp button, Zoom lightbox) on the right.
- Simplify the `Realtime Env & Profiles` tab to show only 4 essential fields upfront and place optional power-user fields inside a collapsible `<details>` block.
- Integrate real `@fission-ai/openspec` workspace inspection, strict validation, and change-level Playwright scaffolding into CLI and Console UI.

## Impact
- Affected components: `src/visual-driver.mjs`, `src/openspec-bridge.mjs`, `src/console/{server,runner}.mjs`, `src/console/public/{index.html,styles.css,app.js}`, `bin/pr-delivery.mjs`.
