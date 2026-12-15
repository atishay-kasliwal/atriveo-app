# Notification settings and application reminders

Settings now has focused navigation for Notifications, Job alerts, Network alerts, Apply reminders, Daily goal, Location and Widgets. Desktop uses a side menu; phones use a horizontal section menu. Existing widget and location preferences remain intact. Notification drafts persist while switching sections and are saved with an explicit Save changes button; failed loads disable editing and failed saves retain the draft.

Notification preferences are stored per authenticated email in MongoDB `app_settings`, through `/api/push/preferences` → authenticated `/push/preferences`. Existing Pages session/admin checks, same-origin JSON checks, backend token and verified user forwarding apply. The global switch and category switches gate the real sender, including Loops. Test sends intentionally bypass user pauses. Foreground sound stays a device preference; iPhone background sound remains controlled by the system.

Application reminders default to every three hours from 9 AM until before 9 PM, below the daily goal only. The default time zone is America/New_York; it is configurable with quiet hours. The daily application count remains based on New York dates, consistent with the existing widget. Reminders have a 30-minute delivery window and a date/hour deduplication key, so restarts do not replay old slots. The account's website goal is forwarded to the worker when notification settings load and when a goal change is saved. Existing milestone behavior retains its existing shared goal.

Job alerts are off until enabled. Users can follow up to 30 companies and 30 role phrases, combine lists with OR/AND and choose a threshold from 1 to 1,000 new postings. Company names match exactly after case/punctuation normalization; role phrases match title words. FDE expands to Forward Deployed, not Solutions Engineer. Empty lists match all new postings.

The worker uses a persisted Mongo ObjectId cursor instead of mutable scrape timestamps. It starts after opt-in without alerting on the existing database. URLs already stored before the cursor, and duplicate URLs within a batch, do not count again. Pipeline inserts must use normal monotonic ObjectIds; records imported with historical IDs or custom string IDs are outside this initial monitor. New-job batches wait through quiet hours; other notification events encountered during quiet hours or category opt-out are marked skipped to avoid a later flood. Changing job filters resets pending monitoring; existing alert lists remain available until expiry.

Batch contents are persisted before delivery. Failed sends retry the same batch through the existing delivery lease; successful devices are not repeated. Tapping the notification opens `/job-alerts?batch=…`, which reads the exact list using `/api/push/batch?id=…`. Backend reads require the same user identity as the batch owner; batches expire after 90 days. Workers process at most 1,000 newly inserted records per poll. Indexes use the existing jobs `_id` index and the batch expiry index.

Validation includes settings behavior at desktop/iPhone widths, permission enablement, invalid settings, goal sync failures, DST/quiet hour boundaries, per-account reminder goals, deduplication/retry and batch ownership. Browser screenshots use fixture data and are generated under `output/settings/`.

Deploy only after the PR is merged into main, using the repository's normal clean-main deployment process for both the Pages app and worker. No migration or deployment is performed by this change. Native iPhone widgets and Lucky Hour Live Activities remain separate work.

## Network job alerts

Network alerts have their own opt-in switch and batch threshold (default one new job), independent of manual company/role filters. The Settings section lists deduplicated employers and connection counts, with a link to manage people in Network. It reads the same shared, admin-only My network data as the Network screen; alert preferences and delivery batches remain scoped to the authenticated subscriber.

Employers come from active people's company fields, with a direct company source as a fallback. Archived people, people kept in separate event maps and map-only company sources are excluded. An event or staffing source name is never treated as an employer. The worker re-reads this list each poll, follows new employers for future postings, and removes pending jobs for employers no longer represented. It preserves the cursor when people change, so existing postings are not re-announced. With no employers, it advances the cursor without treating an empty filter as “all companies”.

The global notification pause and quiet hours apply. Tapping opens the exact batch with a Network link; no contact names or email addresses are included in the push. Existing manual job-alert cursor IDs remain compatible, and changing manual filters does not reset Network monitoring. The two alert types can be enabled separately.
