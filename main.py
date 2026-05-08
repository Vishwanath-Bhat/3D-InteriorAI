from scripts.depth import generate_depth
from scripts.pointcloud import depth_to_pointcloud
from scripts.detect import detect_objects

import argparse


def parse_classes(value):
    if not value:
        return None
    return [item.strip() for item in value.split(",") if item.strip()]


def main():
    parser = argparse.ArgumentParser(description="Generate depth, point cloud, and object detections for a room image.")
    parser.add_argument("--image", default="data/room.jpeg", help="Input image path")
    parser.add_argument("--detector", default="yolov8n.pt", help="YOLO model path or model name")
    parser.add_argument("--detector-type", choices=["coco", "world"], default="coco")
    parser.add_argument("--classes", help="Comma-separated labels for --detector-type world")
    parser.add_argument("--conf", type=float, default=0.25, help="Detection confidence threshold")
    parser.add_argument("--imgsz", type=int, default=960, help="Detector inference image size")
    parser.add_argument("--depth-model", default="DPT_Large", choices=["DPT_Large", "DPT_Hybrid", "MiDaS_small"])
    parser.add_argument("--point-stride", type=int, default=2, help="Lower is more detailed but heavier for Blender")
    parser.add_argument("--depth-scale", type=float, default=2.2, help="Relative 3D depth exaggeration")
    parser.add_argument("--mesh-smooth", type=int, default=6, help="Taubin smoothing iterations for output/scene_mesh.ply")
    parser.add_argument("--no-depth-smoothing", action="store_true", help="Disable edge-aware depth smoothing")
    parser.add_argument("--skip-depth", action="store_true", help="Only run detection")
    args = parser.parse_args()

    written = []

    if not args.skip_depth:
        depth = generate_depth(args.image, model_type=args.depth_model, smooth=not args.no_depth_smoothing)
        depth_to_pointcloud(
            depth,
            args.image,
            stride=args.point_stride,
            depth_scale=args.depth_scale,
            mesh_smooth_iterations=args.mesh_smooth,
        )
        written.extend(["output/depth.png", "output/scene.ply", "output/scene_mesh.ply"])

    detections = detect_objects(
        args.image,
        model_path=args.detector,
        detector_type=args.detector_type,
        classes=parse_classes(args.classes),
        conf=args.conf,
        imgsz=args.imgsz,
    )

    if detections:
        print("Detections:")
        for detection in detections:
            print(f"- {detection['label']} {detection['confidence']:.2f} {detection['box']}")
    else:
        print("No detections found")

    written.extend(["output/detections.jpg", "output/detections.json"])
    print(f"Wrote {', '.join(written)}")


if __name__ == "__main__":
    main()
