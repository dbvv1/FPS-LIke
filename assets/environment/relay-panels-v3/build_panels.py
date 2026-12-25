"""Original maintenance trim for fictional Relay Station 07. Blender 4.3.2 CPU.
Run: blender -b -t 7 --python build_panels.py -- ./out
Source: original parametric geometry, authored atlas, rasterized DejaVu Mono type (see provenance); no fetched game assets.
Blender X right, Z up, -Y front; glTF X right, Y up, +Z front. Root at wall-face center.
"""
import bpy, math, sys, json, struct, hashlib
from pathlib import Path
from mathutils import Vector
from PIL import Image, ImageDraw, ImageFont
import numpy as np

D=Path(sys.argv[sys.argv.index('--')+1] if '--' in sys.argv else 'out').resolve(); D.mkdir(parents=True,exist_ok=True)
W,H=1024,1024
# System-installed open font; raster lettering only. Font binary not embedded or shipped.
FONT=Path('/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf')
RECTS={'intake':(20,20,340,132),'identity':(20,168,1004,602),'signal':(20,640,500,792)}
cream=(216,215,193); gray=(157,176,172); teal=(62,135,134); gold=(226,170,95)

def text(draw,x,y,s,size,col):
    font=ImageFont.truetype(str(FONT),size)
    l,t,r,b=font.getbbox(s)
    draw.text((x-l,y-t),s,font=font,fill=col)

def plates(revised):
    im=Image.new('RGB',(W,H),(40,51,54)); d=ImageDraw.Draw(im)
    for name,(x0,y0,x1,y1) in RECTS.items():
        d.rectangle((x0-5,y0-5,x1+4,y1+4),fill=(39,51,54))
        d.rectangle((x0+8,y0+8,x1-9,y1-9),outline=(107,128,125),width=3)
        d.rectangle((x0+12,y0+12,x0+19,y1-13),fill=teal)
    text(d,47,46,'AIR INTAKE',44,cream); text(d,47,101,'01',16,gray)
    text(d,61,194,'07',285,cream); text(d,534,211,'RELAY',110,cream); text(d,534,319,'SERVICE',79,gray)
    d.rectangle((62,472,963,477),fill=(96,128,125))
    text(d,65,496,'LINK // '+('PORT' if revised else 'CHECK'),76,gray)
    for i in range(5):
        if revised:d.polygon([(855+i*19,548),(865+i*19,528),(873+i*19,528),(863+i*19,548)],fill=teal)
        else:d.rectangle((855+i*19,528,863+i*19,548),fill=teal)
    text(d,60,665,'STATUS',100,cream); text(d,60,759,'02',18,gray)
    return im
base=plates(False); proposal=plates(True); x0,y0,x1,y1=RECTS['identity']
# Guarded crop/paste: all pixels outside approved center UV island stay untouched.
rev=base.copy(); rev.paste(proposal.crop((x0,y0,x1,y1)),(x0,y0))
base.save(D/'atlas-v1.png'); rev.save(D/'atlas-v2.png')
A=np.asarray(base); B=np.asarray(rev); changed=np.any(A!=B,axis=-1); mask=np.zeros((H,W),bool);mask[y0:y1,x0:x1]=True
assert changed.sum()>0 and not (changed&~mask).any()

bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.unit_settings.system='METRIC'
parts=[]; roots={}

def mat(n,c,metal,rough):
    m=bpy.data.materials.new(n);m.use_nodes=True;p=m.node_tree.nodes.get('Principled BSDF');p.inputs['Base Color'].default_value=(*c,1);p.inputs['Metallic'].default_value=metal;p.inputs['Roughness'].default_value=rough;m.diffuse_color=(*c,1);return m
hull=mat('powdercoat_shutter',(.053,.082,.086),.10,.73);hull['pbrRole']='shutter'
edge=mat('satin_aluminium',(.26,.29,.29),.88,.26)
recess=mat('dark_recess',(.008,.013,.016),.04,.90)
accent=mat('teal_enamel',(.025,.13,.12),.06,.40)
blade=mat('folded_anodized_aluminium',(.115,.15,.155),.8,.39)
window=mat('smoked_window_back',(.013,.027,.032),.08,.23)
label=mat('printed_atlas',(.2,.2,.2),0,.76)
tex=label.node_tree.nodes.new('ShaderNodeTexImage');tex.name='Atlas_locked';tex.image=bpy.data.images.load(str(D/'atlas-v1.png'));tex.image.colorspace_settings.name='sRGB';tex.extension='EXTEND';label.node_tree.links.new(tex.outputs['Color'],label.node_tree.nodes.get('Principled BSDF').inputs['Base Color'])

