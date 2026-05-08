from segment_anything import sam_model_registry, SamPredictor
import cv2
import numpy as np
from pathlib import Path


def segment_objects(image_path, checkpoint="models/sam_vit_b.pth"):
    checkpoint_path = Path(checkpoint)
    if not checkpoint_path.exists():
        raise FileNotFoundError(
            f"SAM checkpoint not found: {checkpoint_path}. "
            "Download the checkpoint or use the YOLOWorld detector path for box-level room objects."
        )

    sam = sam_model_registry["vit_b"](checkpoint=str(checkpoint_path))
    predictor = SamPredictor(sam)

    image = cv2.imread(image_path)
    if image is None:
        raise FileNotFoundError(f"Could not read image: {image_path}")

    image = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    predictor.set_image(image)

    # Dummy point (you will improve later)
    input_point = np.array([[500, 500]])
    input_label = np.array([1])

    masks, _, _ = predictor.predict(
        point_coords=input_point,
        point_labels=input_label,
        multimask_output=True,
    )

    return masks
