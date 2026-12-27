# Klipper macros for the Voron 2.4 350s

`pretty_macros.cfg` is the same file on Aden (192.168.30.126) and November (192.168.30.117). It is included from each `printer.cfg`, after the other includes.

- **PAUSE**: saves where it was and the temperatures, then pulls the filament back 1 mm. It lifts 10 mm (never past Z max) and parks at the rear centre, clear of the Euclid dock at the back left and the brush at the front.
- **RESUME**: heats back up if it cooled, then pushes the filament back. It moves over the saved spot at the parked height, and RESUME_BASE lowers it and carries on.
- **CANCEL_PRINT**: pulls the filament back 5 mm, lifts 10 mm and parks at the rear, then turns the heaters and part fan off. The motors stay on, because on a V2.4 the gantry drops without them.
- **LOAD_FILAMENT TEMP=** and **UNLOAD_FILAMENT TEMP=**: home if needed, come to the front and rise to Z 80 or more, then heat. They load and purge, or shape the tip and pull it out, then cool with the part fan to 100 °C. If the print is paused, they work at its temperature and leave the heater on, for a filament change.
- **M600**: pauses.
- **[idle_timeout]**: after 30 minutes paused, the heaters go off but the motors stay on, so RESUME still works.

Settings are the `variable_` lines in `[gcode_macro _PRETTY]`. Klipper's Z max (310) is the real height: don't raise it. The slicer's height follows it.
