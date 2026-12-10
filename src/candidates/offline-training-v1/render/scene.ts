type ObserverCamera = { position: { x: number; y: number; z: number }; yaw: number; pitch: number; fov: number };
import * as THREE from 'three';
import { AiMaterials, FullAiMaterials, aiMaterialsEnabled } from './ai-materials.js';
import { fullAiMaterialsEnabled, type KitSurface } from './ai-surface.js';
import { createLightingPost } from './lighting-post.js';
import { createCourtyardSky, type CourtyardSky } from './courtyard-sky.js';
import { addCourtyardDressing, dressingEnabled, DRESSING_ID } from './courtyard-dressing.js';
import { LIGHTING_ID, lightingEnabled, renderRole } from './lighting-style.js';
import { ArtStandards, artEnabled, type ArtSlot } from './art-standards.js';
import { KIT, environmentEnabled, makeKitWall, kitTexture, floorPixels, kitBudget, createWallGrime, courtyardFaces, wallGrimeGeometry, wallSeamGeometry, mergeBoxSpecs } from './environment-kit.js';
import { groundLevels, groundUV, createGroundSurface } from './ground.js';
import { YARD, wallStrip } from './yard.js';
import { BallisticVfx, createVolumetricSmokeMaterial, createSonarDomeMaterial, Feedback, writeUtilityVisuals, type ActorReaction, type ShotEffect, type TacticalVisuals } from './feedback.js';
import { targetTriangles, writeTargetGeometry, targetColor } from './target.js';
import { MAP } from '../content/map.js';
import { type Actor, type GameState } from '../sim/types.js';
import { weaponParts, writeWeaponPose, weaponMesh, writeWeaponPartPosition, updateWeaponArmBuffers, weaponMuzzle, type WeaponPoseState } from './weapon.js';
import { cameraPose, toThree } from './coordinates.js';

// Module-level preallocated scratch state for zero per-frame heap allocations in View.render().
const scratchColor = new THREE.Color();
const scratchPose: WeaponPoseState = {
  kick: 0, flash: 0, progress: 0, stage: null, stageProgress: 0,
  lower: 0, magazine: 0, bolt: 0, grasp: 0, seatImpulse: 0, sprint: 0, switchRaise: 0,
  supportTravel: 0, x: 0, y: 0, z: 0, pitch: 0, roll: 0,
};
const scratchPartPos: [number, number, number] = [0, 0, 0];
const scratchReaction: ActorReaction = { visible: true, fall: 0, flinch: 0 };
const scratchImpacts: ShotEffect[] = [];
const scratchTactical: TacticalVisuals = { smokes: [], recons: [], revealedActors: [], insideSmokeAlpha: 0 };

type ActorPoseCache = { x: number; y: number; z: number; yaw: number; crouch: boolean; angle: number };
type ArmPoseCache = { x: number; y: number; z: number; pitch: number; roll: number; px: number; py: number; pz: number };

