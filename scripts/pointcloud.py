import open3d as o3d
import numpy as np
import cv2
from pathlib import Path


def _normalize_inverse_depth(depth_map):
    depth = depth_map.astype(np.float32)
    if depth_map.dtype == np.uint8:
        depth = depth / 255.0
    elif depth_map.dtype == np.uint16:
        depth = depth / 65535.0
    elif depth.max() > 1.5:
        depth = depth / 255.0

    low, high = np.percentile(depth, [2, 98])
    if high <= low:
        return np.zeros_like(depth, dtype=np.float32)
    return np.clip((depth - low) / (high - low), 0.0, 1.0)


def _backproject_depth(depth_map, stride, depth_scale, min_depth, focal_length):
    h, w = depth_map.shape
    inverse_depth = _normalize_inverse_depth(depth_map)

    y_coords, x_coords = np.mgrid[0:h:stride, 0:w:stride]
    sampled_inverse = inverse_depth[0:h:stride, 0:w:stride]

    # MiDaS returns relative inverse depth: brighter usually means closer.
    z_forward = min_depth + (1.0 - sampled_inverse) * depth_scale
    focal = focal_length or max(h, w) * 0.9
    cx = (w - 1) / 2.0
    cy = (h - 1) / 2.0

    x_right = (x_coords - cx) * z_forward / focal
    z_up = -(y_coords - cy) * z_forward / focal

    points = np.column_stack(
        [
            x_right.reshape(-1),
            z_forward.reshape(-1),
            z_up.reshape(-1),
        ]
    )
    return points, z_forward


def _triangles_from_depth_grid(depth_grid, max_depth_jump):
    rows, cols = depth_grid.shape
    indices = np.arange(rows * cols, dtype=np.int32).reshape(rows, cols)
    triangles = []

    for row in range(rows - 1):
        for col in range(cols - 1):
            i00 = indices[row, col]
            i01 = indices[row, col + 1]
            i10 = indices[row + 1, col]
            i11 = indices[row + 1, col + 1]

            tri1_depths = depth_grid[row : row + 2, col].tolist() + [depth_grid[row + 1, col + 1]]
            if max(tri1_depths) - min(tri1_depths) <= max_depth_jump:
                triangles.append([i00, i10, i11])

            tri2_depths = depth_grid[row, col : col + 2].tolist() + [depth_grid[row + 1, col + 1]]
            if max(tri2_depths) - min(tri2_depths) <= max_depth_jump:
                triangles.append([i00, i11, i01])

    return np.asarray(triangles, dtype=np.int32)


def depth_to_pointcloud(
    depth_map,
    image_path,
    output_path="output/scene.ply",
    mesh_output_path="output/scene_mesh.ply",
    stride=2,
    depth_scale=2.2,
    min_depth=0.4,
    focal_length=None,
    max_depth_jump=0.35,
    mesh_smooth_iterations=6,
):
    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(f"Could not read image: {image_path}")

    if stride < 1:
        raise ValueError("stride must be 1 or greater")

    if depth_map.shape[:2] != img.shape[:2]:
        depth_map = cv2.resize(depth_map, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_CUBIC)

    h, w = depth_map.shape

    points, depth_grid = _backproject_depth(depth_map, stride, depth_scale, min_depth, focal_length)
    colors = img[0:h:stride, 0:w:stride].reshape(-1, 3)[:, ::-1] / 255.0

    pcd = o3d.geometry.PointCloud()
    pcd.points = o3d.utility.Vector3dVector(points)
    pcd.colors = o3d.utility.Vector3dVector(colors)

    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    o3d.io.write_point_cloud(str(output), pcd)

    if mesh_output_path:
        triangles = _triangles_from_depth_grid(depth_grid, max_depth_jump)
        mesh = o3d.geometry.TriangleMesh()
        mesh.vertices = o3d.utility.Vector3dVector(points)
        mesh.vertex_colors = o3d.utility.Vector3dVector(colors)
        mesh.triangles = o3d.utility.Vector3iVector(triangles)
        mesh.remove_degenerate_triangles()
        mesh.remove_duplicated_triangles()
        mesh.remove_duplicated_vertices()
        mesh.remove_non_manifold_edges()
        if mesh_smooth_iterations > 0:
            mesh = mesh.filter_smooth_taubin(number_of_iterations=mesh_smooth_iterations)
        if mesh.has_vertex_colors():
            mesh.vertex_colors = o3d.utility.Vector3dVector(np.clip(np.asarray(mesh.vertex_colors), 0.0, 1.0))
        mesh.compute_vertex_normals()

        mesh_output = Path(mesh_output_path)
        mesh_output.parent.mkdir(parents=True, exist_ok=True)
        o3d.io.write_triangle_mesh(str(mesh_output), mesh)

    return pcd
