# Delta Spec — Quick Add Chip-Token Input

## ADDED Requirements

### Requirement: Chip-Token Quick Add Input
Users MUST be able to paste comma-separated numeric Site IDs and convert them into individual chips.

#### Scenario: Valid comma-separated Site IDs render as chips
- **GIVEN** the user opens the Quick Add blocklist page with an empty list
- **WHEN** the user enters "1024, 2048, 4096" and clicks "Add Sites"
- **THEN** 3 distinct chip tokens are rendered and the input field is cleared

#### Scenario: Invalid non-numeric Site IDs are rejected with explicit error
- **GIVEN** the user has existing valid chips on the page
- **WHEN** the user enters "abc-bad" and clicks "Add Sites"
- **THEN** an inline error banner reports "abc-bad" and no invalid chip is added

## MODIFIED Requirements

### Requirement: Custom Site Quota Badge
The footer badge MUST reflect saved count immediately after clicking Save Changes.

#### Scenario: Saving updates the quota badge status
- **GIVEN** the user has added 3 valid Site IDs
- **WHEN** the user clicks "Save Changes"
- **THEN** the quota badge displays "Saved (3 / 50 Custom Sites)"
