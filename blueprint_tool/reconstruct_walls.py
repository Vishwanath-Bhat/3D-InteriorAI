import argparse
import json
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np


TOOL_DIR = Path(__file__).resolve().parent
DEFAULT_DATA_DIR = TOOL_DIR / "data"
DEFAULT_OUTPUT_DIR = TOOL_DIR / "output"
DEFAULT_BLUEPRINT_NAMES = ("blueprint.jpeg", "blueprint.jpg")


@dataclass
class Materials:
    wall: tuple[float, float, float]
    floor: tuple[float, float, float]
    door: tuple[float, float, float]
    door_swing: tuple[float, float, float]
    window: tuple[float, float, float]
    stair: tuple[float, float, float]


class ObjBuilder:
    def __init__(self, materials):
        self.materials = materials
        self.vertices = []
        self.faces = []

    def add_face(self, points, material):
        indices = []
        for point in points:
            self.vertices.append(point)
            indices.append(len(self.vertices))
        self.faces.append((material, indices))

    def add_quad(self, a, b, c, d, material):
        self.add_face([a, b, c, d], material)

    def write(self, obj_path):
        obj_path = Path(obj_path)
        obj_path.parent.mkdir(parents=True, exist_ok=True)
        mtl_path = obj_path.with_suffix(".mtl")

        with mtl_path.open("w", encoding="utf-8") as file:
            self._write_material(file, "wall_paint", self.materials.wall)
            self._write_material(file, "floor_finish", self.materials.floor)
            self._write_material(file, "door_panel", self.materials.door)
            self._write_material(file, "door_swing", self.materials.door_swing)
            self._write_material(file, "window_glass", self.materials.window)
            self._write_material(file, "stair_finish", self.materials.stair)

        with obj_path.open("w", encoding="utf-8") as file:
            file.write(f"mtllib {mtl_path.name}\n")
            file.write("o blueprint_house_shell\n")
            for x, y, z in self.vertices:
                file.write(f"v {x:.6f} {y:.6f} {z:.6f}\n")

            current_material = None
            for material, indices in self.faces:
                if material != current_material:
                    file.write(f"usemtl {material}\n")
                    current_material = material
                file.write("f " + " ".join(str(index) for index in indices) + "\n")

    @staticmethod
    def _write_material(file, name, color):
        r, g, b = color
        file.write(f"newmtl {name}\n")
        file.write(f"Kd {r:.6f} {g:.6f} {b:.6f}\n")
        file.write("Ka 0.050000 0.050000 0.050000\n")
        file.write("Ks 0.120000 0.120000 0.120000\n")
        file.write("Ns 18.000000\n\n")


def parse_hex_color(value):
    value = value.strip().lstrip("#")
    if len(value) != 6:
        raise argparse.ArgumentTypeError("Colors must look like #f2eadf")
    try:
        return tuple(int(value[index : index + 2], 16) / 255.0 for index in (0, 2, 4))
    except ValueError as exc:
        raise argparse.ArgumentTypeError("Colors must look like #f2eadf") from exc


def find_default_blueprint():
    for name in DEFAULT_BLUEPRINT_NAMES:
        path = DEFAULT_DATA_DIR / name
        if path.exists():
            return path
    return None


def auto_kernel_size(shape):
    size = max(5, int(round(min(shape[:2]) / 150)))
    return size + 1 if size % 2 == 0 else size


def extract_wall_mask(image, dark_threshold, kernel_size, min_component_area):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    saturation = hsv[:, :, 1]

    dark_neutral = (gray < dark_threshold) & ((saturation < 90) | (gray < 80))
    mask = dark_neutral.astype(np.uint8) * 255

    square = cv2.getStructuringElement(cv2.MORPH_RECT, (kernel_size, kernel_size))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, square, iterations=1)

    axis = max(kernel_size * 5, 21)
    side = max(3, kernel_size // 2)
    horizontal_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (axis, side))
    vertical_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (side, axis))
    horizontal = cv2.morphologyEx(mask, cv2.MORPH_OPEN, horizontal_kernel, iterations=1)
    vertical = cv2.morphologyEx(mask, cv2.MORPH_OPEN, vertical_kernel, iterations=1)
    walls = cv2.bitwise_or(horizontal, vertical)
    walls = cv2.morphologyEx(walls, cv2.MORPH_CLOSE, square, iterations=2)

    filtered = np.zeros_like(walls)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(walls, connectivity=8)
    min_area = min_component_area or max(200, kernel_size * kernel_size * 8)
    for label in range(1, count):
        x, y, width, height, area = stats[label]
        if area >= min_area and max(width, height) >= kernel_size * 3:
            filtered[labels == label] = 255

    return filtered