export class View {
  readonly backend = 'three-webgl2';
  private lighting = lightingEnabled(globalThis.location?.search ?? '');
  private post: ReturnType<typeof createLightingPost> | undefined;
  private sky: CourtyardSky | undefined;
  private environment = environmentEnabled(globalThis.location?.search ?? '');
  /** `dressing=courtyard-dressing-v1`: presentation-only set dressing, relit sky and floor wear. Off keeps the reviewed default byte-for-byte in behaviour. */
  private dressing = this.environment && dressingEnabled(globalThis.location?.search ?? '');
  private environmentPresented = false;
  private artPresented = false;
  private aiMaterials: AiMaterials | FullAiMaterials | undefined;
  private art: ArtStandards | undefined;
  private artSlots: ArtSlot[] = [];
  get info() { return { ...(this.aiMaterials ? { materials: this.aiMaterials.info } : {}), lighting: { id:this.lighting?LIGHTING_ID:'baseline', environment:this.lighting?(this.dressing?'hemisphere-and-sky':'hemisphere-and-ambient'):'hemisphere', ao:this.lighting?'deterministic-ssao-half-resolution':'none', grade:this.lighting?'cool-shadows-warm-highlights':'none' }, ...(this.art ? { art: { ...this.art.info, active: this.artPresented } } : {}), ...(this.environment ? { environment: { id: KIT.id, active: this.environmentPresented, budget: kitBudget(MAP.walls.length), evidence: 'offline-estimate' } } : {}), ...(this.dressing ? { dressing: { id: DRESSING_ID, active: this.environmentPresented } } : {}), memory: { ...this.renderer.info.memory }, calls: this.renderer.info.render.calls }; }
  readonly renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(80, 1, 0.05, 100);
  private feedback = new Feedback();
  private ballistics!: BallisticVfx;
  private impacts: THREE.Mesh[] = [];
  private smokes: { group: THREE.Group; shell: THREE.Mesh<THREE.IcosahedronGeometry, THREE.ShaderMaterial>; core: THREE.Mesh<THREE.IcosahedronGeometry, THREE.ShaderMaterial> }[] = [];
  private recons: { group: THREE.Group; body: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial>; ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; dome: THREE.Mesh<THREE.IcosahedronGeometry, THREE.ShaderMaterial> }[] = [];
  private revealMarkers: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial>[] = [];
  private smokeVeil: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null = null;
  private actors = new Map<string, THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>>();
  private weapon = new THREE.Group();
  private rifle = new THREE.Group();
  private pistol = new THREE.Group();
  private flash = new THREE.Mesh(new THREE.SphereGeometry(0.065, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffda73, depthTest: false }));
  private bomb = new THREE.Group();
  private geometries = new Set<THREE.BufferGeometry>();
  private materials = new Set<THREE.Material>();
  private textures = new Set<THREE.Texture>();
  private dressingTextures = new Set<THREE.Texture>();
  private readonly captureSize?: { width: number; height: number };
  private rolesDirty = true;
  private lastArtState = '';
  private lastMaterialState = '';
  constructor(canvas: HTMLCanvasElement, captureSize?: { width: number; height: number }) {
    this.captureSize = captureSize;
    this.geometries.add(this.flash.geometry); this.materials.add(this.flash.material);
    try {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: !!captureSize });
    this.renderer.setPixelRatio(captureSize ? 1 : Math.min(devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    if (this.dressing) {
      const fog = this.lighting ? 0xafbdbd : KIT.sky;
      this.scene.background = new THREE.Color(fog);
      this.scene.fog = new THREE.Fog(fog, this.lighting ? 46 : 32, this.lighting ? 118 : 80);
      // Sky and ground bounce only. The single sun still carries the modelling and
      // the long shadows; no second directional or broad omni light is added.
      this.scene.add(new THREE.HemisphereLight(this.lighting?0x9fbcd8:0xb9e7ff, this.lighting?0x6a6352:0x32413b, this.lighting?0.62:2.1));
      const sun = new THREE.DirectionalLight(this.lighting?0xffe4b8:0xffdba8, this.lighting?3.55:2.6);
      // Sun from the rear-right: the west wall and north training wall keep a
      // continuous lit face, while the canopy side falls into a readable cool
      // shade instead of a single black wall.
      if (this.lighting) sun.position.set(18, 21, 16); else sun.position.set(-26, 22, 10);
      this.scene.add(sun); this.scene.add(sun.target);
      if(this.lighting){
        sun.target.position.set(0, 0, -1); sun.target.updateMatrixWorld();
        this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.02;
        this.renderer.shadowMap.enabled=true;this.renderer.shadowMap.type=THREE.PCFSoftShadowMap;
        sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
        // The shadow frustum covers the training floor only; the far wall
        // caps and the observation block stay outside it, keeping texels dense.
        Object.assign(sun.shadow.camera,{left:-17,right:17,top:17,bottom:-17,near:1,far:70});
        sun.shadow.camera.updateProjectionMatrix();sun.shadow.normalBias=.03;sun.shadow.bias=-.00016;
        this.sky=createCourtyardSky(this.renderer,sun.position);
        this.scene.add(this.sky.mesh);
        this.geometries.add(this.sky.mesh.geometry);this.materials.add(this.sky.mesh.material);
        if(this.sky.environment){
          this.scene.environment=this.sky.environment.texture;this.scene.environmentIntensity=.45;
        }
        this.post=createLightingPost(this.renderer,this.scene,this.camera);
      }
    } else {
      this.scene.background = new THREE.Color(this.environment ? KIT.sky : YARD.sky);
      this.scene.fog = new THREE.Fog(this.environment ? KIT.sky : YARD.sky, 32, 80);
      this.scene.add(new THREE.HemisphereLight(this.lighting?0xc5dfff:0xb9e7ff, this.lighting?0x6c7165:0x32413b, this.lighting?1.8:2.1));
      if(this.lighting)this.scene.add(new THREE.AmbientLight(0xdde7f2,.35));
      const sun = new THREE.DirectionalLight(this.lighting?0xffe3bd:0xffdba8, this.lighting?3.0:2.6); sun.position.set(-8, 18, -4); this.scene.add(sun);
      if(this.lighting){
        this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.05;
        this.renderer.shadowMap.enabled=true;this.renderer.shadowMap.type=THREE.PCFShadowMap;
        sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
        Object.assign(sun.shadow.camera,{left:-25,right:25,top:25,bottom:-25,near:.1,far:70});
        sun.shadow.camera.updateProjectionMatrix();sun.shadow.normalBias=.025;sun.shadow.bias=-.0001;
        this.post=createLightingPost(this.renderer,this.scene,this.camera);
      }
    }
    const floor=this.box(this.scene, [0, -0.15, 0], [27, 0.3, 37], 0xffffff);
    floor.userData.noShadow = true;
    const base=groundLevels[0]!,texture=this.environment ? kitTexture(floorPixels(),256,256) : new THREE.DataTexture(base.rgba,base.size,base.size);
    if (!this.environment) {
      texture.mipmaps=groundLevels.map(mip=>({data:mip.rgba,width:mip.size,height:mip.size}));
      texture.minFilter=THREE.LinearMipmapLinearFilter;
    }
    texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
    texture.magFilter=THREE.LinearFilter;texture.anisotropy=1;texture.needsUpdate=true;this.textures.add(texture);
    const positions=floor.geometry.getAttribute('position'),uv=floor.geometry.getAttribute('uv');
    for(let i=0;i<positions.count;i++)uv.setXY(i,...(this.environment ? [positions.getX(i)/4,-positions.getZ(i)/4] as const : groundUV(positions.getX(i),-positions.getZ(i))));uv.needsUpdate=true;
    const material=floor.material as THREE.MeshStandardMaterial;material.map=texture;material.roughness=.95;material.metalness=0;
    // Presentation-only floor dressing shares one courtyard-space frame: broad
    // wear and traffic in albedo, plus a shallow bump and a polished-path mask.
    const groundSurface=this.dressing?createGroundSurface(Math.min(4,(this.renderer.capabilities?.getMaxAnisotropy?.() ?? 1))):null;
    if(groundSurface){
      const overlayUv=new Float32Array(positions.count*2);
      for(let i=0;i<positions.count;i++){overlayUv[i*2]=(positions.getX(i)+13.5)/27;overlayUv[i*2+1]=(-positions.getZ(i)+18.5)/37;}
      floor.geometry.setAttribute('uv1',new THREE.BufferAttribute(overlayUv,2));
      groundSurface.roughness.channel=1;groundSurface.bump.channel=1;
      material.roughnessMap=groundSurface.roughness;material.roughness=1;
      material.bumpMap=groundSurface.bump;material.bumpScale=.014;
      material.userData.standardDepthSafe=true;
      material.onBeforeCompile=shader=>{
        shader.uniforms.groundWear={value:groundSurface.overlay};
        shader.vertexShader='varying vec2 vGroundWearUv;\n'+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>',`#include <uv_vertex>
#ifdef USE_UV1
vGroundWearUv=uv1;
#else
vGroundWearUv=vec2(.5);
#endif`);
        shader.fragmentShader='uniform sampler2D groundWear; varying vec2 vGroundWearUv;\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
#ifdef USE_MAP
vec4 groundWearTexel=texture2D(groundWear,vGroundWearUv);
diffuseColor.rgb*=mix(vec3(1.0),groundWearTexel.rgb,.8);
#endif`);
      };
      material.customProgramCacheKey=()=>'courtyard-ground-wear-v1';
      for(const surfaceTexture of [groundSurface.overlay,groundSurface.roughness,groundSurface.bump])this.textures.add(surfaceTexture);
    }
    const aiWalls: KitSurface[] = [];
    let aiWall: THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial> | undefined;
    for (const wall of MAP.walls) {
      if (this.environment) {
        const piece = makeKitWall(wall);
        aiWalls.push({ id: wall.id, mesh: piece.mesh });
        if(wall.id==='left-divider')aiWall=piece.mesh;
        this.scene.add(piece.mesh); this.geometries.add(piece.geometry); this.materials.add(piece.material); this.textures.add(piece.texture);
        if (wall.id === 'center-dogleg' || wall.id === 'site-cover') this.artSlots.push({ id: wall.id, position: toThree({ ...wall.center, y: wall.center.y - wall.half.y }), fallback: [piece.mesh] });
        continue;
      }
      const texture=new THREE.DataTexture(wallStrip(wall),1,128);texture.colorSpace=THREE.SRGBColorSpace;texture.needsUpdate=true;this.textures.add(texture);
      const side=new THREE.MeshStandardMaterial({map:texture,roughness:.95,metalness:0}),top=new THREE.MeshStandardMaterial({color:YARD.cap,roughness:.9});
      const geometry=new THREE.BoxGeometry(wall.half.x*2,wall.half.y*2,wall.half.z*2);
      // Keep identical box triangles, but batch the five painted faces together.
      const indices=Array.from(geometry.index!.array);geometry.setIndex([...indices.slice(0,12),...indices.slice(18),...indices.slice(12,18)]);geometry.clearGroups();geometry.addGroup(0,30,0);geometry.addGroup(30,6,1);
      const mesh=new THREE.Mesh(geometry,[side,top]);
      mesh.position.set(...toThree(wall.center));this.scene.add(mesh);this.geometries.add(geometry);this.materials.add(side);this.materials.add(top);
    }
    if (this.dressing) addCourtyardDressing(this.scene, {
      geometry: geometry => this.geometries.add(geometry),
      material: material => this.materials.add(material),
      // Dressing textures have their own ownership set: the kit's measured
      // floor/wall texture budget stays unchanged.
      texture: texture => this.dressingTextures.add(texture),
    });
    if (this.dressing) {
      // Single converged canopy fill light reveals the galvanised underside without
      // multiplying forward PBR point-light evaluations across every courtyard fragment.
      const workLight = new THREE.PointLight(0xffc982, 11.5, 11.5, 1.8);
      workLight.position.set(-8.4, 2.75, -7.5);
      this.scene.add(workLight);

      const faces = courtyardFaces(MAP.walls);
      // Rain wash and a proud contact plinth separate wall foot from floor (merged into 1 draw, noShadow).
      const grime = createWallGrime();
      if (grime) {
        const grimeGeom = wallGrimeGeometry(faces);
        if (grimeGeom) {
          const mesh = new THREE.Mesh(grimeGeom, grime.material);
          mesh.userData.noShadow = true;
          this.scene.add(mesh);
          this.geometries.add(grimeGeom);
          this.materials.add(grime.material);
          this.textures.add(grime.texture);
        } else {
          grime.material.dispose();
          grime.texture.dispose();
        }
      }
      // Panel seams are thin flush relief; merged into 1 draw with noShadow.
      const seams = wallSeamGeometry(faces);
      if (seams) {
        const seamMaterial = new THREE.MeshStandardMaterial({ color: 0x6d746d, roughness: .82, metalness: .08 });
        const mesh = new THREE.Mesh(seams, seamMaterial);
        mesh.userData.noShadow = true;
        this.scene.add(mesh); this.geometries.add(seams); this.materials.add(seamMaterial);
      }
    }
    if (fullAiMaterialsEnabled(globalThis.location?.search ?? '')) { this.aiMaterials = new FullAiMaterials(); void this.aiMaterials.start(material, aiWalls); }
    else if(aiWall && aiMaterialsEnabled(globalThis.location?.search ?? '')) {this.aiMaterials=new AiMaterials();void this.aiMaterials.start(material,aiWall);}

    // Merge the 30 flat ground route guide strips into 2 static meshes (amber + teal), marked noShadow.
    const amberGuides: Array<{ pos: readonly number[]; scale: readonly number[] }> = [];
    const tealGuides: Array<{ pos: readonly number[]; scale: readonly number[] }> = [];
    for (const [i, route] of MAP.routes.entries()) {
      const x = route[0]!.x;
      const bucket = i === 1 ? amberGuides : tealGuides;
      for (let z = -15; z < 8; z += 2.7) bucket.push({ pos: toThree({ x, y: 0.015, z }), scale: [0.12, 0.02, 1] });
      amberGuides.push({ pos: toThree({ x, y: 0.02, z: -16 }), scale: [2.5, 0.04, 0.15] });
    }
    this.addMergedBoxes(amberGuides, 0xf8b44c, true, true);
    this.addMergedBoxes(tealGuides, 0x55bab2, true, true);

    const ring = new THREE.Mesh(new THREE.RingGeometry(MAP.siteRadius - 0.08, MAP.siteRadius, 48), new THREE.MeshBasicMaterial({ color: 0xffc666, side: THREE.DoubleSide }));
    ring.userData.noShadow = true;
    this.geometries.add(ring.geometry); this.materials.add(ring.material);
    ring.rotation.x = -Math.PI / 2; ring.position.set(...toThree({ ...MAP.site, y: 0.025 })); this.scene.add(ring);

    const mergedLampPoles: Array<{ pos: readonly number[]; scale: readonly number[] }> = [];
    const mergedLampHeads: Array<{ pos: readonly number[]; scale: readonly number[] }> = [];
    for (const x of [-11.5, 11.5]) for (const z of [-13, 6, 15]) {
      if (x === -11.5 && z === -13) {
        const pole = this.box(this.scene, toThree({ x, y: 2.5, z }), [0.12, 5, 0.12], 0x26323b);
        const head = this.box(this.scene, toThree({ x, y: 4.8, z }), [0.8, 0.12, 0.35], 0xffe7ad, true);
        head.userData.noShadow = true;
        this.artSlots.push({ id: 'lamp-existing', position: toThree({ x, y: 0, z }), fallback: [pole, head] });
      } else if (this.dressing) {
        mergedLampPoles.push({ pos: toThree({ x, y: 2.5, z }), scale: [0.12, 5, 0.12] });
        mergedLampHeads.push({ pos: toThree({ x, y: 4.8, z }), scale: [0.8, 0.12, 0.35] });
      } else {
        const pole = this.box(this.scene, toThree({ x, y: 2.5, z }), [0.12, 5, 0.12], 0x26323b);
        const head = this.box(this.scene, toThree({ x, y: 4.8, z }), [0.8, 0.12, 0.35], 0xffe7ad, true);
        pole.userData.noShadow = true; head.userData.noShadow = true;
      }
    }
    if (this.dressing) {
      this.addMergedBoxes(mergedLampPoles, 0x26323b, false, true);
      this.addMergedBoxes(mergedLampHeads, 0xffe7ad, true, true);
    }

    this.ballistics = new BallisticVfx(
      this.scene,
      geometry => this.geometries.add(geometry),
      mat => this.materials.add(mat),
    );

    this.box(this.bomb, [0, 0.18, 0], [0.44, 0.36, 0.35], 0x16252d);
    const bombStrip = this.box(this.bomb, [0, 0.38, 0], [0.3, 0.06, 0.12], 0xf6a738, true);
    bombStrip.userData.noShadow = true;
    this.scene.add(this.bomb);
    this.makeWeapon(this.rifle, false); this.makeWeapon(this.pistol, true);
    this.weapon.add(this.rifle, this.pistol, this.flash, this.ballistics.muzzleStar); this.flash.position.set(0.01, 0.03, -0.7); this.flash.visible = false;
    this.weapon.userData.lightingCue=true;
    this.camera.add(this.weapon); this.scene.add(this.camera);
    if (artEnabled(globalThis.location?.search ?? '')) { this.art = new ArtStandards(this.scene, this.artSlots, undefined, undefined, this.aiMaterials instanceof FullAiMaterials ? this.aiMaterials.registerArt : undefined); void this.art.start(); }
    this.resize();
    } catch (error) { this.dispose(); throw error; }
    this.scene.traverse(o => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { this.geometries.add(o.geometry); for (const m of Array.isArray(o.material) ? o.material : [o.material]) this.materials.add(m); } });
  }
  private allocateImpactSphere() {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffe2b3, depthWrite: false });
    mat.toneMapped = false;
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(.032, 5, 3), mat);
    mesh.visible = false;
    mesh.userData.lightingCue = true;
    mesh.userData.noShadow = true;
    this.scene.add(mesh); this.geometries.add(mesh.geometry); this.materials.add(mesh.material);
    this.impacts.push(mesh);
  }
  private allocateSmokeVisual() {
    const group = new THREE.Group();
    group.visible = false;
    group.userData.lightingCue = true;
    const shell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1, 4),
      createVolumetricSmokeMaterial(1.08),
    );
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.78, 3),
      createVolumetricSmokeMaterial(1.72),
    );
    shell.userData.noShadow = true; core.userData.noShadow = true;
    group.add(core, shell); this.scene.add(group);
    this.geometries.add(shell.geometry); this.geometries.add(core.geometry);
    this.materials.add(shell.material); this.materials.add(core.material);
    this.smokes.push({ group, shell, core });
  }
  private allocateReconVisual() {
    const group = new THREE.Group();
    group.visible = false;
    group.userData.lightingCue = true;
    const body = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), new THREE.MeshBasicMaterial({ color: 0x5ce0d2 }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 48), new THREE.MeshBasicMaterial({ color: 0x5ce0d2, transparent: true, opacity: 0.58, side: THREE.DoubleSide, depthWrite: false }));
    const dome = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), createSonarDomeMaterial());
    body.material.toneMapped = false; ring.material.toneMapped = false;
    ring.rotation.x = -Math.PI / 2;
    body.userData.noShadow = true; ring.userData.noShadow = true; dome.userData.noShadow = true;
    group.add(body, ring, dome); this.scene.add(group);
    this.geometries.add(body.geometry); this.geometries.add(ring.geometry); this.geometries.add(dome.geometry);
    this.materials.add(body.material); this.materials.add(ring.material); this.materials.add(dome.material);
    this.recons.push({ group, body, ring, dome });
  }
  private allocateRevealMarker() {
    const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), new THREE.MeshBasicMaterial({ color: 0xffa652, transparent: true, opacity: 0.9, depthTest: true, depthWrite: false }));
    marker.material.toneMapped = false;
    marker.visible = false;
    marker.renderOrder = 990;
    marker.userData.lightingCue = true; marker.userData.noShadow = true;
    this.scene.add(marker);
    this.geometries.add(marker.geometry); this.materials.add(marker.material);
    this.revealMarkers.push(marker);
  }
  private addMergedBoxes(specs: ReadonlyArray<{ pos: readonly number[]; scale: readonly number[] }>, color: number, emissive: boolean, noShadow: boolean) {
    const geometry = mergeBoxSpecs(specs);
    if (!geometry) return;
    const mat = emissive ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.15 });
    const mesh = new THREE.Mesh(geometry, mat);
    if (noShadow) mesh.userData.noShadow = true;
    this.scene.add(mesh);
    this.geometries.add(geometry);
    this.materials.add(mat);
  }
  private box(parent: THREE.Object3D, pos: readonly number[], scale: readonly number[], color: number, emissive = false) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(scale[0]!, scale[1]!, scale[2]!), emissive ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.15 }));
    mesh.position.set(pos[0]!, pos[1]!, pos[2]!); parent.add(mesh);
    this.geometries.add(mesh.geometry); this.materials.add(mesh.material);
    return mesh;
  }
  private makeWeapon(parent: THREE.Group, pistol: boolean) {
    for (const part of weaponParts(pistol ? 'pistol' : 'rifle')) {
      const data=weaponMesh(part),positions:number[]=[],triList:number[]=[];
      for(const face of data.faces)for(let i=1;i<face.length-1;i++)for(const index of [face[0]!,face[i]!,face[i+1]!]){positions.push(...data.vertices[index]!);triList.push(index);}
      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.computeVertexNormals();
      if (part.arm) geometry.computeBoundingSphere();
      const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:part.color,roughness:.8,metalness:.12}));
      mesh.position.set(...part.position);mesh.rotation.x=part.tilt??0;mesh.userData.part=part;
      if (part.arm) {
        mesh.userData.triIndices = new Uint16Array(triList);
        mesh.userData.armCache = { x: NaN, y: NaN, z: NaN, pitch: NaN, roll: NaN, px: NaN, py: NaN, pz: NaN } satisfies ArmPoseCache;
      }
      parent.add(mesh);
      this.geometries.add(geometry);this.materials.add(mesh.material);
    }
  }
  private syncSceneRoles() {
    const artState = this.art?.info.state ?? '';
    const materialState = this.aiMaterials?.info.state ?? '';
    if (artState !== this.lastArtState || materialState !== this.lastMaterialState) {
      this.lastArtState = artState;
      this.lastMaterialState = materialState;
      this.rolesDirty = true;
    }
    if (!this.rolesDirty) return;
    this.rolesDirty = false;
    this.scene.traverse(o => {
      if (o instanceof THREE.Mesh) {
        const world = renderRole(o) === 'world';
        o.castShadow = world && !o.userData.noShadow;
        o.receiveShadow = world;
        const raw = o.material;
        if (Array.isArray(raw)) {
          for (let i = 0; i < raw.length; i++) if (raw[i] instanceof THREE.MeshBasicMaterial) raw[i]!.toneMapped = false;
        } else if (raw instanceof THREE.MeshBasicMaterial) {
          raw.toneMapped = false;
        }
      }
    });
    this.post?.invalidate();
  }
  resize() {
    const canvas = this.renderer.domElement;
    const w = this.captureSize?.width ?? canvas.clientWidth, h = this.captureSize?.height ?? canvas.clientHeight;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix();
    this.post?.resize(w,h,this.renderer.getPixelRatio());
  }
  render(state: GameState, player: Actor, yaw: number, pitch: number, now: number, _dt: number, observer?: ObserverCamera) {
    this.environmentPresented = false; this.artPresented = false;
    const eyeX = observer ? observer.position.x : player.position.x;
    const eyeY = observer ? observer.position.y : player.position.y + (player.input.crouch ? 1.02 : 1.62);
    const eyeZ = observer ? observer.position.z : player.position.z;
    const pose = writeWeaponPose(state, player, scratchPose);
    const effects = this.feedback.update(state, now);
    const tactical = writeUtilityVisuals(state, player, eyeX, eyeY, eyeZ, scratchTactical);
    if (observer) {
      cameraPose(this.camera, observer.position, observer.yaw, observer.pitch);
    } else {
      this.camera.position.set(eyeX, eyeY, -eyeZ);
      this.camera.rotation.set(pitch, -yaw, 0, 'YXZ');
    }
    const fov = observer?.fov ?? 80;
    if (this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    this.weapon.position.set(pose.x, pose.y, pose.z);
    this.weapon.rotation.set(pose.pitch, 0, pose.roll, 'ZYX');
    this.weapon.visible = !observer && player.hp > 0;
    this.rifle.visible = player.weapon === 'rifle'; this.pistol.visible = player.weapon === 'pistol';
    if (this.weapon.visible) {
      const activeGroup = player.weapon === 'rifle' ? this.rifle : this.pistol;
      const children = activeGroup.children;
      for (let c = 0; c < children.length; c++) {
        const part = children[c]!;
        const source = part.userData.part;
        writeWeaponPartPosition(source, pose, scratchPartPos);
        part.position.set(scratchPartPos[0], scratchPartPos[1], scratchPartPos[2]);
        if (source.arm) {
          const cache = part.userData.armCache as ArmPoseCache;
          if (
            cache.x !== pose.x || cache.y !== pose.y || cache.z !== pose.z ||
            cache.pitch !== pose.pitch || cache.roll !== pose.roll ||
            cache.px !== scratchPartPos[0] || cache.py !== scratchPartPos[1] || cache.pz !== scratchPartPos[2]
          ) {
            cache.x = pose.x; cache.y = pose.y; cache.z = pose.z;
            cache.pitch = pose.pitch; cache.roll = pose.roll;
            cache.px = scratchPartPos[0]; cache.py = scratchPartPos[1]; cache.pz = scratchPartPos[2];
            const mesh = part as THREE.Mesh;
            const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
            const normAttr = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
            updateWeaponArmBuffers(
              source,
              pose,
              scratchPartPos,
              part.userData.triIndices as Uint16Array,
              posAttr.array as Float32Array,
              normAttr.array as Float32Array,
              mesh.geometry.boundingSphere ?? undefined,
            );
            posAttr.needsUpdate = true;
            normAttr.needsUpdate = true;
          }
        }
      }
    }
    const muzzle = weaponMuzzle(player.weapon);
    this.flash.position.set(muzzle[0], muzzle[1], muzzle[2]);
    this.flash.visible = pose.flash > 0; this.flash.scale.setScalar(.55 + pose.flash * .65);
    this.ballistics.updateMuzzle(muzzle, pose.flash, state.shots.length);
    this.ballistics.update(state, player, yaw, pitch, effects, !!observer);

    const actors = state.actors;
    for (let a = 0; a < actors.length; a++) {
      const actor = actors[a]!;
      if (!observer && actor.id === player.id) continue;
      let model = this.actors.get(actor.id);
      if (!model) {
        const geometry = new THREE.BufferGeometry();
        const vertFloats = targetTriangles.length * 9;
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(vertFloats), 3));
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(vertFloats), 3));
        const colors = new Float32Array(vertFloats);
        let colorOffset = 0;
        const friendly = actor.team === player.team;
        for (let f = 0; f < targetTriangles.length; f++) {
          const face = targetTriangles[f]!;
          scratchColor.setHex(targetColor(face.color, friendly, face.region));
          for (let i = 0; i < 3; i++) {
            colors[colorOffset++] = scratchColor.r;
            colors[colorOffset++] = scratchColor.g;
            colors[colorOffset++] = scratchColor.b;
          }
        }
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, metalness: .08 });
        model = new THREE.Mesh(geometry, mat);
        model.frustumCulled = false;
        model.castShadow = true;
        model.receiveShadow = true;
        model.userData.poseCache = { x: NaN, y: NaN, z: NaN, yaw: NaN, crouch: false, angle: NaN } satisfies ActorPoseCache;
        this.geometries.add(geometry); this.materials.add(mat); this.scene.add(model); this.actors.set(actor.id, model);
        this.rolesDirty = true;
      }
      this.feedback.actorInto(actor, scratchReaction);
      model.visible = scratchReaction.visible;
      if (!scratchReaction.visible) continue;
      const angle = scratchReaction.fall - scratchReaction.flinch;
      const poseCache = model.userData.poseCache as ActorPoseCache;
      if (
        poseCache.x !== actor.position.x ||
        poseCache.y !== actor.position.y ||
        poseCache.z !== actor.position.z ||
        poseCache.yaw !== actor.yaw ||
        poseCache.crouch !== actor.input.crouch ||
        poseCache.angle !== angle
      ) {
        poseCache.x = actor.position.x;
        poseCache.y = actor.position.y;
        poseCache.z = actor.position.z;
        poseCache.yaw = actor.yaw;
        poseCache.crouch = actor.input.crouch;
        poseCache.angle = angle;
        const posAttr = model.geometry.getAttribute('position') as THREE.BufferAttribute;
        const normAttr = model.geometry.getAttribute('normal') as THREE.BufferAttribute;
        writeTargetGeometry(posAttr.array as Float32Array, normAttr.array as Float32Array, actor, angle);
        posAttr.needsUpdate = true;
        normAttr.needsUpdate = true;
      }
    }

    scratchImpacts.length = 0;
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i]!;
      if (e.age < 180 && e.shot.impact!.kind !== 'range') scratchImpacts.push(e);
    }
    while (this.impacts.length < scratchImpacts.length) {
      this.allocateImpactSphere();
      this.rolesDirty = true;
    }
    for (let i = 0; i < this.impacts.length; i++) {
      const mesh = this.impacts[i]!;
      const event = scratchImpacts[i];
      mesh.visible = !!event;
      if (!event) continue;
      const impact = event.shot.impact!;
      const dx = impact.origin.x - impact.end.x, dy = impact.origin.y - impact.end.y, dz = impact.origin.z - impact.end.z;
      const length = Math.hypot(dx, dy, dz) || 1;
      mesh.position.set(
        impact.end.x + dx / length * .018,
        impact.end.y + dy / length * .018,
        -(impact.end.z + dz / length * .018),
      );
      mesh.scale.setScalar((1 - event.age / 180) * (impact.kind === 'actor' ? 1.2 : 1.8));
    }

    while (this.smokes.length < tactical.smokes.length) {
      this.allocateSmokeVisual();
      this.rolesDirty = true;
    }
    const simSeconds = state.time / 60000;
    for (let i = 0; i < this.smokes.length; i++) {
      const item = this.smokes[i]!;
      const s = tactical.smokes[i];
      item.group.visible = !!s;
      if (!s) continue;
      item.group.position.set(s.center.x, s.center.y, -s.center.z);
      item.group.scale.setScalar(Math.max(0.06, s.radius * s.scale));
      const uniforms = item.shell.material.uniforms;
      const coreUniforms = item.core.material.uniforms;
      const tVal = simSeconds + s.id * 1.73;
      uniforms['uTime']!.value = tVal;
      uniforms['uOpacity']!.value = Math.min(0.94, s.opacity * 1.05);
      coreUniforms['uTime']!.value = tVal * 0.92 + 0.6;
      coreUniforms['uOpacity']!.value = Math.min(0.98, s.opacity * 1.14);
      const tint = uniforms['uTint']!.value as THREE.Vector3;
      const shade = uniforms['uShade']!.value as THREE.Vector3;
      const cTint = coreUniforms['uTint']!.value as THREE.Vector3;
      const cShade = coreUniforms['uShade']!.value as THREE.Vector3;
      if (s.ally) {
        tint.set(0.80, 0.88, 0.89);
        shade.set(0.45, 0.57, 0.61);
      } else {
        tint.set(0.86, 0.82, 0.77);
        shade.set(0.52, 0.48, 0.45);
      }
      cTint.copy(tint);
      cShade.copy(shade);
      item.core.visible = s.active;
    }
    if (tactical.insideSmokeAlpha > 0.01) {
      if (!this.smokeVeil) {
        const geometry = new THREE.SphereGeometry(0.18, 12, 8);
        const material = new THREE.MeshBasicMaterial({ color: 0xa8bcc0, transparent: true, opacity: 0, side: THREE.BackSide, depthTest: false, depthWrite: false });
        this.smokeVeil = new THREE.Mesh(geometry, material);
        this.smokeVeil.renderOrder = 999;
        this.smokeVeil.userData.lightingCue = true;
        this.smokeVeil.userData.noShadow = true;
        this.geometries.add(geometry); this.materials.add(material);
        this.camera.add(this.smokeVeil);
        this.rolesDirty = true;
      }
      this.smokeVeil.visible = true;
      this.smokeVeil.material.opacity = tactical.insideSmokeAlpha;
    } else if (this.smokeVeil) {
      this.smokeVeil.visible = false;
    }

    while (this.recons.length < tactical.recons.length) {
      this.allocateReconVisual();
      this.rolesDirty = true;
    }
    for (let i = 0; i < this.recons.length; i++) {
      const item = this.recons[i]!;
      const r = tactical.recons[i];
      item.group.visible = !!r;
      if (!r) continue;
      const domeColor = item.dome.material.uniforms['uColor']!.value as THREE.Vector3;
      if (r.ally) {
        item.body.material.color.setRGB(0.36, 0.88, 0.82);
        item.ring.material.color.setRGB(0.36, 0.88, 0.82);
        domeColor.set(0.36, 0.88, 0.82);
      } else {
        item.body.material.color.setRGB(0.96, 0.55, 0.34);
        item.ring.material.color.setRGB(0.96, 0.55, 0.34);
        domeColor.set(0.96, 0.55, 0.34);
      }
      item.body.position.set(r.center.x, r.center.y, -r.center.z);
      item.body.rotation.y = state.time * 0.00004;
      const pulseVis = r.active && r.pulseOpacity > 0.01;
      const rad = Math.max(0.2, r.pulseRadius);
      item.ring.visible = pulseVis;
      item.ring.position.set(r.position.x, 0.035, -r.position.z);
      item.ring.scale.setScalar(rad);
      item.ring.material.opacity = Math.min(0.85, r.pulseOpacity * 1.25);
      item.dome.visible = pulseVis;
      item.dome.position.set(r.position.x, 0.02, -r.position.z);
      item.dome.scale.setScalar(rad);
      item.dome.material.uniforms['uTime']!.value = simSeconds;
      item.dome.material.uniforms['uOpacity']!.value = r.pulseOpacity;
    }

    while (this.revealMarkers.length < tactical.revealedActors.length) {
      this.allocateRevealMarker();
      this.rolesDirty = true;
    }
    for (let i = 0; i < this.revealMarkers.length; i++) {
      const marker = this.revealMarkers[i]!;
      const target = tactical.revealedActors[i];
      marker.visible = !!target;
      if (!target) continue;
      marker.position.set(target.position.x, target.markerY, -target.position.z);
      marker.rotation.y = state.time * 0.00005;
    }

    this.bomb.visible = state.bomb.planted || !state.bomb.carrier;
    this.bomb.position.set(state.bomb.position.x, state.bomb.position.y, -state.bomb.position.z);
    if (this.post) {
      if (this.sky) this.sky.mesh.position.copy(this.camera.position);
      this.syncSceneRoles();
      this.post.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.environmentPresented = this.environment; this.artPresented = this.art?.info.state === 'ready';
  }
  reset() {
    this.artPresented = false; this.environmentPresented = false; this.feedback.reset(); this.ballistics.reset();
    for (let i = 0; i < this.impacts.length; i++) this.impacts[i]!.visible = false;
    for (let i = 0; i < this.smokes.length; i++) this.smokes[i]!.group.visible = false;
    for (let i = 0; i < this.recons.length; i++) this.recons[i]!.group.visible = false;
    for (let i = 0; i < this.revealMarkers.length; i++) this.revealMarkers[i]!.visible = false;
    if (this.smokeVeil) this.smokeVeil.visible = false;
  }
  dispose() { this.artPresented=false; this.art?.dispose(); this.aiMaterials?.dispose(); this.sky?.dispose(); this.post?.dispose(); if(this.lighting)this.scene.traverse(o=>{if(o instanceof THREE.DirectionalLight)o.shadow.dispose();}); this.environmentPresented=false;for (const g of this.geometries) g.dispose(); for (const m of this.materials) m.dispose(); for(const t of this.textures)t.dispose(); for(const t of this.dressingTextures)t.dispose(); this.renderer?.dispose(); }
}
