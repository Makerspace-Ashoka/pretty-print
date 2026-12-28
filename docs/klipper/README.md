# Klipper macros for the Voron 2.4 350s

`pretty_macros.cfg` is on November (192.168.30.117), included from `printer.cfg` after the other includes. Aden (192.168.30.126) still has the 2026-12-27 version, which loads at the front, until its purge bucket and brush are confirmed. The file needs `clean_nozzle.cfg`, which holds where the bucket and brush are. On November that file's `variable_purge_len` is 20, to make up for the 10 mm a load pulls back. Its `variable_tube_top` is 8.5, the wipe height, its `variable_purge_z` (added for this, and needed by `pretty_macros.cfg`) is 13, the height every purge is at, and its `variable_cross_z` is 35, the height it crosses the bed at. Its `variable_bucket_pos` is 0: every purge goes to the left of the brush, seen from the front (1 is the right).

- **PAUSE**: saves where it was and the temperatures, then pulls the filament back 1 mm. It lifts 10 mm (never past Z max) and parks at the rear centre, clear of the Euclid dock at the back left.
- **RESUME**: heats back up if it cooled, then pushes the filament back. It moves over the saved spot at the parked height, and RESUME_BASE lowers it and carries on.
- **CANCEL_PRINT**: pulls the filament back 5 mm, lifts 10 mm and parks at the rear, then turns the heaters and part fan off. The motors stay on, because on a V2.4 the gantry drops without them.
- **LOAD_FILAMENT TEMP=** and **UNLOAD_FILAMENT TEMP=**: home only if needed, rise to Z 35 or more, go to the bucket at the back and lower there, then heat. Take prints off the bed first.
  - Load feeds 50 mm, purges 100 mm, wipes and pulls back 10 mm.
  - Unload purges 30 mm, wipes and pulls the filament out.
  - Both then set the nozzle to 0 and finish without waiting for it to cool, so another command can follow at once.
  - If a print is paused, they work at the front at its temperature and leave the heater on, for a filament change.
- **M600**: pauses.
- **[idle_timeout]**: after 30 minutes paused, the heaters go off but the motors stay on, so RESUME still works.

Settings are the `variable_` lines in `[gcode_macro _PRETTY]`. Klipper's Z max (310) is the real height: don't raise it. The slicer's height follows it.