def hsv_mask(image, lower, upper):
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    return cv2.inRange(hsv, np.array(lower, dtype=np.uint8), np.array(upper, dtype=np.uint8))


def component_boxes(mask, min_area=20):
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    boxes = []
    for label in range(1, count):
        x, y, width, height, area = stats[label]
        if area >= min_area:
            boxes.append(
                {
                    "bbox": (int(x), int(y), int(width), int(height)),
                    "area": int(area),
                    "label": int(label),
                }
            )
    return boxes, labels


def expanded_bbox(bbox, padding, shape):
    x, y, width, height = bbox
    x0 = max(0, x - padding)
    y0 = max(0, y - padding)
    x1 = min(shape[1], x + width + padding)
    y1 = min(shape[0], y + height + padding)
    return x0, y0, x1 - x0, y1 - y0


def boxes_intersect(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return ax < bx + bw and ax + aw > bx and ay < by + bh and ay + ah > by


def bbox_center(bbox):
    x, y, width, height = bbox
    return x + width / 2.0, y + height / 2.0


def orientation_from_bbox(bbox):
    _, _, width, height = bbox
    return "horizontal" if width >= height else "vertical"


def is_line_like(bbox, min_length=30, max_thickness=20):
    _, _, width, height = bbox
    return max(width, height) >= min_length and min(width, height) <= max_thickness


def bbox_inside_bounds(bbox, bounds, padding=20):
    x, y, width, height = bbox
    x0, y0, x1, y1 = bounds
    center_x, center_y = bbox_center(bbox)
    return (x0 - padding) <= center_x <= (x1 + padding) and (y0 - padding) <= center_y <= (y1 + padding)


def component_mask(labels, label_id):
    return (labels == label_id).astype(np.uint8) * 255


def detect_doors(image):
    cyan = hsv_mask(image, (75, 20, 80), (105, 140, 255))
    cyan = cv2.morphologyEx(cyan, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    boxes, labels = component_boxes(cyan, min_area=45)

    doors = []
    door_mask = np.zeros_like(cyan)
    for box in boxes:
        x, y, width, height = box["bbox"]
        if 25 <= width <= 130 and 25 <= height <= 130:
            doors.append({"kind": "door", "bbox": box["bbox"], "area": box["area"]})
            door_mask[labels == box["label"]] = 255

    return doors, door_mask


def detect_windows_and_door_panels(image, wall_mask, doors):
    yellow = hsv_mask(image, (12, 35, 70), (45, 255, 255))
    yellow = cv2.morphologyEx(yellow, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)))
    boxes, labels = component_boxes(yellow, min_area=25)

    bounds = mask_bounds(wall_mask)
    wall_near = cv2.dilate(wall_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (19, 19)), iterations=1)

    door_panels = []
    windows = []
    window_mask = np.zeros_like(yellow)
    door_panel_mask = np.zeros_like(yellow)
    door_zones = [expanded_bbox(door["bbox"], 30, yellow.shape) for door in doors]

    for box in boxes:
        bbox = box["bbox"]
        if not is_line_like(bbox, min_length=45):
            continue
        if not bbox_inside_bounds(bbox, bounds, padding=28):
            continue

        this_component = component_mask(labels, box["label"])
        near_wall = np.count_nonzero(cv2.bitwise_and(this_component, wall_near)) > 0
        if not near_wall:
            continue

        if any(boxes_intersect(bbox, zone) for zone in door_zones) and is_line_like(
            bbox, min_length=25, max_thickness=14
        ):
            door_panels.append({"kind": "door_panel", "bbox": bbox, "orientation": orientation_from_bbox(bbox)})
            door_panel_mask[labels == box["label"]] = 255
        else:
            windows.append({"kind": "window", "bbox": bbox, "orientation": orientation_from_bbox(bbox)})
            window_mask[labels == box["label"]] = 255

    return windows, window_mask, door_panels, door_panel_mask


