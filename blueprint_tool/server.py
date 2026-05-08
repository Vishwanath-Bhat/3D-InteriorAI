"""
Lightweight API for the Inkplane frontend: upload a blueprint (or run demo),
run reconstruct_walls.py, and serve outputs from blueprint_tool/output/.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from werkzeug.utils import secure_filename

TOOL_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = TOOL_DIR.parent
RECONSTRUCT = TOOL_DIR / "reconstruct_walls.py"
OUTPUT_DIR = TOOL_DIR / "output"

ALLOWED_OUTPUT_NAMES = frozenset(
    {
        "house_shell.obj",
        "house_shell.mtl",
        "features.json",
        "wall_mask.png",
        "floor_mask.png",
        "door_mask.png",
        "window_mask.png",
        "stair_mask.png",
        "debug_overlay.png",
    }
)

app = Flask(__name__)
CORS(app, resources={r"/api/*": {"origins": "*"}})


def _truthy(value: str | None) -> bool:
    if value is None:
        return False
    return str(value).lower() in ("1", "true", "yes", "on")


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "service": "inkplane-blueprint-api"})


@app.get("/api/output/<name>")
def output_file(name: str):
    base = Path(name).name
    if base != name or base not in ALLOWED_OUTPUT_NAMES:
        return jsonify({"error": "Forbidden"}), 403
    path = OUTPUT_DIR / base
    if not path.is_file():
        return jsonify({"error": "Not found"}), 404
    return send_from_directory(OUTPUT_DIR, base, max_age=0)


@app.post("/api/reconstruct")
def reconstruct():
    demo = _truthy(request.form.get("demo"))
    upload = request.files.get("image")

    if not demo and (upload is None or upload.filename == ""):
        return jsonify({"error": "Upload a blueprint image or enable Demo mode."}), 400

    upload_dir: str | None = None
    argv = [sys.executable, str(RECONSTRUCT)]

    try:
        if demo:
            argv.append("--demo")
        else:
            upload_dir = tempfile.mkdtemp(prefix="bp_upload_")
            safe = secure_filename(upload.filename) or "blueprint.png"
            image_path = Path(upload_dir) / safe
            upload.save(str(image_path))
            argv.extend(["--image", str(image_path)])

        if request.form.get("real_width"):
            argv.extend(["--real-width", str(float(request.form["real_width"]))])

        if request.form.get("wall_height"):
            argv.extend(["--wall-height", str(float(request.form["wall_height"]))])

        if request.form.get("cell_size"):
            argv.extend(["--cell-size", str(int(request.form["cell_size"]))])

        if request.form.get("dark_threshold"):
            argv.extend(["--dark-threshold", str(int(request.form["dark_threshold"]))])

        if request.form.get("kernel_size"):
            argv.extend(["--kernel-size", str(int(request.form["kernel_size"]))])

        if request.form.get("min_component_area"):
            argv.extend(["--min-component-area", str(int(request.form["min_component_area"]))])

        floor_mode = request.form.get("floor_mode") or "bounds"
        if floor_mode not in ("bounds", "contour"):
            return jsonify({"error": "Invalid floor_mode"}), 400
        argv.extend(["--floor-mode", floor_mode])

        wc = (request.form.get("wall_color") or "").strip()
        if wc:
            argv.extend(["--wall-color", wc])
        fc = (request.form.get("floor_color") or "").strip()
        if fc:
            argv.extend(["--floor-color", fc])

        if _truthy(request.form.get("no_include_features")):
            argv.append("--no-include-features")

        proc = subprocess.run(
            argv,
            cwd=str(PROJECT_ROOT),
            capture_output=True,
            text=True,
            timeout=600,
        )

        if proc.returncode != 0:
            return (
                jsonify(
                    {
                        "ok": False,
                        "error": "Reconstruction failed",
                        "stderr": (proc.stderr or "")[-4000:],
                        "stdout": (proc.stdout or "")[-2000:],
                    }
                ),
                500,
            )

        features_summary: dict | None = None
        features_path = OUTPUT_DIR / "features.json"
        if features_path.is_file():
            try:
                features_summary = json.loads(features_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                features_summary = None

        base = "/api/output"
        artifacts = {
            "obj": f"{base}/house_shell.obj",
            "mtl": f"{base}/house_shell.mtl",
            "features": f"{base}/features.json",
            "debug_overlay": f"{base}/debug_overlay.png",
            "wall_mask": f"{base}/wall_mask.png",
            "floor_mask": f"{base}/floor_mask.png",
            "door_mask": f"{base}/door_mask.png",
            "window_mask": f"{base}/window_mask.png",
            "stair_mask": f"{base}/stair_mask.png",
        }
        return jsonify(
            {
                "ok": True,
                "artifacts": artifacts,
                "features": features_summary,
                "log_tail": (proc.stdout or "")[-1500:],
            }
        )
    finally:
        if upload_dir:
            shutil.rmtree(upload_dir, ignore_errors=True)


def main():
    app.run(host="127.0.0.1", port=5055, debug=False)


if __name__ == "__main__":
    main()
