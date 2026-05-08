# Blueprint Wall Reconstructor

This tool converts a 2D house blueprint/floorplan image into a simple 3D shell:

- floor slab
- painted walls
- detected doors
- detected windows/openings
- detected stairs
- no furniture/interior objects yet

It exports Blender-friendly OBJ/MTL files.

## Run With Your Blueprint

Put your file here:

```text
blueprint_tool/data/blueprint.jpeg
```

`blueprint.jpg` also works.

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32
```

Outputs are written to:

```text
blueprint_tool/output/house_shell.obj
blueprint_tool/output/house_shell.mtl
blueprint_tool/output/wall_mask.png
blueprint_tool/output/floor_mask.png
blueprint_tool/output/door_mask.png
blueprint_tool/output/window_mask.png
blueprint_tool/output/stair_mask.png
blueprint_tool/output/debug_overlay.png
blueprint_tool/output/features.json
```

Import `house_shell.obj` in Blender.

## Better Quality Settings

If walls are too chunky:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --cell-size 2
```

If text/dimensions are getting detected as walls:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --kernel-size 11 --min-component-area 1000
```

If walls are missing:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --dark-threshold 180 --kernel-size 5
```

Set wall paint:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --wall-color "#f2eadf" --floor-color "#d7c3a5"
```

Tune window height/sill:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --window-sill-height 3 --window-height 4
```

Disable detected doors/windows/stairs:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --no-include-features
```

If the floor footprint is too rectangular, use the older contour mode:

```powershell
python blueprint_tool/reconstruct_walls.py --real-width 32 --floor-mode contour
```

The debug overlay colors are:

```text
green = walls
blue = windows/openings
cyan = door swings
red = stairs
light blue fill = floor footprint
```

## Demo

```powershell
python blueprint_tool/reconstruct_walls.py --demo
```

This creates a small demo blueprint and exports a model from it.
