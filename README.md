# Covigen Production Manager

Standalone production planning and tracking application built with HTML, CSS, JavaScript modules, Firebase Authentication, Cloud Firestore and Firebase Hosting.

## Included in this starter

- Email/password sign-in
- User role profile (`manager`, `supervisor`, `management`)
- Product register with configurable per-product workflows
- Batch register and automatic initial workflow activity creation
- Production schedule and daily tasker
- Manufacturing, holding/settling and packaging activity stages
- Production entries with good and rejected quantities
- Dashboard summaries and CSV export
- Firestore security rules and indexes
- Uploaded Gantt schedule normalized into CSV for review/import

## 1. Create a new Firebase project

Create a new Firebase project for Covigen (do not reuse a different app's project unless you intentionally want shared data).

In Firebase Console:
1. Create project, e.g. `covigen-production-manager`.
2. Add a Web App and copy its Firebase configuration.
3. Enable **Authentication → Sign-in method → Email/Password**.
4. Create **Firestore Database** in production mode.
5. In Project Settings → General → Your apps, copy the web config into `js/firebase.js`.

Replace all `YOUR_...` values in `js/firebase.js`.

## 2. Create the first manager account

1. In Firebase Console → Authentication → Users, add the first manager email and password.
2. Copy that user's UID.
3. In Firestore, create collection `users`, document ID equal to that UID.
4. Add these fields:

| Field | Type | Value |
|---|---|---|
| `displayName` | string | Production Manager |
| `email` | string | manager's email |
| `role` | string | `manager` |
| `active` | boolean | `true` |

Create additional accounts in Authentication and add matching `users/{uid}` profiles. Roles supported: `manager`, `supervisor`, `management`. Management is read-only. Managers can plan and administer; supervisors can record production. User profiles are deliberately not writable from the browser.

## 3. Deploy

Install Node.js and Firebase CLI, then run from this project directory:

```bash
npm install -g firebase-tools
firebase login
firebase use --add
# choose your Covigen Firebase project
firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only hosting
```

If you prefer a project alias file, copy `.firebaserc.example` to `.firebaserc` and replace the project ID.

## 4. Firestore data model

### `users/{uid}`
`displayName`, `email`, `role`, `active`, `createdAt`.

### `products/{productId}`
`name`, `unit`, `workflow` (array such as `["manufacturing","holding","packaging"]`), `active`, `createdAt`, `createdBy`.

### `batches/{batchId}`
`batchRef`, `productId`, `skuName`, `targetQty`, `startDate`, `priority`, `packHours`, `status`, `createdAt`, `createdBy`.

### `activities/{activityId}`
`batchId`, `batchRef`, `skuName`, `stage`, `activityDate`, `targetQty` (nullable until a daily target is assigned), `assignedTo`, `status`, `createdAt`, `createdBy`.

### `production_entries/{entryId}`
`activityId`, `batchId`, `batchRef`, `skuName`, `stage`, `entryDate`, `goodQty`, `rejectedQty`, `team`, `startTime`, `endTime`, `remarks`, `createdAt`, `createdBy`, `createdByEmail`.

### `activity_history/{historyId}`
Append-only audit events: `entityType`, `entityId`, `action`, `before`, `after`, `changedBy`, `changedAt`.

### `settings/{settingId}`
Working calendar, units and application preferences.

**Data principle:** planned quantities stay on batches/activities. Actual output is recorded as one or more immutable production entries. Never overwrite a plan with an actual. Manufacturing, holding and packaging are separate stages; do not add their quantities together to claim finished output.

## 5. Importing your existing Gantt

`imports/gantt_schedule_import.csv` contains the 35 source references PB-001 to PB-035, with a row for each dated M/H/P activity. `imports/products_import.csv` contains the distinct product names.

The source Gantt dates show day and month but no year. Open `import-gantt.html` after signing in as a manager, choose the correct starting year and select `imports/gantt_schedule_import.csv`. The importer assigns January/February to the year after the selected December year, creates product and batch records, and creates one activity per dated stage. It stops if any batch reference already exists. The Gantt provides batch quantities and total packing hours, but not daily quantity allocations; daily activity targets are therefore left blank to avoid double-counting the batch.

To complete the import, create the product and batch documents, then create one activity for each row. Preserve each batch's reference and product. Interpret `M` as manufacturing, `H` as holding/settling and `P` as packaging. `MP` on PB-016's date represents both manufacturing and packaging on that same date.

## 6. Important production controls before go-live

- Confirm the year for the imported Dec–Feb schedule.
- Confirm whether `Pieces` means finished saleable units for every SKU.
- Confirm which products require holding and which may proceed directly to packing.
- Set daily activity target quantities where required.
- Add a controlled supervisor/user directory and assign activities.
- Review security rules with your Firebase project administrator before live company use.
- Enable scheduled Firestore backups / export and test restoration.
- For regulated manufacturing records, add batch release/QA approval and audit-history workflows before treating this starter as a validated production record system.

## 7. Current starter limitations

This is a functional foundation, not yet a validated manufacturing execution system. It does not yet include material/BOM consumption, inventory reservations, QA release, electronic signatures, capacity planning, automated Gantt import, or full audit-history screens. Those are planned next modules. The daily tasker and reporting are usable once Firebase is configured and master data is entered. The Gantt importer is available at `/import-gantt.html` and is restricted to manager/admin profiles.
