# Example: trial reminders

## 3.1 Trial list

**Figure 1. Active trials** shows the default list sorted by expiry date. Annotate that delivery times and workspace names are simulated. Admins use the list to decide which teams still need a reminder.

### 3.1.1 Filters

Select All, Due soon or Notified. Default to All. Changing status resets pagination and updates the matching count. Show “No matching teams” with a Clear filters action for an empty result.

### 3.1.2 Columns

| Field | Rule | Example |
| --- | --- | --- |
| Team | Workspace display name, linked to its details | Orbit |
| Trial ends | Subscription expiration in workspace time | 2026-03-12 18:00 UTC |
| Status | Due soon within 72 hours unless already notified | Due soon |
| Last sent | Most recent successful send, or a dash | — |
| Action | Send reminder, disabled after a successful send | Send reminder |

## 3.2 Confirmation

**Figure 2. Send reminder** shows the team and recipient count. Recheck eligibility on confirmation. If the team has upgraded, cancel delivery and refresh the list. Otherwise send once, update status and show the timestamp. Retrying keeps the same delivery ID. A failed request keeps the dialog open and enables retry. Cancel changes nothing.
