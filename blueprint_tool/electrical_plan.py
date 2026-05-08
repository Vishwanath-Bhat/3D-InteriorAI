from __future__ import annotations

import json
from collections import deque
from pathlib import Path
from typing import Any

import cv2
import numpy as np


def _mask_bounds(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        raise ValueError("No wall pixels found")
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def _bbox_center(bbox: list[int] | tuple[int, int, int, int]) -> tuple[float, float]:
    x, y, width, height = bbox
    return x + width / 2.0, y + height / 2.0


def _point_side(point: tuple[float, float] | list[float], bounds: tuple[int, int, int, int]) -> str:
    x0, y0, x1, y1 = bounds
    x, y = point
    distances = {
        "left": abs(x - x0),
        "right": abs(x - x1),
        "top": abs(y - y0),
        "bottom": abs(y - y1),
    }
    return min(distances, key=distances.get)


def _dedupe_path(points: list[list[float]]) -> list[list[float]]:
    deduped: list[list[float]] = []
    for point in points:
        if deduped and abs(deduped[-1][0] - point[0]) < 1e-6 and abs(deduped[-1][1] - point[1]) < 1e-6:
            continue
        deduped.append(point)
    return deduped


def _outer_wall_fallback_path(
    source_point: tuple[float, float],
    target_point: tuple[float, float],
    bounds: tuple[int, int, int, int],
) -> list[list[float]]:
    """Return an orthogonal route along the outer wall raceway, never a diagonal star line."""
    x0, y0, x1, y1 = bounds
    sx, sy = source_point
    tx, ty = target_point
    side = _point_side(target_point, bounds)

    if side == "top":
        points = [(sx, sy), (sx, y0), (tx, y0), (tx, ty)]
    elif side == "right":
        points = [(sx, sy), (sx, y0), (x1, y0), (x1, ty), (tx, ty)]
    elif side == "bottom":
        points = [(sx, sy), (sx, y0), (x1, y0), (x1, y1), (tx, y1), (tx, ty)]
    else:
        points = [(sx, sy), (sx, ty), (tx, ty)]

    return _dedupe_path([[float(x), float(y)] for x, y in points])


def _add_candidate(
    candidates: list[dict[str, Any]],
    kind: str,
    label: str,
    circuit: str,
    px: float,
    py: float,
    height_ratio: float,
    load: str,
) -> None:
    candidates.append(
        {
            "kind": kind,
            "label": label,
            "circuit": circuit,
            "px": float(px),
            "py": float(py),
            "height_ratio": float(height_ratio),
            "load": load,
        }
    )


def _dedupe_candidates(candidates: list[dict[str, Any]], min_dist: float = 34.0) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for item in candidates:
        if item["kind"] in {"switchboard", "ceiling_light", "ceiling_fan"}:
            kept.append(item)
            continue
        too_close = False
        for other in kept:
            if other["kind"] != item["kind"]:
                continue
            dx = other["px"] - item["px"]
            dy = other["py"] - item["py"]
            if (dx * dx + dy * dy) ** 0.5 < min_dist:
                too_close = True
                break
        if not too_close:
            kept.append(item)
    return kept


def _room_center(room: dict[str, Any]) -> tuple[float, float]:
    x, y, width, height = room["bbox"]
    return x + width / 2.0, y + height / 2.0


def _room_wall_point(room: dict[str, Any], side: str, along: float) -> tuple[float, float]:
    x, y, width, height = room["bbox"]
    along = max(0.12, min(0.88, along))
    if side == "top":
        return x + width * along, y
    if side == "bottom":
        return x + width * along, y + height
    if side == "left":
        return x, y + height * along
    return x + width, y + height * along


def _room_sides_by_length(room: dict[str, Any]) -> list[str]:
    _, _, width, height = room["bbox"]
    return ["top", "bottom", "left", "right"] if width >= height else ["left", "right", "top", "bottom"]


def _room_exterior_side(room: dict[str, Any], bounds: tuple[int, int, int, int]) -> str:
    x0, y0, x1, y1 = bounds
    x, y, width, height = room["bbox"]
    distances = {
        "top": abs(y - y0),
        "bottom": abs(y + height - y1),
        "left": abs(x - x0),
        "right": abs(x + width - x1),
    }
    return min(distances, key=distances.get)


def _detect_rooms(floor_mask: np.ndarray | None, wall_mask: np.ndarray, bounds: tuple[int, int, int, int]) -> list[dict[str, Any]]:
    x0, y0, x1, y1 = bounds
    if floor_mask is None:
        floor_mask = np.zeros_like(wall_mask)
        cv2.rectangle(floor_mask, (x0, y0), (x1, y1), 255, thickness=-1)

    wall_barrier = cv2.dilate(wall_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (11, 11)), iterations=1)
    interior = np.where((floor_mask > 0) & (wall_barrier == 0), 255, 0).astype(np.uint8)
    interior = cv2.morphologyEx(interior, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)), iterations=1)
    count, labels, stats, centroids = cv2.connectedComponentsWithStats(interior, connectivity=8)

    total_area = max(1, int(np.count_nonzero(interior)))
    min_area = max(900, int(total_area * 0.018))
    rooms: list[dict[str, Any]] = []
    for label in range(1, count):
        x, y, width, height, area = stats[label]
        if area < min_area or width < 24 or height < 24:
            continue
        rooms.append(
            {
                "id": f"room-{len(rooms) + 1}",
                "bbox": [int(x), int(y), int(width), int(height)],
                "area": int(area),
                "centroid": [float(centroids[label][0]), float(centroids[label][1])],
            }
        )

    if not rooms:
        rooms.append(
            {
                "id": "room-1",
                "bbox": [int(x0), int(y0), int(x1 - x0), int(y1 - y0)],
                "area": int((x1 - x0) * (y1 - y0)),
                "centroid": [float((x0 + x1) / 2), float((y0 + y1) / 2)],
            }
        )

    rooms.sort(key=lambda room: room["area"], reverse=True)
    for index, room in enumerate(rooms, start=1):
        room["rank"] = index
    return rooms[:10]


