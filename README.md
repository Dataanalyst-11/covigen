# Covigen MIS – Manufacturing Schedule

HTML application built with Firebase Authentication and Cloud Firestore.

## Production planning rules

- The application is branded **MIS**.
- Admin access is granted to profiles whose Firestore `users/{uid}.role` is `admin` (the legacy `manager` role remains accepted for compatibility).
- Product master data stores `holdingDays` and `packagingDays`.
- The planner asks the user to schedule **Manufacturing only**.
- Manufacturing target = batch size.
- Holding target = batch size.
- Packaging target = planned quantity.
- Holding duration is calendar days. For example, manufacturing on 15 December with 3 holding days produces a packaging start date of 18 December.
- Packaging duration is working days. Sunday through Friday are working days; Saturday is excluded.
- Packaging quantity is divided evenly across the scheduled packaging days. Any fractional remainder is placed on the final day so daily targets add exactly to planned quantity.
- If holding days are zero, packaging starts on the manufacturing date. If packaging days are zero, the entire packaging target is scheduled for the immediate packaging date (moving forward if that date is Saturday).
- Holding activities are shown on each calendar date in the holding period, beginning on the manufacturing date; packaging begins after the elapsed holding period.
- Product periods can be added or edited in **Product settings**. Changing product periods does not rewrite existing batches; apply periods before scheduling/importing those batches.

## Importing the first Gantt schedule

Open `import-gantt.html` after signing in with an Admin account and select `imports/gantt_schedule_import.csv`.

The source Gantt contains 35 manufacturing batch references. It contains `Pieces` values but the `Batch Size`, `Holding Days` and `Packaging Days` source columns are blank. In the generated CSV:
- `plannedQty` is populated from source `Pieces`.
- `batchSize`, `holdingDays` and `packagingDays` are intentionally blank and must be completed before import.
- Enter the correct batch size per batch and the two product periods consistently for every batch of the same SKU.
- The importer creates product settings, batches, and the manufacturing/holding/packaging activities from those settings. It stops if required values are blank or duplicate batch references already exist.

Dates are assigned using the selected December start year; January and February dates roll into the following year.

## Deploy

From the project folder:
```bash
firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only hosting
```

Review Firestore security rules before deployment. `firebase.js` contains the Firebase web configuration already present in the supplied project; keep it private to your organization and restrict authorized Firebase users.
