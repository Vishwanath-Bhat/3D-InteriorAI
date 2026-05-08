import json
from pathlib import Path

import cv2
from ultralytics import YOLO, YOLOWorld


DEFAULT_ROOM_CLASSES = [
    "bed",
    "air conditioner",
    "curtains",
    "window",
    "ceiling fan",
    "wardrobe",
    "pillow",
    "lamp",
    "table",
    "chair",
    "sofa",
]


def _load_detector(model_path, detector_type, classes):
    if detector_type == "world":
        model = YOLOWorld(model_path)
        model.set_classes(classes or DEFAULT_ROOM_CLASSES)
        return model
    return YOLO(model_path)


def _label_for(model, class_id):
    names = getattr(model, "names", {})
    if isinstance(names, dict):
        return names.get(class_id, str(class_id))
    if isinstance(names, list) and class_id < len(names):
        return names[class_id]
    return str(class_id)


def detect_objects(
    image_path,
    model_path="yolov8n.pt",
    detector_type="coco",
    classes=None,
    conf=0.25,
    imgsz=960,
    output_path="output/detections.jpg",
    json_path="output/detections.json",
):
    model = _load_detector(model_path, detector_type, classes)
    results = model(image_path, conf=conf, imgsz=imgsz, verbose=False)

    detections = []
    for result in results:
        for box in result.boxes:
            class_id = int(box.cls[0])
            detections.append(
                {
                    "class_id": class_id,
                    "label": _label_for(model, class_id),
                    "confidence": float(box.conf[0]),
                    "box": [float(value) for value in box.xyxy[0].tolist()],
                }
            )

    if output_path:
        output = Path(output_path)
        output.parent.mkdir(parents=True, exist_ok=True)
        annotated = results[0].plot() if results else cv2.imread(image_path)
        cv2.imwrite(str(output), annotated)

    if json_path:
        output = Path(json_path)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(detections, indent=2), encoding="utf-8")

    return detections
