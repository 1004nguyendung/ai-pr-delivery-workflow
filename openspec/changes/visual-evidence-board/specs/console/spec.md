## ADDED Requirements

### Requirement: Structured Visual Evidence Metadata Export
The Playwright visual verification driver SHALL export an `evidence-meta.json` artifact alongside screenshots and video containing per-AC descriptions, pass/fail statuses, video capture timestamps, and step timeline cues.

#### Scenario: Capturing AC screenshots records video timestamps and step cues
- **GIVEN** a verification script runs against a real target environment using `VisualVerifyDriver`
- **WHEN** `driver.captureAC()` and `driver.finalize()` complete
- **THEN** `evidence-meta.json` contains every captured AC with its `acId`, `caption`, `passed` status, `videoTimeSec`, and ordered `cues` timeline

### Requirement: Executive AC Evidence Board UI
The Local Control Console Visual Evidence tab SHALL render full-width readable AC evidence cards with descriptions, pass badges, video timestamp jump buttons, and an interactive step timeline.

#### Scenario: Developer inspects a recorded visual verification run in the Console
- **GIVEN** an evidence run exists with `evidence-meta.json`, video, and AC screenshots
- **WHEN** the developer opens the Visual Evidence Output tab
- **THEN** each AC is displayed as a large card with its description, status badge, readable preview image, and a button that seeks the video to that AC's timestamp

### Requirement: Vibe-Code Simplified Environment Settings
The Realtime Env & Profiles tab SHALL present only the 4 essential profile fields upfront and collapse optional power-user settings inside an expandable Advanced Settings section.

#### Scenario: Developer configures a project profile without technical overwhelm
- **GIVEN** the developer opens the Realtime Env & Profiles tab
- **WHEN** the tab renders initially
- **THEN** Profile Name, Environment Mode, Frontend URL, and Backend URL are immediately visible while Health URLs, start commands, and webhooks are tucked inside a collapsed Advanced Settings section

### Requirement: Real OpenSpec Lifecycle Bridge
The unified CLI SHALL integrate with `@fission-ai/openspec` to list active changes, run strict validation (`openspec validate --strict`), and scaffold Playwright visual verification scripts from all delta specs in a change directory.

#### Scenario: Developer validates and scaffolds from an OpenSpec change directory
- **GIVEN** a repository contains an active change under `openspec/changes/<change-id>/`
- **WHEN** the developer runs `pr-delivery openspec validate <change-id>` and `pr-delivery openspec scaffold <change-id> --out <file>`
- **THEN** strict validation executes via OpenSpec CLI and a runnable Playwright verification script covering all change scenarios is generated