def _nearest_room(rooms: list[dict[str, Any]], target: tuple[float, float]) -> dict[str, Any]:
    tx, ty = target
    return min(rooms, key=lambda room: (_room_center(room)[0] - tx) ** 2 + (_room_center(room)[1] - ty) ** 2)


def _nearest_room_except(
    rooms: list[dict[str, Any]],
    target: tuple[float, float],
    excluded: dict[str, Any],
) -> dict[str, Any]:
    choices = [room for room in rooms if room is not excluded]
    return _nearest_room(choices or rooms, target)


def _build_candidates(
    features: dict[str, Any],
    wall_mask: np.ndarray,
    floor_mask: np.ndarray | None,
    bounds: tuple[int, int, int, int],
) -> list[dict[str, Any]]:
    x0, y0, x1, y1 = bounds
    width = max(1, x1 - x0)
    height = max(1, y1 - y0)
    rooms = _detect_rooms(floor_mask, wall_mask, bounds)
    candidates: list[dict[str, Any]] = []

    largest_area = max(room["area"] for room in rooms)
    for room in rooms:
        rank = int(room["rank"])
        sides = _room_sides_by_length(room)
        room_kind = "Living" if rank == 1 else "Room"
        large_room = room["area"] >= largest_area * 0.45
        medium_room = room["area"] >= largest_area * 0.22

        if rank == 1:
            px, py = _room_wall_point(room, sides[0], 0.5)
            _add_candidate(candidates, "media_socket", "TV/media outlet", "general_power", px, py, 0.22, "tv_media")
            px, py = _room_wall_point(room, sides[1], 0.32)
            _add_candidate(candidates, "general_socket", "Living convenience outlet", "general_power", px, py, 0.16, "low")
            px, py = _room_wall_point(room, sides[1], 0.72)
            _add_candidate(candidates, "charging_socket", "Living charging outlet", "general_power", px, py, 0.18, "low")
        elif medium_room:
            px, py = _room_wall_point(room, sides[0], 0.28)
            _add_candidate(candidates, "charging_socket", f"{room_kind} {rank} bedside/desk outlet", "general_power", px, py, 0.18, "low")
            px, py = _room_wall_point(room, sides[1], 0.72)
            _add_candidate(candidates, "general_socket", f"{room_kind} {rank} convenience outlet", "general_power", px, py, 0.16, "low")
        else:
            px, py = _room_wall_point(room, sides[0], 0.5)
            _add_candidate(candidates, "general_socket", f"Compact room {rank} outlet", "general_power", px, py, 0.16, "low")

    # Dedicated appliance circuits. These are suggestions based on common room placement.
    kitchen_room = _nearest_room(rooms, (x1 - width * 0.18, y0 + height * 0.2))
    utility_room = _nearest_room_except(rooms, (x0 + width * 0.16, y1 - height * 0.16), kitchen_room)
    k_side = _room_exterior_side(kitchen_room, bounds)
    fridge_x, fridge_y = _room_wall_point(kitchen_room, k_side, 0.36)
    _add_candidate(
        candidates,
        "fridge_outlet",
        "Fridge dedicated outlet",
        "dedicated_appliance",
        fridge_x,
        fridge_y,
        0.28,
        "fridge",
    )
    counter_x, counter_y = _room_wall_point(kitchen_room, k_side, 0.68)
    _add_candidate(
        candidates,
        "counter_socket",
        "Kitchen counter outlet",
        "dedicated_appliance",
        counter_x,
        counter_y,
        0.42,
        "kitchen_counter",
    )
    washer_side = "bottom" if utility_room["bbox"][1] + utility_room["bbox"][3] > y0 + height * 0.55 else "left"
    washer_x, washer_y = _room_wall_point(utility_room, washer_side, 0.28)
    _add_candidate(
        candidates,
        "washing_machine_outlet",
        "Washing machine outlet",
        "dedicated_appliance",
        washer_x,
        washer_y,
        0.22,
        "washing_machine",
    )

    ac_rooms = [room for room in rooms if room["area"] >= largest_area * 0.22][:4]
    for i, room in enumerate(ac_rooms, start=1):
        side = _room_exterior_side(room, bounds)
        px, py = _room_wall_point(room, side, 0.5)
        _add_candidate(candidates, "ac_point", f"AC point room {int(room['rank'])}", "hvac", px, py, 0.76, "air_conditioner")

    # Switchboards near detected doors.
    for i, door in enumerate(features.get("doors", [])[:8], start=1):
        bbox = door.get("bbox")
        if isinstance(bbox, list) and len(bbox) == 4:
            px, py = _bbox_center(bbox)
            _add_candidate(candidates, "switchboard", f"Switchboard {i}", "lighting", px, py, 0.42, "switches")

    # Ceiling lighting/fan points are room-derived. Final drops branch off the nearest wall.
    for room in rooms:
        cx, cy = room["centroid"]
        _add_candidate(
            candidates,
            "ceiling_light",
            f"Ceiling light room {int(room['rank'])}",
            "lighting",
            cx,
            cy,
            0.94,
            "light",
        )

    fan_rooms = [room for room in rooms if room["area"] >= largest_area * 0.24][:3]
    for room in fan_rooms:
        cx, cy = room["centroid"]
        _add_candidate(
            candidates,
            "ceiling_fan",
            f"Ceiling fan room {int(room['rank'])}",
            "lighting",
            cx,
            cy,
            0.96,
            "fan",
        )

    return _dedupe_candidates(candidates)


