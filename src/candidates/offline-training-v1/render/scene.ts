import { LocalGround, localGroundArm } from './local-ground.js';
type ObserverCamera = { position: { x: number; y: number; z: number }; yaw: number; pitch: number; fov: number };
import * as THREE from 'three';
import { AiMaterials, FullAiMaterials, aiMaterialsEnabled } from './ai-materials.js';
import { fullAiMaterialsEnabled, type KitSurface } from './ai-surface.js';
import { createLightingPost } from './lighting-post.js';
import { createCourtyardSky, type CourtyardSky } from './courtyard-sky.js';
import { addCourtyardDressing, buildCourtyardContactShadowSkirt, buildSculptedCourtyardLuminaires, CourtyardArchKit, CourtyardPbrPack, createSculptedImpactSpallGeometry, createSculptedReconPuckGeometry, createSculptedRevealBracketGeometry, dressingEnabled, DRESSING_ID } from './courtyard-dressing.js';
import { LIGHTING_ID, lightingEnabled, renderRole } from './lighting-style.js';
import { ArtStandards, artEnabled, type ArtSlot } from './art-standards.js';
import { KIT, environmentEnabled, makeKitWall, kitTexture, floorPixels, kitBudget, createWallGrime, courtyardFaces, wallGrimeGeometry, wallSeamGeometry, mergeBoxSpecs } from './environment-kit.js';
import { groundLevels, groundUV, createGroundSurface } from './ground.js';
import { YARD, wallStrip } from './yard.js';
import { BallisticVfx, createSoftSmokeCloudGeometry, createSoftSmokeCloudMaterial, createSonarDomeMaterial, Feedback, writeUtilityVisuals, type ActorReaction, type ShotEffect, type TacticalVisuals } from './feedback.js';
import { buildRelayStation, relayPilotEnabled, relayPanelsEnabled, RELAY_PILOT_ID } from './relay-service.js';
import { TacticalGlbAssets } from './tactical-glb-assets.js';
import { buildTacticalOperatorGeometry } from './target.js';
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

