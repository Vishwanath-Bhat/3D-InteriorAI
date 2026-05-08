def merge_pointclouds(pcd_list):
    combined = pcd_list[0]
    for pcd in pcd_list[1:]:
        combined += pcd
    return combined