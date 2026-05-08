import bpy

def render_scene(obj_path):
    bpy.ops.import_scene.obj(filepath=obj_path)

    bpy.context.scene.render.filepath = "output/scene.ply"
    bpy.ops.render.render(write_still=True)