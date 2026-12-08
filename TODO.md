# TODO

Open findings of the code review (2026-12-08), not fixed on purpose. Not in the npm package.

- **Path identity between scan and run.** An item is a path; if it is replaced by another object
  with the same name between the scan and the run, the new one is cleaned. Theoretical for caches;
  Finder renames duplicates in the Trash. Fix if needed: record inode and mtime at scan, compare in
  `run_item`.
- **Stopped or timed-out item.** When the script dies after Stop or on a timeout, the item in progress
  stays pending and selected, though it may be half deleted. Retrying a half-deleted cache is harmless.
  Fix if needed: an `interrupted` status shown in the report.
- **Partial lsof output.** When `lsof` lists some processes of the app but fails on others (a helper
  exited meanwhile), the partial list is used. Treating any failure as "everything in use" would block
  Chrome caches most of the time.
- **Folder swapped during deletion.** `safe_rm` checks the real path, then deletes; something with
  access to your account could swap a folder in between. Out of scope for a personal tool.
- **No report for `--level none` or an empty selection.** Nothing ran, so there is nothing to report;
  the headless output and the daily log still show the scan and analysis.
- **Dry run trusts tasks.** `meta` and `scan` of every task run as ordinary bash (see README).
- **sudo in the dashboard.** Root commands could run in the terminal before the dashboard starts
  (`sudo -v`), but scripts run in their own session and macOS ties sudo credentials to the terminal,
  so cleansh only reports them.