def count_axis_lines(dark_roi):
    lines = cv2.HoughLinesP(dark_roi, 1, np.pi / 180, threshold=25, minLineLength=18, maxLineGap=4)
    if lines is None:
        return 0
    axis_count = 0
    for line in lines[:, 0]:
        x1, y1, x2, y2 = line
        dx = abs(x2 - x1)
        dy = abs(y2 - y1)
        if dx <= 3 or dy <= 3:
            axis_count += 1
    return axis_count


def detect_stairs(image, floor_mask):
    red = cv2.bitwise_or(
        hsv_mask(image, (0, 40, 70), (10, 255, 255)),
        hsv_mask(image, (165, 40, 70), (179, 255, 255)),
    )
    red = cv2.morphologyEx(red, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (31, 81)))
    boxes, labels = component_boxes(red, min_area=200)

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    dark = (gray < 115).astype(np.uint8) * 255
    floor_near = cv2.dilate(floor_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (25, 25)), iterations=1)

    stairs = []
    stair_mask = np.zeros_like(red)
    for box in boxes:
        x, y, width, height = box["bbox"]
        if width < 80 or height < 40:
            continue
        if width * height > 60000:
            continue
        this_component = component_mask(labels, box["label"])
        if np.count_nonzero(cv2.bitwise_and(this_component, floor_near)) == 0:
            continue

        roi = dark[y : y + height, x : x + width]
        axis_lines = count_axis_lines(roi)
        if axis_lines >= 7:
            stairs.append(
                {
                    "kind": "stairs",
                    "bbox": (x, y, width, height),
                    "orientation": "x" if width >= height else "y",
                    "axis_line_count": int(axis_lines),
                }
            )
            stair_mask[labels == box["label"]] = 255

    return stairs, stair_mask


def detect_plan_features(image, wall_mask, floor_mask):
    doors, door_mask = detect_doors(image)
    windows, window_mask, door_panels, door_panel_mask = detect_windows_and_door_panels(image, wall_mask, doors)
    stairs, stair_mask = detect_stairs(image, floor_mask)

    features = {
        "doors": doors,
        "door_panels": door_panels,
        "windows": windows,
        "stairs": stairs,
    }
    masks = {
        "door_mask": door_mask,
        "door_panel_mask": door_panel_mask,
        "window_mask": window_mask,
        "stair_mask": stair_mask,
    }
    return features, masks


def largest_contour(mask):
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    return max(contours, key=cv2.contourArea)


