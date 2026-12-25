# Spec Delta

## ADDED Requirements

### Requirement: Complete Sidebar Navigation Icon Registry
Every item declared in `SIDEBAR_NAV` (including `overview-assistant` using `ChatDotRound`) SHALL map to a registered icon component in the shared `NAV_ICONS` registry consumed by both the desktop sidebar and mobile navigation drawer in `AppShell`. An automated unit test SHALL assert that every sidebar item declares a valid icon present in `NAV_ICONS`.

#### Scenario: Overview AI Assistant renders its sidebar icon
- **WHEN** a user opens `/overview` or `/assistant` on desktop or opens the mobile navigation drawer
- **THEN** the AI Assistant navigation item renders an SVG icon aligned with the other sidebar items

#### Scenario: Automated guard catches missing sidebar icons
- **WHEN** a sidebar item in `SIDEBAR_NAV` references an unregistered or missing icon name
- **THEN** the navigation unit test fails identifying the offending item
