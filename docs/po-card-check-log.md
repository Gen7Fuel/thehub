# PO card check log

The Hub records a check when the PO form submits a complete fleet card number and the server returns a non-active result, including Card not found. The event includes the selected site, server check time, card ending, authenticated Hub account, and the Fleet customer when a record exists. The full card number is used for the lookup. The log and email show the last four digits. A request identifier prevents a repeated request from logging or notifying twice. Deliberate rechecks have their own identifiers.

Open **Desk → Hub → PO Card Check Log** to review events. Reviewers need the existing Desk Fleet Card Compliance read permission and the Hub `po.cardCheckLog` permission. Add `cardCheckLog` as a child of the PO permission in **The Hub → Settings → Permissions**, then grant it to the appropriate role or user. The API limits results to the reviewer's authorized sites.

The **PO card check notifications** scheduler polls for pending events every minute and queues one notification per event for `mohammad@gen7fuel.com`. Desk shows whether the notification is pending, queued, accepted by the mail relay, failed, or has an uncertain delivery outcome. Reconcile uncertain delivery against the mail relay before replay.

## Release and verify

1. Release the Hub API, worker, scheduler, and frontend together. The new PO frontend uses the new card check endpoint.
2. Grant the Hub permission and ensure reviewers already have the Desk permission. Release Desk after the Hub API is available.
3. In a test environment, perform one active check and one inactive check at an authorized site using synthetic cards. The inactive result should appear in Desk with the correct site, time, and masked card number. Verify one notification in the test email queue.
4. If notifications remain pending, inspect the scheduler and the Hub email worker. For a failed delivery, inspect the email worker and relay before replay.