class WallRouter:
    def __init__(self, wall_mask: np.ndarray, bounds: tuple[int, int, int, int]) -> None:
        self.bounds = bounds
        height, width = wall_mask.shape
        self.scale = max(1, int(np.ceil(max(height, width) / 460)))
        small_width = max(1, int(np.ceil(width / self.scale)))
        small_height = max(1, int(np.ceil(height / self.scale)))
        self.height, self.width = small_height, small_width
        small = cv2.resize(wall_mask, (small_width, small_height), interpolation=cv2.INTER_AREA)
        occupied = (small > 20).astype(np.uint8) * 255

        # Household wiring is normally grouped into wall raceways. Door/window gaps in the
        # detected mask should not break the routing graph, so bridge gaps along horizontal
        # and vertical wall runs before pathfinding.
        close_long = max(9, int(round(36 / self.scale)))
        close_short = max(3, int(round(9 / self.scale)))
        horizontal = cv2.morphologyEx(
            occupied,
            cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_RECT, (close_long, close_short)),
            iterations=1,
        )
        vertical = cv2.morphologyEx(
            occupied,
            cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_RECT, (close_short, close_long)),
            iterations=1,
        )
        occupied = cv2.bitwise_or(horizontal, vertical)
        occupied = cv2.dilate(occupied, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)), iterations=1)

        x0, y0, x1, y1 = bounds
        sx0, sy0 = self.to_cell(x0, y0)
        sx1, sy1 = self.to_cell(x1, y1)
        sx0 = max(0, min(small_width - 1, sx0))
        sx1 = max(0, min(small_width - 1, sx1))
        sy0 = max(0, min(small_height - 1, sy0))
        sy1 = max(0, min(small_height - 1, sy1))
        occupied[sy0 : sy0 + 1, sx0 : sx1 + 1] = 255
        occupied[sy1 : sy1 + 1, sx0 : sx1 + 1] = 255
        occupied[sy0 : sy1 + 1, sx0 : sx0 + 1] = 255
        occupied[sy0 : sy1 + 1, sx1 : sx1 + 1] = 255

        self.occupied = occupied > 0

    def to_cell(self, px: float, py: float) -> tuple[int, int]:
        cx = int(round(px / self.scale))
        cy = int(round(py / self.scale))
        return max(0, min(self.width - 1, cx)), max(0, min(self.height - 1, cy))

    def to_pixel(self, cell: tuple[int, int]) -> tuple[float, float]:
        return (cell[0] + 0.5) * self.scale, (cell[1] + 0.5) * self.scale

    def nearest_wall(self, px: float, py: float, max_radius: int = 55) -> tuple[int, int]:
        cx, cy = self.to_cell(px, py)
        if self.occupied[cy, cx]:
            return cx, cy

        for radius in range(1, max_radius + 1):
            x_start = max(0, cx - radius)
            x_end = min(self.width - 1, cx + radius)
            y_start = max(0, cy - radius)
            y_end = min(self.height - 1, cy + radius)

            candidates: list[tuple[int, int]] = []
            for x in range(x_start, x_end + 1):
                candidates.append((x, y_start))
                candidates.append((x, y_end))
            for y in range(y_start + 1, y_end):
                candidates.append((x_start, y))
                candidates.append((x_end, y))

            best = None
            best_dist = float("inf")
            for x, y in candidates:
                if not self.occupied[y, x]:
                    continue
                dist = (x - cx) * (x - cx) + (y - cy) * (y - cy)
                if dist < best_dist:
                    best = (x, y)
                    best_dist = dist
            if best is not None:
                return best
        return cx, cy

    def route_from(self, source: tuple[int, int]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        dist = np.full((self.height, self.width), -1, dtype=np.int32)
        parent_x = np.full((self.height, self.width), -1, dtype=np.int16)
        parent_y = np.full((self.height, self.width), -1, dtype=np.int16)
        sx, sy = source
        queue: deque[tuple[int, int]] = deque([(sx, sy)])
        dist[sy, sx] = 0

        while queue:
            x, y = queue.popleft()
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if nx < 0 or nx >= self.width or ny < 0 or ny >= self.height:
                    continue
                if not self.occupied[ny, nx] or dist[ny, nx] >= 0:
                    continue
                dist[ny, nx] = dist[y, x] + 1
                parent_x[ny, nx] = x
                parent_y[ny, nx] = y
                queue.append((nx, ny))
        return dist, parent_x, parent_y

    def path_to(
        self,
        source: tuple[int, int],
        target: tuple[int, int],
        dist: np.ndarray,
        parent_x: np.ndarray,
        parent_y: np.ndarray,
    ) -> list[list[float]]:
        if dist[target[1], target[0]] < 0:
            return _outer_wall_fallback_path(self.to_pixel(source), self.to_pixel(target), self.bounds)

        cells = [target]
        current = target
        while current != source:
            x, y = current
            px = int(parent_x[y, x])
            py = int(parent_y[y, x])
            if px < 0 or py < 0:
                break
            current = (px, py)
            cells.append(current)
        cells.reverse()
        return self._simplify(cells)

    def _simplify(self, cells: list[tuple[int, int]]) -> list[list[float]]:
        if len(cells) <= 2:
            return [list(self.to_pixel(cell)) for cell in cells]

        simplified = [cells[0]]
        last_dir = (cells[1][0] - cells[0][0], cells[1][1] - cells[0][1])
        since_keep = 0
        for index in range(1, len(cells) - 1):
            current = cells[index]
            nxt = cells[index + 1]
            direction = (nxt[0] - current[0], nxt[1] - current[1])
            since_keep += 1
            if direction != last_dir or since_keep >= 22:
                simplified.append(current)
                last_dir = direction
                since_keep = 0
        simplified.append(cells[-1])
        return [list(self.to_pixel(cell)) for cell in simplified]


def build_electrical_plan(output_dir: Path) -> dict[str, Any]:
    wall_path = output_dir / "wall_mask.png"
    floor_path = output_dir / "floor_mask.png"
    features_path = output_dir / "features.json"

    wall_mask = cv2.imread(str(wall_path), cv2.IMREAD_GRAYSCALE)
    if wall_mask is None:
        raise FileNotFoundError("wall_mask.png not found")
    floor_mask = cv2.imread(str(floor_path), cv2.IMREAD_GRAYSCALE) if floor_path.is_file() else None

    features: dict[str, Any] = {}
    if features_path.is_file():
        features = json.loads(features_path.read_text(encoding="utf-8"))

    bounds = _mask_bounds(wall_mask)
    router = WallRouter(wall_mask, bounds)
    x0, y0, x1, y1 = bounds
    source_px = x0
    source_py = y0
    source = router.nearest_wall(source_px, source_py)
    source_pixel = router.to_pixel(source)
    dist, parent_x, parent_y = router.route_from(source)

    candidates = _build_candidates(features, wall_mask, floor_mask, bounds)
    ports: list[dict[str, Any]] = []
    routes: list[dict[str, Any]] = []

    for index, item in enumerate(candidates, start=1):
        is_ceiling = item["kind"] in {"ceiling_light", "ceiling_fan"}
        wall_cell = router.nearest_wall(item["px"], item["py"])
        wall_pixel = router.to_pixel(wall_cell)
        port_position = [item["px"], item["py"]] if is_ceiling else list(wall_pixel)
        port_id = f"port-{index}"
        route_id = f"route-{index}"
        route_points = router.path_to(source, wall_cell, dist, parent_x, parent_y)

        ports.append(
            {
                "id": port_id,
                "kind": item["kind"],
                "label": item["label"],
                "circuit": item["circuit"],
                "height_ratio": item["height_ratio"],
                "load": item["load"],
                "position": port_position,
                "wall_position": list(wall_pixel),
            }
        )
        routes.append(
            {
                "id": route_id,
                "port_id": port_id,
                "kind": item["kind"],
                "label": item["label"],
                "circuit": item["circuit"],
                "height_ratio": 0.82 if item["circuit"] != "lighting" else 0.9,
                "points": route_points,
            }
        )

    return {
        "ok": True,
        "method": "wall-mask routed electrical suggestion",
        "mask": {
            "width": int(wall_mask.shape[1]),
            "height": int(wall_mask.shape[0]),
            "bounds": [int(v) for v in bounds],
        },
        "source_panel": {
            "label": "Main distribution board",
            "position": list(source_pixel),
            "height_ratio": 0.34,
        },
        "circuits": [
            {"id": "general_power", "label": "General sockets and charging", "color": "#9eff7a"},
            {"id": "dedicated_appliance", "label": "Fridge and washing machine", "color": "#ffd166"},
            {"id": "hvac", "label": "AC points", "color": "#c084fc"},
            {"id": "lighting", "label": "Lights, switches, fans", "color": "#20d7ff"},
        ],
        "ports": ports,
        "routes": routes,
        "notes": [
            "Suggested routes follow the reconstructed wall mask where possible.",
            "Dedicated appliance loads are separated from general sockets.",
            "Final validation by a licensed electrician is required before real installation.",
        ],
    }
