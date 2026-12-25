# Spec Delta

## MODIFIED Requirements

### Requirement: Admin Approval Queue Console
Legacy `/admin/approvals` SHALL redirect to `/inbox?category=change_request`, where tenant `owner`/`admin` (and matching `project_admin`) review pending and recent handled change requests with readable summaries, collapsed debug JSON, and in-place approve/reject/apply actions via existing APIs. Non-admins without `project_admin` permission MUST remain excluded with no `403` errors.

#### Scenario: Admin reviews and approves from the queue
- **WHEN** an admin navigates to `/admin/approvals` or `/inbox?category=change_request` with a pending request and clicks approve with a note
- **THEN** `/admin/approvals` redirects to `/inbox?category=change_request`, approving calls the existing approve API, refreshes the request state, and decrements the top-bar Bell badge

#### Scenario: Non-admin cannot access the approval queue
- **WHEN** a viewer or editor without `project_admin` navigates to `/admin/approvals` or `/inbox?category=change_request`
- **THEN** they are redirected to `/inbox?category=change_request` with no `生产变更` tab, no approval actions, and zero `403` errors
