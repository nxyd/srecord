0.2.0 (2026-12-07)

- Highlight record types, byte counts, addresses, data and checksums separately. Use the declared byte count to locate the checksum and keep trailing characters uncoloured.
- Preserve highlighting for complete bytes in partial records and flag malformed byte counts, invalid start codes and unsupported record types.
- Report the exact field at fault in the Problems panel, including bad checksums and truncated records. Warn about trailing characters after a complete record.
- Repair records with readable headers and data, including truncated records and lowercase start codes. Preserve records that cannot be read safely.
- Update diagnostics and the status bar for the active document and process edits incrementally in large files.
- Support highlighting, diagnostics and manual commands in Restricted Mode. Workspace-controlled repair on save requires trust.

0.1.0 (2026-01-18)

- Update extension logo.

0.0.5 (2022-08-24)

- Fixed #8.

0.0.4 (2022-07-13)

- Add more extensions support.

0.0.3 (2020-04-08)

- Match .srec extension.

0.0.2 (2019-07-12)

- Auto scroll to the found line when using find command.

0.0.1 (2019-07-08)

- Initial release.
