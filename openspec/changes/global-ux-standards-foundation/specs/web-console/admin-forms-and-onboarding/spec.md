# Spec Delta

## ADDED Requirements

### Requirement: Member Project-Role Assignment Dialog
Assigning project roles to a tenant member SHALL use a centered 560px `ElDialog` in the member list context instead of a right-side drawer. The dialog MUST focus on the selected member: choose a project, assign a project role, and show/remove only that member's existing project-role assignments. Existing member, project, role, assign and remove selectors MUST remain usable.

#### Scenario: Opening member project roles shows a focused dialog
- **WHEN** an admin clicks the project-roles action for a tenant member
- **THEN** a centered dialog opens showing the project selector, role selector, assign action and only that member's current project-role entry, and no drawer is rendered

#### Scenario: Project role assignment and removal still work
- **WHEN** an admin assigns a role or removes an existing project-role assignment for that member and confirms
- **THEN** the existing project-member upsert/remove requests are called with the selected project and member, messages are localized, and the dialog refreshes the displayed assignments

### Requirement: Admin Project Dialog Semantic Sections
The admin project create/edit dialog SHALL group its fields into semantic sections for basic project identity, connector bindings, and release approval policy, using muted non-nested blocks. Required name/slug fields MUST appear before optional metadata, and existing project form selectors and submitted payload fields MUST remain unchanged.

#### Scenario: Project form is grouped without nested cards
- **WHEN** an admin opens the create or edit project dialog
- **THEN** the dialog shows separate basic-info, connector and approval-policy sections without nested card borders, and saving still sends the same project payload fields
