# InteriorAI Frontend

React + TypeScript + Vite app for reconstructing blueprint images into a 3D shell, previewing OBJ/MTL output, painting surfaces, and placing GLB furniture.

## Scripts

- `npm run dev` starts the Vite development server.
- `npm run build` type-checks and builds the production bundle.
- `npm run lint` runs ESLint.
- `npm run preview` serves the built app locally.

The frontend proxies `/api` requests to `http://127.0.0.1:5055` from `vite.config.ts`.

## Source Layout

```text
src/
  app/                         App shell and app-level composition
  config/                      Shared app/API constants
  features/
    blueprint/                 Reconstruction workflow and backend service calls
      services/
    scene-viewer/              Three.js OBJ/MTL viewer, furniture tools, painting helpers
      components/
      services/
      three/
    splash/                    Startup splash screen
  styles/                      Global stylesheet
  assets/                      Static source assets
  main.tsx                     Vite entry point
```

Feature folders own their UI, domain services, and local helpers. Shared constants live in `src/config`, and the Vite entry point stays at `src/main.tsx`.