def root(n,x):
    o=bpy.data.objects.new(n,None);scene.collection.objects.link(o);o.location=(x,0,0);o['mountPlane']='local Y=0';o['mountMeters']= [x,0,0];roots[n]=o;return o

def assign(o,n,r,material):
    o.name=n;o.data.materials.append(material);o.parent=r;parts.append(o);return o

def box(n,r,x,z,front,w,h,d,ma,bevel=.003):
    bpy.ops.mesh.primitive_cube_add(size=1,location=(x,-front+d/2,z));o=bpy.context.object;o.dimensions=(w,d,h);bpy.ops.object.transform_apply(location=False,rotation=False,scale=True);assign(o,n,r,ma)
    if bevel:
        mod=o.modifiers.new('Machined edge','BEVEL');mod.width=bevel;mod.segments=2;mod.limit_method='ANGLE'
        mod=o.modifiers.new('Weighted face normals','WEIGHTED_NORMAL');mod.keep_sharp=True
    return o

def fastener(n,r,x,z):
    bpy.ops.mesh.primitive_cylinder_add(vertices=12,radius=.010,depth=.004,location=(x,-.039,z),rotation=(math.pi/2,0,0));o=bpy.context.object;assign(o,n,r,edge)
    mod=o.modifiers.new('Chamfer','BEVEL');mod.width=.001;mod.segments=2
    box(n+' recessed-slot',r,x,z,.042,.011,.0025,.001,recess,0)

def face(n,r,x,z,f,w,h,key):
    x0,y0,x1,y1=RECTS[key]
    mesh=bpy.data.meshes.new(n);mesh.from_pydata([(x-w/2,-f,z-h/2),(x+w/2,-f,z-h/2),(x+w/2,-f,z+h/2),(x-w/2,-f,z+h/2)],[],[(0,1,2,3)]);mesh.update()
    uv=mesh.uv_layers.new(name='UVMap').data
    for k,(u,v) in enumerate([(x0/W,1-y1/H),(x1/W,1-y1/H),(x1/W,1-y0/H),(x0/W,1-y0/H)]):uv[k].uv=(u,v)
    o=bpy.data.objects.new(n,mesh);scene.collection.objects.link(o);assign(o,n,r,label);o['uvIsland']=key
    return o

def frame(r,w):
    box('formed backing',r,0,0,.015,w,.59,.015,edge,.004)
    box('beveled powder coat',r,0,0,.028,w-.026,.564,.015,hull,.006)
    box('shadow line',r,0,0,.031,w-.061,.520,.007,recess,.004)
    for x in [-w/2+.034,w/2-.034]:
        for z in [-.25,.25]:fastener('captive fastener',r,x,z)

def ring(n,r,x,z,w,h,iw,ih,front,depth,ma):
    # Hole is open geometry: no full front panel behind the rectangular rim.
    a=(w-iw)/2;b=(h-ih)/2
    for side in (-1,1):
        box(n+' vertical',r,x+side*(iw/2+a/2),z,front,a,h,depth,ma,.002)
        box(n+' horizontal',r,x,z+side*(ih/2+b/2),front,iw,b,depth,ma,.002)

def folded_louver(r,z,i):
    # Folded section: thin inclined sheet with a downward return; gaps between
    # blades expose actual shadowed rear plane 33 mm behind the mouth.
    # (outward depth, local Z), ordered around a solid cross-section.
    profile=[(.017,.011),(.042,-.005),(.047,-.005),(.047,-.012),(.043,-.012),(.041,-.008),(.017,.007)]
    verts=[(sx*.177,-d,z+h) for sx in (-1,1) for d,h in profile]
    count=len(profile);faces=[tuple(reversed(range(count))),tuple(range(count,2*count))]
    faces += [(k,(k+1)%count,(k+1)%count+count,k+count) for k in range(count)]
    mesh=bpy.data.meshes.new('louver folded section');mesh.from_pydata(verts,[],faces);mesh.update()
    o=bpy.data.objects.new('folded louver '+str(i),mesh);scene.collection.objects.link(o);assign(o,o.name,r,blade)
    bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o
    bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode='OBJECT')
    bevel=o.modifiers.new('formed sheet radius','BEVEL');bevel.width=.0007;bevel.segments=2;bevel.limit_method='ANGLE'

