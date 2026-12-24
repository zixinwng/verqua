# web-console/admin-forms-and-onboarding Delta

## ADDED Requirements

### Requirement: Project Approval Policy Admin Controls
`/admin/projects` SHALL provide an approval-policy control in the Search Project create/edit dialog with localized options and descriptions for `dual_review`, `self_review`, and `gate_auto_admit`, hydrate the existing policy on edit, submit `approval_policy: { mode }` with the project update, and display the current policy in the project table.

#### Scenario: Edit project approval policy and save
- **WHEN** an admin opens an existing project, selects `self_review` in the approval-policy control, and saves
- **THEN** the web client sends `PATCH /api/platform/projects/:id` with `approval_policy: { mode: "self_review" }`, shows the success message, refreshes project data, and the table row displays the self-review policy label

#### Scenario: New project defaults to dual review
- **WHEN** an admin opens the create-project dialog
- **THEN** the approval-policy control defaults to `dual_review` with localized descriptions of all three modes, and the created project reflects `approval_policy.mode: "dual_review"`

#### Scenario: Approval-policy save failure is readable
- **WHEN** the project update request fails validation or server-side checks
- **THEN** the dialog remains open, displays a localized error, and does not close or discard the entered policy

#### Scenario: Existing project admin flows stay intact
- **WHEN** an admin creates, edits, or lists projects with existing connector/default/status fields
- **THEN** existing `data-test` selectors and behaviors remain unchanged and the new policy control is the only addition to the project form
