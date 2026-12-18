# Covigen Production Manager

Covigen's production planning and reporting web application. It uses Firebase Authentication and Cloud Firestore and can be hosted on GitHub Pages or Firebase Hosting.

## Current modules

- Email/password authentication using the existing Firebase project configuration in `firebase.js`.
- Production overview, daily tasker, production schedule, batch register, product register and reports.
- Manufacturing, holding/settling and packaging stages.
- Separate planned quantities and actual good/rejected production entries.
- Batch target and schedule editing with audit-history entries.
- Individual user permissions stored on each `users/{uid}` profile.
- One-time bootstrap for the existing account selected as Super Admin.
- Gantt CSV import preview with matching against existing batches and activities, update/skip behavior, and an import audit record.

## Important: first Super Admin setup

The application does not guess an account or allow users to promote themselves. Bootstrap is restricted to one exact Firebase Authentication UID.

1. The initial Super Admin UID has been configured in both `app.js` and `firestore.rules` for the existing account you identified.
2. Deploy the updated `firestore.rules` to the existing Firebase project.
3. Publish the complete application folder to the existing GitHub Pages repository.
4. Sign in with the identified account, open **User permissions**, and select **Activate Super Admin for this account**.
5. Once activated, the account can assign or revoke granular permissions for existing user profiles.

Do not deploy the bootstrap rule with the placeholder unchanged. Do not leave any temporary rule that grants all signed-in users unrestricted read/write access.

## User provisioning

Firebase Authentication account creation and user-profile provisioning are intentionally not exposed as an unrestricted browser operation. Create each authorised user in Firebase Authentication, then create `users/{AUTH_UID}` in Firestore with at least:

```json
{
  "displayName": "User name",
  "email": "user@company.com",
  "role": "supervisor",
  "active": true
}
```

The Super Admin can then select that profile in **User permissions** and tick the required rights. Once a profile has a `permissions` map, that map is authoritative; the legacy role fallback no longer grants extra rights. Super Admin rights are protected from this screen.

## Granular permissions

Available permissions include dashboard and plan viewing, product management, batch creation/editing, activity scheduling/editing, production recording/correction, product and plan imports, report viewing/export, plan approvals, and record archiving. Supervisors can edit targets or schedules when the Super Admin explicitly grants `edit_plans` and/or `edit_batches`.

The UI checks permissions and Firestore rules enforce write permissions. User-profile permission changes are restricted to the Super Admin. Production plans and actual production entries remain separate records.

## Gantt imports

Open `import-gantt.html` after signing in. Select the CSV and schedule starting year, then choose **Prepare import preview**. Review the counts before confirming.

Required CSV columns: `batchRef`, `sku`, `stage`, `dateLabel`, `batchQty`. Optional columns: `sourceCode`, `packHoursTotal`.

- December dates use the selected starting year; January and February use the following year.
- Supported stages are `manufacturing`, `holding`, and `packaging`.
- Existing batches are matched by batch reference. Existing activities are matched by their import key/source code or by batch, stage and date.
- Existing batch targets and packing hours are updated from the source unless the field was manually edited in the app. Existing activity targets, statuses, assignees and actual production entries are preserved by an import.
- Manually edited batch and activity fields are marked so future imports preserve those fields.
- Re-importing the same CSV is designed to update/match records rather than create duplicate batches and activities.
- Keep a backup before the first live import and inspect the preview carefully, especially when the source CSV does not contain stable `sourceCode` values.

The ZIP supplied for this upgrade does not include the old `imports/` directory or the Gantt CSV. The importer now accepts a CSV file selected at runtime; the original CSV must be supplied separately to run that import.

## Deploying

For GitHub Pages, publish the updated application files in the repository root. For Firebase Hosting, run:

```bash
firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only hosting
```

The Firebase web configuration in `firebase.js` is retained from the supplied project. It identifies the Firebase project but is not a substitute for Firestore security rules.

## Before production use

- Verify the Super Admin UID in both files before deployment.
- Deploy the restrictive Firestore rules; do not leave diagnostic open rules active.
- Test each user with a separate account and confirm both permitted and denied actions.
- Back up Firestore before importing or updating a production schedule.
- Confirm the schedule year and CSV source keys before import.
- This starter still does not implement material/BOM consumption, inventory reservations, QA release, electronic signatures, or validated manufacturing batch-release workflows.