type ActorPoseCache = { x: number; y: number; z: number; yaw: number; pitch: number; crouch: boolean; angle: number; flinch: number; fall: number; fireKick: number; stride: number };
const scratchLookTarget = new THREE.Vector3();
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
  private pbrPresented = false;
  private localBay12?: ReturnType<typeof addCourtyardDressing>;
  private aiMaterials: AiMaterials | FullAiMaterials | undefined;
  private localGround?: LocalGround;
  private pbrPack: CourtyardPbrPack | undefined;
  private archKit: CourtyardArchKit | undefined;
  private tacticalAssets: TacticalGlbAssets | undefined;
  private art: ArtStandards | undefined;
  private artSlots: ArtSlot[] = [];
  get info() { return { ...(this.localBay12 ? {localBay12: this.localBay12.state} : {}), ...(this.localGround ? {localGround: this.localGround.info} : {}), ...(this.aiMaterials ? { materials: this.aiMaterials.info } : {}), lighting: { id:this.lighting?LIGHTING_ID:'baseline', environment:this.lighting?(this.dressing?'hemisphere-and-sky':'hemisphere-and-ambient'):'hemisphere', ao:this.lighting?'deterministic-ssao-half-resolution':'none', grade:this.lighting?'cool-shadows-warm-highlights':'none' }, ...(this.pbrPack || this.sky || this.tacticalAssets || this.archKit ? { pbrPipeline: { pack: this.pbrPack?.info ?? null, archKit: this.archKit?.info ?? null, sky: this.sky?.info ?? null, tacticalModels: this.tacticalAssets?.info ?? null, iblMode: this.sky?.info.hdrLoaded ? 'radiance-hdr-pmrem-2048x1024' : 'procedural-sky-pmrem', toneMapping: 'ACESFilmicToneMapping', shadowMapSize: [2048, 2048] } } : {}), ...(this.art ? { art: { ...this.art.info, active: this.artPresented } } : {}), ...(this.environment ? { environment: { id: KIT.id, active: this.environmentPresented, budget: kitBudget(MAP.walls.length), evidence: 'offline-estimate' } } : {}), ...(this.dressing ? { dressing: { id: DRESSING_ID, active: this.environmentPresented && this.pbrPresented } } : {}), ...(this.relayRequested ? { relayPilot: this.relayStation?.info ?? { id: RELAY_PILOT_ID, state: 'fallback', ...(this.relayAssetRequested?{panels:{id:'relay-panels-v3',state:'fallback',panels:'none',instances:0}}:{}) } } : {}), memory: { ...this.renderer.info.memory }, calls: this.renderer.info.render.calls }; }
  readonly renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(80, 1, 0.025, 100);
  private feedback = new Feedback();
  private ballistics!: BallisticVfx;
  private impacts: THREE.Mesh[] = [];
  private smokes: { group: THREE.Group; cloud: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> }[] = [];
  private recons: { group: THREE.Group; body: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; dome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> }[] = [];
  private revealMarkers: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private smokeVeil: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null = null;
  private actors = new Map<string, THREE.Object3D>();
  private operatorGeoFriendly: THREE.BufferGeometry | null = null;
  private operatorGeoEnemy: THREE.BufferGeometry | null = null;
  private operatorMat: THREE.MeshStandardMaterial | null = null;
  private weaponFlashMats: THREE.MeshStandardMaterial[] = [];
  private weapon = new THREE.Group();
  private rifle = new THREE.Group();
  private fpRifleGlbGroup = new THREE.Group();
  private fpSidearmGlbGroup = new THREE.Group();
  private pistol = new THREE.Group();
  private flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 8, 6),
    new THREE.MeshBasicMaterial({
      color: 0xfff6dc,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
    }),
  );
  private muzzleLight = new THREE.SpotLight(0xffd088, 0, 10.0, Math.PI * 0.44, 0.72, 1.85);
  private bomb = new THREE.Group();
  private relayStation?: ReturnType<typeof buildRelayStation>;
  private relayRequested = relayPilotEnabled(globalThis.location?.search ?? '');
  private relayAssetRequested = relayPanelsEnabled(globalThis.location?.search ?? '');
  private geometries = new Set<THREE.BufferGeometry>();
  private materials = new Set<THREE.Material>();
  private textures = new Set<THREE.Texture>();
  private dressingTextures = new Set<THREE.Texture>();
  private readonly captureSize?: { width: number; height: number };
  private readonly strictRelayCapture:boolean;
  private rolesDirty = true;
  private lastArtState = '';
  private lastMaterialState = '';
  private lastPbrState = '';
  private shadersWarmed = false;
  private relayCaptureShaderFailed = false;
  private swayYawPrev = NaN;
  private swayPitchPrev = NaN;
  private swayX = 0;
  private swayY = 0;
  private swayRoll = 0;
  private swayVx = 0;
  private swayVy = 0;
  private swayVroll = 0;
  private trauma = 0;
  private traumaShotCount = 0;
  private traumaPrevHp = 100;
  constructor(canvas: HTMLCanvasElement, captureSize?: { width: number; height: number }, strictRelayCapture=false) {
    this.captureSize = captureSize;this.strictRelayCapture=strictRelayCapture;
    this.geometries.add(this.flash.geometry); this.materials.add(this.flash.material);
    try {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: !!captureSize });
    if(this.strictRelayCapture)this.renderer.debug.onShaderError=()=>{this.relayCaptureShaderFailed=true;};
    this.renderer.setPixelRatio(captureSize ? 1 : Math.min(devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    if (this.dressing) {
      const fog = this.lighting ? 0xafbdbd : KIT.sky;
      this.scene.background = new THREE.Color(fog);
      this.scene.fog = new THREE.Fog(fog, this.lighting ? 46 : 32, this.lighting ? 118 : 80);
      // Sky and ground bounce only. The single sun still carries the modelling and
      // the long shadows; no second directional or broad omni light is added.
      this.scene.add(new THREE.HemisphereLight(this.lighting?0x9ec0e6:0xb9e7ff, this.lighting?0x685d4c:0x32413b, this.lighting?0.42:2.1));
      const sun = new THREE.DirectionalLight(this.lighting?0xffe8c4:0xffdba8, this.lighting?6.05:2.6);
      // Sun from the rear-right: the west wall and north training wall keep a
      // continuous lit face, while the canopy side falls into a readable cool
      // shade instead of a single black wall.
      if (this.lighting) sun.position.set(18, 21, 16); else sun.position.set(-26, 22, 10);
      this.scene.add(sun); this.scene.add(sun.target);
      if(this.lighting){
        sun.target.position.set(0, 0, -1); sun.target.updateMatrixWorld();
        this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.06;
        this.renderer.shadowMap.enabled=true;this.renderer.shadowMap.type=THREE.PCFShadowMap;
        sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);sun.shadow.radius=1.6;
        // The shadow frustum covers all three lanes & overhead portals while keeping texels crisp.
        Object.assign(sun.shadow.camera,{left:-20,right:20,top:20,bottom:-20,near:1,far:72});
        sun.shadow.camera.updateProjectionMatrix();sun.shadow.normalBias=.03;sun.shadow.bias=-.00016;
        const glCtx=this.renderer.getContext?.();const dbgExt=glCtx?.getExtension?.('WEBGL_debug_renderer_info');
        const unmaskedGl=String(dbgExt&&glCtx?glCtx.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL):'');
        const softwareGl=/SwiftShader|llvmpipe|Software/i.test(unmaskedGl);
        this.sky=createCourtyardSky(this.renderer,sun.position,envTex=>{
          if(!softwareGl){this.scene.environment=envTex;this.scene.environmentIntensity=.58;}
          this.rolesDirty=true;
        });
        this.scene.add(this.sky.mesh);
        this.geometries.add(this.sky.mesh.geometry);this.materials.add(this.sky.mesh.material);
        if(this.sky.environment&&!softwareGl){
          this.scene.environment=this.sky.environment.texture;this.scene.environmentIntensity=.52;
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
        shader.vertexShader=`#ifndef USE_UV1\nattribute vec2 uv1;\n#endif\nvarying vec2 vGroundWearUv;\n`+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>',`#include <uv_vertex>\nvGroundWearUv=uv1;`);
        shader.fragmentShader='uniform sampler2D groundWear; varying vec2 vGroundWearUv;\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
#ifdef USE_MAP
vec2 groundMacroUv=vec2(vMapUv.x*0.23-vMapUv.y*0.14,vMapUv.x*0.14+vMapUv.y*0.23)+vec2(0.41,0.19);
vec3 groundMacroSample=texture2D(map,groundMacroUv).rgb;
diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*(0.72+groundMacroSample*0.58),0.46);
vec4 groundWearTexel=texture2D(groundWear,vGroundWearUv);
diffuseColor.rgb*=mix(vec3(1.0),groundWearTexel.rgb,.54);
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
    if (this.dressing) this.localBay12 = addCourtyardDressing(this.scene, {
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
    let fullMaterialsReady: Promise<void> | undefined;
    if (fullAiMaterialsEnabled(globalThis.location?.search ?? '')) { this.aiMaterials = new FullAiMaterials(); fullMaterialsReady = this.aiMaterials.start(material, aiWalls); }
    else if(aiWall && aiMaterialsEnabled(globalThis.location?.search ?? '')) {this.aiMaterials=new AiMaterials();void this.aiMaterials.start(material,aiWall);}

    if (this.dressing) {
      // Soft contact-shadow AO skirt grounding all wall feet & tactical cover blocks (zero cyan floor box clipping!)
      const skirt = buildCourtyardContactShadowSkirt(MAP.walls);
      this.scene.add(skirt.mesh);
      this.geometries.add(skirt.geometry);
      this.materials.add(skirt.material);
    } else {
      // Legacy non-dressed mode keeps the 30 flat ground route guide strips (amber + teal).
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
    }

    const ring = new THREE.Mesh(new THREE.RingGeometry(MAP.siteRadius - 0.08, MAP.siteRadius, 48), new THREE.MeshBasicMaterial({ color: 0xffc666, side: THREE.DoubleSide }));
    ring.userData.noShadow = true;
    this.geometries.add(ring.geometry); this.materials.add(ring.material);
    ring.rotation.x = -Math.PI / 2; ring.position.set(...toThree({ ...MAP.site, y: 0.025 })); this.scene.add(ring);

    // Candidate optional: if the presentation build fails, retain the original ring.
    if (this.relayRequested) {
      try {
        this.relayStation = buildRelayStation({
          geometry: g => this.geometries.add(g),
          material: m => this.materials.add(m),
          texture: t => this.dressingTextures.add(t),
        }, this.relayAssetRequested?{changed:()=>{this.rolesDirty=true;}}:undefined);
        this.scene.add(this.relayStation.root);
        ring.visible = false;
      } catch {
        this.relayStation = undefined;
      }
    }

    const sculptedLampBases: Array<readonly [number, number, number]> = [];
    const useArtLamps = artEnabled(globalThis.location?.search ?? '');
    for (const x of [-11.5, 11.5]) for (const z of [-13, 6, 15]) {
      if (x === -11.5 && z === -13) {
        if (this.dressing && !useArtLamps) {
          sculptedLampBases.push(toThree({ x, y: 0, z }) as [number, number, number]);
        } else {
          const pole = this.box(this.scene, toThree({ x, y: 2.5, z }), [0.12, 5, 0.12], 0x26323b);
          const head = this.box(this.scene, toThree({ x, y: 4.8, z }), [0.8, 0.12, 0.35], 0xffe7ad, true);
          head.userData.noShadow = true;
          this.artSlots.push({ id: 'lamp-existing', position: toThree({ x, y: 0, z }), fallback: [pole, head] });
        }
      } else if (this.dressing) {
        sculptedLampBases.push(toThree({ x, y: 0, z }) as [number, number, number]);
      } else {
        const pole = this.box(this.scene, toThree({ x, y: 2.5, z }), [0.12, 5, 0.12], 0x26323b);
        const head = this.box(this.scene, toThree({ x, y: 4.8, z }), [0.8, 0.12, 0.35], 0xffe7ad, true);
        pole.userData.noShadow = true; head.userData.noShadow = true;
      }
    }
    if (this.dressing && sculptedLampBases.length > 0) {
      const { housingGeometry, lensGeometry } = buildSculptedCourtyardLuminaires(sculptedLampBases);
      const housingMat = new THREE.MeshStandardMaterial({ color: 0x3b4852, roughness: 0.42, metalness: 0.78 });
      housingMat.userData.pbrRole = 'metal';
      const housingMesh = new THREE.Mesh(housingGeometry, housingMat);
      housingMesh.userData.noShadow = true;
      const lensMat = new THREE.MeshBasicMaterial({ color: 0xffe7ad });
      lensMat.toneMapped = false;
      const lensMesh = new THREE.Mesh(lensGeometry, lensMat);
      lensMesh.userData.noShadow = true;
      this.scene.add(housingMesh, lensMesh);
      this.geometries.add(housingGeometry); this.geometries.add(lensGeometry);
      this.materials.add(housingMat); this.materials.add(lensMat);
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
    this.fpRifleGlbGroup.visible = false;
    this.fpRifleGlbGroup.userData.lightingCue = true;
    this.fpSidearmGlbGroup.visible = false;
    this.fpSidearmGlbGroup.userData.lightingCue = true;
    if (this.dressing && typeof window !== 'undefined') {
      const maxAnisotropy = this.renderer.capabilities?.getMaxAnisotropy?.() ?? 4;
      this.pbrPack = new CourtyardPbrPack();
      const pbrReady = this.pbrPack.start({
        floor: material,
        walls: aiWalls,
        scene: this.scene,
        weapons: [this.rifle, this.pistol],
        maxAnisotropy,
      }).then(() => { this.rolesDirty = true; });
      const groundArm = window.location?.hash ? localGroundArm(window.location) : undefined;
      if (fullMaterialsReady && groundArm) {
        this.localGround = new LocalGround(groundArm);
        void this.localGround.start(material, Promise.all([fullMaterialsReady, pbrReady]).then(() =>
          this.aiMaterials?.info.state === 'ready' && this.pbrPack?.info.state === 'ready'));
      }
      this.archKit = new CourtyardArchKit();
      void this.archKit.start(this.scene, () => {
        this.rolesDirty = true;
      });
      this.tacticalAssets = new TacticalGlbAssets();
      void this.tacticalAssets.start(this.fpRifleGlbGroup, maxAnisotropy, () => {
        this.upgradeActorsToSculptedGlb();
        this.upgradeBombToSculptedGlb();
        this.rolesDirty = true;
      }, this.fpSidearmGlbGroup);
    }
    this.weapon.add(this.rifle, this.fpRifleGlbGroup, this.pistol, this.fpSidearmGlbGroup, this.flash, this.muzzleLight, this.muzzleLight.target, this.ballistics.muzzleStar); this.flash.position.set(0.01, 0.03, -0.7); this.flash.visible = false;
    this.muzzleLight.position.set(0.04, 0.05, -0.74); this.muzzleLight.target.position.set(0.01, -0.02, -3.2); this.muzzleLight.intensity = 0;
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
    const mesh = new THREE.Mesh(createSculptedImpactSpallGeometry(), mat);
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
    const cloudGeo = createSoftSmokeCloudGeometry();
    const cloudMat = createSoftSmokeCloudMaterial();
    const cloud = new THREE.Mesh(cloudGeo, cloudMat);
    cloud.frustumCulled = false;
    cloud.renderOrder = 14;
    cloud.userData.noShadow = true;
    group.add(cloud);
    this.scene.add(group);
    this.geometries.add(cloudGeo);
    this.materials.add(cloudMat);
    this.smokes.push({ group, cloud });
  }
  private allocateReconVisual() {
    const group = new THREE.Group();
    group.visible = false;
    group.userData.lightingCue = true;
    const body = new THREE.Mesh(createSculptedReconPuckGeometry(), new THREE.MeshBasicMaterial({ color: 0x5ce0d2 }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 48), new THREE.MeshBasicMaterial({ color: 0x5ce0d2, transparent: true, opacity: 0.58, side: THREE.DoubleSide, depthWrite: false }));
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), createSonarDomeMaterial());
    body.material.toneMapped = false; ring.material.toneMapped = false;
    ring.rotation.x = -Math.PI / 2;
    body.userData.noShadow = true; ring.userData.noShadow = true; dome.userData.noShadow = true;
    group.add(body, ring, dome); this.scene.add(group);
    this.geometries.add(body.geometry); this.geometries.add(ring.geometry); this.geometries.add(dome.geometry);
    this.materials.add(body.material); this.materials.add(ring.material); this.materials.add(dome.material);
    this.recons.push({ group, body, ring, dome });
  }
  private allocateRevealMarker() {
    const marker = new THREE.Mesh(createSculptedRevealBracketGeometry(), new THREE.MeshBasicMaterial({ color: 0xffa652, transparent: true, opacity: 0.9, depthTest: true, depthWrite: false }));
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
    type StaticBucketKey = 'gunmetal' | 'anodized' | 'fabric';
    const staticBuckets: Record<StaticBucketKey, { pos: number[]; norm: number[]; uv: number[]; col: number[] }> = {
      gunmetal: { pos: [], norm: [], uv: [], col: [] },
      anodized: { pos: [], norm: [], uv: [], col: [] },
      fabric: { pos: [], norm: [], uv: [], col: [] },
    };
    const colTmp = new THREE.Color();

    for (const part of weaponParts(pistol ? 'pistol' : 'rifle')) {
      const data=weaponMesh(part),positions:number[]=[],triList:number[]=[];
      for(const face of data.faces)for(let i=1;i<face.length-1;i++)for(const index of [face[0]!,face[i]!,face[i+1]!]){positions.push(...data.vertices[index]!);triList.push(index);}
      // Compute crease-angle smooth vertex normals so foreground hands/gloves & rounded weapon surfaces shade smoothly
      const vCount = data.vertices.length;
      const smoothN = new Float32Array(vCount * 3);
      const triCount = triList.length / 3;
      const faceN = new Float32Array(triCount * 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = triList[t * 3]!, i1 = triList[t * 3 + 1]!, i2 = triList[t * 3 + 2]!;
        const a = data.vertices[i0]!, b = data.vertices[i1]!, c = data.vertices[i2]!;
        const cbx = c[0]! - b[0]!, cby = c[1]! - b[1]!, cbz = c[2]! - b[2]!;
        const abx = a[0]! - b[0]!, aby = a[1]! - b[1]!, abz = a[2]! - b[2]!;
        const nx = cby * abz - cbz * aby, ny = cbz * abx - cbx * abz, nz = cbx * aby - cby * abx;
        smoothN[i0 * 3]! += nx; smoothN[i0 * 3 + 1]! += ny; smoothN[i0 * 3 + 2]! += nz;
        smoothN[i1 * 3]! += nx; smoothN[i1 * 3 + 1]! += ny; smoothN[i1 * 3 + 2]! += nz;
        smoothN[i2 * 3]! += nx; smoothN[i2 * 3 + 1]! += ny; smoothN[i2 * 3 + 2]! += nz;
        const len = Math.hypot(nx, ny, nz) || 1;
        faceN[t * 3] = nx / len; faceN[t * 3 + 1] = ny / len; faceN[t * 3 + 2] = nz / len;
      }
      for (let i = 0; i < vCount; i++) {
        const len = Math.hypot(smoothN[i * 3]!, smoothN[i * 3 + 1]!, smoothN[i * 3 + 2]!) || 1;
        smoothN[i * 3]! /= len; smoothN[i * 3 + 1]! /= len; smoothN[i * 3 + 2]! /= len;
      }
      const normals = new Float32Array(triList.length * 3);
      const uvs = new Float32Array(triList.length * 2);
      for (let t = 0; t < triCount; t++) {
        const fx = faceN[t * 3]!, fy = faceN[t * 3 + 1]!, fz = faceN[t * 3 + 2]!;
        const ax = Math.abs(fx), ay = Math.abs(fy), az = Math.abs(fz);
        for (let k = 0; k < 3; k++) {
          const vIdx = triList[t * 3 + k]!;
          const vi = vIdx * 3;
          const sx = smoothN[vi]!, sy = smoothN[vi + 1]!, sz = smoothN[vi + 2]!;
          const smoothThreshold = part.arm || /^(support|trigger)-/.test(part.id ?? '') ? 0.18 : 0.45;
          const useSmooth = (fx * sx + fy * sy + fz * sz) >= smoothThreshold;
          const o = (t * 3 + k) * 3;
          normals[o] = useSmooth ? sx : fx;
          normals[o + 1] = useSmooth ? sy : fy;
          normals[o + 2] = useSmooth ? sz : fz;
          const vtx = data.vertices[vIdx]!;
          const uo = (t * 3 + k) * 2;
          if (ax >= ay && ax >= az) {
            uvs[uo] = vtx[2]! * 3.4;
            uvs[uo + 1] = vtx[1]! * 3.4;
          } else if (ay >= az) {
            uvs[uo] = vtx[0]! * 3.4;
            uvs[uo + 1] = vtx[2]! * 3.4;
          } else {
            uvs[uo] = vtx[0]! * 3.4;
            uvs[uo + 1] = vtx[1]! * 3.4;
          }
        }
      }
      const partId = part.id ?? '';
      const isEmissiveSight = /^(rx24-holo-reticle-|pistol-front-dot$)/.test(partId);
      const isHoloLens = partId === 'rx24-holo-lens';
      const isHandOrFabric =
        Boolean(part.arm) ||
        /^(support|trigger)-/.test(partId) ||
        part.color === 0x3e4742 ||
        part.color === 0x22272c ||
        part.color === 0x1b2126 ||
        part.color === 0x14181d ||
        part.color === 0x2d373f ||
        part.color === 0x262b30 ||
        part.color === 0x2f373c ||
        part.color === 0x171a1e ||
        part.color === 0x947851 ||
        part.color === 0x314c55;
      const isPolymerOrAnodized =
        /^rx24-(peq-|holo-pillar-|holo-hood-|holo-battery)/.test(partId) ||
        /(grip|stock-pad|rail-cover|rail-mod)/.test(partId);

      // Batch rigid non-animated opaque weapon parts into 3 PBR material draws (saves ~38 WebGL2 draw calls/frame)
      if (!part.arm && !part.role && !isEmissiveSight && !isHoloLens) {
        const key: StaticBucketKey = isHandOrFabric ? 'fabric' : isPolymerOrAnodized ? 'anodized' : 'gunmetal';
        const bucket = staticBuckets[key];
        const tilt = part.tilt ?? 0;
        const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
        const [px, py, pz] = part.position;
        colTmp.setHex(part.color);
        const vertCount = triList.length;
        for (let v = 0; v < vertCount; v++) {
          const vx = positions[v * 3]!, vy = positions[v * 3 + 1]!, vz = positions[v * 3 + 2]!;
          bucket.pos.push(vx + px, vy * cosT - vz * sinT + py, vy * sinT + vz * cosT + pz);
          const nx = normals[v * 3]!, ny = normals[v * 3 + 1]!, nz = normals[v * 3 + 2]!;
          bucket.norm.push(nx, ny * cosT - nz * sinT, ny * sinT + nz * cosT);
          bucket.uv.push(uvs[v * 2]!, uvs[v * 2 + 1]!);
          bucket.col.push(colTmp.r, colTmp.g, colTmp.b);
        }
        continue;
      }

      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      if (part.arm) geometry.computeBoundingSphere();
      let partMat: THREE.Material;
      if (isEmissiveSight) {
        const basic = new THREE.MeshBasicMaterial({ color: part.color, depthWrite: false });
        basic.toneMapped = false;
        partMat = basic;
      } else if (isHoloLens) {
        partMat = new THREE.MeshStandardMaterial({
          color: 0x28d6f0,
          emissive: 0x1298b8,
          emissiveIntensity: 0.55,
          roughness: 0.04,
          metalness: 0.28,
          transparent: true,
          opacity: 0.46,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
      } else {
        const std = new THREE.MeshStandardMaterial({
          color: part.color,
          roughness: isHandOrFabric ? 0.88 : isPolymerOrAnodized ? 0.56 : 0.34,
          metalness: isHandOrFabric ? 0.02 : isPolymerOrAnodized ? 0.28 : 0.78,
        });
        if (!isHandOrFabric) {
          std.userData.weaponSurface = isPolymerOrAnodized ? 'anodized' : 'gunmetal';
        }
        partMat = std;
      }
      const mesh = new THREE.Mesh(geometry, partMat);
      mesh.position.set(...part.position);mesh.rotation.x=part.tilt??0;mesh.userData.part=part;
      if (isHoloLens) mesh.renderOrder = 5;
      else if (isEmissiveSight) mesh.renderOrder = 6;
      if (part.arm) {
        mesh.userData.triIndices = new Uint16Array(triList);
        mesh.userData.armCache = { x: NaN, y: NaN, z: NaN, pitch: NaN, roll: NaN, px: NaN, py: NaN, pz: NaN } satisfies ArmPoseCache;
      }
      parent.add(mesh);
      this.geometries.add(geometry);this.materials.add(mesh.material);
    }

    for (const key of ['gunmetal', 'anodized', 'fabric'] as const) {
      const b = staticBuckets[key];
      if (!b.pos.length) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
      const std = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: key === 'fabric' ? 0.82 : key === 'anodized' ? 0.44 : 0.28,
        metalness: key === 'fabric' ? 0.03 : key === 'anodized' ? 0.38 : 0.84,
      });
      if (key !== 'fabric') {
        std.userData.weaponSurface = key;
        this.weaponFlashMats.push(std);
      }
      const mesh = new THREE.Mesh(geometry, std);
      mesh.userData.staticWeaponBatch = true;
      parent.add(mesh);
      this.geometries.add(geometry);
      this.materials.add(std);
    }
  }
  private syncSceneRoles() {
    const artState = this.art?.info.state ?? '';
    const materialState = this.aiMaterials?.info.state ?? '';
    const pbrState = this.pbrPack?.info.state ?? '';
    if (artState !== this.lastArtState || materialState !== this.lastMaterialState || pbrState !== this.lastPbrState) {
      this.lastArtState = artState;
      this.lastMaterialState = materialState;
      this.lastPbrState = pbrState;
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
    this.pbrPack?.syncArtStandards(this.scene);
    if (this.renderer.shadowMap.enabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.post?.invalidate();
  }
  resize() {
    const canvas = this.renderer.domElement;
    const w = this.captureSize?.width ?? canvas.clientWidth, h = this.captureSize?.height ?? canvas.clientHeight;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix();
    this.post?.resize(w,h,this.renderer.getPixelRatio());
  }
  render(state: GameState, player: Actor, yaw: number, pitch: number, now: number, _dt: number, observer?: ObserverCamera) {
    this.environmentPresented = false; this.artPresented = false; this.pbrPresented = false;
    const eyeX = observer ? observer.position.x : player.position.x;
    const eyeY = observer ? observer.position.y : player.position.y + (player.input.crouch ? 1.02 : 1.62);
    const eyeZ = observer ? observer.position.z : player.position.z;
    const pose = writeWeaponPose(state, player, scratchPose);
    const effects = this.feedback.update(state, now);
    const tactical = writeUtilityVisuals(state, player, eyeX, eyeY, eyeZ, scratchTactical);
    if (observer) {
      cameraPose(this.camera, observer.position, observer.yaw, observer.pitch);
    } else {
      const fdt = Math.min(0.05, Math.max(0.001, _dt > 0 ? _dt : 0.01667));
      let dYaw = Number.isFinite(this.swayYawPrev) ? yaw - this.swayYawPrev : 0;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      const dPitch = Number.isFinite(this.swayPitchPrev) ? pitch - this.swayPitchPrev : 0;
      this.swayYawPrev = yaw;
      this.swayPitchPrev = pitch;

      // Second-order (f=4.5Hz, zeta=0.65) tactical weapon inertia lag spring (zero allocations)
      const w0 = 28.2743;
      const damp = 36.7566;
      const tx = Math.max(-0.024, Math.min(0.024, -dYaw * 0.055));
      const ty = Math.max(-0.020, Math.min(0.020, dPitch * 0.045));
      const tr = Math.max(-0.062, Math.min(0.062, -dYaw * 0.30 - player.input.x * 0.026));
      this.swayVx += ((tx - this.swayX) * w0 * w0 - this.swayVx * damp) * fdt;
      this.swayVy += ((ty - this.swayY) * w0 * w0 - this.swayVy * damp) * fdt;
      this.swayVroll += ((tr - this.swayRoll) * w0 * w0 - this.swayVroll * damp) * fdt;
      this.swayX = Math.max(-0.032, Math.min(0.032, this.swayX + this.swayVx * fdt));
      this.swayY = Math.max(-0.028, Math.min(0.028, this.swayY + this.swayVy * fdt));
      this.swayRoll = Math.max(-0.085, Math.min(0.085, this.swayRoll + this.swayVroll * fdt));

      // Trauma^3 micro-roll on local weapon discharge or incoming hit
      if (state.shots.length < this.traumaShotCount) this.traumaShotCount = state.shots.length;
      if (state.shots.length > this.traumaShotCount) {
        const latest = state.shots[state.shots.length - 1];
        this.traumaShotCount = state.shots.length;
        if (latest && latest.actorId === player.id) this.trauma = Math.min(1, this.trauma + 0.22);
      }
      if (player.hp < this.traumaPrevHp) {
        this.trauma = Math.min(1, this.trauma + 0.45);
      }
      this.traumaPrevHp = player.hp;
      this.trauma = Math.max(0, this.trauma - fdt * 3.1);
      const camRoll = this.trauma * this.trauma * this.trauma * 0.016 * Math.sin(now * 0.047);

      this.camera.position.set(eyeX, eyeY, -eyeZ);
      this.camera.rotation.set(pitch, -yaw, camRoll, 'YXZ');
    }
    const fov = observer?.fov ?? 80;
    if (this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    this.weapon.position.set(pose.x + (observer ? 0 : this.swayX), pose.y + (observer ? 0 : this.swayY), pose.z);
    this.weapon.rotation.set(pose.pitch, observer ? 0 : this.swayX * 0.55, pose.roll + (observer ? 0 : this.swayRoll), 'ZYX');
    this.weapon.visible = !observer && player.hp > 0;
    const useGlbFpRifle = Boolean(this.tacticalAssets?.fpRifleReady);
    const useGlbFpSidearm = Boolean(this.tacticalAssets?.fpSidearmReady);
    this.rifle.visible = !useGlbFpRifle && player.weapon === 'rifle';
    this.fpRifleGlbGroup.visible = useGlbFpRifle && this.weapon.visible && player.weapon === 'rifle';
    this.pistol.visible = !useGlbFpSidearm && player.weapon === 'pistol';
    this.fpSidearmGlbGroup.visible = useGlbFpSidearm && this.weapon.visible && player.weapon === 'pistol';
    if (useGlbFpRifle) {
      this.tacticalAssets!.updateFpRiflePose(pose, this.weapon.visible && player.weapon === 'rifle');
    }
    if (useGlbFpSidearm) {
      this.tacticalAssets!.updateFpSidearmPose(pose, this.weapon.visible && player.weapon === 'pistol');
    }
    if (this.weapon.visible && ((player.weapon === 'rifle' && !useGlbFpRifle) || (player.weapon === 'pistol' && !useGlbFpSidearm))) {
      const activeGroup = player.weapon === 'rifle' ? this.rifle : this.pistol;
      const children = activeGroup.children;
      for (let c = 0; c < children.length; c++) {
        const part = children[c]!;
        const source = part.userData.part;
        if (!source) continue;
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
    const muzzle = useGlbFpRifle && player.weapon === 'rifle'
      ? this.tacticalAssets!.muzzle
      : useGlbFpSidearm && player.weapon === 'pistol'
        ? this.tacticalAssets!.sidearmMuzzle
        : weaponMuzzle(player.weapon);
    this.flash.position.set(muzzle[0], muzzle[1], muzzle[2]);
    const flashActive = this.weapon.visible && pose.flash > 0;
    this.flash.visible = false;
    this.muzzleLight.position.set(muzzle[0] + 0.06, muzzle[1] + 0.10, muzzle[2] - 0.08);
    this.muzzleLight.target.position.set(muzzle[0] - 0.04, muzzle[1] - 0.16, muzzle[2] - 4.5);
    this.muzzleLight.intensity = flashActive ? pose.flash * 28.0 : 0;
    scratchColor.setHex(0x000000);
    for (let m = 0; m < this.weaponFlashMats.length; m++) {
      const wMat = this.weaponFlashMats[m]!;
      wMat.emissive.copy(scratchColor);
      wMat.emissiveIntensity = 0;
    }
    if (this.tacticalAssets) {
      const glbMats = this.tacticalAssets.flashMaterials;
      for (let m = 0; m < glbMats.length; m++) {
        const gMat = glbMats[m]!;
        gMat.emissive.setHex(0x000000);
        gMat.emissiveIntensity = 0;
      }
    }
    this.ballistics.updateMuzzle(muzzle, pose.flash, state.shots.length);
    this.ballistics.update(state, player, yaw, pitch, effects, !!observer);

    const actors = state.actors;
    const useSculptedOperators = Boolean(this.tacticalAssets?.operatorReady);
    for (let a = 0; a < actors.length; a++) {
      const actor = actors[a]!;
      if (!observer && actor.id === player.id) continue;
      const friendly = actor.team === player.team;
      let model = this.actors.get(actor.id);
      if (model && useSculptedOperators && !model.userData.isSculptedGlb) {
        this.scene.remove(model);
        model = undefined;
      }
      if (!model) {
        if (useSculptedOperators) {
          model = this.tacticalAssets!.createOperatorInstance(friendly) ?? undefined;
        }
        if (!model) {
          model = this.createFallbackOperatorMesh(friendly);
        }
        model.userData.poseCache = { x: NaN, y: NaN, z: NaN, yaw: NaN, pitch: NaN, crouch: false, angle: NaN, flinch: NaN, fall: NaN, fireKick: NaN, stride: 0 } satisfies ActorPoseCache;
        this.scene.add(model); this.actors.set(actor.id, model);
        this.rolesDirty = true;
      } else if (model.userData.friendly !== friendly) {
        if (useSculptedOperators) {
          const prevCache = model.userData.poseCache as ActorPoseCache;
          this.scene.remove(model);
          model = this.tacticalAssets!.createOperatorInstance(friendly) ?? this.createFallbackOperatorMesh(friendly);
          model.userData.poseCache = prevCache;
          prevCache.x = NaN;
          this.scene.add(model); this.actors.set(actor.id, model);
          this.rolesDirty = true;
        } else if (model instanceof THREE.Mesh) {
          model.geometry = friendly
            ? (this.operatorGeoFriendly ?? (this.operatorGeoFriendly = buildTacticalOperatorGeometry(true), this.geometries.add(this.operatorGeoFriendly), this.operatorGeoFriendly))
            : (this.operatorGeoEnemy ?? (this.operatorGeoEnemy = buildTacticalOperatorGeometry(false), this.geometries.add(this.operatorGeoEnemy), this.operatorGeoEnemy));
          model.userData.friendly = friendly;
        }
      }
      this.feedback.actorInto(actor, scratchReaction);
      model.visible = scratchReaction.visible;
      if (!scratchReaction.visible) continue;
      const angle = scratchReaction.fall - scratchReaction.flinch;
      const actorPitch = actor.pitch ?? 0;
      let fireKick = 0;
      for (let ei = 0; ei < effects.length; ei++) {
        const eff = effects[ei]!;
        if (eff.shot.actorId === actor.id && eff.age < 110) {
          const k = 1 - eff.age / 110;
          if (k > fireKick) fireKick = k;
        }
      }
      const deathProgress = scratchReaction.fall > 0 ? Math.min(1, scratchReaction.fall / (Math.PI * 0.47)) : 0;
      const poseCache = model.userData.poseCache as ActorPoseCache;
      const dxMove = Number.isFinite(poseCache.x) ? actor.position.x - poseCache.x : 0;
      const dzMove = Number.isFinite(poseCache.z) ? actor.position.z - poseCache.z : 0;
      const stepDist = Math.hypot(dxMove, dzMove);
      const movingNow = stepDist > 0.002 || Math.hypot(actor.velocity?.x ?? 0, actor.velocity?.z ?? 0) > 0.25;
      if (stepDist > 0.0005 && stepDist < 2.0) {
        poseCache.stride = (poseCache.stride || 0) + stepDist * 4.2;
      }
      if (
        poseCache.x !== actor.position.x ||
        poseCache.y !== actor.position.y ||
        poseCache.z !== actor.position.z ||
        poseCache.yaw !== actor.yaw ||
        poseCache.pitch !== actorPitch ||
        poseCache.crouch !== actor.input.crouch ||
        poseCache.angle !== angle ||
        poseCache.flinch !== scratchReaction.flinch ||
        poseCache.fall !== deathProgress ||
        poseCache.fireKick !== fireKick
      ) {
        poseCache.x = actor.position.x;
        poseCache.y = actor.position.y;
        poseCache.z = actor.position.z;
        poseCache.yaw = actor.yaw;
        poseCache.pitch = actorPitch;
        poseCache.crouch = actor.input.crouch;
        poseCache.angle = angle;
        poseCache.flinch = scratchReaction.flinch;
        poseCache.fall = deathProgress;
        poseCache.fireKick = fireKick;
        model.position.set(actor.position.x, actor.position.y, -actor.position.z);
        if (model.userData.isSculptedGlb && this.tacticalAssets) {
          this.tacticalAssets.updateOperatorPose(
            model,
            actor.input.crouch,
            movingNow,
            poseCache.stride || 0,
            actorPitch,
            scratchReaction.flinch,
            deathProgress,
            fireKick,
          );
          model.rotation.set(0, -actor.yaw, 0, 'YXZ');
        } else {
          model.scale.set(1, actor.input.crouch ? 0.65 : 1, 1);
          model.rotation.set(angle, -actor.yaw, 0, 'YXZ');
        }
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
      scratchLookTarget.set(
        mesh.position.x + dx / length,
        mesh.position.y + dy / length,
        mesh.position.z - dz / length,
      );
      mesh.lookAt(scratchLookTarget);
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
      item.group.scale.setScalar(Math.max(0.08, s.radius * s.scale));
      const uniforms = item.cloud.material.uniforms;
      uniforms['uTime']!.value = simSeconds + s.id * 1.73;
      uniforms['uOpacity']!.value = s.active ? Math.min(0.96, s.opacity * 1.10) : 0.35;
      const tint = uniforms['uTint']!.value as THREE.Vector3;
      const shade = uniforms['uShade']!.value as THREE.Vector3;
      if (s.ally) {
        tint.set(0.88, 0.90, 0.90);
        shade.set(0.38, 0.44, 0.49);
      } else {
        tint.set(0.90, 0.87, 0.82);
        shade.set(0.45, 0.41, 0.38);
      }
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

    this.relayStation?.update(state.phase === 'live' && state.bomb.planted);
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
    this.pbrPresented = (!this.pbrPack || this.pbrPack.settled) && (!this.archKit || this.archKit.settled) && (!this.sky || this.sky.settled) && (!this.tacticalAssets || this.tacticalAssets.settled);
    if (!this.strictRelayCapture && this.pbrPresented && !this.shadersWarmed) {
      this.shadersWarmed = true;
      const r = this.renderer as THREE.WebGLRenderer & { compileAsync?: (s: THREE.Object3D, c: THREE.Camera) => Promise<unknown> };
      if (typeof r.compileAsync === 'function') {
        void r.compileAsync(this.scene, this.camera).catch(() => {});
      } else if (typeof r.compile === 'function') {
        r.compile(this.scene, this.camera);
      }
    }
  }
  // Called only by the explicit fixed-camera capture, never ordinary gameplay.
  get relayCaptureEvidence(){
    return {skySettled:this.sky?.settled===true,environmentBound:!!this.scene.environment&&this.scene.environment===this.sky?.environment?.texture,shaderFailed:this.relayCaptureShaderFailed};
  }
  async compileRelayCapture(){
    if(!this.strictRelayCapture)throw new Error('Not a relay quality capture');
    this.syncSceneRoles();
    // Promise resolution is only completion; capture checks actual LINK_STATUS
    // and the subsequent draws (including post-process programs).
    await this.renderer.compileAsync(this.scene,this.camera);
  }
  private createFallbackOperatorMesh(friendly: boolean): THREE.Mesh {
    if (!this.operatorMat) {
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.78,
        metalness: 0.12,
        emissive: 0x0e1419,
        emissiveIntensity: 0.04,
      });
      mat.userData.standardDepthSafe = true;
      this.operatorMat = mat;
      this.materials.add(mat);
    }
    const sharedGeo = friendly
      ? (this.operatorGeoFriendly ?? (this.operatorGeoFriendly = buildTacticalOperatorGeometry(true), this.geometries.add(this.operatorGeoFriendly), this.operatorGeoFriendly))
      : (this.operatorGeoEnemy ?? (this.operatorGeoEnemy = buildTacticalOperatorGeometry(false), this.geometries.add(this.operatorGeoEnemy), this.operatorGeoEnemy));
    const mesh = new THREE.Mesh(sharedGeo, this.operatorMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.rotation.order = 'YXZ';
    mesh.userData.friendly = friendly;
    return mesh;
  }
  private upgradeActorsToSculptedGlb() {
    if (!this.tacticalAssets?.operatorReady) return;
    for (const [id, existing] of this.actors.entries()) {
      if (existing.userData.isSculptedGlb) continue;
      const friendly = Boolean(existing.userData.friendly);
      const upgraded = this.tacticalAssets.createOperatorInstance(friendly);
      if (!upgraded) continue;
      upgraded.position.copy(existing.position);
      upgraded.rotation.copy(existing.rotation);
      upgraded.scale.set(1, 1, 1);
      upgraded.visible = existing.visible;
      const prevCache = existing.userData.poseCache as ActorPoseCache | undefined;
      if (prevCache) prevCache.x = NaN;
      upgraded.userData.poseCache = prevCache ?? { x: NaN, y: NaN, z: NaN, yaw: NaN, pitch: NaN, crouch: false, angle: NaN, flinch: NaN, fall: NaN, fireKick: NaN, stride: 0 };
      this.scene.remove(existing);
      this.scene.add(upgraded);
      this.actors.set(id, upgraded);
    }
  }
  private upgradeBombToSculptedGlb() {
    const sculpted = this.tacticalAssets?.createBeaconInstance();
    if (!sculpted) return;
    while (this.bomb.children.length > 0) {
      this.bomb.remove(this.bomb.children[0]!);
    }
    this.bomb.add(sculpted);
  }
  reset() {
    if(this.relayAssetRequested)this.relayStation?.update(false);
    this.artPresented = false; this.environmentPresented = false; this.pbrPresented = false; this.muzzleLight.intensity = 0; this.feedback.reset(); this.ballistics.reset();
    this.swayYawPrev = NaN; this.swayPitchPrev = NaN; this.swayX = 0; this.swayY = 0; this.swayRoll = 0; this.swayVx = 0; this.swayVy = 0; this.swayVroll = 0; this.trauma = 0; this.traumaShotCount = 0; this.traumaPrevHp = 100;
    for (let i = 0; i < this.impacts.length; i++) this.impacts[i]!.visible = false;
    for (let i = 0; i < this.smokes.length; i++) this.smokes[i]!.group.visible = false;
    for (let i = 0; i < this.recons.length; i++) this.recons[i]!.group.visible = false;
    for (let i = 0; i < this.revealMarkers.length; i++) this.revealMarkers[i]!.visible = false;
    if (this.smokeVeil) this.smokeVeil.visible = false;
  }
  dispose() { this.localBay12?.dispose(); this.localGround?.dispose(); this.relayStation?.dispose(); this.artPresented=false; this.art?.dispose(); this.aiMaterials?.dispose(); this.pbrPack?.dispose(); this.archKit?.dispose(); this.tacticalAssets?.dispose(); this.sky?.dispose(); this.post?.dispose(); if(this.lighting)this.scene.traverse(o=>{if(o instanceof THREE.DirectionalLight)o.shadow.dispose();}); this.environmentPresented=false;for (const g of this.geometries) g.dispose(); for (const m of this.materials) m.dispose(); for(const t of this.textures)t.dispose(); for(const t of this.dressingTextures)t.dispose(); this.renderer?.dispose(); }
}
