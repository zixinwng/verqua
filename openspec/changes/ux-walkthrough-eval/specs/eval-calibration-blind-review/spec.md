# Spec Delta

## ADDED Requirements

### Requirement: Standard Question Round Candidate Promotion
`@verqua/eval` SHALL expose project-scoped candidate listing (`GET /projects/:id/standard-bank/candidates?round_id=`) and batch promotion (`POST /projects/:id/standard-bank/promote`). Listing MUST resolve each item's winning judgment into `arbitration`, `human_consistent`, `llm_high` or `llm_low`, expose counts, mark `already_standard`, and filter by source, grade, symptom tags and keyword. Promotion MUST upsert standard gold labels with optional edited grade, rationale and symptom tags.

#### Scenario: Candidate listing resolves sources and filters
- **WHEN** a client lists candidates for a round with arbitration, human, high-confidence LLM and low-confidence LLM judgments
- **THEN** each item reports its resolved grade, reason, confidence, source and `already_standard`, counts aggregate by source/grade/tags, and source/grade/tag filters return matching subsets

#### Scenario: Promote edited candidates
- **WHEN** a client promotes selected candidate item rows with an edited grade and rationale
- **THEN** standard gold labels are created/versioned with the edited values, the response reports the upserted items, and re-listing marks those candidates as already standard

### Requirement: Reuse Pool Batch Promotion
The Eval API SHALL support batch promotion of active reuse-pool gold labels to standard questions via `POST /projects/:id/gold-labels/bulk-promote`, validating project ownership and skipping missing ids. The Web reuse pool (历史标签复用池（自动复用库）) MUST explain auto-reuse and provide the same filter + multi-select batch promotion workflow as round candidates.

#### Scenario: Bulk promote reuse labels
- **WHEN** a client posts active reuse label ids to bulk-promote
- **THEN** those labels become `is_standard = true` and the response returns the promoted count and updated labels

### Requirement: Product Metadata Lookup for Manual Entry
The Eval API SHALL expose product metadata lookup (`GET /projects/:id/products/lookup?item_id=&query=`) resolving title, category, price, image, attributes and query from the latest project round snapshot, then gold labels, with an optional connector lookup fallback, and return an explicit `found: false` result when unmatched.

#### Scenario: Lookup fills product metadata
- **WHEN** a client looks up an item id that exists in a project round snapshot
- **THEN** the response returns `found: true` with title, category and price, and unknown ids return `found: false` without fabricating metadata

### Requirement: Standard Bank and LLM Calibration Top-Level Tabs
`EvalCalibrationPage` SHALL split 标准题库 and LLM 校准 into two top-level tabs. The 标准题库 tab MUST show a compact status strip (standard count, latest Kappa verdict, calibration shortcut), standard and reuse sub-tabs, and an add dialog defaulting to round candidate promotion with upload second and manual lookup last. The LLM 校准 tab MUST host calibration KPIs, confusion matrix, mismatch details, prompt locking and history.

#### Scenario: Status strip summarises bank and latest calibration
- **WHEN** the calibration page loads with standard questions and a latest passing calibration run
- **THEN** the bank tab shows the compact count/Kappa status strip with a button switching to the LLM 校准 tab, and the add dialog defaults to the round candidate tab

#### Scenario: Manual entry auto lookups metadata
- **WHEN** an operator enters an item id in the manual single entry tab and triggers lookup
- **THEN** the product title, category and price fields are filled from the lookup response and an explicit not-found/failed message is shown otherwise

## MODIFIED Requirements

### Requirement: Gold Labels Management and LLM Calibration
`@verqua/eval` SHALL expose Gold Labels CRUD (`/v1/eval/projects/:id/gold-labels`) including bulk promotion, and LLM calibration (`/v1/eval/projects/:id/calibrations`) computing Cohen's Kappa, ECE, and confusion matrix for the active project. The Web console SHALL present Gold Set management and LLM calibration in separate top-level tabs of `/eval/calibration` with a shared status strip.

#### Scenario: Run LLM calibration against Gold Labels
- **WHEN** `POST /v1/eval/projects/:id/calibrations` is called for a project with gold labels
- **THEN** a calibration run is persisted with `kappa`, `ece`, `confusion_matrix`, and `passed` status, and the Web console displays it in the LLM 校准 tab

#### Scenario: Gold set management separated from calibration
- **WHEN** an operator opens `/eval/calibration`
- **THEN** the default 标准题库 tab shows standard questions, the reuse pool and batch promotion without stacking calibration controls on the same view, while the status strip links to the LLM 校准 tab
