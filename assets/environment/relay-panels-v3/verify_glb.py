"""Decode the actual exported GLBs, not only the pre-export source atlas."""
import hashlib,io,json,struct,sys
from pathlib import Path
from PIL import Image
import numpy as np
D=Path(sys.argv[1] if len(sys.argv)>1 else 'out')
def load(p):
    b=p.read_bytes();magic,version,length=struct.unpack_from('<4sII',b);assert magic==b'glTF' and version==2 and length==len(b)
    n,typ=struct.unpack_from('<I4s',b,12);assert typ==b'JSON';j=json.loads(b[20:20+n]);n2,t2=struct.unpack_from('<I4s',b,20+n);assert t2==b'BIN\0';bin=b[28+n:28+n+n2]
    def view(k):a=j['bufferViews'][k];off=a.get('byteOffset',0);return bin[off:off+a['byteLength']]
    def acc(k):
        a=j['accessors'][k];dtype={5126:'<f4',5123:'<u2',5125:'<u4'}[a['componentType']];n={'SCALAR':1,'VEC2':2,'VEC3':3}[a['type']];v=view(a['bufferView']);return np.frombuffer(v,dtype=dtype,count=a['count']*n,offset=a.get('byteOffset',0)).reshape(-1,n)
    return j,view,acc
j,v,a=load(D/'relay-panels-v3-base.glb');k,w,b=load(D/'relay-panels-v3.glb')
for key in ['nodes','scenes','meshes','accessors','materials','textures','samplers']:
    assert j[key]==k[key],f'{key} changed'
image=j['images'][0]['bufferView'];assert len(j['images'])==len(k['images'])==1 and image==k['images'][0]['bufferView']
for i in range(len(j['bufferViews'])):
    if i!=image:assert v(i)==w(i),f'nonimage buffer view {i} changed'
A=np.asarray(Image.open(io.BytesIO(v(image))).convert('RGB'));B=np.asarray(Image.open(io.BytesIO(w(image))).convert('RGB'))
assert A.shape==B.shape==(1024,1024,3)
assert np.array_equal(A,np.asarray(Image.open(D/'atlas-v1.png'))) and np.array_equal(B,np.asarray(Image.open(D/'atlas-v2.png')))
mask=np.zeros((1024,1024),bool);mask[168:602,20:1004]=True;changed=np.any(A!=B,axis=-1);assert changed.sum()>0 and not (changed&~mask).any()
# In exported GLB, glTF UV v increases down relative to PNG. Verify all three label islands.
rects={'intake':(20,20,340,132),'identity':(20,168,1004,602),'signal':(20,640,500,792)}
for n in j['nodes']:
    if 'uvIsland' in n.get('extras',{}):
        key=n['extras']['uvIsland'];x0,y0,x1,y1=rects[key];pr=j['meshes'][n['mesh']]['primitives'][0];uv=a(pr['attributes']['TEXCOORD_0']);assert np.allclose(uv.min(0),[x0/1024,y0/1024]) and np.allclose(uv.max(0),[x1/1024,y1/1024]);assert j['materials'][pr['material']]['name']=='printed_atlas'

def local(n):
    assert 'matrix' not in n
    x,y,z,q=n.get('rotation',[0,0,0,1]);N=np.eye(4);N[:3,:3]=np.array([[1-2*y*y-2*z*z,2*x*y-2*q*z,2*x*z+2*q*y],[2*x*y+2*q*z,1-2*x*x-2*z*z,2*y*z-2*q*x],[2*x*z-2*q*y,2*y*z+2*q*x,1-2*x*x-2*y*y]])@np.diag(n.get('scale',[1,1,1]));N[:3,3]=n.get('translation',[0,0,0]);return N
geometry=[];triangles=0;vertices=0
bounds={}
def walk(i,mat,group):
    global triangles,vertices
    n=j['nodes'][i];mat=mat@local(n)
    if 'mesh' in n:
        for p in j['meshes'][n['mesh']]['primitives']:
            pos=a(p['attributes']['POSITION']);indices=a(p['indices']);triangles+=len(indices)//3;vertices+=len(pos);world=np.c_[pos,np.ones(len(pos))]@mat.T;geometry.append(world[:,:3]);bounds.setdefault(group,[]).append(world[:,:3])
    for child in n.get('children',[]):walk(child,mat,group)
for i in j['scenes'][j['scene']]['nodes']:walk(i,np.eye(4),j['nodes'][i]['name'])
box=np.concatenate(geometry);lo=box.min(0);hi=box.max(0)
# Current procedural station depth ≤ .0525 m and width 1.98, height .62. No exported preview geometry.
assert len(bounds)==3 and (lo>=[-.9901,-.3101,-.0001]).all() and (hi<=[.9901,.3101,.0526]).all(),(lo,hi)
report={'blender':'4.3.2','same_geometry_and_material_bindings':True,'outside_target_changed_pixels':int((changed&~mask).sum()),'changed_pixels':int(changed.sum()),'outside_target_preserved_pixels':int((~mask).sum()),'uv_islands':rects,'bounds_min_m':lo.round(6).tolist(),'bounds_max_m':hi.round(6).tolist(),'parts':{n:{'min':np.concatenate(p).min(0).round(6).tolist(),'max':np.concatenate(p).max(0).round(6).tolist()} for n,p in bounds.items()},'meshes':len(j['meshes']),'materials':len(j['materials']),'triangles':triangles,'vertices':vertices,'sha256':{f.name:hashlib.sha256(f.read_bytes()).hexdigest() for f in D.glob('*.glb')},'file_bytes':{f.name:f.stat().st_size for f in D.glob('*.glb')}}
(D/'verified-glb.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report,indent=2))
