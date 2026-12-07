# Motorola S-record for Visual Studio Code

This extension provides support for the [Motorola S-record file format](https://en.wikipedia.org/wiki/SREC_(file_format)).

This extension is based upon keroc's Intel HEX format extension(https://github.com/keroc/hex-fmt)

## Features

![srecord-example](images/example.gif)

### Color syntax

A record is coloured field by field. Every scope name ends in `.srecord`, so a theme can
address this grammar alone: the record type (`keyword.other.record-type.srecord`), the
byte count (`constant.numeric.hex.byte-count.srecord`), the address, or the record count
of an S5 or S6 (`variable.other.address.srecord`), the data
(`string.unquoted.data.srecord`) and the checksum (`entity.name.class.checksum.srecord`).

A record whose start code is a lowercase `s` is coloured as the record it is - the
extension reads it and the repair writes it back with the `S` the format has - and only
the start code itself is marked `invalid.illegal.start-code.srecord`.

Incomplete records keep the highlighting for complete address and data bytes up to the
first broken byte. The grammar marks invalid record types, malformed or undersized byte
counts, leading whitespace and stray start characters with `invalid.illegal` scopes.

The byte count determines where the checksum is highlighted. Trailing characters stay
uncoloured, including extra hexadecimal digits. The Problems panel reports checksum
values that fail validation, truncated records and trailing characters.

### Recognised file types

Files with any of these extensions open as S-record files: `.s19`, `.s28`, `.s37`,
`.s33`, `.s21`, `.sx`, `.srec` and `.mot`. Intel HEX files (`.hex`) use a different
format and are not covered by this extension.

The hexadecimal fields of a record are read in either case, and a record the repair
rewrites is written back in uppercase. The start code is not case tolerant: the format has
an uppercase `S`, and GNU binutils refuses the whole file over a lowercase one
(`Unexpected character 's' in S-record file`), so such a line is reported and the repair
writes it with the `S` the format is documented with.

### Status bar indicators

Adds some information on the status bar:
* Binary size: the total number of data bytes the records declare, without the S-record format overhead. A line that stops early still counts the bytes its byte count declares, which is what the repair fills in. It is shown with a readable unit, for example `1.46 KB`, not as a raw byte count.
* Address of the cursor location in the binary information. This will only appear if the record type is data and if the cursor is on the data field.
* The starting execution location.
* The number of invalid records in the file, shown as `N invalid` next to an error icon. It only appears when at least one record cannot be interpreted.

### File repair

Broken srec files can be repaired either automatically on save or by explicitly calling a command.

![srecord-repair](images/repair.gif)

The repair process is done record by record and is based on each record header (from startcode to record type).
This means that at least the header must be correct to repair a record. Then the data will be fitted to the byte count and the checksum will be updated.

Records whose header is unusable, or that contain non hexadecimal characters where a byte is expected, are considered invalid instead of broken: they are left untouched by the repair, so that no plausible looking but wrong data is ever written into the file.

### Invalid records

A line that is not a sound record is underlined and listed in the Problems panel with the
reason for it, over the characters that reason is about: `does not start with S` over the
first character, `address is not hexadecimal` over the byte that is not one, `checksum does
not match the record` over the two checksum characters, and
`record declares 7 bytes after its count, the line ends after 5` over the last byte the
record does have. The Problems panel names the reporter as `srecord`, so a report of this
extension is not mixed up with one from another.

One kind of marker is a warning rather than an error: characters that follow a record which
is itself complete, because dropping them changes no byte of that record. Nothing else is a
warning, because nothing else leaves the record intact.

No marker is acted on by itself: a line that cannot be interpreted is never rewritten
automatically, so no plausible looking but wrong data is written into the file. The
`N invalid` count on the status bar covers those lines only, so it is never more than the
markers: a record that is readable but does not add up is marked as well - a checksum that
fails, or characters trailing a complete record - and the repair command is what deals
with those.

## Commands

* `Find`: Find the position of a given address in the file. The address is hexadecimal, with or without the `0x` prefix (`0x1005` and `1005` are the same address).
* `Repair`: Repair the opened srec file. Records that are already valid are left as they are.

## Extension Settings

This extension contributes the following settings:

* `srecord.repairOnSave`: tells if a srec file must be repaired when saved (default to false).

## Restricted Mode

Colouring, invalid record markers, the status bar and both commands keep working in
Restricted Mode, in a folder you have not trusted.

Only `srecord.repairOnSave` waits for trust: its workspace value is ignored while the
folder is untrusted, so an opened folder cannot make the extension rewrite records on
every save. Your own user setting is used instead, and everything works normally once you
trust the folder.

## Release Notes

See [CHANGELOG.md](CHANGELOG.md).