def make_floor_mask(wall_mask, kernel_size, mode="bounds"):
    if mode == "bounds":
        floor = np.zeros_like(wall_mask)
        x0, y0, x1, y1 = mask_bounds(wall_mask)
        padding = max(kernel_size, 4)
        x0 = max(0, x0 - padding)
        y0 = max(0, y0 - padding)
        x1 = min(wall_mask.shape[1] - 1, x1 + padding)
        y1 = min(wall_mask.shape[0] - 1, y1 + padding)
        cv2.rectangle(floor, (x0, y0), (x1, y1), 255, thickness=-1)
        return floor

    close_size = max(kernel_size * 8, 41)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (close_size, close_size))
    closed = cv2.morphologyEx(wall_mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    closed = cv2.dilate(closed, kernel, iterations=1)

    contour = largest_contour(closed)
    floor = np.zeros_like(wall_mask)
    if contour is None:
        ys, xs = np.where(wall_mask > 0)
        if len(xs) == 0:
            return floor
        padding = close_size
        x0 = max(0, xs.min() - padding)
        y0 = max(0, ys.min() - padding)
        x1 = min(wall_mask.shape[1] - 1, xs.max() + padding)
        y1 = min(wall_mask.shape[0] - 1, ys.max() + padding)
        cv2.rectangle(floor, (x0, y0), (x1, y1), 255, thickness=-1)
        return floor

    cv2.drawContours(floor, [contour], -1, 255, thickness=-1)
    return floor


def mask_bounds(mask):
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        raise ValueError("No walls detected. Try a higher --dark-threshold or lower --kernel-size.")
    return xs.min(), ys.min(), xs.max(), ys.max()


def make_transform(mask, real_width, fallback_scale):
    x0, y0, x1, y1 = mask_bounds(mask)
    width_px = max(1, x1 - x0)
    scale = real_width / width_px if real_width else fallback_scale
    center_x = (x0 + x1) / 2.0
    center_y = (y0 + y1) / 2.0

    def transform(px, py, z):
        return ((px - center_x) * scale, -(py - center_y) * scale, z)

    return transform, scale


def add_mask_slab(builder, mask, transform, cell_size, top_z, bottom_z, material):
    height, width = mask.shape
    cols = int(np.ceil(width / cell_size))
    rows = int(np.ceil(height / cell_size))
    small = cv2.resize(mask, (cols, rows), interpolation=cv2.INTER_AREA)
    occupied = small > 96

    for row in range(rows):
        for col in range(cols):
            if not occupied[row, col]:
                continue

            px0 = col * cell_size
            py0 = row * cell_size
            px1 = min(width, (col + 1) * cell_size)
            py1 = min(height, (row + 1) * cell_size)

            top_nw = transform(px0, py0, top_z)
            top_ne = transform(px1, py0, top_z)
            top_se = transform(px1, py1, top_z)
            top_sw = transform(px0, py1, top_z)
            bot_nw = transform(px0, py0, bottom_z)
            bot_ne = transform(px1, py0, bottom_z)
            bot_se = transform(px1, py1, bottom_z)
            bot_sw = transform(px0, py1, bottom_z)

            builder.add_quad(top_nw, top_ne, top_se, top_sw, material)

            if bottom_z != top_z:
                builder.add_quad(bot_sw, bot_se, bot_ne, bot_nw, material)

            north_open = row == 0 or not occupied[row - 1, col]
            south_open = row == rows - 1 or not occupied[row + 1, col]
            west_open = col == 0 or not occupied[row, col - 1]
            east_open = col == cols - 1 or not occupied[row, col + 1]

            if north_open:
                builder.add_quad(bot_nw, bot_ne, top_ne, top_nw, material)
            if east_open:
                builder.add_quad(bot_ne, bot_se, top_se, top_ne, material)
            if south_open:
                builder.add_quad(bot_se, bot_sw, top_sw, top_se, material)
            if west_open:
                builder.add_quad(bot_sw, bot_nw, top_nw, top_sw, material)


def add_rect_prism(builder, transform, bbox, z0, z1, material, padding=0):
    x, y, width, height = bbox
    x0 = x - padding
    y0 = y - padding
    x1 = x + width + padding
    y1 = y + height + padding

    bottom_nw = transform(x0, y0, z0)
    bottom_ne = transform(x1, y0, z0)
    bottom_se = transform(x1, y1, z0)
    bottom_sw = transform(x0, y1, z0)
    top_nw = transform(x0, y0, z1)
    top_ne = transform(x1, y0, z1)
    top_se = transform(x1, y1, z1)
    top_sw = transform(x0, y1, z1)

    builder.add_quad(top_nw, top_ne, top_se, top_sw, material)
    builder.add_quad(bottom_sw, bottom_se, bottom_ne, bottom_nw, material)
    builder.add_quad(bottom_nw, bottom_ne, top_ne, top_nw, material)
    builder.add_quad(bottom_ne, bottom_se, top_se, top_ne, material)
    builder.add_quad(bottom_se, bottom_sw, top_sw, top_se, material)
    builder.add_quad(bottom_sw, bottom_nw, top_nw, top_sw, material)


def line_bbox_to_prism_bbox(bbox, thickness=8):
    x, y, width, height = bbox
    if width >= height:
        center_y = y + height / 2.0
        return (x, int(round(center_y - thickness / 2)), width, thickness)
    center_x = x + width / 2.0
    return (int(round(center_x - thickness / 2)), y, thickness, height)


def snap_bbox_to_grid(bbox, cell_size):
    x, y, width, height = bbox
    x0 = int(np.floor(x / cell_size) * cell_size)
    y0 = int(np.floor(y / cell_size) * cell_size)
    x1 = int(np.ceil((x + width) / cell_size) * cell_size)
    y1 = int(np.ceil((y + height) / cell_size) * cell_size)
    return x0, y0, max(cell_size, x1 - x0), max(cell_size, y1 - y0)


def align_window_bbox_to_wall(window_bbox, wall_mask, args):
    x, y, width, height = window_bbox
    search = args.window_wall_search_px
    overlap = args.window_wall_overlap_px

    if width >= height:
        roi_x0 = max(0, x - overlap)
        roi_x1 = min(wall_mask.shape[1], x + width + overlap)
        roi_y0 = max(0, y - search)
        roi_y1 = min(wall_mask.shape[0], y + height + search)
        roi = wall_mask[roi_y0:roi_y1, roi_x0:roi_x1]
        row_counts = np.count_nonzero(roi > 0, axis=1)
        row_threshold = max(3, int((roi_x1 - roi_x0) * args.window_wall_projection_ratio))
        rows = np.where(row_counts >= row_threshold)[0]
        if len(rows):
            wall_y0 = roi_y0 + int(rows.min())
            wall_y1 = roi_y0 + int(rows.max()) + 1
        else:
            center_y = y + height / 2.0
            wall_y0 = int(round(center_y - args.window_wall_thickness_px / 2))
            wall_y1 = int(round(center_y + args.window_wall_thickness_px / 2))
        bbox = (x - overlap, wall_y0, width + overlap * 2, wall_y1 - wall_y0)
    else:
        roi_x0 = max(0, x - search)
        roi_x1 = min(wall_mask.shape[1], x + width + search)
        roi_y0 = max(0, y - overlap)
        roi_y1 = min(wall_mask.shape[0], y + height + overlap)
        roi = wall_mask[roi_y0:roi_y1, roi_x0:roi_x1]
        col_counts = np.count_nonzero(roi > 0, axis=0)
        col_threshold = max(3, int((roi_y1 - roi_y0) * args.window_wall_projection_ratio))
        cols = np.where(col_counts >= col_threshold)[0]
        if len(cols):
            wall_x0 = roi_x0 + int(cols.min())
            wall_x1 = roi_x0 + int(cols.max()) + 1
        else:
            center_x = x + width / 2.0
            wall_x0 = int(round(center_x - args.window_wall_thickness_px / 2))
            wall_x1 = int(round(center_x + args.window_wall_thickness_px / 2))
        bbox = (wall_x0, y - overlap, wall_x1 - wall_x0, height + overlap * 2)

    return snap_bbox_to_grid(bbox, args.cell_size)


def inset_bbox_across_wall(bbox, thickness, orientation):
    x, y, width, height = bbox
    if orientation == "horizontal":
        center_y = y + height / 2.0
        return (x, int(round(center_y - thickness / 2)), width, thickness)
    center_x = x + width / 2.0
    return (int(round(center_x - thickness / 2)), y, thickness, height)


def add_feature_geometry(builder, features, masks, wall_mask, transform, args):
    if args.include_door_swings:
        add_mask_slab(
            builder,
            masks["door_mask"],
            transform,
            max(args.cell_size, 3),
            top_z=0.06,
            bottom_z=0.03,
            material="door_swing",
        )

    for panel in features["door_panels"]:
        bbox = line_bbox_to_prism_bbox(panel["bbox"], thickness=args.door_thickness_px)
        add_rect_prism(builder, transform, bbox, 0.0, args.door_height, "door_panel")

    for window in features["windows"]:
        add_window_geometry(builder, transform, wall_mask, window, args)

    for stair in features["stairs"]:
        add_stair_geometry(builder, transform, stair, args)


def add_window_geometry(builder, transform, wall_mask, window, args):
    wall_bbox = align_window_bbox_to_wall(window["bbox"], wall_mask, args)
    glass_bbox = inset_bbox_across_wall(wall_bbox, args.window_thickness_px, window["orientation"])
    sill_z = max(0.0, args.window_sill_height)
    head_z = min(args.wall_height, sill_z + args.window_height)

    if sill_z > 0:
        add_rect_prism(builder, transform, wall_bbox, 0.0, sill_z, "wall_paint")
    if head_z < args.wall_height:
        add_rect_prism(builder, transform, wall_bbox, head_z, args.wall_height, "wall_paint")

    add_rect_prism(builder, transform, glass_bbox, sill_z, head_z, "window_glass")


def add_stair_geometry(builder, transform, stair, args):
    x, y, width, height = stair["bbox"]
    step_count = max(4, args.stair_steps)
    max_height = args.stair_height
    orientation = stair["orientation"]

    for step in range(step_count):
        top_z = max_height * (step + 1) / step_count
        if orientation == "x":
            px0 = x + width * step / step_count
            px1 = x + width * (step + 1) / step_count
            bbox = (int(round(px0)), y, int(round(px1 - px0)), height)
        else:
            py0 = y + height * step / step_count
            py1 = y + height * (step + 1) / step_count
            bbox = (x, int(round(py0)), width, int(round(py1 - py0)))
        add_rect_prism(builder, transform, bbox, 0.0, top_z, "stair_finish")


def save_debug_images(image, wall_mask, floor_mask, output_dir, masks=None):
    output_dir = Path(output_dir)
    cv2.imwrite(str(output_dir / "wall_mask.png"), wall_mask)
    cv2.imwrite(str(output_dir / "floor_mask.png"), floor_mask)

    overlay = image.copy()
    overlay[wall_mask > 0] = (70, 170, 70)
    floor_pixels = floor_mask > 0
    floor_color = np.array([200, 190, 150], dtype=np.float32)
    overlay[floor_pixels] = (overlay[floor_pixels].astype(np.float32) * 0.65 + floor_color * 0.35).astype(np.uint8)

    if masks:
        cv2.imwrite(str(output_dir / "door_mask.png"), masks["door_mask"])
        cv2.imwrite(str(output_dir / "window_mask.png"), masks["window_mask"])
        cv2.imwrite(str(output_dir / "stair_mask.png"), masks["stair_mask"])

        overlay[masks["door_mask"] > 0] = (255, 210, 80)
        overlay[masks["window_mask"] > 0] = (255, 120, 60)
        overlay[masks["stair_mask"] > 0] = (80, 80, 255)

    cv2.imwrite(str(output_dir / "debug_overlay.png"), overlay)


def create_demo_blueprint(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    image = np.full((720, 960, 3), 255, dtype=np.uint8)
    wall = (75, 80, 75)
    line = 24

    cv2.rectangle(image, (90, 80), (840, 640), wall, thickness=line)
    cv2.line(image, (90, 300), (520, 300), wall, thickness=line)
    cv2.line(image, (520, 80), (520, 420), wall, thickness=line)
    cv2.line(image, (520, 420), (840, 420), wall, thickness=line)
    cv2.line(image, (275, 300), (275, 640), wall, thickness=line)
    cv2.line(image, (90, 500), (520, 500), wall, thickness=line)
    cv2.line(image, (670, 80), (670, 300), wall, thickness=line)

    cv2.rectangle(image, (240, 290), (315, 315), (255, 255, 255), thickness=-1)
    cv2.rectangle(image, (510, 325), (535, 390), (255, 255, 255), thickness=-1)
    cv2.rectangle(image, (430, 490), (500, 515), (255, 255, 255), thickness=-1)

    cv2.putText(image, "Bedroom", (155, 200), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (20, 20, 20), 2)
    cv2.putText(image, "Living", (345, 390), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (20, 20, 20), 2)
    cv2.putText(image, "Kitchen", (610, 530), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (20, 20, 20), 2)
    cv2.line(image, (90, 40), (840, 40), (0, 140, 220), 3)
    cv2.putText(image, "32'", (445, 35), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 140, 220), 2)

    cv2.imwrite(str(path), image)
    return path


def reconstruct(args):
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    image_path = Path(args.image)
    image = cv2.imread(str(image_path))
    if image is None:
        raise FileNotFoundError(f"Could not read blueprint image: {image_path}")

    kernel_size = args.kernel_size or auto_kernel_size(image.shape)
    wall_mask = extract_wall_mask(image, args.dark_threshold, kernel_size, args.min_component_area)
    floor_mask = make_floor_mask(wall_mask, kernel_size, mode=args.floor_mode)
    transform, scale = make_transform(wall_mask, args.real_width, args.scale)
    features, feature_masks = detect_plan_features(image, wall_mask, floor_mask)

    materials = Materials(
        wall=args.wall_color,
        floor=args.floor_color,
        door=args.door_color,
        door_swing=args.door_swing_color,
        window=args.window_color,
        stair=args.stair_color,
    )
    builder = ObjBuilder(materials)

    floor_cell_size = args.floor_cell_size or max(args.cell_size * 3, 8)
    add_mask_slab(
        builder,
        floor_mask,
        transform,
        floor_cell_size,
        top_z=0.0,
        bottom_z=-args.floor_thickness,
        material="floor_finish",
    )
    add_mask_slab(
        builder,
        wall_mask,
        transform,
        args.cell_size,
        top_z=args.wall_height,
        bottom_z=0.0,
        material="wall_paint",
    )
    if args.include_features:
        add_feature_geometry(builder, features, feature_masks, wall_mask, transform, args)

    obj_path = output_dir / "house_shell.obj"
    builder.write(obj_path)
    (output_dir / "features.json").write_text(json.dumps(features, indent=2), encoding="utf-8")

    if args.debug:
        save_debug_images(image, wall_mask, floor_mask, output_dir, feature_masks)

    print(f"Wrote {obj_path}")
    print(f"Wrote {output_dir / 'features.json'}")
    print(f"Wall mask pixels: {int(np.count_nonzero(wall_mask))}")
    print(
        "Detected "
        f"{len(features['doors'])} door swings, "
        f"{len(features['door_panels'])} door panels, "
        f"{len(features['windows'])} windows/openings, "
        f"{len(features['stairs'])} stair regions"
    )
    print(f"Scale: {scale:.5f} model units per pixel")
    print(f"Vertices: {len(builder.vertices)}")
    print(f"Faces: {len(builder.faces)}")


def parse_args():
    parser = argparse.ArgumentParser(description="Convert a 2D blueprint image into a simple 3D floor and wall shell.")
    parser.add_argument(
        "--image",
        help="Blueprint image path. Defaults to blueprint_tool/data/blueprint.jpeg or blueprint.jpg",
    )
    parser.add_argument("--demo", action="store_true", help="Create and reconstruct a demo blueprint")
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR), help="Output folder")
    parser.add_argument("--real-width", type=float, help="Known blueprint width in feet/meters/model units")
    parser.add_argument("--scale", type=float, default=0.04, help="Fallback model units per pixel")
    parser.add_argument("--wall-height", type=float, default=10.0, help="Wall height in model units")
    parser.add_argument("--floor-thickness", type=float, default=0.25, help="Floor slab thickness")
    parser.add_argument("--wall-color", type=parse_hex_color, default=parse_hex_color("#f2eadf"))
    parser.add_argument("--floor-color", type=parse_hex_color, default=parse_hex_color("#d7c3a5"))
    parser.add_argument("--door-color", type=parse_hex_color, default=parse_hex_color("#9b6a3c"))
    parser.add_argument("--door-swing-color", type=parse_hex_color, default=parse_hex_color("#8ad7e8"))
    parser.add_argument("--window-color", type=parse_hex_color, default=parse_hex_color("#78b7d8"))
    parser.add_argument("--stair-color", type=parse_hex_color, default=parse_hex_color("#b9b7b0"))
    parser.add_argument("--floor-mode", choices=["bounds", "contour"], default="bounds")
    parser.add_argument("--dark-threshold", type=int, default=155, help="Higher keeps lighter wall strokes")
    parser.add_argument("--kernel-size", type=int, help="Morphology size. Higher removes text/noise more aggressively")
    parser.add_argument("--min-component-area", type=int, help="Minimum detected wall component area in pixels")
    parser.add_argument("--cell-size", type=int, default=3, help="Wall voxel size in pixels. Lower is more detailed")
    parser.add_argument("--floor-cell-size", type=int, help="Floor voxel size in pixels")
    parser.add_argument("--include-features", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--include-door-swings", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--door-height", type=float, default=7.0)
    parser.add_argument("--door-thickness-px", type=int, default=6)
    parser.add_argument("--window-sill-height", type=float, default=3.0)
    parser.add_argument("--window-height", type=float, default=4.0)
    parser.add_argument("--window-thickness-px", type=int, default=6)
    parser.add_argument("--window-wall-thickness-px", type=int, default=24)
    parser.add_argument("--window-wall-search-px", type=int, default=45)
    parser.add_argument("--window-wall-overlap-px", type=int, default=6)
    parser.add_argument("--window-wall-projection-ratio", type=float, default=0.08)
    parser.add_argument("--stair-steps", type=int, default=10)
    parser.add_argument("--stair-height", type=float, default=1.5)
    parser.add_argument("--no-debug", dest="debug", action="store_false", help="Skip mask/debug images")
    parser.set_defaults(debug=True)
    return parser.parse_args()


def main():
    args = parse_args()
    if args.demo:
        args.image = str(create_demo_blueprint(DEFAULT_DATA_DIR / "demo_blueprint.jpeg"))
        args.real_width = args.real_width or 32.0
    if not args.image:
        default_blueprint = find_default_blueprint()
        if default_blueprint:
            args.image = str(default_blueprint)
        else:
            raise SystemExit(
                "Place blueprint.jpeg or blueprint.jpg in blueprint_tool/data, "
                "pass --image path/to/blueprint.jpg, or use --demo"
            )
    reconstruct(args)


if __name__ == "__main__":
    main()
