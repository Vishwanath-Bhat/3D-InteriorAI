def map_objects_to_models(detections):
    model_map = {
        "bed": "models/bed.obj",
        "chair": "models/chair.obj",
        "couch": "models/sofa.obj",
        "sofa": "models/sofa.obj",
        "dining table": "models/table.obj",
        "table": "models/table.obj",
        "tv": "models/tv.obj",
        "potted plant": "models/plant.obj",
    }

    mapped = []
    for detection in detections:
        if isinstance(detection, dict):
            label = detection.get("label")
            box = detection.get("box")
        else:
            label, box = detection

        if label in model_map:
            mapped.append((model_map[label], box))

    return mapped
