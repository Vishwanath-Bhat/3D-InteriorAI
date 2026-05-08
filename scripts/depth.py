import torch
import cv2
import numpy as np
from pathlib import Path


def _normalize_depth(depth):
    depth = np.nan_to_num(depth.astype(np.float32))
    low, high = np.percentile(depth, [2, 98])
    if high <= low:
        return np.zeros_like(depth, dtype=np.float32)
    return np.clip((depth - low) / (high - low), 0.0, 1.0).astype(np.float32)


def _smooth_depth(depth):
    # Edge-aware smoothing keeps object borders clearer than plain blur.
    smoothed = cv2.bilateralFilter(depth, d=9, sigmaColor=0.08, sigmaSpace=21)
    return cv2.GaussianBlur(smoothed, (0, 0), sigmaX=0.8, sigmaY=0.8)


def generate_depth(image_path, output_path="output/depth.png", model_type="DPT_Large", smooth=True):
    midas = torch.hub.load("intel-isl/MiDaS", model_type)
    midas.eval()

    transforms = torch.hub.load("intel-isl/MiDaS", "transforms")
    transform = transforms.small_transform if model_type == "MiDaS_small" else transforms.dpt_transform

    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(f"Could not read image: {image_path}")

    img_rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)

    input_batch = transform(img_rgb)

    with torch.no_grad():
        prediction = midas(input_batch)
        prediction = torch.nn.functional.interpolate(
            prediction.unsqueeze(1),
            size=img_rgb.shape[:2],
            mode="bicubic",
            align_corners=False,
        ).squeeze()

    depth = _normalize_depth(prediction.cpu().numpy())
    if smooth:
        depth = _smooth_depth(depth)

    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    depth_png = (np.clip(depth, 0.0, 1.0) * 65535).astype(np.uint16)
    if not cv2.imwrite(str(output), depth_png):
        raise OSError(f"Could not write depth image: {output}")

    return depth
