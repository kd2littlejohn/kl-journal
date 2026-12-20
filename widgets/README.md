# AXIS Pioneer companion — draft
The existing Pioneer Planner is the canonical record. This companion is deliberately separate from the full AXIS account: the owner pairs a random revocable capability and an independent AES-GCM key. Only encrypted snapshots and queued commands are stored in the existing private AXIS Store. The companion cannot access the journal, calendar, or family APIs. No new service or subscription is required.

## Setup after deployment and testing
1. Sign in and unlock AXIS. Open Spiritual / Pioneer Planner / iPhone widget.
2. Pair widget and copy the private setup. Do not share the setup or save it in a public repository.
3. Install the script in Scriptable as a new script, then run it and choose Pair / reconnect. Paste setup. Clear the clipboard.
4. Configure a medium Scriptable home-screen widget to run it. Keep the old widget until this is verified.
5. Log minutes. Open AXIS to process the encrypted inbox; review ambiguous same-day entries. The widget reflects the next snapshot after AXIS processes it. Old tracker JSON is untouched; use the explicit import option once if desired.
6. NW Publisher personal activities are not directly accessible. Import the actual date and minutes manually; submit monthly reports in NW Publisher yourself.

## Limits / release gates
- The iPhone/iPad AXIS app must be open, unlocked and synced to reconcile logs and publish snapshots. A locked or closed app cannot decrypt its planner documents. A widget displays the last confirmed snapshot and pending count rather than pretending to have live totals.
- Test the Scriptable WebView's local WebCrypto support, offline and recovery flows on a real iPhone before switching widgets. It fails closed if WebCrypto is unavailable.
- A single pairing is currently supported. Account session and widget capability are distinct; unpair from the AXIS planner to revoke the companion. Pending entries must be resolved first.
- Date-only entries on any already-completed ministry date require explicit duplicate review. Existing planner concurrent edits use its existing document merge policy; simultaneous edits should be tested before production.
- The companion offers manual NW Publisher entry import, not an undocumented API or automated report submission.