intake=root('RS07_intake',-.70)
# Only the rear plate spans the full cavity; perimeter and top/bottom infill
# form the front. The dark floor is at 0.010, mouth near 0.043 m.
box('formed rear backing',intake,0,0,.008,.53,.59,.008,edge,.003)
ring('folded perimeter return',intake,0,0,.504,.564,.452,.512,.029,.025,hull)
box('rear light-blocking cavity liner',intake,0,-.060,.012,.388,.283,.004,recess,.001)
box('upper opaque cover',intake,0,.165,.031,.452,.196,.025,hull,.003)
box('lower opaque cover',intake,0,-.236,.031,.452,.040,.025,hull,.002)
for side in (-1,1):
    box('side return opaque infill',intake,side*.211,-.060,.031,.03,.314,.025,hull,.002)
    box('blade side support',intake,side*.182,-.060,.037,.014,.273,.024,recess,.001)
ring('formed mouth dark gasket',intake,0,-.065,.416,.295,.375,.269,.039,.025,recess)
ring('machined mouth rim',intake,0,-.065,.412,.290,.370,.264,.045,.007,edge)
for i in range(5):folded_louver(intake,-.165+i*.052,i)
for x in [-.231,.231]:
    for z in [-.25,.25]:fastener('captive fastener',intake,x,z)
box('intake identification plate',intake,0,.157,.041,.408,.143,.008,recess,.002)
face('intake UV placard',intake,0,.157,.042,.404,.1414,'intake')
box('intake family enamel',intake,0,-.239,.039,.34,.016,.006,accent,.001)

middle=root('RS07_identification',.008);frame(middle,.852)
box('recessed placard tray',middle,0,.018,.037,.744,.352,.008,hull,.004)
face('identity UV placard',middle,0,.018,.038,.724,.3193,'identity')
for x in [-.302,.302]:box('lower instrument stripe',middle,x,-.210,.038,.08,.022,.005,accent,.001)
for i in range(5):box('lower inset indexing',middle,-.101+i*.050,-.210,.039,.03,.014,.005,edge,.001)

signal=root('RS07_status',.715);frame(signal,.50)
ring('status recessed gasket',signal,-.025,0,.327,.270,.267,.225,.040,.014,recess)
ring('status satin rim',signal,-.025,0,.318,.266,.273,.231,.044,.005,edge)
box('smoked window rear lens',signal,-.025,0,.037,.260,.219,.004,window,.002)
# The actual game retains its pre-existing independent state glyph geometry at z=0.05.
# This blank window accepts it without hiding it. No static lamp semantics baked into GLB.
box('status identification plate',signal,-.025,.199,.038,.388,.1228,.006,recess,.002)
face('signal UV placard',signal,-.025,.199,.039,.384,.1216,'signal')
box('status family enamel',signal,-.025,-.229,.039,.34,.018,.006,accent,.001)

# Keep editable detailed objects in the source; batch runtime meshes by root/material.
tex.image=bpy.data.images.load(str(D/'atlas-v2.png'));tex.image.pack();tex.image.filepath='//atlas-v2.png';bpy.ops.wm.save_as_mainfile(filepath=str(D/'relay-panels-v3-source.blend'))
merged=[]
for r in roots.values():
    groups={}
    for o in list(r.children):
        if o.type=='MESH':groups.setdefault(o.data.materials[0],[]).append(o)
    for m,items in groups.items():
        bpy.ops.object.select_all(action='DESELECT')
        for o in items:
            bpy.context.view_layer.objects.active=o
            for mod in list(o.modifiers):bpy.ops.object.modifier_apply(modifier=mod.name)
            o.select_set(True)
        bpy.context.view_layer.objects.active=items[0]
        if len(items)>1:bpy.ops.object.join()
        o=bpy.context.object;o.name=r.name+'_'+m.name;merged.append(o)
