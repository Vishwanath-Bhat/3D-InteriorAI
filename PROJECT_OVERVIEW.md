# InteriorAI Project Overview

InteriorAI is a prototype pipeline for turning room or blueprint imagery into useful 3D interior planning assets. The project currently has two main tracks:

- A Python computer-vision pipeline for depth, point clouds, mesh generation, and object detection from room images.
- A blueprint reconstruction web app that converts floorplan images into a 3D shell, previews it in the browser, supports furniture placement, wall painting, and electrical cabling visualization.

## Repository Layout

```text
.
  main.py                         CLI for room-image depth, point cloud, mesh, and detection output
  scripts/                        Depth, detection, point cloud, Blender, segmentation helpers
  data/                           Example room image input
  output/                         Generated room-image outputs
  blueprint_tool/                 Blueprint-to-3D reconstruction API and tools
  frontend/                       React/Vite browser UI
  3d-models/furniture/            GLB furniture models used by the viewer
  requirements*.txt               Python dependency lists
```

## Python Room Image Pipeline

`main.py` processes a room image and can generate:

- MiDaS depth map: `output/depth.png`
- point cloud: `output/scene.ply`
- smoothed mesh: `output/scene_mesh.ply`
- YOLO detections: `output/detections.jpg` and `output/detections.json`

Useful command:

```powershell
python main.py --image data/room.jpeg
```

## Blueprint Reconstruction Backend

`blueprint_tool/reconstruct_walls.py` converts a 2D blueprint into a Blender-friendly 3D shell:

- floor slab
- wall geometry
- detected doors and door swings
- detected windows/openings
- detected stairs
- output masks and debug overlay
- `house_shell.obj` and `house_shell.mtl`

The Flask API in `blueprint_tool/server.py` exposes:

- `POST /api/reconstruct` to run reconstruction
- `GET /api/output/<file>` to serve generated artifacts
- `GET /api/furniture-models` and `/api/furniture-model/<file>` for GLB furniture
- `GET /api/electrical-plan` for wall-mask-based cabling suggestions

Run backend:

```powershell
venv\Scripts\python.exe blueprint_tool\server.py
```

## Electrical Cabling Planner

`blueprint_tool/electrical_plan.py` builds an electrical suggestion plan from generated masks:

- uses `wall_mask.png`, `floor_mask.png`, and `features.json`
- detects room-like regions from floor area minus wall barriers
- places useful outlets based on room context instead of fixed spacing
- suggests TV/media, general, charging, fridge, counter, washing machine, AC, switchboard, light, and fan points
- routes cable paths along wall-mask/raceway paths instead of direct diagonal lines

This is a visualization and planning aid, not a code-compliant electrical drawing.

## Frontend App

The frontend is a React + TypeScript + Vite app in `frontend/`.

Main features:

- splash loader and branded workspace
- demo or uploaded blueprint reconstruction
- parameter controls for wall height, width, thresholding, colors, and feature inclusion
- 3D OBJ/MTL preview with Three.js
- furniture catalog from `3d-models/furniture`
- drag/click placement of GLB furniture
- gizmo-based translate/rotate/scale
- numeric transform controls for selected furniture
- vertex-paint wall/surface coloring
- transparent cabling view with highlighted circuits, outlets, switchboards, lights, fans, and appliance points

Frontend structure:

```text
frontend/src/
  app/                         App shell
  config/                      Shared constants
  features/blueprint/          Reconstruction UI and API calls
  features/scene-viewer/       Three.js viewer, furniture, paint, cabling
  features/splash/             Startup splash
  styles/                      Global CSS
```

Run frontend:

```powershell
cd frontend
npm run dev -- --host 127.0.0.1 --port 5173
```

## Recent Work Completed

- Restructured the frontend into feature-focused folders.
- Added Three.js furniture selection, re-selection, and numeric transform controls.
- Added furniture preview and GLB loading from backend-served models.
- Added wall/surface painting by triangle vertex color.
- Added cabling view toggle.
- Added backend electrical plan generation from wall/floor masks.
- Improved cabling from a bounding-box overlay to wall-mask-aware routing.
- Reduced repeated socket patterns by deriving outlet suggestions from room-like regions.
- Fixed cabling coordinate mapping so routes align to wall geometry instead of the whole floor slab.

## Verification Commands

Backend checks:

```powershell
venv\Scripts\python.exe -m py_compile blueprint_tool\server.py blueprint_tool\electrical_plan.py
venv\Scripts\python.exe -c "import sys; sys.path.insert(0, 'blueprint_tool'); from server import app; c=app.test_client(); r=c.get('/api/electrical-plan'); print(r.status_code, r.json['ok'], len(r.json['ports']), len(r.json['routes']))"
```

Frontend checks:

```powershell
cd frontend
npm run lint
npm run build
```

## Current Limitations

- Electrical planning is heuristic and should be validated by a licensed electrician.
- Room detection depends on the quality of wall and floor masks.
- Furniture placement is interactive only; placed furniture is not yet persisted.
- The Three.js viewer bundle is large because it includes 3D loaders and controls.