parts=merged
bpy.ops.object.select_all(action='DESELECT')
for o in parts+list(roots.values()):o.select_set(True)
bpy.context.view_layer.objects.active=middle
for version,out_version in (('v1','v3-base'),('v2','v3')):
    tex.image=bpy.data.images.load(str(D/f'atlas-{version}.png')); tex.image.colorspace_settings.name='sRGB';tex.image.pack()
    bpy.ops.export_scene.gltf(filepath=str(D/f'relay-panels-{out_version}.glb'),export_format='GLB',use_selection=True,export_apply=True,export_extras=True,export_yup=True,export_texcoords=True,export_normals=True,export_materials='EXPORT',export_cameras=False,export_lights=False)

# Neutral product-studio review, NOT the in-game courtyard, fixed camera for both revisions.
concrete=mat('preview_mount_wall',(.105,.128,.135),.03,.84)
stage=box('preview mounting wall',None,0,0,0,2.15,.79,.13,concrete,.018);stage['previewOnly']=True
# a mock current standby bar only in preview, physically matches existing visual consumer.
light=mat('preview standby indicator',(.69,.72,.52),.06,.36)
p=light.node_tree.nodes.get('Principled BSDF');p.inputs['Emission Color'].default_value=(.69,.72,.52,1);p.inputs['Emission Strength'].default_value=.6
standby=[box('preview existing standby bar',signal,-.025,z,.052,.16,.021,.005,light,.001) for z in [-.058,-.002,.054]]
active_material=mat('preview existing active marker',(.9,.42,.12),.06,.36);p=active_material.node_tree.nodes.get('Principled BSDF');p.inputs['Emission Color'].default_value=(.9,.42,.12,1);p.inputs['Emission Strength'].default_value=.6
active=[box('preview existing active triangle row',signal,-.025,.047-i*.05,.052,.055+i*.067,.023,.005,active_material,.001) for i in range(3)]
for o in active:o.hide_render=True

def look_at(o,p):o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add(location=(.31,-3.5,.64));camera=bpy.context.object;look_at(camera,(0,0,0));camera.data.type='ORTHO';camera.data.ortho_scale=2.31;scene.camera=camera
for n,pos,pow,size,col in [('key',(-1.5,-2.0,2.3),240,2.2,(1,.89,.75)),('fill',(1.8,-1.9,.4),120,2,(.77,.9,1)),('high',(.1,-.2,2),90,1.4,(1,1,1))]:
    bpy.ops.object.light_add(type='AREA',location=pos);o=bpy.context.object;o.name=n;o.data.energy=pow;o.data.shape='DISK';o.data.size=size;o.data.color=col;look_at(o,(0,0,0))
scene.world=bpy.data.worlds.new('studio');scene.world.use_nodes=True;scene.world.node_tree.nodes['Background'].inputs[0].default_value=(.10,.12,.15,1);scene.world.node_tree.nodes['Background'].inputs[1].default_value=.45
scene.render.engine='CYCLES';scene.cycles.device='CPU';scene.cycles.samples=64;scene.cycles.use_denoising=False;scene.render.resolution_x=1600;scene.render.resolution_y=610;scene.render.resolution_percentage=100;scene.render.image_settings.file_format='PNG';scene.view_settings.view_transform='AgX'
tex.image=bpy.data.images.load(str(D/'atlas-v2.png'));scene.render.filepath=str(D/'studio-v3.png');bpy.ops.render.render(write_still=True)
# Independent shape demonstration, same exact light and camera; not gameplay.
for o in standby:o.hide_render=True
for o in active:o.hide_render=False
scene.render.filepath=str(D/'studio-v3-active.png');bpy.ops.render.render(write_still=True)

# print bounded UV evidence as production handoff metadata; GLB decoded image/geometry comparison separate.
metadata={'target':'identity','base':'relay-panels-v3-base.glb','revision':'relay-panels-v3.glb','atlas_pixels':[W,H], 'uv_rects_top_left_end_exclusive':RECTS,'changed_pixels':int(changed.sum()),'unchanged_outside_target':int((~mask).sum()),'origin':'glTF local wall face at zero, X right/Y up/+Z outward; station runtime anchor center y=.405 m', 'mounts_meters':{'RS07_intake':[-.70,0,0],'RS07_identification':[.008,0,0],'RS07_status':[.715,0,0]},'target_envelope_meters':[1.98,.62,.052], 'preview':'Blender CPU Cycles studio, illustrative existing standby bars not exported'}
(D/'manifest.json').write_text(json.dumps(metadata,indent=2)+'\n')
